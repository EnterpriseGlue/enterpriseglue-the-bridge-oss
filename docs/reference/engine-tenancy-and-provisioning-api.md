# Engine Tenancy and Provisioning API

Summary: Developer contract for dedicated/shared engine provisioning and tenant
reference resolution.

Audience: Backend developers, enterprise-plugin implementers, API integrators,
and security reviewers.

Status: Manual and external create/update tenancy contracts, tenant mapping
administration, diagnostics, and runtime reconciliation are implemented.
Classification, topology transition APIs, and configuration-owned mapping
reconciliation are implemented.

Engine tenancy and inventory are independent from SSO/access authority. See
[Access Governance and Headless Configuration API](./access-governance-and-headless-api.md)
for Platform Settings, read-only UI behavior, and headless bundle ownership.

## Request Contract

External registration requires an explicit `tenancy` object; omission is
rejected with HTTP 400 before an engine is read or written. Manual portal/API
create may omit `tenancy` for the documented compatibility behavior: the
server persists the authenticated request tenant, or `tenant-default` for a
`single`-mode OSS request with no tenant context. Native pooled tenant routes
require resolved context and never replace a missing tenant with the default.
A normal manual update may omit tenancy and cannot change topology; use the
acknowledged transition workflow for a dedicated/shared topology change.

Dedicated in the authenticated request tenant:

<!-- enterpriseglue-config-schema: EngineTenancyConfigurationSchema -->
```json
{
  "mode": "dedicated",
  "tenantRef": { "type": "request_context" }
}
```

Dedicated in the installation default tenant:

<!-- enterpriseglue-config-schema: EngineTenancyConfigurationSchema -->
```json
{
  "mode": "dedicated",
  "tenantRef": { "type": "default" }
}
```

Dedicated using a deployment-specific stable reference:

<!-- enterpriseglue-config-schema: EngineTenancyConfigurationSchema -->
```json
{
  "mode": "dedicated",
  "tenantRef": { "type": "key", "key": "tenant.team-a" }
}
```

Shared:

<!-- enterpriseglue-config-schema: UpdateEngineRequestSchema -->
```json
{
  "runtimeAccessScope": "resource_aware",
  "tenancy": {
    "mode": "shared",
    "mappingStrategy": "engine_tenant_id",
    "unmappedPolicy": "deny"
  }
}
```

`unmappedPolicy` can only be `deny`. Shared creation stores an incomplete,
quarantined engine until mapping administration and runtime reconciliation are
completed. HTTP 201 does not mean a shared engine is authorization-ready.

## Engine Inventory Contract

`GET /engines-api/engines` is authorization filtered. With no query parameter,
it is safe for runtime selectors: an unresolved shared engine is absent until
the caller can see at least one resolved runtime resource.

The Engines administration page uses:

```text
GET /engines-api/engines?includeManageableShared=true
```

This explicit mode may additionally return an unresolved shared engine only
when the caller has `engine:edit` for that exact engine. It does not change
runtime-resource visibility, tenant mapping resolution, or downstream engine
transport authorization. The only accepted values are the strings `true` and
`false`; unknown query fields and other values return HTTP 400.

## Manual API Lifecycle

### Connection policy

The authenticated settings endpoint returns `engineConnectionPolicy`. A
platform administrator can update it through `PUT /api/admin/settings`.
Configuration bundles use `platformSettings.deployment.engineConnectionPolicy`.
Omitting the field in a bundle preserves the installed policy. The deployment
section's ownership rules apply.

Both lists default to all supported values. Each must contain at least one
unique option. Order has no effect on the selection. The following update
permits only customer gateways or sidecars with bearer or OAuth credentials.

<!-- enterpriseglue-config-schema: UpdatePlatformSettingsRequest -->
```json
{
  "engineConnectionPolicy": {
    "connectionModes": ["customer_sidecar"],
    "authTypes": ["bearer", "oauth2-client-credentials"]
  }
}
```

| Field | Supported values | Additional constraints |
| --- | --- | --- |
| `connectionModes` | `direct`, `customer_sidecar` | Direct connections need a method with credentials. |
| `authTypes` | `basic`, `bearer`, `oauth2-client-credentials`, `none` | `none` requires a customer gateway or sidecar. Manual and external API registrations also require separate approval for credentialless access. |

