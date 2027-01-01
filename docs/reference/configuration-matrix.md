# Configuration Matrix

Summary: Required and optional environment variables for the platform.

Audience: Developers and architects.

This matrix lists current executable settings; see [Deploy Authorization Configuration](../how-to/deploy-authorization-config.md) for the configuration-bundle operating procedure.

Engine topology is not an environment-variable switch. Declare
dedicated/shared topology in the UI/API or `engines.json`, and shared mappings
in `engine-tenant-mappings.json`. See
[Configure Dedicated and Shared Engine Tenancy](../how-to/configure-engine-tenancy.md).

## Backend (Common Required)
| Variable | Required | Default (Docker) | Notes |
| --- | --- | --- | --- |
| API_PORT | Yes | 8787 | Backend port |
| BACKEND_HOST_PORT | No | 8787 | Backend host port (Docker dev) |
| EXPOSE_BACKEND | No | true | Publish backend on host in Docker dev (`true`/`false`) |
| FRONTEND_HOST_PORT | No | 5173 (dev), 8080 (prod) | Frontend host port |
| DATABASE_TYPE | Yes | postgres | Database engine type |
| EG_DATABASE_STARTUP_MODE | No | apply | `apply` retains automatic schema migration/bootstrap. `verify` performs fail-closed readiness and integrity checks without DDL for split Kubernetes API/worker identities. |
| EG_RUNTIME_ROLE | No | all | `all` preserves the combined server/worker process; `api` serves HTTP without background pollers; `worker` runs pollers without a public listener. |
| JWT_SECRET | Yes | dev value | Must be strong in production |
| ADMIN_EMAIL | Yes | admin@enterpriseglue.ai | Bootstrap admin user |
| ADMIN_PASSWORD | Yes | dev value | Change in production |
| FRONTEND_URL | Yes | http://localhost:5173 (dev), http://localhost:8080 (prod) | Frontend origin used by backend auth links, browser redirects and credentialed CORS |
| EG_PUBLIC_API_ORIGIN | No | unset | Backend-only additional exact origin for OIDC and SAML sign-in callbacks. An HTTP(S) origin with no credentials, non-root path, query or fragment. Requires HTTPS on both origins in production. |
| ENCRYPTION_KEY | Yes | dev value | 64-char hex key |
| ENTERPRISE_SCHEMA | No | enterprise | Must be non-public and distinct from active main schema |

## Backend (Runtime Logging)

| Variable | Required | Default | Purpose |
|----------|----------|---------|---------|
| EG_LOG_LEVEL | No | debug | Global minimum severity. Accepts `error`, `warn`, `info`, `debug`, or `trace`. |
| EG_LOG_FORMAT | No | pretty | `pretty` uses timestamped text. `json` writes one structured record per line. The production Compose example sets `json`. |
| EG_LOGGER_LEVELS | No | unset | Comma-separated category overrides such as `db:error,config-bundle:info,http:warn`. |
| EG_DB_LOGGING | No | error | TypeORM query policy. Accepts `off`, `error`, `slow`, or `all`, independent of `NODE_ENV`. |
| EG_DB_SLOW_QUERY_MS | No | 1000 | Positive integer in milliseconds. Used with `EG_DB_LOGGING=slow`. |

