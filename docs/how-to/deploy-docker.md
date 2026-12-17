# Docker Compose Deployment

Summary: Deploy EnterpriseGlue using the Docker Compose stack defined in the repo.

Audience: Developers and architects.

All Compose deployment paths can optionally mount an authorization configuration bundle. Bootstrap remains disabled unless a bundle host path and `EG_CONFIG_BOOTSTRAP_MODE=validate` or `apply` are configured. The complete validation, readiness, secret, and rollback contract is documented in [Deploy Authorization Configuration](./deploy-authorization-config.md).

## Standalone package with customer Operaton

The `enterpriseglue-operaton-vX.Y.Z.zip` release asset combines the standalone
published-image stack with a customer-supplied Operaton service. It uses one
single-tenant EnterpriseGlue instance and one registered Operaton engine. From
the extracted package, prepare `.env`, the bundle, and its secrets, then start
the stack:

```bash
docker compose up -d --wait
```

The archive includes `compose.yaml`, the matching host and Operaton Compose
files, `compose.customer.yaml` for distribution-specific settings, and
`.env.example` with the application image tag set to the release. Use a Compose
version that supports `include`, `!reset`, and `!override` (2.24.4 or later).
For immutable deployments, supply `EG_BACKEND_IMAGE_REF` and
`EG_FRONTEND_IMAGE_REF` for that same release. To build the archive locally
from the corresponding source, run:

```bash
python3 scripts/build-selfhost-operaton-kit.py vX.Y.Z enterpriseglue-operaton-vX.Y.Z.zip
```

| Package input | Contract |
| --- | --- |
| `.env` | Set the customer image in `OPERATON_IMAGE`, the initial admin email and password, JWT and encryption keys, PostgreSQL password, and exact engine and IdP hosts. Keep `FRONTEND_URL` aligned with the browser-facing origin. |
| `compose.customer.yaml` | Add the customer's engine database, volumes, runtime arguments, or sidecar-specific wiring. EnterpriseGlue's PostgreSQL volume stores EnterpriseGlue data. |
| `operaton.env` and `sidecar.env` | Optional environment files for the customer containers. Set `COMPOSE_PROFILES=sidecar` and `OPERATON_SIDECAR_IMAGE` to run a sidecar in the project. |
| `enterpriseglue-config.json` | Copy and customize `direct.json`, `sidecar.json`, or `sidecar-oidc.json` from `examples/`. Use one dedicated `operaton` engine with a stable key and external ID. The setup job uses the ID to locate the registered engine. `EG_OPERATON_BUNDLE` can select another reviewed file. |
| `secrets/` | Mount EnterpriseGlue credential files read-only. Names match the bundle's `docker://` references. Use the exact credential bytes and grant read access to the backend container user (UID 65532 in the published image). Keep downstream Operaton credentials in the customer's sidecar configuration. |

The frontend publishes on `127.0.0.1`. Backend, database, and engine services
use the private Compose network. For SSO, provide a browser-trusted HTTPS
reverse proxy for the frontend, set `FRONTEND_URL` to its origin, and register
the matching callback at the IdP. The OIDC example maps exact provider roles
to groups and assigns platform administration and engine operation separately.
See [Auth and SSO Setup](auth-sso.md) and the
[sidecar readiness runbook](customer-sidecar-readiness-runbook.md) for the
provider and transport contracts.

For a sidecar authenticated by a peer channel such as mTLS, select
`EG_OPERATON_POLICY_BUNDLE=./examples/peer-auth-policy.json` and configure
`auth.type` as `none` on a `customer_sidecar` engine. The customer-provided
transport must enforce peer authentication. The setup service applies the
explicit deployment policy before validating the engine bundle. On an
existing installation, review the policy bundle's default deployment roles
against the stored settings before applying it. The policy and engine apply
commit separately, so the policy can remain active after a later setup failure.

Before sign-in, setup validates the default tenant's additive bundle against
the backend schemas. Only the imported engine, group, assignment, identity
provider and identity mapping files shown in the examples are accepted.
The optional policy mount accepts only the platform settings file.

The backend seeds the local recovery account and becomes ready. The setup
service then uses the recovery session to resolve that account's ID and apply
an engine-scoped operator assignment alongside the configured roles. It checks
secret availability, compares the configuration against persisted state, applies
the reviewed bundle, and reads process definitions through EnterpriseGlue. The
frontend waits for the setup service to exit successfully on first startup.
The setup step reports sanitized failures and can be retried after correcting
the input. Use `docker compose logs setup` to identify the failed stage and
check backend logs for policy and connection diagnostics.

