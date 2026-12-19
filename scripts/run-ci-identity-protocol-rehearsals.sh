#!/usr/bin/env bash
set -Eeuo pipefail

# Boots a fully disposable localhost stack for the real OIDC, SAML, and LDAP
# browser rehearsals. The generated environment, TLS keys, directory secrets,
# database volume, and containers are removed at the end of every invocation.
# Only diagnostic logs and Playwright output are retained under .artifacts/.

database_profile="${IDENTITY_PROTOCOL_REHEARSAL_DATABASE:-postgres}"
case "$database_profile" in postgres|oracle-nne) ;; *) echo "Unsupported identity database profile" >&2; exit 2 ;; esac
export IDENTITY_PROTOCOL_REHEARSAL_DATABASE="$database_profile"
for retained_image in "${IDENTITY_PROTOCOL_REHEARSAL_BACKEND_IMAGE:-}" "${IDENTITY_PROTOCOL_REHEARSAL_FRONTEND_IMAGE:-}"; do
  if [[ -n "$retained_image" && ! "$retained_image" =~ ^sha256:[0-9a-f]{64}$ ]]; then
    echo 'Rehearsal image reuse requires an immutable local image ID' >&2
    exit 2
  fi
done

root_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
artifact_dir="${IDENTITY_PROTOCOL_REHEARSAL_ARTIFACT_DIR:-$root_dir/.artifacts/identity-protocol-rehearsal}"
temp_dir="$(mktemp -d "${TMPDIR:-/tmp}/enterpriseglue-identity-protocol-rehearsal.XXXXXX")"
env_file="$temp_dir/rehearsal.env"
tls_dir="$temp_dir/keycloak-tls"
identity_secret_dir="$temp_dir/identity-secrets"
realm_import_file="$temp_dir/enterpriseglue-local-realm.json"
playwright_output_dir="$temp_dir/playwright-results"
project_name="enterpriseglue-identity-protocol-${RANDOM}${RANDOM}"

free_loopback_port() {
  node --input-type=module <<'NODE'
import net from 'node:net';
const server = net.createServer();
server.listen(0, '127.0.0.1', () => {
  const address = server.address();
  if (!address || typeof address === 'string') process.exit(1);
  process.stdout.write(String(address.port));
  server.close();
});
NODE
}

backend_port="${IDENTITY_PROTOCOL_REHEARSAL_BACKEND_PORT:-$(free_loopback_port)}"
frontend_port="${IDENTITY_PROTOCOL_REHEARSAL_FRONTEND_PORT:-$(free_loopback_port)}"
keycloak_port="${IDENTITY_PROTOCOL_REHEARSAL_KEYCLOAK_PORT:-$(free_loopback_port)}"
tls_frontend_port="${IDENTITY_PROTOCOL_REHEARSAL_TLS_FRONTEND_PORT:-$(free_loopback_port)}"
postgres_port="${IDENTITY_PROTOCOL_REHEARSAL_POSTGRES_PORT:-$(free_loopback_port)}"

if ! docker info >/dev/null 2>&1; then
  echo '[identity-protocol-rehearsal] Docker is required.' >&2
  exit 2
fi

mkdir -p "$artifact_dir"
chmod 700 "$artifact_dir"
printf 'status=running\ndatabase=%s\n' "$database_profile" > "$artifact_dir/summary.txt"
rm -f "$artifact_dir/qualified-image.json" "$artifact_dir/qualified-backend-image.tar.gz"

node - "$root_dir" "$env_file" "$tls_dir" "$identity_secret_dir" "$realm_import_file" \
  "$backend_port" "$frontend_port" "$keycloak_port" "$tls_frontend_port" "$postgres_port" <<'NODE'