See [Observability and Logs](observability-logs.md#runtime-logging) for record fields and policy precedence.

## Backend (Native Tenancy)

| Variable | Required | Default | Notes |
| --- | --- | --- | --- |
| EG_TENANCY_MODE | No | single | `single` permits only the canonical default tenant; `pooled` enables the pre-production multi-tenant foundation and requires PostgreSQL RLS plus the complete deployment qualification gates. |
| EG_TENANT_BASE_DOMAIN | No | unset | Managed tenant hostname suffix; `<tenant-slug>.<base-domain>` resolves the canonical tenant. |
| EG_TENANT_PLACEMENT_KEY | Required for production pooled mode when v2 is unset | unset | Secret of at least 32 characters used to verify legacy placement v1 assertions during the compatibility window. |
| EG_TENANT_PLACEMENT_MAX_AGE_SECONDS | No | 120 | Maximum assertion lifetime in seconds; maximum 3600. |
| EG_TENANT_PLACEMENT_V2_JWKS_JSON | Required for cloud-required pooled mode | unset | Public ES256 JWKS. Each accepted key has a unique `kid`; overlapping keys permit rotation. |
| EG_TENANT_PLACEMENT_V2_ISSUER | Required for cloud-required pooled mode | unset | Exact trusted placement assertion issuer. |
| EG_TENANT_PLACEMENT_V2_AUDIENCE | Required for cloud-required pooled mode | unset | Exact shard assertion audience and workload receipt audience. |
| EG_TENANT_PLACEMENT_V2_SHARD_ID | Required for cloud-required pooled mode | unset | Canonical shard identity; must match the durable tenant placement key. |
| EG_TENANT_PLACEMENT_RELEASE_ID | Required for managed mixed-release shards | unset | Exact immutable SaaS release identity accepted by placement v3. Omit it for ordinary self-hosted single or pooled deployments. |
| EG_TENANT_RELEASE_EFFECT_COHORT_EPOCH | Managed-release settlement foundation | unset | Positive durable effect-admission epoch for the exact host release. Required when managed pooled Cloud configures a release identity; ordinary self-host installations may omit both. Incomplete source coverage keeps shutdown verification ineligible. |
| EG_TENANT_PLACEMENT_V2_CLOCK_SKEW_SECONDS | No | 5 | Clock tolerance for `iat`, `nbf`, and `exp`; maximum 60. |
| EG_TENANCY_CLOUD_REQUIRED | No | false | Requires placement v2, signed workload receipts, forced RLS, the tenant secret broker, and signed tenant application eligibility without changing the self-hosted default. |
| EG_TENANT_CLOUD_IDENTITY_AUDIENCE | Required with a managed release ID | unset | Exact Cloud control-plane audience for the host-issued, short-lived tenant administrator identity assertion. |
| EG_PLATFORM_CLOUD_IDENTITY_AUDIENCE | Required to use the platform Cloud identity exchange | unset | Exact Cloud control-plane audience for short-lived platform tenant-list and tenant-lifecycle identity assertions. Keep it distinct from the workload receipt issuer and tenant identity audience. The host still starts and the exchange returns 503 while it is unset. |
| EG_CLOUD_ACCOUNT_IDENTITY_ENABLED | No | false | Enables platform-level OIDC/SAML account entry for managed pooled Cloud signup. Requires `EG_TENANCY_MODE=pooled` and `EG_TENANCY_CLOUD_REQUIRED=true`; it does not enable self-hosted account registration. |
| EG_TENANT_RELEASE_CONTROLLER_TOKEN | Required with a managed release ID | unset | Dedicated workload bearer used only by the private release controller to hand tenant jobs, events, and schedules to the assigned release. Store and rotate it as a secret. |
| EG_TENANT_APP_ELIGIBILITY_REQUIRED | No | false | Set true for SaaS shards. Requires the complete tenant application eligibility issuer, audience, and JWKS configuration. |
| EG_TENANT_APP_ELIGIBILITY_JWKS_JSON | Required when eligibility is required | unset | Public P-256 ES256 JWKS with unique `kid` values; overlapping keys support rotation. |
| EG_TENANT_APP_ELIGIBILITY_ISSUER | Required when eligibility is required | unset | Exact trusted issuer for signed tenant/plugin eligibility projections. |
| EG_TENANT_APP_ELIGIBILITY_AUDIENCE | Required when eligibility is required | unset | Exact shard audience for signed tenant/plugin eligibility projections. |
| EG_TENANT_APP_ELIGIBILITY_CLOCK_SKEW_SECONDS | No | 60 | Projection clock tolerance from 0 to 300 seconds. |
| EG_TENANT_APP_ELIGIBILITY_MAX_LIFETIME_SECONDS | No | 604800 | Maximum projection lifetime from 60 to 2592000 seconds. |
| EG_TENANT_WORKLOAD_RECEIPT_PRIVATE_KEY | Required for cloud-required pooled mode | unset | PEM-encoded P-256 private key; may use escaped newlines. Never expose it through APIs or logs. |
| EG_TENANT_WORKLOAD_RECEIPT_KEY_ID | Required for cloud-required pooled mode | unset | Public identifier for the workload receipt signing key. |
| EG_TENANT_WORKLOAD_RECEIPT_ISSUER | Required for cloud-required pooled mode | unset | Stable shard receipt issuer verified by the control plane. |
| EG_TENANT_RLS_ENFORCED | Required for pooled mode | false | Must be `true`; startup verifies forced PostgreSQL row-level security and rejects superuser or `BYPASSRLS` application roles before serving pooled traffic. |
| EG_TENANT_SECRET_BROKER_URL | Required for cloud-required mode | unset | Private HTTPS broker base URL; loopback HTTP is development-only. |
| EG_TENANT_SECRET_BROKER_TOKEN_REF | Required for cloud-required mode | unset | Broker bearer-token reference resolved by the existing environment, file, or Docker provider; tenant-secret references are forbidden. |
| EG_TENANT_SECRET_BROKER_TIMEOUT_MS | No | 5000 | Private broker request timeout in milliseconds; range 100-30000. |
| EG_TENANT_SECRET_BROKER_CACHE_TTL_MS | No | 15000 | Bounded in-memory resolved-value TTL in milliseconds; 0 disables caching, maximum 60000. |
| EG_TENANT_SECRET_BROKER_CACHE_MAX_ENTRIES | No | 256 | Maximum resolved tenant-secret values cached per backend process; maximum 1024. |
| EG_TENANT_SECRET_BROKER_REQUIRED | Required for cloud-required mode | false | Fails startup unless URL and token reference are present. |
| EG_TENANT_SECRET_BREAK_GLASS_ENABLED | No | false | Enables the `tenant:lifecycle` service-account recovery route for already-available local references; never accepts secret values. |
| ENTERPRISEGLUE_TENANT_APP_ACTIVATION_POLICY | No | direct | `direct` lets tenant administrators activate applications; `approval_required` requires a member request and tenant-admin decision. Invalid values fail startup. |

## Backend (Required by DATABASE_TYPE)

### Postgres
| Variable | Required | Default (Docker) | Notes |
| --- | --- | --- | --- |
| POSTGRES_URL | No (alt. to individual vars) | — | Connection string: `postgresql://USER:PASS@HOST:PORT/DB?schema=SCHEMA`. When set, HOST/PORT/USER/PASSWORD/DATABASE are not required. |
| POSTGRES_HOST | Yes (unless POSTGRES_URL set) | db | Docker service name |
| POSTGRES_PORT | No | 5432 | Postgres port |
| POSTGRES_USER | Yes (unless POSTGRES_URL set) | enterpriseglue | Postgres user |
| POSTGRES_PASSWORD | Yes (unless POSTGRES_URL set) | enterpriseglue | Postgres password |
| POSTGRES_DATABASE | Yes (unless POSTGRES_URL set) | enterpriseglue | Database name |
| POSTGRES_SCHEMA | Yes | main | Must be non-public |
| POSTGRES_SSL | No | false | Enable TLS for Postgres |
| POSTGRES_SSL_REJECT_UNAUTHORIZED | No | false | Verify server TLS certificate |

### Oracle
| Variable | Required | Notes |
| --- | --- | --- |
| ORACLE_CONNECTION_STRING | No (alt. to individual vars) | Easy Connect Plus or TNS descriptor. Required for multi-host HA/failover. When set, HOST/PORT/SERVICE_NAME/SID are not required. Example: `host1:1521,host2:1521/MYSERVICE` |
| ORACLE_HOST | Yes (unless ORACLE_CONNECTION_STRING set) | Oracle host |
| ORACLE_PORT | No | Defaults to 1521 |
| ORACLE_USER | Yes | Oracle username |
| ORACLE_PASSWORD | Yes | Oracle password |
| ORACLE_SERVICE_NAME or ORACLE_SID | Yes (unless ORACLE_CONNECTION_STRING set) | At least one is required |
| ORACLE_SCHEMA | No | Defaults to `MAIN` |
| ORACLE_NETWORK_ENCRYPTION | No | `default` preserves existing connection behavior; `native-aes256-required` requires AES256 NNE through Thick mode. |
| ORACLE_NET_CONFIG_DIR | Only for native profile | Absolute directory containing the validated client `sqlnet.ora` and any required TNS aliases. |

`ENCRYPTION_KEY` does not configure database transport encryption. See
[Oracle application database network encryption](oracle-network-security.md)
for the Oracle image, deployment mounts, upgrade, and encryption evidence.

### SQL Server
| Variable | Required | Notes |
| --- | --- | --- |
| MSSQL_HOST | Yes | SQL Server host |
| MSSQL_PORT | No | Defaults to 1433 |
| MSSQL_USER | Yes | SQL Server username |
| MSSQL_PASSWORD | Yes | SQL Server password |
| MSSQL_DATABASE | Yes | Database name |
| MSSQL_SCHEMA | No | Defaults to `dbo` |

### MySQL
| Variable | Required | Notes |
| --- | --- | --- |
| MYSQL_HOST | Yes | MySQL host |
| MYSQL_PORT | No | Defaults to 3306 |
| MYSQL_USER | Yes | MySQL username |
| MYSQL_PASSWORD | Yes | MySQL password |
| MYSQL_DATABASE | Yes | Database name |

### Spanner
| Variable | Required | Notes |
| --- | --- | --- |
| SPANNER_PROJECT_ID | Yes | GCP project |
| SPANNER_INSTANCE_ID | Yes | Spanner instance |
| SPANNER_DATABASE_ID | Yes | Spanner database |

## Backend (Optional Integrations)
| Variable | Required | Notes |
| --- | --- | --- |
| EMAIL_CONFIG_NAME | No | Display name for the seeded default email config |
| EMAIL_PROVIDER | No | Email provider to seed on first deploy (`resend`, `sendgrid`, `mailgun`, `mailjet`, `smtp`) |
| EMAIL_API_KEY | No | Provider API key or SMTP password used when seeding the default email config |
| EMAIL_FROM_NAME | No | Sender name for the seeded default email config |
| EMAIL_FROM_EMAIL | No | Sender email for the seeded default email config |
| EMAIL_REPLY_TO | No | Optional reply-to address for the seeded default email config |
| EMAIL_SMTP_HOST | No | SMTP host when `EMAIL_PROVIDER=smtp` |
| EMAIL_SMTP_PORT | No | SMTP port when `EMAIL_PROVIDER=smtp` |
| EMAIL_SMTP_SECURE | No | SMTP TLS flag when `EMAIL_PROVIDER=smtp` |
| EMAIL_SMTP_USER | No | SMTP username when `EMAIL_PROVIDER=smtp` |
| CAMUNDA_BASE_URL | No | External Camunda engine |
| EG_ENGINE_ALLOWED_HOSTS | Required for production engine traffic | unset | Comma-separated exact host names or narrow organizational patterns such as `*.engines.example.com` for direct engines, sidecars, and OAuth token endpoints; public/effective-suffix patterns are rejected and private hosts require an exact entry |
| EG_MC_RUNTIME_QUERY_METHOD | No | AUTO | [Mission Control runtime instance queries](#mission-control-runtime-get-queries) prefer POST. Set `GET` or `POST` to require one method for all engines. |
| EG_ENFORCE_ENGINE_ENDPOINT_POLICY | No | true in production | Enforce HTTPS and `EG_ENGINE_ALLOWED_HOSTS`; production cannot disable the policy, while `true` exercises it outside production |
| EG_ENGINE_ALLOW_PRIVATE_HOSTS | No | false | Additional explicit opt-in for a reviewed private/address-literal/single-label/loopback/Docker-local engine or sidecar; also requires an exact allowlist entry |
| EG_ALLOW_INSECURE_ENGINE_HTTP | No | false | Separate temporary migration override for an allowlisted private HTTP endpoint; it does not bypass the private-host opt-in |
| EG_MANAGED_ENGINE_INTERNAL_DNS_SUFFIX | Required for workload-managed internal engines | unset | Exact Kubernetes service suffix for host-owned managed Operaton engines, for example `managed.svc.cluster.local`. Only `http://egme-<40 lowercase hex>.<suffix>:8081/engine-rest` is accepted; the ordinary private-host and insecure-HTTP opt-ins and a matching engine allowlist are still required. |
| EG_ADMIN_INTEGRATION_ALLOWED_HOSTS | Required for custom production Git/PII endpoints | built-in public Git hosts only | Exact hosts or narrow organizational suffixes for Git OAuth/API and external PII calls; broad wildcards are rejected and private hosts require an exact entry |
| EG_ENFORCE_ADMIN_INTEGRATION_ENDPOINT_POLICY | No | true in production | Enforce HTTPS, DNS/private-address validation and pinning, redirect rejection, timeouts, and bounded bodies; production cannot disable it |
| EG_ADMIN_INTEGRATION_ALLOW_PRIVATE_HOSTS | No | false | Explicit opt-in for a reviewed private/single-label/address-literal Git or PII endpoint; also requires an exact allowlist entry |
| EG_IDENTITY_PROVIDER_ALLOWED_HOSTS | Required for production direct SSO | unset | Comma-separated exact OIDC/SAML/LDAP hosts or narrow organizational patterns such as `*.login.example.com`; broad public/effective-suffix patterns are rejected and private hosts require an exact entry |
| EG_ENFORCE_IDENTITY_PROVIDER_ENDPOINT_POLICY | No | true in production | Enforce HTTPS/LDAPS, host allowlisting, redirect rejection, and bounded responses; production cannot disable it |
| EG_IDENTITY_PROVIDER_ALLOW_PRIVATE_HOSTS | No | false | Additional explicit opt-in for a private/single-label/loopback identity endpoint; also requires an exact allowlist entry |
| EG_IDENTITY_FLOW_RATE_LIMIT_MAX | No | 300 in production | Successful and failed unauthenticated provider start/callback requests allowed per IP per 15 minutes |
| SSO_DIAGNOSTICS_INTERVAL_MS | No | 60000 in production; disabled outside production | Scheduler cadence for authoritative LDAP reconciliation. Production treats omitted, zero, or malformed values as 60000 so scheduled revocation cannot silently stop |
| EG_LDAP_RECONCILIATION_IDENTITY_LIMIT | No | 10000 | Hard identity budget for one authoritative LDAP reconciliation; maximum 50000 |
| EG_LDAP_RECONCILIATION_CONCURRENCY | No | 4 | Bounded worker count for group resolution during directory reconciliation; maximum 16 |
| EG_LDAP_RECONCILIATION_GROUP_QUERY_LIMIT | No | 10000 | Aggregate reverse-group query budget for one complete reconciliation; maximum 100000 |
| EG_LDAP_RECONCILIATION_GROUP_RESULT_LIMIT | No | 100000 | Aggregate returned group-entry budget for one complete reconciliation; maximum 500000 |
| EG_LDAP_GROUP_SEARCH_QUERY_LIMIT | No | 100 | Hard reverse-group query budget per identity; maximum 1000 |
| EG_LDAP_GROUP_SEARCH_RESULT_LIMIT | No | 5000 | Hard returned/unique-group budget per identity; maximum 10000 |
| CAMUNDA_USERNAME | No | Camunda auth |
| CAMUNDA_PASSWORD | No | Camunda auth |
| Identity provider and provisioning credentials | Platform settings | Configure OIDC, SAML, or LDAP providers as `IdentityProvider` records with secret references; configure independent SCIM 2.0 directories as `IdentityProvisioningDirectory` records with a reveal-once credential or a configuration-bundle secret reference; set the production endpoint allowlist separately. Legacy `MICROSOFT_*` and `GOOGLE_*` environment variables are unsupported. Background OIDC/SAML lifecycle is provider-push through SCIM rather than a vendor-specific Microsoft Graph polling job. |
| RUNTIME_INVENTORY_RECONCILIATION_INTERVAL_MS | No | disabled | Positive milliseconds for scheduled runtime inventory refresh of active resource-aware engines |
| RUNTIME_INVENTORY_RECONCILIATION_TENANT_IDS | No | global | Comma-separated tenant ids; use `global`/`null` for the OSS/default tenant |
| RUNTIME_INVENTORY_RECONCILIATION_RUN_ON_START | No | false | Run a reconciliation pass after backend startup |
| EG_CONFIG_BUNDLE_PATH | No | unset | Absolute path to a mounted JSON envelope, folder-style ZIP archive, or directory of JSON envelopes |
| EG_CONFIG_BOOTSTRAP_MODE | No | disabled | `disabled`, `validate`, or `apply`; no bundle is read when disabled |
| EG_CONFIG_EXPECTED_SHA256 | No | unset | Optional SHA-256 of the mounted file or ordered directory digest |
| EG_CONFIG_EXPECTED_TENANT_SCOPE | No | unset | Expected `platform` scope; required for OSS bootstrap apply and used as a fail-closed assertion, not as a native pooled-tenant selector |
| EG_CONFIG_FAIL_CLOSED | No | true in production | Stop startup after a configured bootstrap failure |
| EG_CONFIG_REQUIRE_SECRET_PREFLIGHT | No | false | Require referenced `env://`, `file://`, or `docker://` secrets to be available before configured bootstrap validation or apply |
| EG_CONFIG_MAX_BYTES | No | 1048576 | Maximum size in bytes per mounted bundle |
| EG_CONFIG_SECRET_PROVIDER | No | env | `env`, `file`, or `docker` secret-reference provider |
| EG_CONFIG_SECRET_FILE_ROOT | No | unset | Required allowed root for `file://`; optional Docker secret mount root (defaults to `/run/secrets`) |

SAML 2.0 (including Microsoft Entra as IdP) is configured via **Platform Settings → Identity Providers**
using provider fields (`entityId`, `idpEntityId`, `ssoUrl`, `signingCertificateRef`, `signatureAlgorithm`), not
via dedicated backend environment variables.

Provider-neutral SSO callbacks are global:

- OIDC (including Microsoft Entra ID): `/api/auth/identity/callback`
- OIDC back-channel logout: `/api/auth/providers/{providerId}/oidc/backchannel-logout`
- SAML ACS / Reply URL: `/api/auth/providers/saml/callback`
- SAML single logout: `/api/auth/identity/{providerKey}/saml/logout`

Tenant-scoped login pages pass tenant context through OAuth `state` or SAML
`RelayState`; do not register `/api/t/:tenantSlug/...` callback URLs with Entra.

### Mission Control runtime GET queries

Leave the setting unset for automatic selection. New engines need no
configuration. Mission Control tries POST first. If the engine or gateway
returns 405 or 501, it tries GET once within the same request deadline and
call limit. An `Allow` header must include the alternative method if present.
Each replica remembers a successful GET for five minutes per tenant, engine
and endpoint. If GET becomes unsupported during that time, the same rule
allows one retry with POST. Authentication or permission failures, 502s
and timeouts never trigger a method change.

If a gateway requires GET but responds with 403 to POST, first confirm GET
is authorized for every engine. Set `EG_MC_RUNTIME_QUERY_METHOD=GET` on all
backend replicas and restart them once. Use `POST` to prevent any switch to
GET. Either explicit method disables automatic switching. Invalid values
fail startup validation.

For AUTO or GET, forward all filters, disable response caching and redact
query strings in gateway and engine access logs. Query strings can contain
instance, definition and tenant IDs. The browser continues to POST to
`/mission-control-api/process-instances/query` and its `/count` subresource.

| From Mission Control to the engine REST base | AUTO (default) | GET | POST |
|---|---|---|---|
| `/process-instance` and `/process-instance/count` | POST first, GET if unsupported | GET | POST |
| `/history/process-instance` and `/history/process-instance/count` | POST | POST | POST |

This setting applies to the instance browser and its total. History paging
needs the second sort key to resume reliably at equal timestamps. An encoded runtime query over
6,144 bytes or an ambiguous list value such as a tenant ID containing a comma
cannot be sent safely. The affected page reports a filter error or the total
is unavailable. Narrow the filter or use POST if all engines support it.

In the backend logs, look for `event.action=process_instance_read` on engine
read failures. Check `engine.method`, `engine.endpoint`, `event.code` and
`engine.status` when available. With [JSON logging](observability-logs.md#json-records)
use `request.id` to match the browser-facing request to the engine call.

### Transactional message templates

The server uses the same rendering code for administrator previews and delivery.
Default templates live in `services/email/template-catalogue.ts` in the shared
package. Initialization inserts missing templates. It preserves saved edits
and resolves unchanged historical defaults at read time. Reset explicitly
replaces a saved template. Previews use sample addresses and credentials.

Keep a quoted anchor destination in HTML and include the same URL in plain
text. The fields `inviteLink`, `loginLink`, `resetLink` and `verifyLink` also
accept their historical URL names. Missing fields or unusable action links
select the complete built-in message. Never place a link or a credential in
a subject. Credential and browser verification messages use dedicated
renderers where required by the authentication flow.

Run `pnpm --dir backend exec vitest run test/qualification/transactional-email-browser.test.ts`
for local rendering checks. Use synthetic values for screenshots.

## Dev launcher behavior
- `pnpm run dev` defaults to Postgres and can auto-create `.local/docker/env/docker.env` from `infra/docker/env/examples/docker.postgres.env.example`.
- `pnpm run dev -- --db <db>` uses `.local/docker/env/docker.<db>.env` and auto-creates it from `infra/docker/env/examples/docker.<db>.env.example` if missing.
- `scripts/db-preflight.sh` validates required DB variables and installs missing DB driver packages into local `node_modules`.

## Frontend
| Variable | Required | Default | Notes |
| --- | --- | --- | --- |
| API_BASE_URL | No | empty in prod | Preferred compose-level env alias for API origin; consumed at frontend image build time |
| VITE_API_BASE_URL | No | mapped from `API_BASE_URL` | Frontend runtime variable exposed by Vite |
| API_UPSTREAM | No | `backend:${API_PORT}` | Frontend Nginx runtime upstream override |
| API_UPSTREAM_SCHEME | No | `http` | Frontend NGINX upstream transport. Set `https` for verified TLS to a deployment-owned endpoint. |
| API_UPSTREAM_TLS_CA_FILE | No | Image CA bundle | Optional mounted PEM CA bundle for the HTTPS upstream. |
| API_UPSTREAM_TLS_SERVER_NAME | No | Upstream hostname | Optional DNS name for upstream SNI and certificate verification. |
| API_UPSTREAM_TLS_CLIENT_CERT_FILE | For mTLS | — | Mounted PEM client certificate and any intermediates. |
| API_UPSTREAM_TLS_CLIENT_KEY_FILE | For mTLS | — | Mounted unencrypted PEM private key matching the client certificate. |
| EG_FRONTEND_RUNTIME_API_BASE_URL | No | empty | Container-start browser API origin override; absolute HTTP(S), no credentials/query/fragment; generated into the same-origin runtime configuration document |
| EG_FRONTEND_RUNTIME_CONFIG_REQUIRED | No | `false` | Fail frontend startup when the generated runtime document does not provide a usable API base URL |
| EG_XSRF_COOKIE_DOMAIN | No | host-only | Backend-only explicit shared parent domain for the application XSRF-TOKEN cookie on split frontend/API subdomains; must contain the FRONTEND_URL and configured EG_PUBLIC_API_ORIGIN hosts. Names are fixed: XSRF-TOKEN and X-XSRF-TOKEN. |
| VITE_RUNTIME_CONFIG_URL | No | Docker default `/.well-known/enterpriseglue/runtime-config.json` | Build-time pointer for custom static deployments; the standard image uses the stable same-origin endpoint |
| VITE_RUNTIME_CONFIG_REQUIRED | No | `false` | Build-time fail-closed policy; runtime `required: true` can strengthen it but never weaken it |
| VITE_FEATURE_* | No | true | Feature flags per module |

## Git & Encryption
| Variable | Required | Default | Notes |
| --- | --- | --- | --- |
| GIT_DEFAULT_BRANCH | Yes | main | Default git branch |
| ENCRYPTION_KEY | Yes | dev value | 64-char hex key |

Git repository metadata and version history are database-backed; remote
synchronization does not require a local repository directory.

| Documentation gateway variable | Required | Default | Contract |
|---|---|---|---|
| EG_DOCUMENTATION_ORIGIN | Only for documentation | Unset | Canonical HTTPS origin; managed pooled account identity is required. |
| EG_DOCUMENTATION_GATEWAY_SECRET | Only for documentation | Unset | Dedicated API-only shared gateway credential, 32–512 characters; never a frontend setting. |
