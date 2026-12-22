# Deploy Authorization Configuration

Summary: Deployment and CI/CD contract for EnterpriseGlue authorization, identity, and engine configuration bundles.

Audience: Platform engineers, security engineers, and CI/CD maintainers.

Status: **Partially implemented runbook.** API-driven configuration-bundle preview, hash-bound apply, export, apply history, and the `pnpm authz:config` CLI are available. File-based bootstrap validation/apply, optional dev/source-production/published-image/self-host/OpenShift mounts, host-based bootstrap input, Engine Set/runtime-resource materialization receipts, and durable stored-identity replay continuation are available behind disabled-by-default settings. Existing deployments continue to start without a bundle.

### Disposable local Docker validation rehearsal

Run the following from the repository root to validate the mounted-bundle
startup path against a fresh disposable backend and database:

```bash
pnpm run test:config-bootstrap:local
```

The default rehearsal creates a temporary `preview_only` bundle, uses a
separate Docker Compose project and ephemeral Postgres host port, verifies the
sanitized `/ready` bootstrap state, force-recreates the backend, then removes
its containers and volume. It does not modify the active local stack or apply
any configuration records. To rehearse hash-bound startup apply and its
idempotent backend restart against the same disposable database, run:

```bash
pnpm run test:config-bootstrap:local:apply
```

Set `LOCAL_CONFIG_BOOTSTRAP_ENV_FILE` only when the default `.env.docker` is
not the intended local Docker environment.

For the current contracts and verification procedures across authorization,
identity, and engine registration, use the reference and test guides below.
This runbook intentionally lists only operationally supported deployment paths.

Related guides:

- [Configure The Platform Without An Administrator](./configure-platform-headlessly.md)
- [Configure Authorization, Identity, And Engines](./configure-authorization-and-engines.md)
- [Access Governance and Headless Configuration API](../reference/access-governance-and-headless-api.md)
- [Migrate Governance Settings Ownership](./migrate-governance-settings-ownership.md)
- [Collect Access-Governance Deployment Evidence](./collect-access-governance-deployment-evidence.md)
- [Configure Dedicated and Shared Engine Tenancy](./configure-engine-tenancy.md)
- [Docker Compose Deployment](./deploy-docker.md)
- [OpenShift Deployment](./deploy-openshift.md)
- [Deployment Runbook](./deployment-runbook.md)
- [Authorization and Access Control](../architecture/09-oss-authorization-access-control-model.md)

## Recommended Deployment Contract

Support two apply paths that use the same validation and apply services:

1. **Startup bootstrap:** optional JSON or ZIP file, or directory of JSON envelopes, read by the backend after migrations and catalog seeding. Mount the input read-only.
2. **CI/CD API apply (implemented):** recommended for later updates because preview, approval, apply, export, and run status are explicit deployment stages.

Do not make automatic startup apply the default. Existing standalone installations must still start without a bundle.

### Bundle directories

Set `EG_CONFIG_BUNDLE_PATH=/etc/enterpriseglue/config/bundles` for startup, or run
`pnpm authz:config apply ./bundles` against a running instance. Both paths
process top-level `*.json` bundle envelopes in lexical filename order. Use
numeric prefixes to make ordering explicit, for example `01-platform.json`,
`10-engine-a.json`, and `20-engine-b.json`. Each file contains the existing
`bundle` and `files` envelope. Keep an engine and its engine-scoped assignments
in the same bundle as required by the bundle validator.

On a standalone OSS host, directory startup and live apply both use the
default tenant's persistence scope. Before moving an already-applied legacy
single-file bootstrap into a directory, review ownership of its existing
platform-scoped objects. Switching input modes does not migrate them.

Each apply completes its required reconciliation before the next file is
attempted. A failure is recorded for that file and processing continues.
Successful applies stay committed. Startup `validate` mode checks each bundle
against current platform settings without persisting changes.

For hash-bound directory startup, use the SHA-256 of the UTF-8 JSON string
produced by `JSON.stringify` on the ordered array of
`[filename, lowercaseHexSha256OfFileBytes]` pairs. This verifies every filename
and file's exact bytes before any apply. An unverifiable directory fails
before writes. The backend checks the approved per-file hash again before
using each file. Single-file hashes continue to cover that file's exact bytes.

Startup logs report each filename, its bundle key when available, its outcome,
and an issue code on failure. Health and readiness expose the sanitized
aggregate result. For live apply, the CLI prints a JSON summary with one
result per file and exits nonzero if any file failed. Use the apply run ID in
the report to inspect persisted run history. Live failures are reported by
the command and CI run.

Engine bundles may import both `./engines.json` and
`./engine-tenant-mappings.json`. Dedicated entries resolve and persist one
tenant during apply. Shared entries must be resource-aware and begin
fail-closed; mapping rows are source-owned, versioned, re-resolve known
inventory atomically, and schedule bounded reconciliation. Always preview
mapping archives and conflicts before hash-bound apply.

The `v1beta1` manifest may also declare all five platform governance modes in
`bundle.governance`. Include `governanceSettingsOwnership: "config_locked"` when CI/CD must be
the source of truth: Platform Settings renders those controls read-only and the
manual settings API rejects changes. Use `config_warn` when emergency local
edits are permitted but must be reported as drift. A subsequent exact bundle
apply restores the declared values and marks the row `in_sync`. For backward
compatibility, an empty `settings: {}` block in a `v1alpha1` manifest does not
claim the current settings row and does not reset existing portal choices. An
engine-only or identity-only `v1beta1` bundle may omit `governance` entirely
with the same non-claiming behavior.