const fs = require('node:fs');
const [
  rootDir,
  envFile,
  tlsDir,
  identitySecretDir,
  realmImportFile,
  backendPort,
  frontendPort,
  keycloakPort,
  tlsFrontendPort,
  postgresPort,
] = process.argv.slice(2);
const randomHex = (bytes) => require('node:crypto').randomBytes(bytes).toString('hex');
const values = {
  NODE_ENV: 'development',
  EG_BACKEND_ENV_FILE: envFile,
  API_PORT: '8787',
  BACKEND_HOST_PORT: backendPort,
  FRONTEND_HOST_PORT: frontendPort,
  FRONTEND_URL: `https://localhost:${tlsFrontendPort}`,
  DATABASE_TYPE: 'postgres',
  POSTGRES_SCHEMA: 'main',
  POSTGRES_USER: 'enterpriseglue',
  POSTGRES_PASSWORD: randomHex(24),
  POSTGRES_DB: 'enterpriseglue',
  POSTGRES_HOST: 'db',
  POSTGRES_PORT: '5432',
  POSTGRES_DATABASE: 'enterpriseglue',
  POSTGRES_SSL: 'false',
  POSTGRES_SSL_REJECT_UNAUTHORIZED: 'false',
  POSTGRES_HOST_PORT: postgresPort,
  // The protocol rehearsal reaches the engine mock only through the Compose
  // network. Let Docker choose a host port so a developer's other local test
  // stack cannot prevent this fully disposable suite from starting.
  CAMUNDA_MOCK_HOST_PORT: '0',
  JWT_SECRET: randomHex(32),
  ADMIN_EMAIL: 'identity-protocol-rehearsal-admin@example.test',
  ADMIN_PASSWORD: randomHex(24),
  ADMIN_EMAIL_VERIFICATION_EXEMPT: 'true',
  ENCRYPTION_KEY: randomHex(32),
  GIT_DEFAULT_BRANCH: 'main',
  API_BASE_URL: '',
  KEYCLOAK_HOST_PORT: keycloakPort,
  KEYCLOAK_INTERNAL_PORT: keycloakPort,
  KEYCLOAK_HTTPS_FRONTEND_PORT: tlsFrontendPort,
  KEYCLOAK_TLS_DIR: tlsDir,
  KEYCLOAK_REALM_IMPORT_FILE: realmImportFile,
  LOCAL_IDENTITY_SECRET_DIR: identitySecretDir,
  E2E_ENGINE_PASSWORD: randomHex(24),
  EG_ENFORCE_IDENTITY_PROVIDER_ENDPOINT_POLICY: 'true',
  EG_IDENTITY_PROVIDER_ALLOWED_HOSTS: 'localhost,openldap',
  EG_IDENTITY_PROVIDER_ALLOW_PRIVATE_HOSTS: 'true',
  EG_IDENTITY_FLOW_RATE_LIMIT_MAX: '300',
  EG_LDAP_RECONCILIATION_IDENTITY_LIMIT: '10000',
  EG_LDAP_RECONCILIATION_CONCURRENCY: '4',
  EG_LDAP_RECONCILIATION_GROUP_QUERY_LIMIT: '10000',
  EG_LDAP_RECONCILIATION_GROUP_RESULT_LIMIT: '100000',
  EG_LDAP_GROUP_SEARCH_QUERY_LIMIT: '100',
  EG_LDAP_GROUP_SEARCH_RESULT_LIMIT: '5000',
};
if (process.env.IDENTITY_PROTOCOL_REHEARSAL_DATABASE === 'oracle-nne') {
  Object.assign(values, { NODE_ENV: 'production', EG_DATABASE_STARTUP_MODE: 'apply',
    DATABASE_TYPE: 'oracle', ORACLE_USER: 'enterpriseglue',
    ORACLE_PASSWORD: randomHex(24), ORACLE_SCHEMA: 'ENTERPRISEGLUE',
    ORACLE_CONNECTION_STRING: 'db:1521/FREEPDB1', ORACLE_HOST_PORT: postgresPort,
    ORACLE_NETWORK_ENCRYPTION: 'native-aes256-required',
    ORACLE_NET_CONFIG_DIR: '/etc/enterpriseglue/oracle',
    ENTERPRISEGLUE_HOST_VERSION: JSON.parse(fs.readFileSync(`${rootDir}/.github/.release-please-manifest.json`, 'utf8'))['.'] });
}
fs.writeFileSync(envFile, `${Object.entries(values).map(([key, value]) => `${key}=${value}`).join('\n')}\n`, { mode: 0o600 });

