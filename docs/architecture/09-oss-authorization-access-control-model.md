---
doc_class: technical
audience: architect
publication: github
lifecycle: as-built
---

# OSS Authorization and Access Control Model

## Purpose

This document describes the authorization architecture implemented by
EnterpriseGlue OSS. It covers principals, scoped roles, permissions, policy
evaluation, tenant boundaries, engine topology, identity reconciliation, and
the separation between frontend capability hints and backend authority.

Implementation progress, product priorities, UX reviews, and release-program
checklists are maintained outside the source repository. Executable contracts
and current operator procedures are linked at the end of this document.

## Per-engine access directory

The tenant-scoped People page at `/t/{tenantSlug}/engines/{engineId}/access`
resolves the engine from the caller’s inventory or governance catalogue and checks
engine access permissions before loading the directory.

`GET /api/authz/engines/{id}/access` resolves the engine in the current tenant.
The directory projects engine-specific assignments, all-engine assignments, and
assignments on matching engine sets. Group roster and audit visibility use
their own platform permissions. A governance-only caller receives the owner
and delegate appointments with an empty role catalogue and assignment list.
Runtime-resource policies and contextual decisions use the authorization
evaluator.

`PUT /api/authz/engines/{id}/direct-roles` takes one principal, the desired
direct role IDs, and the IDs and update timestamps of its editable assignments.
A serializable transaction checks that revision, validates new grants, retains
unchanged grants with their existing expiry, and records the change in the audit
log. A stale revision returns HTTP 409. The client must reload the directory
before submitting a new revision. Ownership and delegation use their separate
governance commands and accept an expected pair of appointment IDs.

## Authorization flow

```mermaid
flowchart LR
  Identity[Authenticated identity] --> Principal[Internal principal]
  Principal --> Direct[Direct role assignments]
  Principal --> Groups[Group-derived assignments]
  Direct --> Permissions[Permission resolution]
  Groups --> Permissions
  Grants[Explicit grants] --> Permissions
  Permissions --> Policy[Policy and contextual checks]
  Context[Tenant, resource, topology, ownership] --> Policy
  Policy --> Decision[Allow or deny]
  Decision --> Audit[Sanitized audit record]
```

Authentication establishes identity. It never authorizes a resource action by
itself. The backend resolves the internal principal and evaluates the action,
scope, tenant, target resource, assignment source, and applicable policy on
every protected request.

## Principals and assignments

Scoped role assignments support users, groups, API clients, and service
accounts. An assignment identifies the tenant, principal, role, scope, source,
and optional source reference. Assignment sources distinguish manual,
configuration-managed, identity-provider-managed, API-managed, and system
ownership. Source ownership determines which control plane may change or
remove the row; it does not create another authorization path.

System roles provide stable platform, project, engine, and tenant semantics.
Custom roles are tenant-scoped allow-only permission bundles. Deny behavior is
expressed through policy and contextual checks so a custom role cannot
silently override a stricter safety rule.

## Resource scopes

| Scope | Typical responsibility | Examples |
| --- | --- | --- |
| Platform | Global control-plane administration | users, settings, identity providers, policies |
| Tenant | Tenant-owned resources and runtime-safe inheritance | tenant projects, dedicated engines, mapped shared-engine resources |
| Project | Design-time collaboration and deployment preparation | files, versions, members, project-engine targets |
| Engine | Engine lifecycle and runtime operations | deployments, instances, jobs, incidents, tasks |
| Runtime resource | Fine-grained access inside a shared engine | process, decision, or resolved tenant resource |

Platform administration is not an unconditional bypass for project or engine
authorization. A route must request a defined platform permission or evaluate
the applicable resource scope. Project ownership and engine ownership remain
resource-scoped responsibilities.

### Manual engine registration