Manual and external registration requests default to `direct` and `basic`
when the corresponding fields are absent. They return 403 for disabled
options. Configuration bundles reject conflicting registrations at preview.
Cloud-managed workloads use their own provisioning contract. Existing engines
keep their connection. Changing the endpoint, route or authentication method
requires an allowed combination. Unrelated inventory edits remain available.

Migration 0138 stores restricted lists as JSON in the nullable
`platform_settings.engine_connection_policy` column. A null value means all
options. Restore all options before downgrading or the migration will stop.

Manual creation with a sidecar requires both `platform:engine:create` and
`platform:engine-registration:manage`. Changing a connection to a sidecar
or repointing one requires registry approval. A configured gateway origin
cannot be submitted as a direct engine. For shared targets, use external
registration with a stable upstream identity, tenant and approved owner.
The manual route cannot verify aliases for the same upstream engine.
Keep shared gateways external-only when that binding is required.

When a self-hosted installation requires a sidecar and specifies a default
gateway, manual registrations and endpoint changes must use that origin.
The form requests a gateway path. Without a configured origin the caller
supplies the URL. The connection method describes the expected upstream
service. It cannot verify the software behind an arbitrary URL. Use outbound
network restrictions to limit reachable hosts. Credentialless authentication
requires separate approval through `credentiallessCustomerSidecarsEnabled`.

### Request example

Create requests require engine-inventory creation permission and use the
authenticated tenant context:

<!-- enterpriseglue-curl-contract: POST /engines-api/engines CreateEngineRequestSchema -->
```bash
curl --fail-with-body \
  -X POST "$ENTERPRISEGLUE_URL/engines-api/engines" \
  -H "Authorization: Bearer $ENTERPRISEGLUE_ADMIN_TOKEN" \
  -H "Content-Type: application/json" \
  --data '{
    "name": "Team A engine",
    "baseUrl": "https://team-a.example.test/engine-rest",
    "type": "operaton",
    "connectionMode": "direct",
    "runtimeAccessScope": "engine_wide",
    "tenancy": {
      "mode": "dedicated",
      "tenantRef": { "type": "request_context" }
    }
  }'
```

Ordinary updates may change connection metadata or rotate an opaque secret
reference, but cannot change topology, dedicated tenant, or mapping strategy:

<!-- enterpriseglue-curl-contract: PUT /engines-api/engines/{id} UpdateEngineRequestSchema -->
```bash
curl --fail-with-body \
  -X PUT "$ENTERPRISEGLUE_URL/engines-api/engines/$ENGINE_ID" \
  -H "Authorization: Bearer $ENTERPRISEGLUE_ADMIN_TOKEN" \
  -H "Content-Type: application/json" \
  --data '{
    "authType": "basic",
    "username": "enterpriseglue",
    "passwordEnc": "ref:env://TEAM_A_ENGINE_PASSWORD_V2"
  }'
```

## Managed Cloud engine workload lifecycle

The Cloud worker registers an already provisioned managed Operaton engine with
the tenant's OSS host through:

```text
POST /api/workloads/tenants/{tenantId}/managed-engines
```

This is a workload-only contract. It accepts only an `egsa_...` service-account
bearer with the existing `tenant:lifecycle` scope; browser cookies, user access
tokens, API-client tokens, and plugin invocation tokens are rejected. The
`Idempotency-Key` header must exactly equal `operationId`, and every request
also requires `X-Correlation-ID`.

<!-- enterpriseglue-config-schema: ManagedEngineWorkloadRegistrationRequestSchema -->
```json
{
  "operationId": "managed-engine-connect:01JEXAMPLE0001",
  "engineRef": "01JEXAMPLE0001",
  "displayName": "Managed Operaton engine",
  "baseUrl": "http://egme-0123456789abcdef0123456789abcdef01234567.managed.svc.cluster.local:8081/engine-rest",
  "credentials": {
    "type": "basic",
    "username": "enterpriseglue",
    "password": "transient-secret-value"
  }
}
```

The host fixes the engine type to `operaton`, connection mode to `direct`,
runtime access to `resource_aware`, and topology to dedicated ownership by the
path tenant. It encrypts the password immediately as a literal value. Values
that resemble `ref:env://`, `ref:file://`, or ciphertext are not interpreted as
host-side secret references. Credentials are never returned or written to
audit data.