Reruns reuse the configured engine and assignment. Preserve bundle and engine
keys, the external ID, and the database volume. Use the current recovery
credential in `.env` after a password rotation. The installer does not apply
conflicts, removals, or changes that require acknowledgement. Use the
[configuration preview and apply workflow](deploy-authorization-config.md)
for those changes. An apply and the subsequent connection check are separate
steps, so a failed connection can leave a valid registration in the database.
Correct the endpoint or credential and rerun Compose. For rollback, preview
and restore the previous reviewed bundle and matching archive while retaining
the volume.

## Services (Dev)
The default compose file `infra/docker/compose/docker-compose.yml` defines:
- **db**: PostgreSQL 18 container
- **backend**: API service (TypeScript, runs migrations on startup)
- **frontend**: Nginx serving the built SPA and reverse-proxying API routes to backend

Canonical Dockerfiles used by compose/workflows:
- `backend/Dockerfile` (dev)
- `backend/Dockerfile.prod` (production image)
- `frontend/Dockerfile.prod` (dev/prod/image frontend build)

For non-Postgres Docker dev, `dev.sh` can add a DB-specific overlay file:
- `infra/docker/compose/docker-compose.mysql.yml`
- `infra/docker/compose/docker-compose.mssql.yml`
- `infra/docker/compose/docker-compose.oracle.yml`
- `infra/docker/compose/docker-compose.spanner.yml`

## Services (Production)
`infra/docker/compose/docker-compose.prod.yml` defines:
- **db**: PostgreSQL 18 container
- **backend**: API service (production build, runs migrations on startup, internal-only)
- **frontend**: Nginx serving the built SPA and reverse-proxying API routes to backend

## Configuration (Dev)
1. Use one of these startup options:
   - Postgres default: `pnpm run dev`
   - Explicit DB: `pnpm run dev -- --db <postgres|mysql|mssql|oracle|spanner>`
2. Env file behavior:
   - If `.local/docker/env/docker.env` is missing, `dev.sh` creates it from `infra/docker/env/examples/docker.postgres.env.example`.
   - If using `--db mysql` (or others) and `.local/docker/env/docker.<db>.env` is missing, it is created from `infra/docker/env/examples/docker.<db>.env.example`.
3. `dev.sh` runs `scripts/db-preflight.sh` before compose startup to:
   - validate required DB env vars for the selected `DATABASE_TYPE`
   - install a missing DB driver into local `node_modules` when needed
   - fail fast with actionable errors (for example Oracle Instant Client guidance)
4. Configure ports in one place if needed:
   - `API_PORT` (backend container port)
   - `BACKEND_HOST_PORT` (backend host port)
   - `EXPOSE_BACKEND` (`true` to publish backend port on host, `false` for internal-only)
   - `FRONTEND_HOST_PORT` (frontend host port)
   - `POSTGRES_HOST_PORT` (PostgreSQL host port)
   - `dev.sh`/`down.sh` automatically include `infra/docker/compose/docker-compose.backend-expose.yml` when `EXPOSE_BACKEND=true`.
5. Set `API_BASE_URL` only if you need an explicit API origin. Leave empty to use relative `/api` calls through the Nginx proxy.
6. Optional: set `API_UPSTREAM` if the frontend Nginx proxy should point at a custom backend host (defaults to `backend:${API_PORT}`).
7. Optional: set `ADMIN_EMAIL_VERIFICATION_EXEMPT=true` to allow the seeded admin to bypass email verification.
8. `API_BASE_URL` is consumed at frontend image build time. In Docker dev, `pnpm run dev` rebuilds the frontend image, so changes take effect on restart.
9. Optional: set `EG_FRONTEND_RUNTIME_API_BASE_URL` to an absolute HTTP(S) API origin when the same built frontend image must be reused with a different browser-visible backend. Set `EG_FRONTEND_RUNTIME_CONFIG_REQUIRED=true` to fail frontend startup if that value is absent or invalid.

## Configuration (Production)
1. Prepare local env directory and copy production template:
   - `mkdir -p .local/docker/env`
   - `cp infra/docker/env/examples/production.env.example .local/docker/env/production.env`
2. Set production secrets (`JWT_SECRET`, `ADMIN_PASSWORD`, `ENCRYPTION_KEY`).
3. Set `FRONTEND_HOST_PORT` and keep `FRONTEND_URL` in sync with that public URL.
4. Keep `API_BASE_URL` empty for default same-origin behavior (Nginx proxy). Set it only if frontend must call a different API origin.
5. Optional: set `API_UPSTREAM` to point the frontend Nginx proxy at a different backend host.
6. `API_BASE_URL` is consumed at frontend image build time, so changing it requires rebuilding the frontend image with `pnpm run prod`.
7. For build-once promotion, leave `API_BASE_URL` unchanged and set `EG_FRONTEND_RUNTIME_API_BASE_URL` per deployed container. Unset preserves existing behavior. Prefer `API_UPSTREAM` when the browser can continue using same-origin API paths.

