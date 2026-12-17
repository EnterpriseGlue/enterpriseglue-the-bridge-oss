# Configuration Reference

Summary: Environment variables for backend and frontend configuration.

Audience: Developers and architects.

Configuration-bundle bootstrap is optional and disabled by default. Its operational contract is documented in [Deploy Authorization Configuration](../how-to/deploy-authorization-config.md).

Source development and CI use Node.js 24 (`>=24 <25`) and pnpm 11.0.8.
Every workspace manifest declares the same Node runtime range; the root
`packageManager` field pins pnpm. Use Corepack so package scripts do not fall
back to an incompatible globally installed pnpm.

## Browser XSRF token transport

EnterpriseGlue issues one signed, session-bound token in the `XSRF-TOKEN`
cookie. Before each API request, the frontend reads and URL-decodes that cookie
and echoes it in `X-XSRF-TOKEN`. The backend requires matching cookie/header
values and validates the signature against the current session on protected
cookie-authenticated requests. An automatic Cookie header alone is insufficient.
The cookie/header names are fixed; no additional token-header configuration is
required. Browser tokens are not forwarded to BPMN engines.

Only `XSRF-TOKEN` is readable by JavaScript. Authentication/session cookies stay
HttpOnly. The XSRF cookie uses Path `/`, SameSite `Lax`, and Secure when
`FRONTEND_URL` uses HTTPS. It is host-only by default. For a split deployment
such as `app.example.test` and `api.example.test`, explicitly configure the
narrowest trusted shared parent domain on the backend:

```dotenv
EG_XSRF_COOKIE_DOMAIN=example.test
```

The domain must contain the configured `FRONTEND_URL` host and be valid for the
API host that sets the cookie. When `EG_PUBLIC_API_ORIGIN` is configured, the
backend also validates that an explicit cookie domain includes the API host.
Compose reads this from the backend env file;
OpenShift forwards it from the deployment environment to the application
ConfigMap. Helm deployments can add it to their backend ConfigMap.
Use only domains whose relevant subdomains are
trusted. Restart the backend after a scope change and remove old cookies with
conflicting domains or paths. No parent domain is inferred automatically. For
frontend/API hosts without a suitable shared parent, use a same-origin API
proxy so the frontend can read the application cookie.

The frontend reads the cookie at dispatch, including public bootstrap, login,
refresh and retries. Caller-supplied token headers are replaced with the current
cookie, and removed when the cookie is absent or empty. Duplicate cookies,
malformed encoding, non-printable/non-ASCII values and values larger than 8192
characters reject the request without exposing token contents. Tokens are sent
only to the configured API origin; API redirects are rejected. Static assets
and the runtime-config document do not receive token headers. Safe GET lock
streams retain their native EventSource transport and require no token header.

Login, invitation completion and email-link, passkey or SSO session issuance generate a fresh
token bound to the newly issued session. Refresh renews the token before the
frontend retries; concurrent failed requests share one refresh. Logout clears
the cookie using the configured domain and path. Safe API requests bootstrap or
renew a missing/invalid token. Signature validation rejects tokens from another
session, even if both cookie and header match. Same-session renewal changes the
browser cookie but does not revoke previously issued pairs independently of the
authentication session.

In managed Cloud, an email link expires after 15 minutes. Its GET endpoint
establishes a browser proof. The CSRF-protected continuation consumes that
proof in the same database transaction that creates or signs in the account.
Email-link sessions carry the `email_link` authentication method and no MFA
assurance. Access and refresh check current eligibility, including active
platform-administrator membership. Optional passkey registration requires the
signed-in Cloud account and binds its challenge to that exact session.

For split frontend/API origins, allow credentialed requests from the exact
frontend origin and permit `X-XSRF-TOKEN` in `Access-Control-Allow-Headers`.
OPTIONS preflight must not require a token. The backend also returns this same
token in `X-XSRF-TOKEN` and in the `/api/csrf-token` JSON response for API clients;
the frontend uses the readable cookie as its token source. A token independently
issued by a proxy or gateway is not an EnterpriseGlue token and cannot satisfy
its signature/session checks. Reserve the application cookie name accordingly.

When upgrading from the previous transport, update API clients from
`X-CSRF-Token`/`csrf_secret` to `X-XSRF-TOKEN`/`XSRF-TOKEN`, deploy frontend and
backend together, and reload active browser tabs. Remove the old cookie when
cleaning up a deployment. Existing endpoint paths and JSON token response fields
are unchanged.

Run `pnpm run test:xsrf:browser` to verify cookie forwarding, login/refresh
rotation, session binding, forged-token rejection and credentialed requests
between separate frontend/API subdomains in Chromium. The check requires the
Playwright Chromium browser and does not access a database or external gateway.

## Backend Configuration
Primary sources:
- `.local/docker/env/docker.env` (Docker Compose, Postgres default)
- `.local/docker/env/docker.<db>.env` (Docker Compose with `pnpm run dev -- --db <db>`)
- `backend/.env` (host-based runs)

Legacy fallback support:
- root `.env.docker`
- root `.env.docker.<db>`

Launcher and validation scripts:
- `dev.sh` / `down.sh` select DB overlays from `infra/docker/compose/` (`docker-compose.<db>.yml`) and env files.
- `scripts/db-preflight.sh` validates DB-specific env requirements and can install a missing DB driver into local `node_modules`.