The endpoint is provider-neutral but intentionally accepts only the configured
internal service shape. Set `EG_MANAGED_ENGINE_INTERNAL_DNS_SUFFIX` to the exact
managed namespace suffix and retain the ordinary private-host, HTTP, and host
allowlist opt-ins. The only accepted URL is
`http://egme-<40 lowercase hex>.<configured suffix>:8081/engine-rest`, with no
query, fragment, or embedded credentials. This exception does not authorize
other private wildcard targets.

An identical retry returns the original signed receipt with `idempotent: true`.
A reused key, engine reference, tenant, owner, endpoint, or registration intent
that does not match returns `409`. The signed payload contains the stable
`engineId` and canonical tenant-relative overview path
`/t/{tenantSlug}/engines`; callers must verify the ES256/P-1363 signature,
schema version, configured issuer and audience, key ID, operation, actor,
tenant, engine reference, correlation ID, and idempotency-key hash before using
those values. The signature covers canonical JSON of `payload`. The Cloud
caller cannot independently recompute the registration `requestHash` because
the complete credential-bearing intent is authenticated with a host-keyed,
domain-separated HMAC; treat that field as a
signed host replay binding, not as caller-computed authority.

Before deleting the provider workload or its secret, the Cloud worker calls:

```text
POST /api/workloads/tenants/{tenantId}/managed-engines/{engineRef}/decommission
```

with strict body `{ "operationId": "...", "engineRef": "..." }`; the path and
body reference must match. Decommission is idempotent and requires the same
positive tenant and workload-source ownership. An owned registration is revoked,
its encrypted credential is cleared, historical engine metadata is retained,
and the signed receipt returns `state: "decommissioned"` with the real engine
ID. When the host proves that the reference has no engine or registration, it
returns a signed `state: "absent"` receipt with `engineId: null`; it never
fabricates a tombstone engine record or ID. A reference owned by another tenant,
actor, or registration source fails instead of being reported absent. The engine
reference is durably terminal for that tenant and workload source, so a delayed
or later registration cannot recreate it after either terminal receipt. The
host serializes registration and decommission on the tenant boundary; its
filtered terminal-receipt lookup uses adapter-independent TypeORM queries, but
grows with that tenant and workload actor's completed managed engine decommission
operations. Focused persistence verification covers PostgreSQL; cross-database
acceptance remains outstanding. The engine client rejects a decommissioned
record before making an outbound request. The controller must verify either
terminal receipt before removing provider
resources. If the host call fails, provider deletion must stop. A temporary
stop may retain the registration; Cloud observed state reports it as stopped
while host health polling reports the absent runtime as unavailable.

## Customer-sidecar Registration API

Set `connectionMode` to `customer_sidecar` when `baseUrl` is a
customer-owned gateway rather than the underlying engine. The configured
authentication values apply only to the EnterpriseGlue-to-sidecar request.
Never provide the sidecar-to-engine peer token or engine credential to this
API. `authType: "none"` is accepted only for a policy-approved private
sidecar; a direct engine must have EnterpriseGlue-managed endpoint
authentication.

<!-- enterpriseglue-curl-contract: POST /engines-api/engines CreateEngineRequestSchema -->
```bash
curl --fail-with-body \
  -X POST "$ENTERPRISEGLUE_URL/engines-api/engines" \
  -H "Authorization: Bearer $ENTERPRISEGLUE_ADMIN_TOKEN" \
  -H "Content-Type: application/json" \
  --data '{
    "name": "Payments customer sidecar",
    "baseUrl": "https://payments-sidecar.example.test/engine-rest",
    "type": "operaton",
    "connectionMode": "customer_sidecar",
    "authType": "basic",
    "username": "enterpriseglue-sidecar",
    "passwordEnc": "ref:env://PAYMENTS_SIDECAR_UPSTREAM_PASSWORD",
    "runtimeAccessScope": "resource_aware",
    "tenancy": {
      "mode": "dedicated",
      "tenantRef": { "type": "request_context" }
    }
  }'
```