## Configuration (Production from published images)
1. Copy one image env template:
   - `mkdir -p .local/docker/env`
   - `cp infra/docker/env/examples/images.postgres.env.example .local/docker/env/images.postgres.env`
   - `cp infra/docker/env/examples/images.oracle.env.example .local/docker/env/images.oracle.env`
2. Set image refs:
   - `BACKEND_IMAGE`
   - `FRONTEND_IMAGE`
   - `IMAGE_TAG` (`sha-<commit>` or `vX.Y.Z`)
3. Keep `EG_BACKEND_ENV_FILE` aligned with the copied file path:
   - postgres: `EG_BACKEND_ENV_FILE=./.local/docker/env/images.postgres.env`
   - oracle: `EG_BACKEND_ENV_FILE=./.local/docker/env/images.oracle.env`
4. Keep `API_BASE_URL` empty for same-origin behavior.
5. Optional: set `API_UPSTREAM` to point the frontend Nginx proxy at a different backend host.
6. In published-image mode, `API_BASE_URL` is already baked into the image and is not re-read at container start. Use `API_UPSTREAM` for same-origin runtime proxy changes.
7. If the browser must use a separate origin, set `EG_FRONTEND_RUNTIME_API_BASE_URL` on the frontend container. The entrypoint generates the same-origin runtime document and CSP allow-list without modifying the image. Set `EG_FRONTEND_RUNTIME_CONFIG_REQUIRED=true` for fail-closed startup.
8. Cross-origin APIs must allow the frontend origin through CORS and support credentialed cookies; runtime URL validation rejects credentials, query strings, fragments, and non-HTTP(S) protocols.

The standalone self-host Compose file also accepts complete immutable references through
`EG_BACKEND_IMAGE_REF` and `EG_FRONTEND_IMAGE_REF`. These take precedence over the legacy
`BACKEND_IMAGE`/`FRONTEND_IMAGE` plus `IMAGE_TAG` variables and are used by the source-free Plugin
Manager deployment kit.

Key defaults:
- Dev frontend: `http://localhost:5173`
- Dev backend: `http://localhost:8787` (when `EXPOSE_BACKEND=true`)
- Prod frontend: `http://localhost:8080`
- Prod backend: internal-only (accessed via frontend origin and proxied API paths)
- PostgreSQL exposed in dev via `POSTGRES_HOST_PORT`

## Start (Dev)
```bash
pnpm run dev
```

To validate or apply a bundle during startup, set `EG_CONFIG_BOOTSTRAP_MODE` in the selected backend environment file and opt into the read-only overlay:

```bash
EG_CONFIG_BUNDLE_HOST_PATH="./config/enterpriseglue.json" pnpm run dev
```

`EG_CONFIG_BUNDLE_HOST_PATH` also accepts a bundle directory such as
`./config/bundles`. The overlay mounts it read-only at the same container path.

## Start (Production)
```bash
pnpm run prod
```

The same opt-in works for source-built production:

```bash
EG_CONFIG_BUNDLE_HOST_PATH="./config/enterpriseglue.json" pnpm run prod
```

## Start (Production from images)
```bash
pnpm run prod:images:postgres
# or
pnpm run prod:images:oracle
```

Published backend images use the same mount contract:

```bash
EG_CONFIG_BUNDLE_HOST_PATH="./config/enterpriseglue.json" pnpm run prod:images:postgres
```

For the optional Plugin Manager, use the release deployment kit rather than cloning the source or
building an image locally. The as-built preparation, immutable image, persistent state, profile,
and doctor commands are in [Plugin Manager operations](../runbooks/plugin-manager-operations.md).

If the frontend is served from static hosting or a CDN while the backend remains in containers,
the public origin must route API and plugin asset paths to the backend before applying the SPA
fallback. See [Deploy a static frontend with a CDN](./deploy-static-frontend-cdn.md).

Paths containing spaces are supported when the environment assignment is quoted. The bundle is mounted read-only at `/etc/enterpriseglue/config/bundle.json`; optional file-backed secrets use a separate read-only directory selected with `EG_CONFIG_SECRETS_HOST_PATH`. The production backend image runs as UID/GID `65532`, owns the empty projection directories, and never copies a customer bundle into an image layer. Repository-local `.local/` and root `config/` directories are excluded from the Docker build context as an additional safeguard.