The Platform User system role includes `platform:engine:create-own`. For
`engine.inventory.create`, this grant permits direct registration in
`self_service` and `hybrid_self_service` modes. Only bootstrap of an empty
database selects `self_service`. Schema repair, upgrades and recovery do
not enable it. Registration creates a dedicated engine in
the request tenant and atomically assigns its owner role to the caller.
Pooled requests require an active tenant. Self-hosted requests can use the
implicit default tenant. The grant supplies no engine inventory, runtime,
classification report or registry management permissions.

The platform setting `engineOnboardingMode` and the bundle field
`governance.engineRegistrationPolicy` retain the previous meanings of
`manual_allowed` and `hybrid`. Both require `platform:engine:create`,
whether assigned directly or through a group. `external_only` blocks
manual creation even with the full grant. Registration changes preserve
ownership and scoped assignments. SSO membership authority is independent.

The browser uses the server action decision for registration. An admitted
user with project creation permission can work in Starbase independently.
A registration grant alone does not enable runtime widgets. The write route
checks current permissions and policy on each request. A new manual gateway
target also requires registry administration. A successful connection test
does not authorize a registration or transfer an existing owner.

### Manual engine access across SSO sign-in

`POST /engines-api/engines/{engineId}/members` uses the request workspace
for the existing member check, role assignment and audit record. The
`/t/{tenantSlug}` mount selects that workspace by slug. Only a
single-tenant host can fall back to the default workspace. An unscoped
pooled request to add an existing password user returns 403.

With automatic linking and combined roles enabled, a verified SSO sign-in
links to the existing user ID. Direct grants keep their assignment IDs.
Disabling an identity mapping removes its grants while the manual grants
remain in effect. The identity protocol rehearsal checks both the engine
inventory and direct access after a fresh sign-in.

### Dashboard and editor navigation

Live process counts have no start-date cutoff. The running count includes
active instances with incidents. The dashboard renders up to three incident
groups in order of impact.

`GET /mission-control-api/incident-groups` and its tenant-prefixed alias use
`engine.runtime.process-instances.incidents.read`. The host pages through
active instances with incidents, validates process definition and runtime
tenant scope, then joins incident details by definition and instance ID.
It counts distinct affected instances per runtime tenant, process key,
version and activity. An instance can contribute to multiple groups but
counts once in the overall affected total. Unavailable timestamps have no
age. A failed group read falls back to the authorized instance count.

The default order is descending affected count, oldest incident first for
ties, then a stable group ID. The service applies process, version, activity
and minimum group age filters before paging. A group ID selects a page of
members and conveys no authority. Each request rechecks the current engine
scope. Responses omit incident messages, variables and business keys.
Each engine request reads at most 100 records. Complete aggregation still
scans the current affected inventory, so pages can shift as incidents
change.

A dashboard row with one affected instance and diagram access requests
up to two members by group ID on click. Only a matching group and definition
with exactly one authorized member link directly to the existing instance
page. The instance route independently authorizes the read. A changed group
or failed lookup falls back to the original filtered Processes overview.

Other dashboard incident links use that overview, its editable filters
and its paginated instance table. The dashboard sets
the incident state and passes the engine, process key, version and activity
to the existing definition resolver. It verifies the version against the
engine's available definitions before selecting the node. Diagram access
requires the separate process-definition read action. With no diagram grant,
the dashboard links to the incident filter without a definition selection.

The live incident count selects affected instances across processes. The
incident bar applies the same status within the selected start window.
Only an individual group selects a process, version and activity. Aggregate
links carry the engine ID, state and optional ISO start bounds. The overview
ignores duplicate, invalid or mismatched selectors and removes the aggregate
parameters when the operator changes the selection.
These actions replace the active browser filters and leave server-side
saved filters unchanged. Editing a date or time replaces the chart's exact
millisecond bounds with the overview's normal minute-based filters.