Control backend log levels, output format, and SQL diagnostics in the backend
environment. See [Observability and Logs](observability-logs.md#runtime-logging).

### Core Settings
- `API_PORT`: backend port (default 8787)
- `BACKEND_HOST_PORT`: backend host port (Docker dev)
- `EXPOSE_BACKEND`: publish backend on host in Docker dev (`true`/`false`)
- `FRONTEND_HOST_PORT`: frontend host port (Docker dev/prod)
- `DATABASE_TYPE`: `postgres | oracle | mssql | spanner | mysql`
- `EG_DATABASE_STARTUP_MODE`: `apply` (default) or `verify`. `apply` preserves
  self-hosted startup migration behavior. `verify` fails when schema work is
  pending and performs no DDL; use it for Kubernetes API and worker identities
  after the dedicated migration job.
- `EG_RUNTIME_ROLE`: `all` (default), `api`, or `worker`. `all` preserves the
  existing combined process. `api` serves HTTP without pollers; `worker` runs
  durable/background pollers without opening an HTTP listener.
- `FRONTEND_URL`: frontend origin for auth links, browser redirects and credentialed CORS
- `EG_PUBLIC_API_ORIGIN`: optional backend-only origin for OIDC and SAML sign-in callbacks.
  Use one absolute HTTP(S) origin with an optional port and trailing slash.
  Credentials, non-root paths, queries and fragments are rejected. Both
  `FRONTEND_URL` and `EG_PUBLIC_API_ORIGIN` must use HTTPS in production when
  this option is configured. Unset or empty permits only the frontend origin.
  In a split deployment, use the same API origin for the browser API base and
  register the exact callback with the identity provider. Compose reads this
  from the backend env file. The OpenShift deploy script sets the backend
  origin and requires the frontend runtime configuration to use it. Supply a
  separate public API route in the deployment. Helm deployments can add the
  backend value to the ConfigMap referenced by the backend and configure the
  frontend runtime separately.

### Database Required Variables (by `DATABASE_TYPE`)
- `postgres`: either `POSTGRES_URL` (connection string) **or** `POSTGRES_HOST` + `POSTGRES_USER` + `POSTGRES_PASSWORD` + `POSTGRES_DATABASE` + `POSTGRES_SCHEMA` (non-public)
- `oracle`: `ORACLE_USER` + `ORACLE_PASSWORD` + either `ORACLE_CONNECTION_STRING` **or** (`ORACLE_HOST` + one of `ORACLE_SERVICE_NAME` / `ORACLE_SID`)
- `mssql`: `MSSQL_HOST`, `MSSQL_USER`, `MSSQL_PASSWORD`, `MSSQL_DATABASE`
- `mysql`: `MYSQL_HOST`, `MYSQL_USER`, `MYSQL_PASSWORD`, `MYSQL_DATABASE`
- `spanner`: `SPANNER_PROJECT_ID`, `SPANNER_INSTANCE_ID`, `SPANNER_DATABASE_ID`

### Database (Postgres default)
- `POSTGRES_URL` — connection string alternative; when set, individual host/port/user/password/database vars are not required. Format: `postgresql://USER:PASSWORD@HOST:PORT/DATABASE?schema=SCHEMA&sslmode=require`
- `POSTGRES_HOST`
- `POSTGRES_PORT`
- `POSTGRES_USER`
- `POSTGRES_PASSWORD`
- `POSTGRES_DATABASE`
- `POSTGRES_SCHEMA` (must be non-public)
- `POSTGRES_SSL`
- `POSTGRES_SSL_REJECT_UNAUTHORIZED`

### Database (Oracle)
- `ORACLE_CONNECTION_STRING` — Easy Connect Plus or TNS descriptor; required for multi-host HA/failover. When set, `ORACLE_HOST`/`ORACLE_PORT`/`ORACLE_SERVICE_NAME`/`ORACLE_SID` are not required.
- `ORACLE_HOST`, `ORACLE_PORT`, `ORACLE_SERVICE_NAME` / `ORACLE_SID` (single-host alternative)
- `ORACLE_USER`, `ORACLE_PASSWORD`, `ORACLE_SCHEMA`

- `ORACLE_NETWORK_ENCRYPTION` — `default` preserves existing behavior;
  `native-aes256-required` requires AES256 Native Network Encryption.
- `ORACLE_NET_CONFIG_DIR` — absolute Oracle Net configuration directory,
  required only with the native profile.

The native profile requires an Oracle-capable image and validated client
configuration. See [Oracle application database network encryption](oracle-network-security.md)
for image selection, enforcement, upgrade, and qualification.

### Enterprise Schema
- `ENTERPRISE_SCHEMA` (must be non-public and distinct from the active main schema)

### Auth & Admin Bootstrap
- `JWT_SECRET`
- `JWT_ACCESS_TOKEN_EXPIRES`
- `JWT_REFRESH_TOKEN_EXPIRES`
- `ADMIN_EMAIL`
- `ADMIN_PASSWORD`

### Native tenancy

`single` is the backward-compatible default and permits exactly the canonical
`default` tenant. `pooled` is an explicit PostgreSQL-only mode for hosting
multiple real tenants. See [Native SaaS Tenancy](../architecture/11-native-saas-tenancy.md)
for the trust, SSO, placement, migration, and RLS contracts.

The pooled mode is a pre-production foundation in this release. Keep it
disabled for production until the complete two-tenant HTTP, inherited-data,
background-work, plugin, multi-replica, SSO-protocol, migration, restore, and
rollback qualification gates pass for the intended deployment.

- `EG_TENANCY_MODE`: `single` or `pooled`; default `single`.
- `EG_TENANT_BASE_DOMAIN`: Optional managed suffix for tenant hosts such as
  `<tenant-slug>.saas.example.com`.
- `EG_TENANT_PLACEMENT_KEY`: HMAC key of at least 32 characters for legacy
  placement v1 assertions. Retained during the compatibility window.
- `EG_TENANT_PLACEMENT_MAX_AGE_SECONDS`: Maximum accepted placement assertion
  lifetime; default `120`, maximum `3600`.
- `EG_TENANT_PLACEMENT_V2_JWKS_JSON`: Public ES256 JWKS used to verify
  placement v2 assertions. Overlapping `kid` values support safe key rotation.
- `EG_TENANT_PLACEMENT_V2_ISSUER`, `EG_TENANT_PLACEMENT_V2_AUDIENCE`, and
  `EG_TENANT_PLACEMENT_V2_SHARD_ID`: Exact placement v2 trust and shard binding.
- `EG_TENANT_PLACEMENT_RELEASE_ID`: Optional immutable host-release identity.
  When set, the host requires release-aware placement v3 and rejects an assertion
  for any other release. Existing single and self-hosted pooled deployments leave
  it unset and retain placement v1/v2 behavior.
- `EG_TENANT_RELEASE_EFFECT_COHORT_EPOCH`: Positive admission epoch for the
  exact managed release. It is required when managed pooled Cloud configures
  `EG_TENANT_PLACEMENT_RELEASE_ID`; ordinary self-host installations may omit
  both values. It enables the durable release-effect cohort
  fence but does not make settlement complete while the returned inventory has
  uncovered mutating sources. It requires `EG_TENANT_PLACEMENT_RELEASE_ID`.
- `EG_TENANT_CLOUD_IDENTITY_AUDIENCE`: Exact release-neutral Cloud API audience
  used for the short-lived tenant identity issued by the host. It is required
  when a managed release ID is configured.
- `EG_PLATFORM_CLOUD_IDENTITY_AUDIENCE`: Exact Cloud API audience used for
  short-lived platform tenant-list or tenant-lifecycle identity issued by the
  host. It is required before using that exchange and must be distinct from the
  workload receipt issuer and tenant identity audience so issuer and audience
  roles cannot collide and neither token class can be substituted for the other.
  The host continues to start and the exchange returns HTTP 503 while it is unset.
- `EG_CLOUD_ACCOUNT_IDENTITY_ENABLED`: Opt-in managed-Cloud account federation.
  When enabled, the public signup page may start only configured platform-level
  OIDC/SAML providers and returns the verified session to `/cloud/onboarding`.
  It requires pooled, Cloud-required tenancy and remains disabled for ordinary
  self-hosted deployments.
- `EG_CLOUD_ORGANIZATION_REVIEW_EMAIL`: Reviewer address for managed Cloud
  organization request notifications. Configure the default host email
  provider and use the public HTTPS application origin for notification links.
  The private notification endpoint accepts only the release controller token
  and the exact serving release ID. Requester emails go to the verified
  account on the request.
  Onboarding can request a claim with
  `{"action":"platform.tenants.self_create","includeRequester":true}`.
  The host derives the requester email and sign-in method from the current
  verified session.
- Match the global Microsoft provider issuer to the app registration audience.
  Use `organizations/v2.0` for work and school accounts across organizations,
  or `common/v2.0` when the registration also supports personal accounts. Use
  the application’s exact neutral callback URL and `openid email profile` scopes.
  A new Microsoft subject verifies its email through the configured outbound
  mail service in the same browser. Returning users are matched by the linked
  provider subject and directory. An existing account with the same email
  requires explicit linking from a signed-in session.
- `EG_CLOUD_EMAIL_TURNSTILE_SITE_KEY` and `EG_CLOUD_EMAIL_TURNSTILE_SECRET`:
  Configure the managed email signup widget as a pair on the backend. Mount the
  secret from the deployment's credential store. Register the public app
  hostname and use the `cloud_email_signup` action. The backend validates
  Siteverify, the exact hostname and action, the challenge age, and local
  one-time consumption before looking up the email address.
- `EG_FRONTEND_CLOUD_EMAIL_TURNSTILE_ENABLED`: Set to `true` on the frontend
  container when the backend widget keys are set. The frontend content security
  policy then allows the exact Turnstile script and frame origin. The signup
  challenge endpoint returns only the public site key.
- The host Helm chart's `cloudEmailSignupProtection` values enable both
  workloads together. Set the public `siteKey` and reference the dedicated
  API Secret with `secret.name` and `secret.key`.
- The managed email signup endpoint rejects disposable addresses using a
  versioned, packaged CC0 list. Update the packaged dataset from the recorded
  upstream source and verify ordinary addresses and blocked subdomains.
- `EG_TENANT_RELEASE_CONTROLLER_TOKEN`: Dedicated private controller secret for
  tenant release assignment and release-effect cohort operations. Do not reuse a
  service-account token or expose it in frontend runtime configuration.
- `EG_TENANT_PLACEMENT_V2_CLOCK_SKEW_SECONDS`: Bounded clock tolerance;
  default `5`, maximum `60`.
- `EG_TENANCY_CLOUD_REQUIRED`: When `true`, startup requires placement v2,
  workload receipt signing, forced RLS, the tenant secret broker, and signed
  tenant application eligibility settings. It also rejects direct shard-local
  `POST /api/platform/tenants` and `PATCH /api/platform/tenants/{tenantId}`
  calls; authenticated tenant reads and workload lifecycle routes remain
  available. The default is `false`.
- `EG_TENANT_WORKLOAD_RECEIPT_PRIVATE_KEY`,
  `EG_TENANT_WORKLOAD_RECEIPT_KEY_ID`, and
  `EG_TENANT_WORKLOAD_RECEIPT_ISSUER`: ES256 signing identity for safe tenant
  lifecycle operation receipts. The private key is shard-only secret material.
- `EG_TENANT_RLS_ENFORCED`: Must be `true` in pooled mode. Startup fails unless
  `DATABASE_TYPE=postgres` and the expected forced RLS policies are installed.
- `EG_TENANT_SECRET_BROKER_URL`: Private HTTPS base URL for the cloud-neutral
  broker. Loopback HTTP is accepted only for development.
- `EG_TENANT_SECRET_BROKER_TOKEN_REF`: Workload bearer-token reference resolved
  through the existing environment, file, or Docker provider. It cannot use a
  tenant-secret reference.
- `EG_TENANT_SECRET_BROKER_TIMEOUT_MS`: Request timeout; default `5000`, range
  `100` to `30000`.
- `EG_TENANT_SECRET_BROKER_CACHE_TTL_MS`: In-memory resolved-value cache TTL;
  default `15000`, maximum `60000`. Set `0` to disable caching.
- `EG_TENANT_SECRET_BROKER_CACHE_MAX_ENTRIES`: Per-process cache bound; default
  `256`, maximum `1024`.
- `ENTERPRISEGLUE_TENANT_APP_ACTIVATION_POLICY`: Tenant application activation
  workflow. `direct` is the backward-compatible default; `approval_required`
  requires a member request and tenant-administrator decision.
- `EG_TENANT_APP_ELIGIBILITY_REQUIRED`: Set `true` on SaaS shards to require a
  complete signed tenant application eligibility verifier. Default `false`.
- `EG_TENANT_APP_ELIGIBILITY_JWKS_JSON`: Public P-256 ES256 JWKS for tenant
  application eligibility; keys require unique `kid` values.
- `EG_TENANT_APP_ELIGIBILITY_ISSUER` and
  `EG_TENANT_APP_ELIGIBILITY_AUDIENCE`: Exact trust bindings for signed
  eligibility projections.
- `EG_TENANT_APP_ELIGIBILITY_CLOCK_SKEW_SECONDS`: Bounded clock tolerance;
  default `60`, maximum `300`.
- `EG_TENANT_APP_ELIGIBILITY_MAX_LIFETIME_SECONDS`: Maximum signed projection
  lifetime; default `604800`, maximum `2592000`.
- `EG_TENANT_SECRET_BROKER_REQUIRED`: When `true`, startup requires the broker
  URL and token reference. Cloud-required mode requires this to be `true`.
- `EG_TENANT_SECRET_BREAK_GLASS_ENABLED`: Enables the independently audited,
  workload-only local-reference recovery operation. Default `false`.

Every tenant owns its own login policy and OIDC, SAML, or LDAP provider
records. Tenant-scoped provider callbacks use the same global callback paths;
signed OAuth/SAML state restores the tenant after the provider redirect.

These environment variables select deployment behavior; they are not
configuration-bundle fields. In the first pooled OSS slice, tenant lifecycle,
placement, membership, login policy, work-email discovery domains, and custom
routing hostnames are managed through their OpenAPI-backed REST contracts and,
where available, the tenant or platform portal. The existing `v1beta1` bundle
`login` block and `identity-providers.json` remain single/default-scope
compatibility automation and do not manage a non-default pooled tenant. See
[Native SaaS Tenancy](../architecture/11-native-saas-tenancy.md#control-ownership-in-the-first-pooled-oss-slice)
for the resource-by-resource ownership matrix.

Cloud automation uses only service accounts with the `tenant:lifecycle` scope
and the `/api/workloads/tenancy/*` and `/api/workloads/tenants/*` contracts.
These routes reject interactive users and ordinary API clients, require
`Idempotency-Key` and `X-Correlation-ID`, and return request-hash-bound ES256
receipts. They never issue a browser or tenant session.

See [Tenant Secret Broker](tenant-secret-broker.md) for its private HTTP
contract, write-only tenant administration routes, SSO purpose mapping,
rotation, outage, recovery, and rollback behavior.

### Managed Cloud platform administrator MFA

Set `EG_CLOUD_PLATFORM_ADMIN_MFA_REQUIRED=true` in a managed Cloud account
runtime after qualifying an operator's MFA sign-in on that deployment. For
current global platform administrators, the host requires verified second-factor
evidence when issuing a session, refreshing it, and authenticating requests.
Use an operator identity provider configured to attest MFA or an enrolled
user-verifying passkey. For tenant SSO recovery, keep an operator MFA method
independent of the tenant's provider. After a fresh platform sign-in, open
`/admin-recovery` and select **Start recovery session**. The host rechecks
current platform administrator membership and issues recovery authority for up
to five minutes. Use that browser session for the tenant policy reset.

### Git & Encryption
- `GIT_DEFAULT_BRANCH`
- `ENCRYPTION_KEY`

Git repository metadata and version history are stored in the database.
Synchronization uses remote provider APIs; no local Git storage path is required.

### Runtime Inventory Reconciliation

These settings are disabled by default. They schedule bounded process/decision
inventory refreshes for active `resource_aware` engines only; distributed
engine-wide engines are not polled because they do not use runtime-resource
authorization.

- `RUNTIME_INVENTORY_RECONCILIATION_INTERVAL_MS`: Positive interval in milliseconds. Unset or `0` disables the scheduler.
- `RUNTIME_INVENTORY_RECONCILIATION_TENANT_IDS`: Optional comma-separated tenant ids. Use `global` or `null` for the OSS/default tenant. Defaults to `global`.
- `RUNTIME_INVENTORY_RECONCILIATION_RUN_ON_START`: Set to `true` to run one reconciliation after server startup.

The scheduler isolates individual engine failures and never revokes resources
when an engine listing fails. Operators can use the Access Control runtime
resource reconciliation action for immediate, one-engine repair.

### Authorization Configuration Bundle Bootstrap

These settings are optional. Leave `EG_CONFIG_BOOTSTRAP_MODE` unset or set it
to `disabled` for ordinary standalone deployments. A configured production
bootstrap fails closed by default; use the optional Compose overlay or the
OpenShift ConfigMap projection to mount the non-secret JSON payload.

The payload may own the complete supported durable administration catalog,
including Platform Settings sections, branding, Environment Tags, Git/email
configuration, custom permissions and policies, machine principals, identity,
and engine governance. See
[Configure The Platform Without An Administrator](../how-to/configure-platform-headlessly.md)
for the file inventory, secret-reference rules, startup ordering, export
round-trip, and authoritative-removal procedure.

- `EG_CONFIG_BUNDLE_PATH`: Absolute path to a JSON envelope with `bundle` and `files` properties, a folder-style ZIP archive, or a directory of top-level JSON envelopes processed in lexical filename order.
- `EG_CONFIG_BOOTSTRAP_MODE`: `disabled`, `validate`, or `apply`; default `disabled`.
- `EG_CONFIG_EXPECTED_SHA256`: Optional SHA-256 of the mounted file or the ordered directory digest defined in [Deploy Authorization Configuration](../how-to/deploy-authorization-config.md#bundle-directories).
- `EG_CONFIG_EXPECTED_TENANT_SCOPE`: Required `platform` target assertion for
  an OSS `apply` bootstrap. It does not select or route to a native pooled
  tenant.
- Pooled-mode bootstrap accepts only an additive `platform` bundle that imports `./identity-providers.json` with direct, non-LDAP providers without verified email linking. A provider in that bundle may set `enabled: false` to withdraw a sign-in method it manages; at least one provider must stay enabled, otherwise the bundle is rejected before any import authority is granted.
- `EG_CONFIG_FAIL_CLOSED`: `true` or `false`; defaults to `true` in production and controls whether a configured bootstrap failure stops startup.
- `EG_CONFIG_REQUIRE_SECRET_PREFLIGHT`: `true` or `false`; default `false`. When enabled, validation and apply bootstrap modes require every referenced `env://`, `file://`, or `docker://` secret to be available, and apply is bound to that availability check.
- `EG_CONFIG_MAX_BYTES`: Maximum size per bundle; defaults to `1048576`.
- `EG_CONFIG_SECRET_PROVIDER`: `env`, `file`, or `docker`; defaults to `env`.
- `EG_CONFIG_SECRET_FILE_ROOT`: Required root directory for `file://` secret references when the provider is `file`; optional Docker secret mount root, which defaults to `/run/secrets` when the provider is `docker`.

### Standalone customer Operaton Compose package

The [standalone Docker package](../how-to/deploy-docker.md#standalone-package-with-customer-operaton)
uses the same engine, login policy, and role-assignment schemas as the
configuration API. Its Compose inputs include:

| Variable | Meaning |
| --- | --- |
| `OPERATON_IMAGE` | Customer-provided Operaton image for the `operaton` service. |
| `OPERATON_SIDECAR_IMAGE` | Customer sidecar image when `COMPOSE_PROFILES=sidecar` is enabled. |
| `EG_OPERATON_BUNDLE` | Host path to the engine and access bundle. Defaults to `./enterpriseglue-config.json`. |
| `EG_OPERATON_POLICY_BUNDLE` | Optional policy bundle applied before a peer-authenticated customer sidecar is registered. |
| `EG_EXTRA_CA_FILE` | Optional CA file path inside the backend container, such as `/run/secrets/customer-root-ca.pem`. |
| `FRONTEND_HOST_PORT` | Loopback HTTP port for the frontend. Defaults to `8080`. Set `FRONTEND_URL` to the external HTTPS origin for SSO. |

Bundle credentials use `docker://<name>` references to files in the
package's read-only `secrets/` mount. Local administrator bootstrap still
uses `ADMIN_EMAIL` and `ADMIN_PASSWORD`. The setup step assigns the exact
local account `system.engine.operator` on the configured engine.

### Engine endpoint policy

Production outbound engine traffic always enforces this policy and fails closed
unless `EG_ENGINE_ALLOWED_HOSTS` contains the endpoint host. Use comma-separated
exact host names or narrowly scoped organizational patterns such as
`*.engines.example.com`; top-level/effective-suffix patterns such as `*.com`
and `*.co.uk` are rejected. The policy covers direct engine,
customer-sidecar, and OAuth client-credentials token URLs; redirects remain
disabled and TLS certificates use the runtime's normal verification.

- `EG_ENGINE_ALLOWED_HOSTS`: Required for production engine traffic. Private
  address literals, loopback, single-label, `.local`, and Docker-local hosts
  require an exact entry; a wildcard never authorizes them.
- `EG_ENFORCE_ENGINE_ENDPOINT_POLICY`: Production enforces the policy even if
  this variable is unset or `false`; set `true` to exercise the same policy in
  another environment.
- `EG_ENGINE_ALLOW_PRIVATE_HOSTS`: Defaults to `false`. Set `true` only for a
  reviewed private/address-literal/Docker-local engine or sidecar and only with
  an exact `EG_ENGINE_ALLOWED_HOSTS` entry.
- `EG_ALLOW_INSECURE_ENGINE_HTTP`: Defaults to `false`; a separate, explicit
  temporary migration override for a reviewed private-network HTTP endpoint.
  The private-host opt-in and exact allowlist entry are still required. Prefer
  HTTPS and remove this override after migration.
- `EG_MANAGED_ENGINE_INTERNAL_DNS_SUFFIX`: Exact Kubernetes service suffix for
  workload-managed internal engines, for example `managed.svc.cluster.local`.
  When set, only an exact URL shaped as
  `http://egme-<40 lowercase hex>.<suffix>:8081/engine-rest` receives the narrow
  managed-service exception to the ordinary private wildcard rule. It still
  requires `EG_ENGINE_ALLOW_PRIVATE_HOSTS=true`,
  `EG_ALLOW_INSECURE_ENGINE_HTTP=true`, and a matching
  `EG_ENGINE_ALLOWED_HOSTS` entry. Other private wildcard targets, ports,
  paths, queries, fragments, and embedded credentials remain rejected.

  This exact-path restriction applies to the registered base URL. After validating
  that base, the engine request builder permits REST resources and query parameters
  beneath it, such as `/engine-rest/version` and `/engine-rest/process-instance?active=true`.
  Requests must retain the approved origin and REST subtree. Fragments, traversal
  outside that subtree, encoded path separators and double-encoded paths are denied;
  the exception does not authorize registering an arbitrary resource as an engine
  base or extending the allowlist to other private services.

Host allowlisting validates the configured name and address literals; it is
not DNS pinning. Allowlist only names below a reviewed administrative boundary,
and enforce network egress rules that block private, loopback, and cloud-metadata
destinations reached through an unexpected DNS answer.

### Administrator integration endpoint policy

Git provider OAuth/API calls and the optional external PII classifier use a
separate fail-closed outbound boundary. Production requires HTTPS, rejects
redirects and embedded credentials, resolves every configured host before the
request, rejects private/reserved/metadata answers, pins the validated address
for the connection, enforces a 10-second deadline, and caps request and response
bodies at 1 MiB. Official GitHub/GitLab/Bitbucket Cloud hosts are built in;
custom Git and PII hosts must be explicitly reviewed and allowed.

- `EG_ADMIN_INTEGRATION_ALLOWED_HOSTS`: Comma-separated exact hosts or narrow
  organizational patterns such as `*.git.example.com`. Broad suffixes such as
  `*.com` are rejected. Use exact hosts for endpoints that receive OAuth client
  secrets, access tokens, or PII payloads.
- `EG_ENFORCE_ADMIN_INTEGRATION_ENDPOINT_POLICY`: Production cannot disable
  enforcement. Set `true` to exercise the same policy outside production.
- `EG_ADMIN_INTEGRATION_ALLOW_PRIVATE_HOSTS`: Defaults to `false`. A reviewed
  private, single-label, `.local`, or address-literal integration requires this
  opt-in and an exact allowlist entry; wildcards never authorize it. DNS answers
  are validated and pinned for each request, but platform network egress rules
  should still block cloud metadata and unapproved private destinations.

### Identity-provider endpoint and pre-authentication policy

Production OIDC, SAML, and LDAP traffic fails closed until
`EG_IDENTITY_PROVIDER_ALLOWED_HOSTS` contains each reviewed provider host.
OIDC discovery-derived authorization, token, and JWKS hosts are validated
again; HTTP redirects are rejected and remote response bodies are capped at
1 MiB. Related public IdP hosts may use a narrowly scoped organizational
subdomain entry such as `*.login.example.com`; top-level/effective-suffix
patterns such as `*.com` and `*.co.uk` are rejected. Private-address
literals, single-label, `.local`, loopback, and Docker-local providers additionally
require `EG_IDENTITY_PROVIDER_ALLOW_PRIVATE_HOSTS=true` and an **exact** host
entry; wildcards never authorize a private provider.

- `EG_IDENTITY_PROVIDER_ALLOWED_HOSTS`: Required for production direct OIDC,
  SAML metadata/SSO, and LDAPS traffic.
- `EG_ENFORCE_IDENTITY_PROVIDER_ENDPOINT_POLICY`: Defaults to `true` in
  production; production cannot disable the policy. Set `true` to exercise it
  in a local or test environment.
- `EG_IDENTITY_PROVIDER_ALLOW_PRIVATE_HOSTS`: Defaults to `false`. Enable only
  for a reviewed private-host/address-literal IdP or directory together with
  an exact allowlist entry. Host allowlisting does not pin DNS answers; review
  DNS ownership and enforce private-network/metadata egress controls outside
  the application for every allowlisted name.
- `EG_IDENTITY_FLOW_RATE_LIMIT_MAX`: Successful and failed unauthenticated
  provider discovery/start/callback requests allowed per IP per 15 minutes;
  defaults to `300` in production.
- `SSO_DIAGNOSTICS_INTERVAL_MS`: Scheduler cadence for authoritative LDAP
  reconciliation. Production defaults to `60000` and treats an omitted, zero,
  or malformed value as `60000`; non-production stays disabled unless a
  positive interval is configured. Per-provider `intervalSeconds` still
  controls when each LDAP provider is due.
- `EG_LDAP_RECONCILIATION_IDENTITY_LIMIT`: Maximum identities accepted in one
  authoritative LDAP reconciliation run; defaults to `10000` and is capped at
  `50000`. Exceeding it stops the run before removals are applied.
- `EG_LDAP_RECONCILIATION_CONCURRENCY`: Bounded group-resolution worker count
  for one directory reconciliation; defaults to `4` and is capped at `16`.
- `EG_LDAP_RECONCILIATION_GROUP_QUERY_LIMIT`: Aggregate reverse-group query
  budget for the complete reconciliation; defaults to `10000` and is capped at
  `100000`.
- `EG_LDAP_RECONCILIATION_GROUP_RESULT_LIMIT`: Aggregate group-entry budget for
  the complete reconciliation; defaults to `100000` and is capped at `500000`.
  An aggregate-budget failure stops the run before any absence-based access
  removal is applied.
- `EG_LDAP_GROUP_SEARCH_QUERY_LIMIT`: Maximum reverse-group lookup queries per
  login/reconciliation identity; defaults to `100` and is capped at `1000`.
- `EG_LDAP_GROUP_SEARCH_RESULT_LIMIT`: Maximum returned/unique groups accepted
  per identity; defaults to `5000` and is capped at `10000`. Cycles are
  deduplicated and every budget failure is fail closed. The per-identity limits
  apply inside the aggregate reconciliation limits.

OIDC and SAML sign-in callbacks use the exact `FRONTEND_URL` origin or the
optional `EG_PUBLIC_API_ORIGIN`, with a canonical global or tenant-scoped path.
The outbound provider host allowlist applies separately. See
[split frontend and API origins](../how-to/auth-sso.md#split-frontend-and-api-origins)
for deployment and rollback steps.

`/health` exposes sanitized bootstrap state for diagnostics. `/ready` returns
`503` after a non-fail-closed bootstrap error. Successful apply receipts report
Engine Set and runtime-resource materialization counts; identity-provider
mapping changes must also finish applying their bounded saved membership data
(the `replay-memberships` API operation) before readiness opens. Live
identity-provider directory synchronization remains a separate scheduled
operation.

`/metrics` publishes `enterpriseglue_config_bootstrap_ready`,
`enterpriseglue_config_bootstrap_applied`, and
`enterpriseglue_config_bootstrap_info`. Metric labels contain bounded status
enums and a stable issue code only; the bundle hash is retained in JSON health
and apply-run receipts but omitted from metrics to avoid high-cardinality data.
The same endpoint publishes bounded aggregate engine-tenancy resolution gauges,
a collection-success gauge, and process-local default-fallback counters. These
series contain no engine, tenant, mapping, resource, URL, or principal
identifiers; see
[Configure Dedicated and Shared Engine Tenancy](../how-to/configure-engine-tenancy.md#monitor-resolution-and-default-fallback).
It also publishes bounded `enterpriseglue_login_experience_*` counters and
duration aggregates. Login labels are restricted to authentication-method and
outcome enums and never include provider, tenant, user, email, domain, IP,
request, or session identifiers; see
[Authentication and SSO](../how-to/auth-sso.md#privacy-safe-login-experience-metrics).

### Database Compatibility (TypeORM Adapters)
Database support is provided via TypeORM adapters and driver packages:
- **Postgres**: `pg`
- **Oracle**: `oracledb` (default Thin mode; Oracle Instant Client is required
  for the optional Thick-mode native network encryption profile)
- **SQL Server**: `mssql`
- **Spanner**: `@google-cloud/spanner`
- **MySQL**: `mysql2`

Notes:
- In Docker dev, backend startup also checks/install the selected DB driver package into local `node_modules`.
- For host runs, use `scripts/db-preflight.sh` before backend startup.

See for detailed settings:
- `backend/.env.example`
- `infra/docker/env/examples/docker.postgres.env.example`
- `infra/docker/env/examples/docker.mysql.env.example`
- `infra/docker/env/examples/docker.mssql.env.example`
- `infra/docker/env/examples/docker.oracle.env.example`
- `infra/docker/env/examples/docker.spanner.env.example`

## Frontend Configuration
Primary sources:
- `frontend/.env.local` or `frontend/.env`
- `.local/docker/env/docker.env` (Docker Compose dev)
- `.local/docker/env/production.env` (Docker Compose production)

### Core Settings
- `API_BASE_URL`: preferred compose-level env alias for API origin
- `VITE_API_BASE_URL`: frontend runtime variable consumed by browser code (Vite-exposed)
- `API_UPSTREAM`: frontend Nginx upstream override (defaults to `backend:${API_PORT}` in Docker)
- `EG_FRONTEND_RUNTIME_API_BASE_URL`: optional container-start browser API origin override
- `EG_FRONTEND_RUNTIME_CONFIG_REQUIRED`: fail closed at frontend startup when the runtime API origin is missing or invalid
- `VITE_RUNTIME_CONFIG_URL`: build-time pointer used by custom static deployments
- `VITE_RUNTIME_CONFIG_REQUIRED`: build-time fail-closed policy for custom static deployments

In Docker compose, `API_BASE_URL` is mapped to `VITE_API_BASE_URL` for frontend runtime.
For production same-origin routing through Nginx, leave `API_BASE_URL` empty.
For source-built Docker images, `API_BASE_URL` is consumed at frontend image build time.

The production image also contains a stable same-origin runtime document at
`/.well-known/enterpriseglue/runtime-config.json`. Its entrypoint generates the
document from `EG_FRONTEND_RUNTIME_API_BASE_URL` and
`EG_FRONTEND_RUNTIME_CONFIG_REQUIRED` every time the container starts. This
allows the same published image digest to be promoted between environments.
When the runtime API value is empty, the document applies no override and the
existing `VITE_API_BASE_URL`, then same-origin, precedence remains unchanged.
Serve the configuration document directly at its configured same-origin URL.
The loader rejects redirects, including same-origin redirects; optional loading
retains the build-time configuration on failure, while required loading stops
startup. The original document may still explicitly select a separate API origin.

The initial HTML response may carry the standard runtime document in the
`enterpriseglue-runtime-config` metadata field. The host validates it before
starting API or plugin requests. The bundled HTML leaves this field empty so
regular installs and older proxies continue to fetch the configured URL.

Managed deployments may also add `systemFrontendModules` to that runtime
document. Each entry contains a reverse-DNS `ownerId`, same-origin `entryPath`,
`sha256-...` integrity value, and `required` flag. The frontend downloads the
exact bytes, verifies the digest before import, and gives the module only the
constrained extension host API. A required module fails startup closed; an
optional module is skipped safely. This boundary is intended for mandatory
deployment-owned administration pages and is separate from tenant-optional
marketplace plugins. Omitting the field retains the previous frontend behavior.

`EG_FRONTEND_RUNTIME_API_BASE_URL` must be an absolute `http://` or `https://`
URL without embedded credentials, a query string, or a fragment. The image adds
the validated origin to its `connect-src` Content Security Policy. A
cross-origin API must also permit the frontend origin through CORS and use cookie
attributes appropriate for credentialed cross-origin requests. Prefer
same-origin `API_UPSTREAM` unless a browser-visible separate API origin is
required.

### Frontend NGINX upstream TLS

The containerized frontend defaults to HTTP for its upstream API connection.
To use HTTPS, point the frontend at a deployment-owned TLS gateway or sidecar
in front of the stock HTTP backend. The gateway presents its server
certificate and, for mTLS, requires and verifies the frontend's client
certificate. The deployment controls network access to the final HTTP hop.
The browser-facing frontend endpoint keeps its own TLS configuration.

Set these values on the **frontend container** at startup.

| Setting | Behavior |
| --- | --- |
| `API_UPSTREAM` | Gateway hostname or IP address with an optional port. Use brackets for IPv6. The default is `backend:8787` in the image. |
| `API_UPSTREAM_SCHEME` | `http` (default) or `https`. HTTPS enables TLS 1.2 and 1.3 with certificate chain and hostname verification. A failed handshake returns a gateway error. |
| `API_UPSTREAM_TLS_CA_FILE` | Optional absolute path to a PEM CA bundle. A supplied bundle replaces the image's system CA bundle for this connection. |
| `API_UPSTREAM_TLS_SERVER_NAME` | Optional DNS name for SNI and certificate verification. Defaults to the upstream hostname. Set this to the certificate's DNS name when routing by an address with a different name. |
| `API_UPSTREAM_TLS_CLIENT_CERT_FILE` | Absolute path to the PEM client certificate, followed by any intermediates needed by the gateway. Set this with the client key for mTLS. |
| `API_UPSTREAM_TLS_CLIENT_KEY_FILE` | Absolute path to the matching unencrypted PEM private key. |

Use letters, digits, dots, underscores, hyphens and slashes in file paths.
Mount credentials read-only and grant the non-root NGINX process read
access through the container UID or its group. The private key belongs in
the secret mount. TLS options are accepted only with `https`.

NGINX sends the public request host in the upstream HTTP `Host` header.
Configure the gateway to accept that host even when the TLS name differs.
For same-origin API traffic, leave `API_BASE_URL` at build time and
`EG_FRONTEND_RUNTIME_API_BASE_URL` at container startup empty. A configured
absolute browser API URL can send calls directly to another origin.

#### Docker Compose

Add the following settings to the deployment's Compose environment file.
This example uses a private CA and mTLS. For server-only TLS, omit the two
client credential settings. For a gateway trusted by the image's system
CA bundle, also omit the CA file setting.

```dotenv
API_UPSTREAM=api-gateway.internal:8443
API_UPSTREAM_SCHEME=https
API_UPSTREAM_TLS_SERVER_NAME=api.internal.example
API_UPSTREAM_TLS_CA_FILE=/run/secrets/enterpriseglue-upstream/ca.crt
API_UPSTREAM_TLS_CLIENT_CERT_FILE=/run/secrets/enterpriseglue-upstream/tls.crt
API_UPSTREAM_TLS_CLIENT_KEY_FILE=/run/secrets/enterpriseglue-upstream/tls.key
EG_FRONTEND_UPSTREAM_TLS_DIR=/srv/enterpriseglue/frontend-upstream-tls
```

Use a Compose override alongside the normal deployment files when mounting
the PEM files. The directory on the Docker host must be readable by the
frontend container's runtime identity.

```yaml
services:
  frontend:
    volumes:
      - type: bind
        source: ${EG_FRONTEND_UPSTREAM_TLS_DIR:?Set the upstream TLS directory}
        target: /run/secrets/enterpriseglue-upstream
        read_only: true
        bind:
          create_host_path: false
```

#### Helm

Set these values on the OSS host chart. Create the named Secrets in the
release namespace. The CA Secret supplies `ca.crt` and the client Secret
supplies `tls.crt` and `tls.key`. Omit either Secret name when it is unnecessary.
Set `readinessHost` when the gateway routes the proxied health check by
HTTP host.

```yaml
frontend:
  upstream:
    address: api-gateway.internal:8443
    scheme: https
    readinessHost: app.example.com
    tls:
      serverName: api.internal.example
      caSecretName: frontend-upstream-ca
      clientSecretName: frontend-upstream-client
```

If the chart's default network policies are enabled, allow only the
gateway's network identity to reach the API pods with a deployment-owned
NetworkPolicy. Once the TLS route is ready and any old frontend replicas have
drained, set `networkPolicy.allowDirectFrontendToApi: false` to remove the
chart's direct frontend-to-API allowance.

#### OpenShift Kustomize

Add the following strategic merge patch under `patches` in the deployment
overlay. Create `frontend-upstream-tls` in the frontend namespace with
the PEM files named below. Check that the pod's security context grants
its runtime identity group-read access to the Secret. For server-only TLS,
omit the two client settings and their Secret items.

```yaml
patches:
  - patch: |-
      apiVersion: apps/v1
      kind: Deployment
      metadata:
        name: enterpriseglue-frontend
      spec:
        template:
          spec:
            containers:
              - name: frontend
                env:
                  - name: API_UPSTREAM
                    valueFrom: null
                    value: api-gateway.internal:8443
                  - { name: API_UPSTREAM_SCHEME, value: https }
                  - { name: API_UPSTREAM_TLS_SERVER_NAME, value: api.internal.example }
                  - { name: API_UPSTREAM_TLS_CA_FILE, value: /run/secrets/enterpriseglue-upstream/ca.crt }
                  - { name: API_UPSTREAM_TLS_CLIENT_CERT_FILE, value: /run/secrets/enterpriseglue-upstream/tls.crt }
                  - { name: API_UPSTREAM_TLS_CLIENT_KEY_FILE, value: /run/secrets/enterpriseglue-upstream/tls.key }
                readinessProbe:
                  httpGet:
                    httpHeaders:
                      - { name: Host, value: app.example.com }
                volumeMounts:
                  - { name: upstream-tls, mountPath: /run/secrets/enterpriseglue-upstream, readOnly: true }
            volumes:
              - name: upstream-tls
                secret:
                  secretName: frontend-upstream-tls
                  defaultMode: 0440
                  items:
                    - { key: ca.crt, path: ca.crt }
                    - { key: tls.crt, path: tls.crt }
                    - { key: tls.key, path: tls.key }
```

#### Operations

The Kubernetes manifests use the local
`/_enterpriseglue/frontend-health` endpoint for liveness and the proxied
`/health` endpoint for readiness. Confirm both endpoints and test sign-in,
redirects, and session cookies through the public frontend address. If
mTLS is required for backend access, keep the stock HTTP port private to
the gateway and restrict alternate routes to it.

For renewal, coordinate the gateway and frontend trust bundles. During
a CA change, overlap trust for the old and new issuers until both sides
have switched. Update the mounted files and recreate or roll the frontend
containers so NGINX loads them. Check proxied readiness before removing the
old credentials or trust roots.

To roll back, restore the previous upstream address and network access
before rolling the frontend. Clear the TLS options when restoring HTTP.

### Feature Flags
The UI is gated by `VITE_FEATURE_*` flags (see `frontend/.env.example`), such as:
- `VITE_FEATURE_VOYAGER`
- `VITE_FEATURE_STARBASE`
- `VITE_FEATURE_MISSION_CONTROL`
- `VITE_FEATURE_ENGINES`

## Related Files
- `backend/.env.example`
- `frontend/.env.example`
- `infra/docker/env/examples/docker.default.env.example`
- `infra/docker/env/examples/docker.<db>.env.example`
- `infra/docker/env/examples/production.env.example`
- `infra/docker/env/examples/images.postgres.env.example`
- `infra/docker/env/examples/images.oracle.env.example`
- `infra/docker/env/examples/openshift.env.example`
- `infra/docker/compose/docker-compose.yml`
- `infra/docker/compose/docker-compose.<db>.yml`
- `infra/docker/compose/docker-compose.prod.yml`
- `infra/kubernetes/openshift/kustomize/base/`
- `infra/kubernetes/openshift/kustomize/overlays/{dev,staging,prod}`
- `backend/src/shared/config/index.ts`
- `scripts/db-preflight.sh`
- `dev.sh`
- `down.sh`

## Documentation account gateway

For Helm deployments, enable `cloudDocumentation.enabled`, set its `origin`
to the staging or production documentation origin, and set `secretName` to a
dedicated Kubernetes Secret containing the `gateway-secret` key. The split API
receives the key. Use a new immutable Secret name when rotating the credential.

- `EG_DOCUMENTATION_ORIGIN`: Canonical HTTPS documentation origin, without a path, query or fragment.
- `EG_DOCUMENTATION_GATEWAY_SECRET`: Dedicated 32–512 character API-only secret, also installed on the documentation gateway. It must differ from `JWT_SECRET`.

The integration requires managed pooled Cloud account identity. Unset configuration disables access. Neither variable belongs in frontend runtime configuration. See [the account contract](documentation-account-access.md).

The subscriber gateway can exchange the existing one-time browser grant and
call `GET /api/auth/documentation/subscriber` with the resulting documentation
session and the dedicated gateway credential. The response contains the
current verified email address for subscriber matching.