Before starting containers, validate the assembled source-build Compose plan without
mutating Docker state:

```bash
EG_CONFIG_BUNDLE_HOST_PATH="./config/reviewed bundle.json" \
./scripts/deploy-compose.sh source config
```

After startup, check `/ready` rather than relying on container liveness alone. An
`apply` bootstrap stays unready until its bounded identity replay completes. The
response and backend log contain only the bundle hash, enum-backed state, and a
generic issue code. `/metrics` exposes the same state without the hash. The final
state is also stored on the configuration apply-run receipt and is visible in
**Platform Settings → Configuration Bundles**.

For standalone self-host Compose, download `docker-compose.config-bundle.yml` beside `docker-compose.selfhost.yml`, configure the disabled-by-default `EG_CONFIG_*` values in `.env`, and include both files:

```bash
curl -O https://raw.githubusercontent.com/EnterpriseGlue/enterpriseglue-the-bridge-oss/main/infra/docker/compose/docker-compose.config-bundle.yml
EG_CONFIG_BUNDLE_HOST_PATH="./config/enterpriseglue.json" \
docker compose -f docker-compose.selfhost.yml -f docker-compose.config-bundle.yml up -d
```

## Stop
```bash
pnpm run down
```

Stop a specific DB stack explicitly:

```bash
pnpm run down -- --db mysql
```

```bash
pnpm run prod:down
```

```bash
pnpm run prod:images:postgres:down
pnpm run prod:images:oracle:down
```

## Rollback (image mode)
1. Open the active image env file (`.local/docker/env/images.postgres.env` or `.local/docker/env/images.oracle.env`).
2. Set `IMAGE_TAG` to the previous known-good tag.
3. Re-run the same start command (`pnpm run prod:images:postgres` or `pnpm run prod:images:oracle`).

For a configuration rollback, restore the previous reviewed bundle, update
`EG_CONFIG_EXPECTED_SHA256`, and rerun the same Compose command. Do not disable
`EG_CONFIG_FAIL_CLOSED` to force an invalid bundle online. Authoritative removals
still require the bundle's explicit archive acknowledgements.

## Volumes
Docker creates persistent volumes for:

- `postgres_data` (database)
- `workspace_node_modules` (dev only)

Core application data, including uploaded logos, favicons, fonts, BPMN/DMN
models and version history, is stored in the database. Git synchronization
uses remote provider APIs and does not require a local repository volume.
Optional plugins and deployment tooling can have separate storage requirements.

Upgrading the Compose templates does not delete existing unused Git volumes.

## Notes
- Dev compose exposes PostgreSQL on `POSTGRES_HOST_PORT`; production does not expose the DB port by default.
- Production compose does not publish backend port by default; call backend through frontend origin (`/api`, `/starbase-api`, `/mission-control-api`, `/engines-api`, `/git-api`, `/vcs-api`).
- For a host-based production-style run outside Docker Compose, see `scripts/deploy-localhost.sh`.
- If email verification is enabled, seed the default email configuration with `EMAIL_*` variables in the active env file so verification links work on first deploy.

## Troubleshooting
- **Wrong env file selected**: ensure `--env-file` and `EG_BACKEND_ENV_FILE` point to the same `.local/docker/env/images.*.env` file.
- **Image pull errors**: verify registry access and image names (`BACKEND_IMAGE`, `FRONTEND_IMAGE`) and tag (`IMAGE_TAG`).
- **Backend not reachable in image mode**: use frontend-proxied health (`http://localhost:8080/health`) when `EXPOSE_BACKEND=false`.
- **Backend is healthy but not ready**: inspect `http://localhost:8080/ready`, the
  `enterpriseglue_config_bootstrap_info` metric, and the matching apply-run
  receipt. Resolve the reported issue code before restarting.

## Compose file layout
- `infra/docker/compose/docker-compose.yml` (dev base)
- `infra/docker/compose/docker-compose.<db>.yml` (dev database overlays)
- `infra/docker/compose/docker-compose.prod.yml` (production base)
- `infra/docker/compose/docker-compose.images.yml` (published image overlay)
- `infra/docker/compose/docker-compose.backend-expose.yml` (optional backend host publish)
- `infra/docker/compose/docker-compose.identity-protocol-rehearsal.yml` (test-only production-image override for the disposable identity-protocol rehearsal)
- `infra/docker/compose/docker-compose.ci.yml` (CI-specific overrides)