const sourceRealm = JSON.parse(fs.readFileSync(`${rootDir}/infra/docker/keycloak/enterpriseglue-local-realm.json`, 'utf8'));
const publicOrigin = `https://localhost:${tlsFrontendPort}`;
for (const client of sourceRealm.clients || []) {
  if (['enterpriseglue-local', 'enterpriseglue-local-entra'].includes(client.clientId)) {
    client.redirectUris = [...new Set([...(client.redirectUris || []), `${publicOrigin}/*`])];
    client.webOrigins = [...new Set([...(client.webOrigins || []), publicOrigin])];
  }
  if (client.clientId === 'enterpriseglue-local-saml') {
    client.redirectUris = [...new Set([...(client.redirectUris || []), `${publicOrigin}/api/auth/providers/saml/callback`])];
  }
}
// Exercise both signing policies against the same disposable IdP and user.
const samlClient = sourceRealm.clients.find((client) => client.clientId === 'enterpriseglue-local-saml');
sourceRealm.clients.push({
  ...samlClient,
  clientId: 'enterpriseglue-local-saml-assertion',
  name: 'EnterpriseGlue local signed assertion rehearsal',
  attributes: { ...samlClient.attributes, 'saml.assertion.signature': 'true', 'saml.server.signature': 'false' },
});
fs.writeFileSync(realmImportFile, `${JSON.stringify(sourceRealm, null, 2)}\n`, { mode: 0o644 });
NODE

# The parent temporary directory remains mode 0700. This mount source must be
# traversable and its short-lived fixture files readable by the non-root Node
# user inside Linux Docker containers, whose UID can differ from the host CI
# runner. It is removed during cleanup and never becomes an artifact.
mkdir -p "$identity_secret_dir"
chmod 755 "$identity_secret_dir"

compose=(
  docker compose --progress plain
  --project-name "$project_name"
  --project-directory "$root_dir"
  --env-file "$env_file"
  -f "$root_dir/infra/docker/compose/docker-compose.yml"
  -f "$root_dir/infra/docker/compose/docker-compose.identity-protocol-rehearsal.yml"
  -f "$root_dir/infra/docker/compose/docker-compose.e2e-mission-control.yml"
  -f "$root_dir/infra/docker/compose/docker-compose.backend-expose.yml"
 )
if [[ "$database_profile" == oracle-nne ]]; then
  compose+=( -f "$root_dir/infra/docker/compose/docker-compose.oracle-nne-fixture.yml" -f "$root_dir/infra/docker/compose/docker-compose.oracle-nne.yml" )
fi
compose+=(
  -f "$root_dir/infra/docker/compose/docker-compose.keycloak.yml"
  -f "$root_dir/infra/docker/compose/docker-compose.keycloak-tls.yml"
  -f "$root_dir/infra/docker/compose/docker-compose.keycloak-saml.yml"
)
if [[ -n "${IDENTITY_PROTOCOL_REHEARSAL_BACKEND_IMAGE:-}" ]]; then
  cat > "$temp_dir/retained-backend.yml" <<EOF
services:
  backend:
    image: $IDENTITY_PROTOCOL_REHEARSAL_BACKEND_IMAGE
    build: !reset null
EOF
  compose+=( -f "$temp_dir/retained-backend.yml" )
fi
if [[ -n "${IDENTITY_PROTOCOL_REHEARSAL_FRONTEND_IMAGE:-}" ]]; then
  cat > "$temp_dir/retained-frontend.yml" <<EOF
services:
  frontend:
    image: $IDENTITY_PROTOCOL_REHEARSAL_FRONTEND_IMAGE
    build: !reset null
EOF
  compose+=( -f "$temp_dir/retained-frontend.yml" )
fi

run_compose() {
  EG_BACKEND_ENV_FILE="$env_file" "${compose[@]}" "$@"
}