The customer sidecar's bounded mirrored-backstop adapter has a separate v1
contract. It permits only tracked native-authorization create/read/delete
operations, owns its downstream authentication, and fails closed with no
direct-engine fallback. See the
[Customer Sidecar Backstop Adapter API](./customer-sidecar-backstop-adapter-api.md).

Deletion requires engine-inventory deletion permission. Export the topology,
mappings, assignments, and diagnostics first; an externally owned engine must
use its decommission workflow instead.

<!-- enterpriseglue-curl-contract: DELETE /engines-api/engines/{id} none -->
```bash
curl --fail-with-body \
  -X DELETE "$ENTERPRISEGLUE_URL/engines-api/engines/$ENGINE_ID" \
  -H "Authorization: Bearer $ENTERPRISEGLUE_ADMIN_TOKEN"
```

## Tenant Mapping API

For an engine created with `tenancy.mode = shared`, administrators can list and
atomically apply mappings:

```text
GET /engines-api/engines/{id}/tenant-mappings
PUT /engines-api/engines/{id}/tenant-mappings
GET /engines-api/engines/{id}/tenancy/diagnostics
```

Example apply request:

<!-- enterpriseglue-config-schema: ExternalEngineTenantMappingsUpsertRequestSchema -->
```json
{
  "expectedMappingVersion": 0,
  "dryRun": false,
  "atomic": true,
  "mappings": [
    {
      "externalTenantId": "payments",
      "tenantRef": { "type": "key", "key": "tenant.payments" },
      "strategy": "engine_tenant_id",
      "sourceRef": "central-prod/payments",
      "active": true
    }
  ]
}
```

The equivalent version-guarded call is:

<!-- enterpriseglue-curl-contract: PUT /engines-api/engines/{id}/tenant-mappings ExternalEngineTenantMappingsUpsertRequestSchema -->
```bash
curl --fail-with-body \
  -X PUT "$ENTERPRISEGLUE_URL/engines-api/engines/$ENGINE_ID/tenant-mappings" \
  -H "Authorization: Bearer $ENTERPRISEGLUE_ADMIN_TOKEN" \
  -H "Content-Type: application/json" \
  --data '{
    "expectedMappingVersion": 0,
    "dryRun": true,
    "atomic": true,
    "mappings": [
      {
        "externalTenantId": "payments",
        "tenantRef": { "type": "key", "key": "tenant.payments" },
        "strategy": "engine_tenant_id",
        "sourceRef": "central-prod/payments",
        "active": true
      }
    ]
  }'
```

Every row must use the engine's declared mapping strategy. The service resolves
and authorizes all tenant references before opening the write transaction. The
batch is rejected if mapping identities or source references are duplicated,
owned by another source, or the expected version is stale. Deactivate a mapping
by sending its stable identity and source reference with `active: false`.

Use `dryRun: true` with the current version before applying operator-generated
changes. A changed atomic batch increments `mappingVersion` once, immediately
reconciles existing runtime inventory, and reports mapped, unmapped, and
conflicting counts. A no-op preserves the current version.

External inventory systems use:

```text
PUT /engines-api/external/engines/{externalId}/tenant-mappings
```

The body uses the same mapping batch and may include `externalSystemId`. It
requires the engine-registration API-client scope, authorization for the
external engine system, and authorization for every tenant reference. Mapping
ownership is recorded as `external` / `external_managed`.

An engine is runtime-ready only when diagnostics report no unmapped or
conflicting active resources. An empty shared engine with at least one active
mapping can report ready; readiness must be checked again after inventory
reconciliation.

## Decommission and Stable-Identity Contract

External owners retire an engine with:

```text
POST /engines-api/external/engines/decommission
```

An authoritative bundle retires a configuration-owned engine by omitting it.
Manual owners normally use the same decommission lifecycle. Physical
`DELETE /engines-api/engines/{id}` is reserved for an engine with no backstop
mapping, run, or task history. All lifecycle paths remove
direct engine and runtime-resource assignments, leave no active mapping or
runtime-inventory row, remove set materializations, retire engine-bound Runtime
Resource Sets and deployment targets, and deny existing sessions immediately.
External/config decommission retains inactive engine and backstop history.
Physical deletion removes the complete non-backstop dependency graph in one
transaction and deletes the engine last.