The engine overview requires dashboard metric visibility and instance read
access to the selected engine. `GET /mission-control-api/process-overview`
and its tenant-prefixed alias use `engine.runtime.process-instances.read`.
The host validates runtime tenant and definition scope before accumulating
the rolling 7, 30 or 90-day start window in batches of up to 100. It returns
only counts, time bounds and aggregate duration data. Buckets span 1, 5 or
10 days respectively. Each timestamp belongs to a single bucket. Chart
links use the same inclusive millisecond bounds as the instance queries.
Active instances with incidents form a separate category. Suspended
instances remain suspended even when they have incidents. The success
rate divides completed instances by all completed and canceled instances.
The average uses valid durations from the 100 most recently started
completed instances. Missing or partial measurements are identified.
The live incident and running totals remain independent of the start window.

The browser keeps up to three recent file references and three visited
project IDs in tab storage, scoped to the signed-in account, tenant,
route, session and authorization revision. Opening project contents or
a file promotes that project. The dashboard ranks only the current
authorized project list, using creation time for remaining places.
Project names and counts come from the project list. The authorized
file endpoint supplies recent file details. Editor selections and
viewports use the same scope. The instance and file routes authorize
each read independently.

A recent file can display a change indicator for the selected engine. The
client requires file and deployment access, a single matching deployment,
different content hashes and a verified Starbase to Mission Control bridge
decision. The indicator requires no deployed definition XML. Resume opens
the file directly in Starbase. A changed hash does not establish a change
in process behavior.

## Decision order

The permission service combines applicable system roles, custom roles,
group-derived assignments, explicit grants, and compatibility inputs. It then
applies deny and contextual policy. The effective result is fail-closed:

1. Resolve the authenticated principal and tenant context.
2. Resolve the requested action to a catalogued permission.
3. Resolve the target scope and resource.
4. Reject missing, conflicting, stale, or cross-tenant context.
5. Collect direct and inherited allow inputs.
6. Apply policy, topology, ownership, and request-context constraints.
7. Return allow only when a complete applicable path remains.
8. Record the decision with sensitive fields redacted by default.

Legacy project, engine, and platform membership fields remain compatibility
inputs where a migrated route explicitly supports them. New control planes use
the canonical assignment and permission model.

## Tenant and engine topology

Tenant scope sits between platform and project/engine resources. A tenant
assignment may inherit only to resources whose persisted or resolved tenant
matches the authenticated tenant.

```mermaid
flowchart TD
  TenantRole[Tenant-scoped role] --> Project{Tenant-owned project?}
  TenantRole --> Engine{Engine topology}
  Project -->|yes| ProjectAccess[Project permission]
  Engine -->|dedicated and same tenant| Dedicated[Engine permission]
  Engine -->|shared| Resolve[Resolve runtime-resource tenant]
  Resolve -->|exact active mapping| Runtime[Runtime-safe permission]
  Resolve -->|missing, stale, or conflicting| Deny[Deny before engine call]
```

Dedicated engines have one tenant owner. Shared engines must use
resource-aware authorization and versioned runtime-resource mappings. A broad
engine or Engine Set assignment is not runtime authority for shared resources.
Unmapped, conflicting, stale, null-tenant, and sibling-tenant resources are
rejected before an upstream engine call.

OSS exposes tenant-compatible contracts in both native tenancy modes. In
`single` mode, a route whose contract does not require explicit tenant
resolution may use the canonical default tenant. In `pooled` mode, tenant-owned
routes require the resolved active tenant and never substitute the default for
missing or conflicting context. Null tenant state is not treated as
authorization for an existing engine or shared runtime resource in either
mode.

## Identity-provider reconciliation

OIDC, SAML, and LDAP inputs are normalized to provider-specific external
identities and internal groups. Provider claims are reconciliation inputs, not
runtime permissions. Sign-in and scheduled reconciliation update owned group
memberships and assignment lineage; runtime authorization reads the canonical
internal model.

Manual and identity-provider-managed access can coexist during an explicit
transition. Managed rows remain visible but cannot be removed by a manual UI
operation. Effective Access explains the contributing role, group, source,
tenant, and resource mapping without exposing credentials or raw identity
tokens.

## Engine and project configuration ownership