capture_diagnostics() {
  local log_lines=500
  # Oracle catalog/permission logging can otherwise push the first failing
  # request out of the retained tail before browser fixture cleanup completes.
  if [[ "$database_profile" == oracle-nne ]]; then log_lines=10000; fi
  run_compose ps --all > "$artifact_dir/compose-status.txt" 2>&1 || true
  for service in db backend frontend frontend-tls keycloak camunda-mock; do
    run_compose logs --no-color --tail="$log_lines" "$service" > "$artifact_dir/${service}.log" 2>&1 || true
  done
  if [[ -d "$playwright_output_dir" ]]; then
    rm -rf "$artifact_dir/playwright-results"
    cp -R "$playwright_output_dir" "$artifact_dir/playwright-results"
  fi
}

cleanup() {
  local status=$?
  trap - EXIT
  if [[ "$status" != 0 ]]; then
    printf 'status=failed\ndatabase=%s\n' "$database_profile" > "$artifact_dir/summary.txt"
  fi
  capture_diagnostics
  run_compose down --volumes --remove-orphans >/dev/null 2>&1 || true
  rm -rf "$temp_dir"
  exit "$status"
}
trap cleanup EXIT

cd "$root_dir"

echo '[identity-protocol-rehearsal] Running SCIM HTTP-to-relational-database protocol journey.'
pnpm --dir backend exec vitest run test/integration/identity/scimProtocol.e2e.test.ts \
  --config vitest.config.ts --reporter=dot --maxWorkers=1 --no-file-parallelism \
  2>&1 | tee "$artifact_dir/scim-protocol-rehearsal.log"

KEYCLOAK_TLS_DIR="$tls_dir" ./infra/docker/keycloak/generate-local-tls.sh
# Keycloak and the TLS frontend run as non-root users whose UIDs differ from
# the GitHub runner. The material remains inside the mode-0700 temporary
# parent directory and is destroyed during cleanup; make only the mounted
# directory and disposable server material readable to those containers.
chmod 755 "$tls_dir"
chmod 644 "$tls_dir/ca.crt" "$tls_dir/server.crt" "$tls_dir/server.key"

echo "[identity-protocol-rehearsal] Starting disposable local Docker stack ($project_name)."
if [[ "$database_profile" == oracle-nne ]]; then
  # Native libraries plus two TypeScript build graphs can exhaust a modest
  # developer Docker VM when Compose builds both application images in parallel.
  if [[ -z "${IDENTITY_PROTOCOL_REHEARSAL_BACKEND_IMAGE:-}" ]]; then run_compose build backend; fi
  if [[ -z "${IDENTITY_PROTOCOL_REHEARSAL_FRONTEND_IMAGE:-}" ]]; then run_compose build frontend; fi
  # Inspect the newly built images before creating containers.
  backend_image="${IDENTITY_PROTOCOL_REHEARSAL_BACKEND_IMAGE:-$(docker image inspect "${project_name}-backend" --format '{{.Id}}')}"
  "$root_dir/scripts/scan-oracle-image.sh" "$backend_image" "$artifact_dir/security/backend"
  frontend_image="${IDENTITY_PROTOCOL_REHEARSAL_FRONTEND_IMAGE:-$(docker image inspect "${project_name}-frontend" --format '{{.Id}}')}"
  "$root_dir/scripts/scan-oracle-image.sh" "$frontend_image" "$artifact_dir/security/frontend"
  run_compose up --no-build -d --wait --wait-timeout 1800 db backend frontend frontend-tls keycloak camunda-mock
else
  run_compose up --build -d --wait --wait-timeout 900 db backend frontend frontend-tls keycloak camunda-mock
fi

# Container health can precede the host port-forward/TLS listener becoming
# reachable. Bound startup retries while retaining certificate verification.
curl --fail --silent --show-error --retry 10 --retry-all-errors --retry-delay 2 \
  --retry-max-time 60 --connect-timeout 5 --max-time 10 --cacert "$tls_dir/ca.crt" \
  "https://localhost:${tls_frontend_port}/login" >/dev/null