Before decommissioning an engine that used `mirrored_engine_backstop`, retry or
roll back until there is no queued/running task and no durable owned-grant or
pending-side-effect journal. The lifecycle mutation is rejected atomically
while any of those markers remains. A successful decommission deactivates
backstop mappings and preserves run/task evidence; it never discards the only
record needed to retire a native authorization.

A later external upsert of the same `externalId` or bundle apply of the same
engine key is a create, not an update of the retired row. The response has a
new stable engine ID. Authorization and runtime calls using the old ID remain
denied. Explicit platform-administrator reactivation is a separate recovery
operation and does not restore assignments, mappings, or inventory.

## Configuration Bundle Mapping Contract

Configuration bundles declare shared-engine mappings in
`./engine-tenant-mappings.json`, separately from engine connection topology:

<!-- enterpriseglue-config-schema: ConfigEngineTenantMappingsFileSchema -->
```json
{
  "engineTenantMappings": [
    {
      "key": "engine-tenant-mapping.central-payments",
      "engineRef": { "engineKey": "engine.central" },
      "externalTenantId": "payments",
      "tenantRef": { "type": "key", "key": "tenant.payments" },
      "strategy": "engine_tenant_id",
      "active": true,
      "ownershipMode": "config_locked"
    }
  ]
}
```

Declare both `./engines.json` and `./engine-tenant-mappings.json` in the bundle
imports. Preview verifies that the engine is shared and that both files use the
same strategy. Diff resolves the tenant reference with the authenticated
principal and enterprise resolver, reports mapping changes under
`objectType = engine_tenant_mapping`, and reports a conflict if another source
owns the desired identity.

Apply uses the normal preview hash, idempotency, and acknowledgement contract.
Mapping writes and known-resource re-resolution occur inside the config
transaction. A changed engine is then placed on the bounded runtime
reconciliation queue. An authoritative omission requires:

```text
config.authoritative_archive:engine_tenant_mapping:{mappingKey}
```

and disables only mapping rows owned by that bundle. It does not remove manual,
API, external, system, or other-bundle rows. Additive bundles never retire
omitted mappings.

Use `config_locked` when only the bundle may change the row. `config_warn`
permits a reviewed manual override while retaining config ownership; the next
diff exposes the drift and the next apply restores the declared state.

Export preserves the stable mapping key, engine key, and original authorized
tenant key. Rows created before tenant-reference metadata existed use a safe
legacy fallback. Never infer mappings from shared topology alone.

The mounted configuration bootstrap passes the installed enterprise tenant
resolver with principal type `system` and principal ID
`system:config-bootstrap`. A tenant key that cannot be resolved and authorized
there fails bootstrap through the normal fail-closed configuration status.

## Mission Control Runtime Boundary

### Variable-value disclosure boundary

Mission Control variable routes require `engine:variables:metadata:view` to
return variable identity and type. `engine:variables:value:view` is checked by
the backend after the route's exact runtime-resource authorization has resolved
the engine/process scope. If that second check is denied, the response contains
only safe metadata with `value: null` and `valueRedacted: true`; raw values,
`valueInfo`, and adapter-specific value payloads are removed before JSON
serialization.

`engine:variables:edit` is valid only with both metadata and value permissions,
and the mutation route performs the same value-access check at runtime. The
historic `variableValue` query filter requires an engine-wide value permission;
this avoids using a metadata result count as a value-discovery oracle. PII
redaction is applied even when value access succeeds.

All Mission Control collection, definition, referenced-detail, batch,
deployment, and migration routes use the canonical runtime-resource guard.
For a shared engine, a broad engine grant does not enable the engine-wide fast
path. The guard returns only active resources with:

- `tenantResolutionStatus = resolved`;
- the authenticated EnterpriseGlue tenant;
- the requested process/decision resource kind; and
- permission for the exact runtime resource.

Collection handlers receive `authorizedRuntimeResourceKeys` plus sanitized
`authorizedRuntimeResourceScopes` and push both key and engine runtime tenant to
the upstream API. They still apply a bounded local filter to the response.

Exact key operations require one runtime tenant scope. Process starts and
decision evaluations with a non-empty runtime tenant use the upstream
`tenant-id/{tenantId}` path. Empty runtime tenant uses the upstream no-tenant
partition. Missing or multiple scopes return 403.