Portal actions, JSON configuration bundles, external registration APIs, and
identity synchronization write the same persistence model. Each object carries
source ownership so preview/apply can distinguish create, adopt, update, skip,
and conflict outcomes.

Configuration apply is hash-bound and previewed. Source-owned fields reject
uncoordinated portal writes. Engine onboarding, project-engine targets, access
authority, and runtime authorization mode are independent controls; changing
one does not silently change the others.

Customer-managed sidecars are registered engine endpoints. EnterpriseGlue
authorizes the user or machine principal before making the outbound call. The
sidecar injects its downstream engine credential on the customer-controlled
hop; that credential is never stored in EnterpriseGlue configuration,
persistence, OpenAPI, UI, logs, audit payloads, or support diagnostics.

## Engine-native authorization compatibility

`enterpriseglue_authoritative` is the normal runtime mode. The bounded
`mirrored_engine_backstop` mode may translate an approved subset of mapped
group process/decision read grants to Camunda 7 or Operaton. Mirroring is
hash-bound, ownership-aware, reversible, and covered by drift receipts. It is
a compatibility backstop, not a second source of EnterpriseGlue authority.

Importing arbitrary engine-native grants as authoritative EnterpriseGlue
assignments is not part of the OSS authorization contract.

## Frontend capability boundary

The frontend consumes effective capability snapshots to hide unavailable
navigation and actions. These are user-experience hints only. Every protected
backend route repeats authorization using the current principal, resource, and
context.

Mounted plugin actions follow the same rule: the host exposes only declared
plugin slots and capability-filtered context, while backend plugin APIs enforce
host permissions independently. A frontend contribution cannot grant itself
authority.

## Public contracts

The supported technical contract includes:

- permission catalog, roles, assignments, groups, and policy schemas;
- `GET /api/authz/me/permissions` capability snapshots;
- effective-access and sanitized decision explanation APIs;
- JSON bundle preview, hash-bound apply, export, and apply history;
- engine registration, topology, tenant mapping, and transition APIs;
- OpenAPI route metadata and strict route-inventory validation; and
- sanitized authorization and configuration audit events.

API and configuration consumers should use published schemas rather than
database tables. Persistence migrations and compatibility fields may change
while the supported API and schema contract remains versioned.

## Security invariants

- Backend authorization is authoritative; frontend state never grants access.
- Missing or ambiguous tenant/resource context fails closed.
- Shared-engine runtime access requires an exact active resource mapping.
- Secret values use the supported secret-resolution path and are excluded from
  export, logs, audit payloads, and support evidence.
- Assignment ownership is enforced across UI, API, configuration, and identity
  synchronization.
- Audit reads are redacted unless the caller has the explicit unredacted audit
  permission.
- External sidecar peer credentials remain outside EnterpriseGlue.
- Engine-native mirroring cannot expand beyond the approved translation
  contract.

## Executable verification

Authorization and engine-tenancy verification is anchored in machine-readable
route, action, functional-coverage, database-matrix, and browser contracts.
Retained release evidence records the exact commit and rejects stale,
incomplete, or cross-commit qualification.

Use these maintained technical documents:

- [Native SaaS Tenancy](./11-native-saas-tenancy.md)
- [Access Governance and Headless Configuration API](../reference/access-governance-and-headless-api.md)
- [Engine Tenancy Data Model](../reference/engine-tenancy-data-model.md)
- [Engine Tenancy and Provisioning API](../reference/engine-tenancy-and-provisioning-api.md)
- [Configure Authorization, Identity, and Engines](../how-to/configure-authorization-and-engines.md)
- [Deploy Authorization Configuration](../how-to/deploy-authorization-config.md)
- [Configure Dedicated and Shared Engine Tenancy](../how-to/configure-engine-tenancy.md)
- [Test Engine Tenancy and Fine-Grained Access Control](../development/testing-engine-tenancy-and-access-control.md)
- [Camunda 7 Native Grant Migration](../development/camunda7-native-grant-migration.md)