curl --fail --silent --show-error --retry 10 --retry-all-errors --retry-delay 2 \
  --retry-max-time 60 --connect-timeout 5 --max-time 10 --cacert "$tls_dir/ca.crt" \
  "https://localhost:${keycloak_port}/realms/enterpriseglue-local/.well-known/openid-configuration" >/dev/null

# Materialise the public IdP signing certificate only after Keycloak is ready,
# then prove that the backend sees the same disposable bind mount before the
# SAML browser test configures a provider that references it.
LOCAL_SAML_ISSUER_URL="https://localhost:${keycloak_port}/realms/enterpriseglue-local" \
LOCAL_SAML_CA_FILE="$tls_dir/ca.crt" \
LOCAL_SAML_SIGNING_CERT_FILE="$identity_secret_dir/keycloak-saml-signing.crt" \
  "$root_dir/scripts/prepare-local-keycloak-saml-certificate.sh"
chmod 644 "$identity_secret_dir/keycloak-saml-signing.crt"
# The runtime container is non-root. Let it traverse only this disposable
# directory (without listing it) so it can read the explicitly mounted public
# signing certificate; the enclosing temporary directory remains private.
chmod 711 "$identity_secret_dir"
run_compose exec -T backend node -e "require('node:fs').accessSync('/etc/enterpriseglue/local-identity-secrets/keycloak-saml-signing.crt')"

# The proxy shares the disposable backend/IdP network namespace. Its port is
# private to the isolated Compose network and CONNECT is restricted to this IdP.
run_compose cp "$root_dir/test/fixtures/identity/sso-connect-proxy.mjs" backend:/tmp/eg-sso-connect-proxy.mjs
run_compose exec -T -d -e EG_SSO_REHEARSAL_IDP_PORT="$keycloak_port" backend node /tmp/eg-sso-connect-proxy.mjs
run_compose exec -T backend node --input-type=module -e 'for(let i=0;;i++){try{const r=await fetch("http://127.0.0.1:28090/stats");if(r.ok)break;}catch{}if(i>=50)throw new Error("SSO proxy fixture did not start");await new Promise(r=>setTimeout(r,100));}'

common_env=(
  LOCAL_OIDC_SSO_PROXY_HOST=backend
  LOCAL_OIDC_SCREENSHOT_DIR="$artifact_dir/ui"
  IDENTITY_PROTOCOL_REHEARSAL_DATABASE="$database_profile"
  LOCAL_OIDC_ADMIN_ENV_FILE="$env_file"
  LOCAL_SAML_ADMIN_ENV_FILE="$env_file"
  LOCAL_LDAP_ADMIN_ENV_FILE="$env_file"
  PLAYWRIGHT_WORKERS=1
  PLAYWRIGHT_OUTPUT_DIR="$playwright_output_dir"
  LOCAL_SAML_SIGNING_CERT_FILE="$identity_secret_dir/keycloak-saml-signing.crt"
  LOCAL_SAML_SKIP_SIGNING_CERTIFICATE_FETCH=true
  LOCAL_LDAP_SECRET_DIR="$identity_secret_dir"
  LOCAL_LDAP_SECRET_DIRECTORY_MODE=755
  LOCAL_LDAP_SECRET_FILE_MODE=644
  # The LDAP fixture stays on the isolated Docker network. This avoids
  # depending on host-gateway access to a loopback-only random fixture port on
  # Linux CI runners while preserving localhost-only developer defaults.
  EG_LDAP_TEST_DOCKER_NETWORK="${project_name}_enterpriseglue-network"
  LOCAL_LDAP_DIRECTORY_HOST=openldap
  LOCAL_LDAP_DIRECTORY_PORT=636
)

if [[ "$database_profile" == oracle-nne ]]; then
  node "$root_dir/scripts/verify-oracle-session-encryption.mjs" "${project_name}-db-1" > "$artifact_dir/oracle-encryption-before.json"
fi