An unresolved shared resource returns 403 before the downstream route handler.
When no authorized resource is visible, no engine transport is attempted.
Historical IDs may require one bounded metadata resolution after that preflight;
the resolved key and runtime tenant must match authorized inventory before any
read or mutation continues.

## Compatibility

Internal manual create compatibility may resolve omitted dedicated tenancy from
the request context or the OSS default. External registration requires an
explicit declaration: an omitted value is rejected with HTTP 400 before it can
read or overwrite any engine. Manual update omission still preserves existing
topology.

## Classification and Transition API

Platform engine administrators can inventory migration state without changing
it:

```text
GET /engines-api/engines/tenancy/classification-report
```

The report returns only sanitized engine topology and recommendations. An
unowned `engine_wide` engine can be proposed for the configured default tenant.
An unowned `resource_aware` engine requires human review; it is not inferred as
shared.

Owned engines require `engine:edit` for preview/apply. A null-owned dedicated
engine is not tenant-visible and cannot receive an ordinary engine assignment.
Only when it is quarantined as `migration_required` may
`platform:engine-registration:manage` authorize these two migration operations.
That exception does not authorize any engine collection, detail, invitation,
assignment, or runtime route.

Preview a manual transition:

```http
POST /engines-api/engines/{id}/tenancy/preview
Content-Type: application/json

{
  "tenancy": {
    "mode": "shared",
    "mappingStrategy": "engine_tenant_id",
    "unmappedPolicy": "deny"
  }
}
```

The response reports aggregate affected objects and visibility changes, for
example:

<!-- enterpriseglue-config-schema: EngineTenancyTransitionPreviewResponseSchema -->
```json
{
  "engineId": "engine-1",
  "kind": "dedicated_to_shared",
  "current": {
    "mode": "dedicated",
    "tenantId": "tenant-a",
    "mappingStrategy": null,
    "mappingVersion": 0,
    "resolutionStatus": "ready",
    "runtimeAccessScope": "engine_wide"
  },
  "proposed": {
    "mode": "shared",
    "tenantId": null,
    "mappingStrategy": "engine_tenant_id",
    "mappingVersion": 1,
    "resolutionStatus": "incomplete",
    "runtimeAccessScope": "resource_aware"
  },
  "effects": {
    "roleAssignments": 2,
    "tenantMappings": 0,
    "runtimeResources": 12,
    "engineSetMemberships": 1,
    "deploymentTargets": 2,
    "deploymentReceipts": 8,
    "visibility": {
      "becomeVisible": 0,
      "becomeHidden": 12,
      "becomeUnmapped": 12,
      "becomeConflicting": 0
    }
  },
  "requiredAcknowledgements": [
    "acknowledge_topology_change",
    "acknowledge_resource_quarantine",
    "acknowledge_access_change"
  ],
  "previewHash": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "previewExpiresAt": 1900000000000
}
```

Apply the reviewed transition before expiration:

```http
POST /engines-api/engines/{id}/tenancy/apply
Content-Type: application/json

{
  "tenancy": {
    "mode": "shared",
    "mappingStrategy": "engine_tenant_id",
    "unmappedPolicy": "deny"
  },
  "previewHash": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "previewExpiresAt": 1900000000000,
  "acknowledgements": [
    "acknowledge_topology_change",
    "acknowledge_resource_quarantine",
    "acknowledge_access_change"
  ]
}
```

Apply recomputes the fingerprint inside its transaction. Any engine,
assignment, mapping, inventory, Engine Set, deployment-target, or receipt
change invalidates the preview. Successful apply invalidates materializations
and schedules runtime reconciliation.

After classification, preview/apply requires engine edit access. External-owned
topology and configuration-locked topology must be changed through their owning
source; manual routes reject them.

## Enterprise Resolver Extension

An enterprise backend plugin may implement:

```ts
getEngineTenantReferenceResolver(ctx) {
  return {
    async resolve({ reference, requestTenantId, principalType, principalId }) {
      // Resolve the stable reference and authorize this principal.
      return {
        tenantId: 'tenant-internal-id',
        tenantKey: 'tenant.team-a',
        authorized: true
      }
    }
  }
}
```

Return `authorized: false` for a known tenant the principal cannot use, and
`null` when no resolution can be made. Never return credentials, directory
claims, or tenant inventory. The host installs this resolver before base routes
are registered.