Administrative bundles may additionally import `platform-settings.json`,
`environment-tags.json`, `git-providers.json`, `email-configurations.json`,
`email-templates.json`, `permissions.json`, `authorization-policies.json`,
`machine-principals.json`, and `external-engine-systems.json`. These families
use the same preview/hash/apply/export lifecycle and section- or object-level
ownership. See [Configure The Platform Without An Administrator](./configure-platform-headlessly.md)
for the complete contract and persistence checks.

The same manifest may independently declare ordinary-user login behavior by
using this object as the top-level `login` value:

<!-- enterpriseglue-config-schema: ConfigBundleLoginPolicySchema -->
```json
{
  "localPassword": "disabled",
  "providerSelection": "progressive"
}
```

Omit `login` when this deployment must leave the current login experience
unchanged. Login policy is diffed as the separate `platform_settings` key
`login-policy`; it does not inherit governance ownership and it never disables
the separate administrator recovery route. For SSO cutover, configure friendly
provider metadata (`displayName`, optional `organization`, `displayOrder`,
`preferred`, and `loginDomains`) and prove `/api/auth/login-methods` before
changing `localPassword` from `auto` or `enabled` to `disabled`.
The recovery gate is not complete until removing the canonical administrator
membership rejects both a concurrent recovery login and the next request or
refresh from an already-open recovery session. Restore only the designated
recovery membership after collecting that evidence.