# Onboard both users before enabling SSO, while password invitations are
# available. Each provider configuration must reuse the original account ID.
fixture_ids="$(NODE_EXTRA_CA_CERTS="$tls_dir/ca.crt" node test/fixtures/identity/prepare-password-user.mjs "$env_file")"
read -r oidc_user_id entra_user_id manual_engine_id manual_assignment_id <<< "$fixture_ids"
: "${oidc_user_id:?}" "${entra_user_id:?}" "${manual_engine_id:?}" "${manual_assignment_id:?}"
echo '[identity-protocol-rehearsal] Verified local password login and manual engine access before enabling SSO.'

echo '[identity-protocol-rehearsal] Running OIDC provider, configuration, mapping, and browser authorization rehearsal.'
env "${common_env[@]}" LOCAL_OIDC_PASSWORD_USER_ID="$oidc_user_id" pnpm run test:oidc:local-rehearsal 2>&1 | tee "$artifact_dir/oidc-rehearsal.log"

echo '[identity-protocol-rehearsal] Running Entra-compatible OIDC provider/mapping/browser authorization rehearsal.'
env "${common_env[@]}" LOCAL_OIDC_PASSWORD_USER_ID="$entra_user_id" \
  LOCAL_OIDC_MANUAL_ENGINE_ID="$manual_engine_id" LOCAL_OIDC_MANUAL_ASSIGNMENT_ID="$manual_assignment_id" \
  pnpm run test:entra:local-rehearsal 2>&1 | tee "$artifact_dir/entra-oidc-rehearsal.log"

run_compose exec -T backend node --input-type=module -e 'const r=await fetch("http://127.0.0.1:28090/stats");const s=await r.json();if(s.connects<6)throw new Error("OIDC browser journeys did not use CONNECT");console.log("Verified OIDC browser traffic through CONNECT:",s.connects);'

echo '[identity-protocol-rehearsal] Running signed SAML browser callback rehearsal.'
env "${common_env[@]}" pnpm run test:saml:local-rehearsal 2>&1 | tee "$artifact_dir/saml-rehearsal.log"

echo '[identity-protocol-rehearsal] Running assertion-only SAML browser callback rehearsal.'
env "${common_env[@]}" LOCAL_SAML_ENTITY_ID=enterpriseglue-local-saml-assertion LOCAL_SAML_ASSERTION_ONLY=true \
  pnpm run test:saml:local-rehearsal 2>&1 | tee "$artifact_dir/saml-assertion-only-rehearsal.log"

echo '[identity-protocol-rehearsal] Running direct LDAP TLS/browser sign-in rehearsal.'
env "${common_env[@]}" pnpm run test:ldap:local-rehearsal 2>&1 | tee "$artifact_dir/ldap-rehearsal.log"

if [[ "$database_profile" == oracle-nne ]]; then
  node "$root_dir/scripts/verify-oracle-session-encryption.mjs" "${project_name}-db-1" > "$artifact_dir/oracle-encryption-after.json"
fi

image_id="$(run_compose images -q backend)"
docker image inspect "$image_id" --format '{{json .}}' > "$artifact_dir/qualified-image.json"
if [[ "${IDENTITY_PROTOCOL_REHEARSAL_SAVE_BACKEND_IMAGE:-false}" == true ]]; then
  docker image save "$image_id" | gzip > "$artifact_dir/qualified-backend-image.tar.gz"
fi

node - "$artifact_dir/summary.txt" <<'NODE'
const { writeFileSync } = require('node:fs');
writeFileSync(process.argv[2], [
  'status=passed',
  `database=${process.env.IDENTITY_PROTOCOL_REHEARSAL_DATABASE}`,
  'protocols=scim-http-relational,oidc-config,oidc,entra-compatible-oidc,saml,ldap',
  'scope=scim-http-relational-harness,disposable-localhost-docker-stack',
  'oidcTransport=tenant-scoped-http-connect-with-ui-activation',
  'artifacts=compose-status,service-logs,playwright-output,protocol-run-logs',
  'credentials=ephemeral-and-not-retained',
  '',
].join('\n'));
NODE

echo '[identity-protocol-rehearsal] Passed; diagnostics are retained and the disposable stack will now be removed.'