Database work inside this plugin must use the portable TypeORM boundary on
`ctx.database`. See [Enterprise Backend Plugin Database API](./enterprise-backend-plugin-database-api.md).

## Operational Metrics API

`GET /metrics` includes the existing configuration-bootstrap metrics and these
Prometheus engine-tenancy series:

```text
enterpriseglue_engine_tenancy_metrics_collection_success
enterpriseglue_engine_tenancy_engines{mode,resolution_status}
enterpriseglue_engine_tenancy_runtime_resources{resolution_status}
enterpriseglue_engine_tenancy_default_fallback_total{principal_type,declaration}
```

The route is unauthenticated for infrastructure scraping, so it exposes only
bounded aggregate labels. It never exposes an engine, tenant, mapping,
resource, URL, or principal identifier. The fallback total is process-local
and resets on backend restart. Persistence collection failure produces
`enterpriseglue_engine_tenancy_metrics_collection_success 0` while keeping the
scrape valid and the process-local counters available.

## Stable Errors

| HTTP | Code | Meaning | Retry |
| --- | --- | --- | --- |
| 400 | `ENGINE_SHARED_REQUIRES_RESOURCE_AWARE` | Shared topology was paired with engine-wide authorization | Correct request |
| 403 | `ENGINE_TENANT_REFERENCE_FORBIDDEN` | Reference was denied or cannot be proven locally | Obtain access or configure resolver |
| 409 | `ENGINE_TENANCY_TRANSITION_REQUIRED` | Ordinary update would change topology, tenant, or mapping strategy | Use transition workflow when available |
| 409 | `ENGINE_TENANCY_PREVIEW_STALE` | Engine or affected state changed after preview | Create and review a new preview |
| 409 | `ENGINE_TENANCY_PREVIEW_EXPIRED` | Five-minute preview window elapsed | Create and review a new preview |
| 400 | `ENGINE_TENANCY_ACKNOWLEDGEMENT_REQUIRED` | One or more preview acknowledgements were omitted | Submit every ID returned by the new preview |
| 409 | `ENGINE_TENANT_MAPPING_VERSION_CONFLICT` | Mapping version changed after the caller read it | Refresh diagnostics/mappings and retry |
| 409 | `ENGINE_TENANCY_CONFLICT` | Mapping identity, source ownership, strategy, or resolution is inconsistent | Correct the batch or ownership conflict |

The canonical error body is:

<!-- enterpriseglue-config-schema: EngineTenancyErrorResponseSchema -->
```json
{
  "error": "Changing engine tenancy topology requires the dedicated transition workflow",
  "code": "ENGINE_TENANCY_TRANSITION_REQUIRED",
  "field": "tenancy"
}
```

Errors are sanitized and do not reveal whether another tenant exists.

## Persistence Invariants

- Dedicated: one non-null `tenantId`, null mapping strategy, status `ready`.
- Shared: null engine `tenantId`, non-null mapping strategy, and only resolved
  runtime rows are tenant-visible.
- Ordinary updates never mutate topology.
- External registration requires explicit tenancy and rejects omission before
  persistence.
- Mapping writes are atomic and version guarded.
- Configuration mapping ownership is source-scoped; authoritative apply cannot
  retire another source's rows.
- Runtime resolution records the mapping id and version; missing or conflicting
  matches have no tenant and remain quarantined.
- Runtime access scope and topology remain separate, although shared requires
  resource-aware scope.

## Verification

Run `pnpm run test:engine-tenancy:provisioning` for provisioning and
`pnpm run test:engine-tenancy:mappings` for mapping, runtime, configuration,
authorization-registry, schema, and OpenAPI contracts. Run
`pnpm run test:engine-tenancy:transitions` for the complete transition matrix,
classification, concurrency, route, schema, OpenAPI, audit, and 100% critical
policy coverage. Run `pnpm run test:engine-tenancy:operations` for operational
metrics, privacy, failure behavior, and exact source coverage. Every lane
validates the machine-readable functional coverage manifest.

See [Engine Tenancy Data Model](./engine-tenancy-data-model.md) for persistence
and [Provision Engines Externally](../how-to/provision-engines-externally.md)
for operator examples.