This bundle contract remains scoped to the canonical single/default OSS
tenant. Native `pooled` tenant creation, membership, placement, discovery
domains, login policy, and identity providers are managed through the tenant
administration REST APIs and, where supported, the portal. Supplying a pooled
tenant id as `tenantKey` or as the expected tenant scope does not route this
platform API to that tenant. See
[Native SaaS Tenancy](../architecture/11-native-saas-tenancy.md#control-ownership-in-the-first-pooled-oss-slice)
for the control-ownership matrix.

Database migration `1700000000105` adds the governance-settings source,
ownership, hash, apply-time, and drift columns non-destructively. Existing
installations retain their current five mode values and begin with
`access_governance_ownership_mode = 'manual'`; no portal setting becomes
configuration-owned until a bundle explicitly declares one of those modes.

Moving those settings to another bundle, returning them to manual ownership,
or retiring their current bundle ownership is a separate preview/hash/apply
workflow. Use the Governance ownership panel or the
`/api/authz/config-bundles/governance-ownership` API family. It updates only
the five settings' provenance and writes an immutable receipt; it never
deletes or transfers engines, roles, assignments, groups, identity
configuration, or deployment targets. See
[Migrate Governance Settings Ownership](./migrate-governance-settings-ownership.md)
for preconditions, exact success criteria, retry behavior, and rollback.

For a Camunda 7 or Operaton mirrored authorization backstop, a bundle may also import
`./engine-backstop-mappings.json`. Each mapping references a bundle-owned
Camunda 7 or Operaton engine (direct or `customer_sidecar`) and an
EnterpriseGlue group, then supplies the native group only through
`nativeGroupIdRef` (`env://`, `file://`, `docker://`, or an approved environment
identifier). Enable `EG_CONFIG_REQUIRE_SECRET_PREFLIGHT=true` for bootstrap
applies so unavailable native-group references fail closed. The bundle,
preview, export, and logs retain only the opaque reference; applying the
mapping encrypts the resolved native group id in persistence. A customer-owned
sidecar authenticates its downstream engine hop independently; that credential
is never a bundle field or EnterpriseGlue secret reference.

## Target Environment Variables

| Variable | Values | Purpose |
| --- | --- | --- |
| `EG_CONFIG_BUNDLE_PATH` | Absolute JSON or ZIP file path, or directory of JSON envelopes | Read-only startup input |
| `EG_CONFIG_BOOTSTRAP_MODE` | `disabled`, `validate`, `apply` | Startup behavior; default `disabled` |
| `EG_CONFIG_EXPECTED_SHA256` | SHA-256 or empty | Verify exact file bytes or the ordered directory digest described above |
| `EG_CONFIG_EXPECTED_TENANT_SCOPE` | `platform` | Required target scope for OSS bootstrap apply; it is a fail-closed assertion, not a native pooled-tenant selector |
| `EG_CONFIG_FAIL_CLOSED` | `true`, `false` | Keep readiness false when configured bootstrap validation/apply fails; production default `true` |
| `EG_CONFIG_REQUIRE_SECRET_PREFLIGHT` | `true`, `false` | Require all bundle secret references to be available before configured startup validation or apply; default `false` |
| `EG_CONFIG_SECRET_PROVIDER` | `env`, `file`, `docker` | Resolve secret references without placing secret values in bundles |
| `EG_CONFIG_SECRET_FILE_ROOT` | Absolute directory | Required allowed root for `file://`; optional `docker://` mount root (defaults to `/run/secrets`) |
| `EG_CONFIG_MAX_BYTES` | Positive integer | Bundle upload/read size limit |

Names are target contracts and must be added to shared configuration validation, backend `.env.example`, Docker/OpenShift templates, configuration reference, and configuration matrix together.

Implemented now: shared configuration validation, backend `.env.example`, file-size/hash validation, `validate`/`apply` startup modes, production fail-closed default, optional Docker/OpenShift mounts, and sanitized health/readiness bootstrap status. Each successful apply receipt reports completed Engine Set/runtime-resource materialization counts; stored identity replay continuation is durable and can be awaited by CI.

## Startup Ordering

The backend startup sequence must be:

```text
load process environment
-> connect database
-> run schema migrations
-> seed immutable permission/action/system-role catalog
-> validate optional mounted bundle
-> optionally preflight opaque secret-reference availability
-> preview and apply only when bootstrap mode is apply
-> materialize affected Engine Sets and runtime resources
-> record reconciliation counts in the apply receipt
-> synchronously drain config-affected stored identity snapshot replay within a bounded startup budget
-> defer live external-directory synchronization to its dedicated scheduled workflow
-> publish config status
-> become ready
```

`/health` is the liveness/diagnostic endpoint. `/ready` is the readiness endpoint and returns `503` when bootstrap configuration has failed. If any bundle failed, production fail-closed mode stops startup after the full directory is attempted and before the server listens. Non-fail-closed mode preserves `/health` diagnostics while keeping `/ready` false.

Both JSON endpoints expose only the bounded bootstrap mode/status, bundle or verified directory hash, reconciliation and secret-preflight enums, and a stable issue code with generic operator-safe text. They never return bundle contents, file paths, object keys, provider identifiers, secret references, or raw exceptions. `/metrics` exposes the same state as three dependency-free Prometheus metrics without the hash: `enterpriseglue_config_bootstrap_ready`, `enterpriseglue_config_bootstrap_applied`, and `enterpriseglue_config_bootstrap_info`.

When bootstrap mode is `apply`, the persisted configuration apply-run receipt gains a `bootstrap` object after required startup reconciliation finishes or fails. This keeps the deployment receipt correlated to the canonical hash while preserving the same sanitized status contract; the Configuration Bundles UI displays that startup outcome in recent runs and run details.

### Restarting after a backend upgrade

Startup identifies each mounted file by its SHA-256 digest. The preview's
`canonicalHash` also reflects compiler defaults and can change between
releases. For example, 0.47.0 supplied `allowVerifiedEmailLinking: false`
when a provider omitted it. Version 0.48.0 preserves that omission and also
distinguishes an explicit engine registration policy from an omitted one.

On restart, the backend validates the file, checks secret availability and
verifies the target scope again. If the preview changed, only the startup
service can reuse a successful, fully reconciled receipt for the same file,
tenant scope, bundle key and API version. This preserves the original
preview and persisted settings. It does not apply the new defaults.
Each file in a mounted directory has its own receipt.

Preserve the original receipts during upgrades. A conflicting, incomplete
or failed receipt cannot authorize replay across different previews.
Changes to the mounted bytes require the normal review and apply process.
API and CLI requests still require a matching canonical hash on retry.

Runtime authorization never reads the mounted JSON files directly.

## Docker Compose Changes

Add an optional Compose override instead of forcing config mounts into every deployment:

```text
infra/docker/compose/docker-compose.config-bundle.yml
```

Implemented Compose override mount:

```yaml
services:
  backend:
    volumes:
      - ${EG_CONFIG_BUNDLE_HOST_PATH}:/etc/enterpriseglue/config/bundle.json:ro
      - ${EG_CONFIG_SECRETS_HOST_PATH:-./.local/enterpriseglue-config-secrets}:/var/run/secrets/enterpriseglue:ro
    environment:
      EG_CONFIG_BUNDLE_PATH: /etc/enterpriseglue/config/bundle.json
```

Enable it only for an explicit bootstrap deployment:

```bash
EG_CONFIG_BUNDLE_HOST_PATH=./config/enterpriseglue.json \
EG_BACKEND_ENV_FILE=./.local/docker/env/production.env \
docker compose --project-directory . \
  --env-file ./.local/docker/env/production.env \
  -f infra/docker/compose/docker-compose.prod.yml \
  -f infra/docker/compose/docker-compose.config-bundle.yml up -d
```

Required changes:

- [x] ✅ Update `dev.sh`, production/image startup scripts to include the override only when a host bundle path is configured. `EG_CONFIG_BUNDLE_HOST_PATH` selects the Compose overlay; the default local start remains unchanged.
- [x] ✅ Add disabled-by-default bootstrap variables to every Docker/OpenShift environment example and the configuration reference/matrix.
- [x] ✅ Ensure backend production images can read `/etc/enterpriseglue/config` as a non-root user. The production image creates and grants the projection directory to the Chainguard runtime user.
- [x] ✅ Keep secret files in a separate read-only mount with stricter permissions; never put them in the config bundle volume. The optional Compose overlay mounts the bundle file and secret directory independently as read-only paths.
- [x] ✅ Add health/readiness output for bundle status, hash, local materialization state, and required stored-identity replay state without exposing configuration contents. Logs, bounded Prometheus gauges/info labels, OpenAPI, and persisted apply-run deployment receipts use the same sanitized status contract.
- [x] ✅ Test paths containing spaces, missing mounts, read-only mounts, invalid JSON, wrong hash, unresolved secret refs, and restart idempotency. The Docker harness preserves quoted bundle paths and rejects a missing mount before startup; the overlay contract keeps bundle and secrets read-only and separate. Bootstrap coverage fails closed for malformed JSON, hash mismatch, and unavailable secret references, and proves restart idempotency uses the same hash-bound key.

## OpenShift And Kubernetes Changes

Use separate resources:

- ConfigMap or read-only projected volume for non-secret bundle files.
- Secret or external secret provider for secret values referenced by the bundle.
- Deployment environment variables for bootstrap policy and expected hash.

Required changes:

- [x] ✅ Add an optional config-bundle ConfigMap/projected-volume component to the Kustomize base.
- [x] ✅ Add dev/staging/prod patches that can enable or omit the bundle mount independently. The reusable `config-bundle` component is omitted by development and included by staging/production overlays.
- [x] ✅ Extend `runtime-secret.example.yaml` only with secret values and secret-provider configuration, never bundle JSON containing secrets.
- [x] ✅ Extend `configmap.yaml` with non-secret bootstrap settings.
- [x] ✅ Update the OpenShift deployment script to create/apply the bundle ConfigMap before backend rollout when enabled.
- [x] ✅ Include bundle hash annotations in the backend pod template so an intended bundle change triggers rollout.
- [x] ✅ Apply runtime Secret/ConfigMap values before the bundle hash triggers rollout, and reject bundle bootstrap against the mountless `dev` overlay.
- [x] ✅ Complete readiness gating for migrations, catalog seed, config apply, and all required reconciliation. A bootstrap apply drains only its own durable stored-identity replay tasks before the server listens, bounded to 100 continuation pages of 500 identities. Initial failure, retry deferral, cancellation, or budget exhaustion fails bootstrap and keeps `/ready` at `503`; unrelated API-apply tasks remain background work. Live LDAP/directory synchronization remains intentionally scheduled rather than a startup dependency.
- [x] ✅ Define failed-rollout behavior that leaves the previous ReplicaSet available when the new bundle fails closed. The backend Deployment uses a zero-unavailable rolling update and a five-minute progress deadline; the deploy command reports the failing deployment without automatic rollback or ReplicaSet deletion. Inspect sanitized readiness diagnostics, restore the previous reviewed image/configuration input, and rerun the deployment.

The OpenShift deploy script now validates the rendered overlay before mutation, injects the verified bundle path/hash into the runtime ConfigMap before triggering rollout, and supports either environment-created Secrets or pre-existing controller-managed Secrets via `OPENSHIFT_SECRET_SOURCE=external`. The External Secrets Operator example targets the exact `enterpriseglue-secrets` and `enterpriseglue-config-secrets` names consumed by the deployment.

## CI/CD Apply Flow

The repository's release evidence is defined by
`test/authz/deployment-evidence-matrix.json`, not by an informal checklist.
Run `pnpm run test:deployment-evidence:pr` for the contract gate or
`pnpm run test:deployment-evidence:local` for every locally reproducible
emulator and container lane. Real OpenShift failed-rollout retention remains a
separate protected environment receipt. See
[Collect Access-Governance Deployment Evidence](./collect-access-governance-deployment-evidence.md).

The implemented API-driven pipeline stages are:

```text
schema validate
-> static secret/reference policy checks
-> environment preview
-> human or policy approval for high-risk changes
-> apply exact preview correlation id + bundle hash
-> wait for reconciliation
-> smoke-test representative personas and engine connections
-> archive receipt and sanitized diff
```

Machine access uses a dedicated API client with the `config:bundle:manage`
scope and a platform-scoped role granting the required bundle permissions.
Issue and rotate the reveal-once machine token through the deployment secret
store.

### Create A Least-Privilege Configuration Client

1. In **Platform Settings > Access Control > API clients**, create an API client with only **Configuration bundles** selected.
2. In **Role Library**, create a platform-scoped custom role with
   `platform:config-bundles:preview`, `platform:config-bundles:apply`, and
   `platform:config-bundles:view` for preview, apply, and reconciliation
   status respectively. Add `platform:config-bundles:export` if the client
   also needs to export bundles.
3. In **Assignments**, assign that role to the API client at platform scope.
4. Store the reveal-once token as the target GitHub Environment's `ENTERPRISEGLUE_CONFIG_TOKEN` secret. Record its prefix, owner, target environment, and rotation date outside the bundle.
5. Revoke or rotate the token immediately after a suspected leak. A client without the scope, without the RBAC role assignment, or after revocation cannot preview, apply, export, or read bundle history.

Use the repository CLI:

```bash
# All commands require a backend base URL without a trailing slash and a
# non-human bearer token. JSON output is suitable for CI artifacts.
export ENTERPRISEGLUE_API_URL="https://enterpriseglue.example"
export ENTERPRISEGLUE_API_TOKEN="$EG_CONFIG_TOKEN"
# Set a stable key for one CI run. Reusing it with different bundle input is rejected.
export ENTERPRISEGLUE_CONFIG_IDEMPOTENCY_KEY="release-2026-07-13-001"
# The live OSS configuration API targets the default tenant.
export ENTERPRISEGLUE_CONFIG_EXPECTED_TENANT_SCOPE="tenant-default"
# Optional: none skips stored snapshots, preview reports bounded membership
# changes without replaying snapshots, and apply performs the bounded replay.
export ENTERPRISEGLUE_CONFIG_IDENTITY_RECONCILIATION_MODE="apply"

# Optional: continue truncated stored identity snapshot replay pages in the
# backend after the bundle request has completed. Disabled by default.
export CONFIG_BUNDLE_IDENTITY_REPLAY_INTERVAL_MS="60000"
export CONFIG_BUNDLE_IDENTITY_REPLAY_RUN_ON_START="false"
export CONFIG_BUNDLE_IDENTITY_REPLAY_MAX_TASKS="10"
export CONFIG_BUNDLE_IDENTITY_REPLAY_PAGE_LIMIT="500"

# Validates the local JSON and performs the server-side preview. Exit code 2
# means the bundle was rejected by preview validation.
pnpm authz:config validate ./enterpriseglue-config.json

# Produces the canonical preview, including its hash. This has no side effects.
pnpm authz:config preview ./enterpriseglue-config.json

# Repeats preview and applies using the canonical hash returned by that exact
# preview. Do not modify the file between preview approval and this command.
pnpm authz:config apply ./enterpriseglue-config.json

# Apply every bundle in a directory to the running backend.
pnpm authz:config apply ./bundles

# Wait for any durable stored-identity replay continuation created by an apply.
# Default timeout is five minutes; both values are milliseconds.
ENTERPRISEGLUE_CONFIG_RECONCILIATION_TIMEOUT_MS=300000 \
ENTERPRISEGLUE_CONFIG_RECONCILIATION_POLL_MS=1000 \
pnpm authz:config wait <apply-run-id>

# Exports the server-side state owned by a previously applied bundle.
pnpm authz:config export acme-platform-authz
```

### Verify A Dedicated Engine Round Trip Locally

Before promoting a dedicated-engine bundle, exercise the same lifecycle against
a disposable local Docker installation:

1. Declare the engine with a stable `engine.*` key, `tenancy.mode` set to
   `dedicated`, an explicit tenant reference, and an opaque credential
   reference. Use `config_locked` when the bundle must remain authoritative.
2. Preview and diff the bundle. Apply only the exact canonical preview hash and
   include every acknowledgement returned by the diff.
3. Export the same bundle key. Confirm that the exported engine retains the
   stable engine key, dedicated tenant reference, and ownership mode without
   exposing credential values.
4. Preview and reapply the export with a new idempotency key. A stable
   round trip reports zero creates, updates, and archives and retains the same
   engine ID.
5. To remove the config-owned engine, preview the same authoritative bundle
   with an empty `engines` array, review the archive acknowledgement, and apply
   that exact preview. A final export must contain no active engine from the
   removed declaration.

The repository automates this procedure with:

```bash
pnpm run test:engine-tenancy:provisioning-journeys:local
```

The guarded runner accepts localhost only, uses disposable seeded credentials,
and removes the generated engine, apply history, reconciliation tasks, and
audit fixtures. Its configuration journey is administrator-session evidence;
the protected CI test remains separate and must use a least-privilege machine
client as described above.

### Verify A Shared Engine And Mapping Round Trip Locally

Use this sequence before promoting a centralized shared-engine bundle:

1. Apply a bundle containing one dedicated engine and one shared,
   resource-aware engine, but no shared mappings. Use stable `engine.*` keys,
   opaque secret references, and `config_locked` ownership.
2. Reapply the exact bundle with a new idempotency key. Confirm it is a no-op
   and both engine IDs remain stable.
3. Reconcile both engines. Confirm the dedicated inventory inherits its owning
   tenant, while the shared inventory remains `incomplete`, reports unmapped
   resources, and exposes no runtime resources.
4. Add `engine-tenant-mappings.json` with one source-owned mapping for each
   external runtime tenant ID. Preview and diff, then apply the exact canonical
   hash and all required acknowledgements.
5. Reconcile the shared engine again. Confirm it becomes `ready`, diagnostics
   report no unmapped or conflicting resources, and both runtime tenant
   segments resolve to the intended EnterpriseGlue tenant.
6. Apply an empty authoritative engine and mapping declaration. Confirm both
   engines and both mapping rows are archived and cannot reappear through
   reconciliation. Reapply the former logical engine key once, confirm the
   replacement receives a new stable engine ID, then remove it again.

`pnpm run test:engine-tenancy:provisioning-journeys:local` automates this
Journey 6 configuration round trip and the equivalent manual UI and external
API shared lifecycles. Journeys 7–14 then repeat tenant resolution, fine-grained
access, transition, credential rotation, and non-resurrection through all three
channels. The runner resolves a disposable `E2E_ENGINE_PASSWORD` only inside
the local backend container and never writes its value to the bundle or
evidence. A release candidate is complete only when the resulting
`provisioning-journeys.json` reports 14/14 journeys and 30/30 required channel
executions on the same clean commit.

The CLI calls the same backend APIs used by the UI. It never connects directly to the database. `apply` sends the server-produced canonical hash as `expectedPreviewHash`, so stale or altered bundles fail closed. Set `ENTERPRISEGLUE_CONFIG_IDEMPOTENCY_KEY` for CI retries: a completed matching apply returns its original receipt, while reusing the key with different bundle input is rejected. The CLI returns `64` for invalid invocation, `2` for preview validation failure, and `1` for API, I/O, or transport failures.

Before promoting a bundle workflow or backend image, run the focused contract
suite from the repository root:

```bash
pnpm test:authz-refactor
```

The aggregate is organized into three independently runnable, local-safe lanes.
Its runner loads non-secret loopback-only test configuration and clears inherited
database settings first, so unit and contract imports cannot accidentally use a
self-hosted database:

| Lane | Command | Covers |
| --- | --- | --- |
| Identity | `pnpm test:authz:identity` | Provider-neutral contracts, provider routes, serialized legacy sign-in compatibility, persistence/key invariants, mapping matrix, and protocol mocks. |
| Configuration | `pnpm test:authz:config` | Bundle schema/preview/apply/export, deployment manifests, CI contract, documentation, secret boundaries, ownership, and engine import. |
| Runtime authorization | `pnpm test:authz:runtime` | Action/route inventory, assignment targets, group/resource identities, runtime/deployment lineage, engine connection resolution, and deployment eligibility. |

`test:authz-refactor` first checks that this composition still contains every
focused check exactly once, then runs the lanes in that order. They are
deterministic local contracts; they do not require a deployed identity provider,
browser lifecycle environment, or LDAP container. Run those opt-in boundaries
separately with `pnpm test:identity:browser` and `pnpm test:identity:ldap`.

For an end-to-end check of an already-running local stack, use the guarded login
smoke below. It rejects non-local URLs, missing credentials, an unreachable
frontend, and a missing Playwright browser instead of silently skipping. Supply
a disposable local account through your shell or secret manager; the runner does
not seed, modify, or print its credentials.

```bash
E2E_USER='local-admin@example.test' \
E2E_PASSWORD='your-local-password' \
PLAYWRIGHT_BASE_URL='http://localhost:5173' \
pnpm test:authz:local-smoke
```

This local-only lane verifies sign-in, Access Control navigation, and the
authorized Runtime Resources, SSO Engine Assignments, and Effective Access tab surfaces. The
narrower `test:authz:local-login` and
`test:authz:local-access-control` commands remain available for targeted
reruns.

The Access Control smoke also evaluates one catalog platform permission for the
authenticated local administrator through the Effective Access UI. It is local
evaluator evidence only; customer production acceptance still requires a
representative provider sign-in plus scoped allow, sibling/cross-tenant deny,
and revocation evidence from that environment.

The repository also includes a manually dispatched GitHub Actions workflow at `.github/workflows/config-bundle.yml`. Before using it, create a protected GitHub Environment for each target and configure:

- `ENTERPRISEGLUE_API_URL` as an Environment variable;
- `ENTERPRISEGLUE_CONFIG_TOKEN` as an Environment secret for the configuration API client described above;
- `ENTERPRISEGLUE_CONFIG_EXPECTED_TENANT_SCOPE` as an Environment variable
  (`tenant-default` for the live OSS API; startup uses `platform`);
- `identity_reconciliation_mode` is selected on workflow dispatch: `apply` is backward-compatible default behavior, `preview` records bounded stored-snapshot impact without replaying snapshots, and `none` skips that replay;
- required reviewers for environments that permit `apply`.

The workflow uses `--summary` to print corrective actions to stderr and keep
the JSON artifact on stdout. Preview and apply both report compatibility
warnings. For a provider that omits its email linking policy, the CLI also
requests a read-only diff for the selected tenant and compares its preview
hash. Set `fail_on_warning` to stop before applying any file when a
compatibility warning is present. See the [diagnostic codes and remediation
steps](../reference/configuration-bundle-diagnostics.md).

When a bounded API `apply` replay is truncated, EnterpriseGlue records one durable continuation task per affected provider. Enable `CONFIG_BUNDLE_IDENTITY_REPLAY_INTERVAL_MS` on the backend to continue those pages. Startup bundle applies instead drain only the new apply run before readiness, within a 100-page/500-identity-per-page budget. The worker leases each task, cancels stale queued work when a newer bundle supersedes the same provider, and retries transient failures with capped exponential backoff. Inspect continuation state from the apply-run details in Platform Settings or `GET /api/authz/config-bundles/runs/{id}/identity-replay-tasks`.

For live bundles that queue engine or runtime-resource materialization, enable
`CONFIG_BUNDLE_RUNTIME_RECONCILIATION_INTERVAL_MS` on the backend worker.
The CLI waits up to `ENTERPRISEGLUE_CONFIG_RECONCILIATION_TIMEOUT_MS` per
bundle for its queued work before reporting the result.

Set `bundle_path` to a tracked JSON file or directory. Dispatch `preview` against an immutable reviewed commit SHA, inspect the uploaded JSON report, then dispatch `apply` for that same SHA. The workflow requires the literal `APPLY` confirmation, serializes runs per environment, and uploads the per-bundle report even if an apply fails. Directory apply polls both identity replay and runtime reconciliation when they are queued. Each apply includes the GitHub repository, immutable revision, workflow name, and run ID in the persisted audit event alongside the authenticated API-client identity.

The corresponding authenticated routes are:

```text
POST /api/authz/config-bundles/preview
POST /api/authz/config-bundles/diff
POST /api/authz/config-bundles/apply
GET  /api/authz/config-bundles/runs
GET  /api/authz/config-bundles/export?bundleKey=<key>
```

Required behavior:

- [x] ✅ Require an explicit expected tenant scope for CLI applies and protected CI runs; the API rejects a mismatch with the authenticated scope. In this OSS release the bundle route is platform/default-scoped, including when native pooled tenancy is enabled. GitHub Environment protection binds the target environment and its credentials.
- [x] ✅ Add persisted tenant-scoped idempotency keys. A matching completed apply replays its receipt; a key reused for other bundle input or an unfinished/failed run is rejected.
- [x] ✅ Require the server-generated canonical preview hash on apply; the apply service rejects an altered or stale bundle.
- [x] ✅ Allow apply callers to select `none`, `preview`, or bounded `apply` replay for affected stored identity snapshots. Replay starts after the config database transaction commits; normal source-scoped cleanup for changed or disabled config mappings remains part of that transaction.
- [x] ✅ Persist provider/cursor continuation tasks for truncated config-apply replay pages and process them through an explicitly enabled, leased backend worker with retry backoff and apply-run diagnostics.
- [x] ✅ Print sanitized machine-readable preview, apply, and export responses suitable for CI artifacts.
- [x] ✅ Return distinct exit codes for validation (`2`), authorization (`3`), conflict (`4`), reconciliation (`5`), and transport/server failures (`6`). Usage errors return `64`.
- [x] ✅ Sanitize all configuration CLI stdout/stderr before GitHub Actions or other CI systems can archive it. Access tokens, provider secrets and references, engine credentials, certificates, LDAP bind values, and customer peer tokens are redacted defensively even if an upstream response is malformed.

## Database Migrations And Compatibility

Migrations must complete before config validation/apply. The migration set includes canonical role assignments, external identities, provider-neutral mappings, config ownership/run history, runtime resources, engine connection mode, deployment lineage, and related indexes.

Because this is a greenfield refactor, there is no production legacy-data backfill requirement. The deployment still needs startup ordering and schema-version checks so an old backend cannot apply a new bundle schema and a new backend cannot run against an old database schema.

## Secrets

Bundles contain references only. Supported initial reference forms should be narrowly defined, for example:

```text
env://OIDC_CLIENT_SECRET
file:///var/run/secrets/enterpriseglue/oidc-client-secret
docker://oidc-client-secret
```

`env://NAME` references remain environment-backed. File-backed references use `file://` only when `EG_CONFIG_SECRET_PROVIDER=file` and `EG_CONFIG_SECRET_FILE_ROOT` are configured; paths outside that root are rejected. Docker references use the bounded `docker://<secret-name>` form only when `EG_CONFIG_SECRET_PROVIDER=docker`; they resolve only to a direct file under `/run/secrets` (or the configured mount root), so paths, URLs, and traversal are rejected. Kubernetes/OpenShift projected secrets continue to use `file://` with their explicit projected-secret root. External secret-manager adapters, including Vault, remain extensions. All resolution goes through the shared `SecretResolver` and returns redacted diagnostics.

Set `EG_CONFIG_REQUIRE_SECRET_PREFLIGHT=true` when a configured bootstrap must
prove that every referenced `env://`, `file://`, or `docker://` secret is available before it
is considered valid. This is opt-in so existing standalone deployments and
validation-only bundle workflows keep their current behavior. For `apply`, the
service binds the write to the same status-only availability hash so a secret
that disappears after preflight fails the apply rather than creating a partial
authorization configuration.

Customer-sidecar downstream peer tokens are never EnterpriseGlue secret references because EnterpriseGlue must not receive them.

### Docker Compose Secret Reference Example

The optional Compose overlay uses the following file-secret mount contract. The
API/CLI path remains available when configuration should be applied separately
from backend startup.

```yaml
services:
  backend:
    environment:
      EG_CONFIG_SECRET_PROVIDER: file
      EG_CONFIG_SECRET_FILE_ROOT: /var/run/secrets/enterpriseglue
    volumes:
      - ${EG_CONFIG_SECRETS_HOST_PATH:?set-a-private-secret-directory}:/var/run/secrets/enterpriseglue:ro
```

For a Compose-managed Docker secret, mount the secret at the exact name used by
the reference. Keep the source name separate from the mount target so a bundle
can remain stable across environments:

```yaml
services:
  backend:
    environment:
      EG_CONFIG_SECRET_PROVIDER: docker
      EG_CONFIG_SECRET_FILE_ROOT: /run/secrets
    secrets:
      - source: oidc_client_secret_source
        target: oidc-client-secret
        mode: 0444
secrets:
  oidc_client_secret_source:
    file: ./private/oidc-client-secret
```

The matching bundle field is `"clientSecretRef": "docker://oidc-client-secret"`.
`docker://` accepts one portable secret-name segment only; it cannot refer to a
host path or another URL.

The bundle would refer to a file without including its value:

<!-- enterpriseglue-config-schema: ConfigIdentityProviderSchema -->
```json
{
  "key": "identity.oidc.production",
  "type": "oidc",
  "enabled": true,
  "authenticationMode": "direct",
  "sync": {
    "triggers": ["login"],
    "requiredForLogin": true,
    "incompleteEntitlements": "fail_closed",
    "connectorCapability": "claim_only",
    "scheduled": false
  },
  "oidc": {
    "issuerUrl": "https://identity.example.com",
    "clientId": "enterpriseglue-production",
    "clientSecretRef": "file:///var/run/secrets/enterpriseglue/oidc-client-secret",
    "callbackUrl": "https://enterpriseglue.example/api/auth/identity/callback",
    "scopes": ["openid", "profile", "email", "groups"],
    "groupClaim": "groups"
  }
}
```

Keep the host secret directory outside the source repository and outside the non-secret config-bundle mount. Run the backend as a non-root user with read-only access to only the required files.

### OpenShift Secret Reference Example

Keep secret bytes in an OpenShift `Secret`, then mount individual keys at the same read-only path used by the bundle reference. The deployed ConfigMap bundle and Secret projection remain separate resources.

```yaml
apiVersion: v1
kind: Secret
metadata:
  name: enterpriseglue-config-secrets
type: Opaque
stringData:
  oidc-client-secret: replace-through-external-secret-management
---
apiVersion: apps/v1
kind: Deployment
spec:
  template:
    spec:
      containers:
        - name: backend
          env:
            - name: EG_CONFIG_SECRET_PROVIDER
              value: file
            - name: EG_CONFIG_SECRET_FILE_ROOT
              value: /var/run/secrets/enterpriseglue
          volumeMounts:
            - name: config-secrets
              mountPath: /var/run/secrets/enterpriseglue
              readOnly: true
      volumes:
        - name: config-secrets
          secret:
            secretName: enterpriseglue-config-secrets
            defaultMode: 0444
```

Use External Secrets, Sealed Secrets, or the organization's managed secret operator to create the `Secret`; do not commit the literal `stringData` value. CI bundle exports, previews, apply receipts, logs, audits, and OpenAPI responses must contain only the reference URI.

## Readiness And Observability

`/health` and `/ready` expose one sanitized bootstrap object containing mode,
status, canonical file hash, reconciliation state, secret-preflight state, and a
stable generic issue code. `/ready` returns `503` after a non-fail-closed failure
or while required startup reconciliation has not completed.

Startup logs use the same object without raw exceptions or configuration
identifiers. Apply-run receipts persist the final object. `/metrics` publishes
`enterpriseglue_config_bootstrap_ready`,
`enterpriseglue_config_bootstrap_applied`, and
`enterpriseglue_config_bootstrap_info`; labels are bounded enums and deliberately
omit the hash.

## Rollback

Rollback uses the previous known-good bundle through preview/apply. Do not restore only JSON files and assume runtime state changes automatically.

Deployment rollback sequence:

1. Select the previous application image and compatible bundle version.
2. Preview the previous bundle against current state.
3. Review source-owned removals and role/assignment impact.
4. Apply with a new idempotency key.
5. Wait for reconciliation and readiness.
6. Verify break-glass admin issuance and immediate open-session revocation after
   canonical administrator membership removal, then verify representative
   users, engines, targets, Mission Control, and deployment eligibility.

Normal rollback never deletes manual, API, identity-provider, or system-owned records because they are absent from the config bundle.

Governance ownership rollback is also a new forward operation. Preview and
apply a transfer back to the prior bundle, or release the settings to manual
ownership. Reuse an idempotency key only when retrying the identical preview;
the previous ownership receipt remains available for audit.

## Documentation And Artifact Update Matrix

| Artifact | Required update |
| --- | --- |
| `backend/.env.example` | Add target bundle, drift, fail-closed, and secret-provider settings |
| Docker env examples | Add disabled-by-default settings and optional host mount path |
| Compose files and scripts | Add optional read-only bundle/secret mounts and startup selection |
| Production Dockerfile | Ensure non-root readable config path and no bundle baked into image |
| OpenShift ConfigMap/Kustomize | Add optional bundle projection and hash-triggered rollout |
| OpenShift runtime Secret | Add secret-provider values only |
| OpenShift deploy script | Validate/apply config resources and wait for readiness |
| `docs/reference/configuration*.md` | Document every environment setting and default |
| `docs/how-to/auth-sso.md` | Replace provider-specific-only flow with provider-neutral OIDC/SAML/LDAP setup and group mappings |
| Docker/OpenShift deployment guides | Document mount, first apply, update, readiness, and rollback |
| Deployment runbook | Add preview/apply/reconcile/rollback and lockout recovery |
| Security hardening | Add secret refs, endpoint SSRF/TLS policy, config API scopes, and audit redaction |
| Troubleshooting | Add validation, drift, reconciliation, provider, central-engine filtering, and sidecar transport diagnostics |
| OpenAPI | Document config, identity, engine connection, status, and reconciliation routes |

## End-To-End Test Matrix

- [x] ✅ Docker dev, production build, and built-image deployment with no bundle. The no-bundle container lane and built-image smoke prove startup remains backward compatible when bootstrap is disabled.
- [x] ✅ Docker deployment with a valid mounted bundle and restart idempotency. The isolated `test:config-bootstrap:local:apply` rehearsal mounts an additive bundle into a disposable Docker stack, verifies the sanitized readiness status, recreates the backend, and verifies the same startup state before removing the stack.
- [x] ✅ Docker fail-closed behavior for invalid bundle, hash mismatch, and unresolved secret. The isolated `test:config-bootstrap:local:fail-closed` rehearsal starts each malformed, hash-mismatched, and unavailable-secret case separately and requires the backend to remain unready while emitting only its stable sanitized diagnostic.
- [x] ✅ Local dedicated-engine configuration round trip through preview, apply, export, no-op reapply, acknowledged authoritative removal, and sanitized cleanup.
- [x] ✅ OpenShift ConfigMap, Secret-reference, read-only mount, readiness, and rollout-retention manifests render and pass local contract tests. Real cluster execution remains the external item below.
- [ ] ⬜ Real OpenShift rollout proves an invalid fail-closed bundle leaves the prior healthy ReplicaSet available.
- [x] ✅ Local/CI preview, apply, reapply, failure safety, idempotency, drift handling, and sanitized receipts are covered by the configuration-bundle and deployment-evidence lanes.
- [x] ✅ Standalone, OIDC/Entra-compatible OIDC, SAML, LDAP, multiple-provider, and standalone-to-SSO behavior are covered by contract, emulator, and browser lanes.
- [x] ✅ Distributed, centralized/shared, externally registered, and customer-sidecar Operaton engine scenarios are covered by contract and disposable-container lanes.
- [x] ✅ Governance ownership transfer/release/retire changes only the five settings' provenance, preserves managed and manual records, rejects stale previews, and writes an idempotent receipt.
- [x] ✅ Manual records survive ordinary config apply and failed-apply rollback unless their own source-scoped lifecycle was explicitly previewed.
- [x] ✅ Config-owned drift follows `report`, `fail`, and `reconcile` behavior.
- [x] ✅ Secret/token canaries are absent from exported bundles, API responses, logs, audits, CLI output, and retained CI artifacts.
