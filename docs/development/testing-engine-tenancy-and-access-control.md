# Test Engine Tenancy and Fine-Grained Access Control

Summary: Reproduce the engine-tenancy contract, provisioning, mapping, and
authorization evidence locally and in CI.

Audience: Developers, reviewers, security engineers, and release operators.

## What “100% Functional Coverage” Means

For engine tenancy, 100% means that every implemented requirement ID in
`test/authz/engine-tenancy-functional-coverage.json` points to:

- a present automated test and exact test name;
- a Markdown page that cites the requirement;
- a CI lane; and
- explicit topology, runtime-access, principal, tenant-relationship, resource,
  provisioning-channel, and outcome dimensions, including an explicit
  `not-applicable` where a dimension does not apply;
- a retained evidence-artifact location; and
- an explicit allow, deny, quarantine, conflict, or compatibility outcome.

Security-critical pure modules are additionally held to 100% statements,
branches, functions, and lines. This is not a claim that every unrelated line
in the monorepo has 100% source coverage.

The version-2 manifest also inventories every public tenancy operation, stable
error code, supported topology transition, supported database/browser target,
and required security mutation fault class. The validator compares that
inventory to OpenAPI, the canonical error enum, the transition policy, and the
normative requirement registry in the architecture plan. A percentage alone
cannot satisfy the gate.

The authorization denominator is constraint-generated, not a blind Cartesian
product and not a manually selected sample. The generator must classify every
canonical permission, action, role, principal, secured resource type, scope,
topology, runtime mode, tenant relationship, assignment/resource state, and
permission source. Supported combinations become executable behavior cells.
Unsupported combinations become named invalidity classes with an executed
rejection witness. Nothing may be silently pruned.

The complete functional denominator is explicit:

| Evidence family | Complete denominator |
| --- | ---: |
| Normative requirements | 79/79 |
| Authorization behavior and structural cells | 52,886/52,886 |
| Authorization invalidity witnesses | 12/12 |
| Behavior-preserving authorization expansions | 53,295,840 |
| Provisioning journeys | 14/14 |
| Provisioning channel executions | 30/30 |
| Database lifecycle stages | 35/35 |
| Database upgrade-baseline observations | 30/30 |
| Database logical-schema equivalence | 1 fingerprint |
| Functional browser executions | 36/36 |
| Browser accessibility executions | 27/27 |
| Targeted security mutants | 9/9 |
| Declared critical source modules | 100% statements, branches, functions, and lines per file |

Independent engineering, security, and operator review is a release-governance
gate, not an automated functional cell. Release policy may designate a human
reviewer or a delegated automated review agent; retained evidence records that
mode and keeps it distinct from feature implementation. The temporary
external omission-warning path has been removed. The compatibility gate proves
that external registration rejects missing tenancy before state access and that
the OpenAPI response no longer advertises a warning.

## Required Release-Candidate Evidence

`TEN-AUTHZ-013` runs targeted source mutations and must kill tenant-filter
removal, ownership-check inversion, null-tenant acceptance, mapping-version
check removal, and upstream-call-after-denial. The runner writes a sanitized
machine-readable mutation report under `test/results`.

`TEN-AUTHZ-014` keeps the database-backed direct-user and group-derived-user
custom-role/randomized matrices aligned with resolved engine-tenancy
inventory. `TEN-AUTHZ-015` provides equivalent database-backed project-scope,
expiry, credential-rotation, and revocation evidence for API clients and
service accounts.

`TEN-UI-005` proves that an already authenticated browser session observes
assignment and group-membership revocation immediately in the active tab, a
stale second tab, a direct URL, a refreshed session, and a page restored
through browser history. The guarded local matrix runs twelve tests in each of
Chromium, Firefox, and WebKit, including variable metadata redaction, value
disclosure, and edit round-trips, and writes `browser-matrix.json` only after
all 36 executions pass. The separate database-free accessibility runner
executes four Access Control plus five Identity Provider/Mapping workflows in
all three browsers and retains 27 passing executions in
`browser-accessibility.json`.

`TEN-DOCS-007` writes the validated manifest as sanitized, retained evidence.
It records the commit, clean/dirty state, schema version, Node and pnpm
versions, declared database/browser target lists, requirement and contract
counts, waiver count, and exact test/documentation traceability. It marks
itself as `traceability-only`: a declared target is not recorded as verified
until a separate database or browser result artifact passes for the same
commit. It never reads application credentials or copies runtime secrets into
the artifact.

The release-evidence index combines the individual artifacts without treating
declared targets as executed tests. It accepts an artifact only when its
assertions pass, it names the current commit, and it was produced from a clean
worktree. Generate the current gap report with:

```bash
pnpm run test:engine-tenancy:evidence-index
```

The command writes both
`test/results/engine-tenancy-release/index.json` and a readable
`test/results/engine-tenancy-release/README.md`. The final release gate is:

```bash
pnpm run test:engine-tenancy:release-evidence
```

A documentation artifact with all automated checks passing but one or more
independent reviews outstanding appears as `pending_approval`. This is a
truthful external-handoff state, not a technical pass: the strict release
command continues to fail until engineering, security, and independent
operator evidence is recorded for the exact commit.

### Database qualification evidence

Run the real five-adapter matrix from an unchanged clean commit:

```bash
pnpm run test:engine-tenancy:database-matrix
```

It uses disposable localhost Docker containers and no deployed database or
customer credentials. PostgreSQL, MySQL, SQL Server, Oracle, and the Spanner
emulator must each pass clean install, all six supported upgrade baselines,
interrupted retry, schema equivalence, the real mapping-service transaction,
rollback, and cleanup.

The database denominator is exactly 35 adapter/stage cells, 30
adapter/baseline observations, and one logical-schema equivalence set. A
focused target or dirty-worktree run is useful for diagnosis but never counts
as release evidence. Full prerequisites, versions, development commands,
success criteria, failure conditions, cleanup, and handoff are in
[Qualify Engine Tenancy on Every Supported Database](./engine-tenancy-database-qualification.md).

This lane qualifies the engine-tenancy migration and service lifecycle. It
does not claim coverage of unrelated application seed catalogs or unrelated
monorepo database behavior.

### Provisioning journey evidence

The canonical denominator for the 14 real-service journeys is
`test/authz/engine-tenancy-provisioning-journeys.json`. Validate the registry
and assemble the current fail-closed result with:

```bash
pnpm run test:engine-tenancy:provisioning-evidence
```

Journey observations belong in
`test/results/engine-tenancy-provisioning-observations/`. An observation counts
only when it names the exact commit, is qualified from a clean source state,
passes every assertion declared by the registry, and proves the real local
HTTP service, persistent database, and authorization evaluator. The
`manual-ui` channel must additionally prove the user interface. Missing,
duplicate, stale, partial, mocked-service, or database-free observations keep
`provisioning-journeys.json` incomplete.

Journeys 1–6 are channel-specific companion lifecycles. Journeys 7–14 are
cross-cutting and must execute through manual UI, external API, and
configuration-bundle provisioning. This distinction is encoded in the
registry, rather than inferred by the evidence writer.

Run the currently implemented real localhost journeys with:

```bash
pnpm run test:engine-tenancy:provisioning-journeys:local
```

The runner refuses non-local URLs and dirty tracked source, seeds only the
disposable local PostgreSQL database, executes Chromium against the Docker
frontend/backend, and then assembles the registry artifact. Journey 1 proves
create, inspect, update, reconciliation, persisted state, and removal through
the manual UI and authenticated HTTP service. Journey 2 proves the matching
external API lifecycle described below. Journey 3 proves the dedicated
configuration-bundle round trip. Journeys 4–6 prove the matching shared-engine
lifecycle through the manual UI, external API, and configuration bundle.
Journey 7 proves runtime-resource tenant resolution through all three required
channels. Journey 8 proves direct-user, group-derived-user, API-client, and
service-account assignments with both predefined and custom engine roles
against each channel-provisioned shared engine. The implemented denominator is
extended by Journey 9's Effective Access source, tenant-lineage, real expiry,
and exact mapping-version checks. Journey 10 then exercises filtered and denied
process-definition, process-instance, preview-count, mutation, batch, job, task,
incident, history, and deployment-history paths. Its request ledger proves an
inventoried but unauthorized sibling definition is denied before the matching
Camunda detail request is sent. Journey 11 preserves an already-authenticated
browser page and a separate
cookie-authenticated HTTP request context. It proves both receive immediate
`403` responses after role-assignment revocation, regain only the exact
restored grant, lose access again when the source-owned runtime-tenant mapping
is deactivated through the current provisioning channel, and regain access
only after that mapping is restored and inventory is reconciled. The Journey
12 transition fixture begins with a dedicated engine from each
provisioning channel. It rejects an apply without every server-returned
acknowledgement, changes a non-topology field to invalidate the preview,
requires a fresh preview after the resulting optimistic-concurrency conflict,
applies dedicated-to-shared, proves the existing engine grant no longer exposes
runtime resources, and reverses to dedicated. The external fixture is hybrid
with tenancy explicitly owned by the manual transition workflow; the
configuration fixture uses `config_warn`, and its next bundle apply proves the
intentional conflict drift is detected and repaired. The implemented
denominator is extended again by Journey 13. Its fixture performs an initial
credential write and a second rotation through each engine's owning channel.
It compares the persistent database value without retaining it, requires the
two stored values to differ, rejects plaintext storage, compares tenant,
topology, and mapping ownership before and after, and confirms public responses
expose only `hasCredential` with `passwordEnc: null`. The configuration path
rotates only an opaque secret reference; configuration diff now classifies a
reference change as an engine update without returning either secret material
or the stored value. Journey 14 then keeps authenticated browser and API
sessions open while the owning channel decommissions the shared engine. It
proves direct engine/runtime assignments are removed, mappings and runtime
inventory have no active rows, the old session is denied before and after
recreation, and manual, external, and configuration recreation each allocate a
new stable engine ID. External and configuration retirement preserve inactive
history; manual deletion removes the disposable rows. The implemented
denominator is therefore all fourteen journeys and all thirty required channel
executions.

The Journey 10 fixture exposes a localhost-only mock control endpoint. The
runner resets its request ledger immediately before the denied detail request
and reads the ledger afterward. Health and control requests are excluded from
the ledger. This is transport evidence for the exact denied resource path, not
an assertion that unrelated, concurrent dashboard polling never occurs.

Journey 2 creates a reveal-once disposable API client, first proves the
machine principal is denied without its registrar role, then executes create,
same-payload retry, update, persisted inspection, and decommission using an
isolated bearer-token request context with no administrator cookies. The
local teardown removes its revoked API-client row and decommissioned
`e2e-*` engine inventory after the assertions complete.

Journey 3 uses the authenticated configuration-bundle API against the same
local backend and PostgreSQL database. It previews and diffs one authoritative
dedicated-engine bundle, applies the exact canonical hash, exports the
server-owned representation, previews and reapplies that export as a no-op,
then previews and applies an acknowledged authoritative removal. The test
requires the engine ID to remain stable across export/reapply and verifies that
the removed engine disappears from the subsequent export. Teardown removes
the disposable config-owned engine, apply runs, reconciliation tasks, and
config-bundle audits. This human-administrator journey proves the
configuration channel contract; it does not substitute for the separate
least-privilege CI machine-client journey.

Journeys 4–6 reuse the same two-tenant runtime inventory as Journey 7 but add
their channel-specific lifecycle requirements. Journey 4 applies two mappings
and deletes the shared engine through the UI. Journey 5 previews and applies
the mappings through the least-privilege external client and decommissions the
engine through that same machine API. Journey 6 exports the config-owned
shared engine and both mappings, previews and reapplies the exported bundle as
a no-op with stable IDs, authoritatively archives the engines and mappings,
and proves they disappear from the next export.

Journey 7 begins by proving the shared-engine administration boundary that
makes mapping possible without widening runtime access. The generic
`getAccessibleEngines` client and the default
`GET /engines-api/engines` response remain fail-closed for Mission Control
selectors. Only the Engines administration page calls
`getManageableEngines`, which sends `includeManageableShared=true`; the backend
then requires `engine:edit` on each otherwise unresolved shared engine. The
middleware unit lane covers editor allow, non-editor deny, active-tenant and
no-tenant contexts at literal 100% branch coverage. The route/schema/OpenAPI
lane rejects unrecognized query values, and the Engines page test proves the
management-only client call.

The Journey 7 manual channel creates dedicated and shared engines in the UI,
reconciles the same two-tenant mock inventory, proves dedicated inheritance,
proves that unmapped shared resources remain quarantined, applies two reviewed
mappings in the engine editor, and then proves both runtime tenant segments
resolve to the selected EnterpriseGlue tenant. The external channel uses a
reveal-once least-privilege API client and a public-shaped Docker DNS alias; the
alias resolves only inside the local Compose network, so the external URL
validation contract is exercised without weakening its private-host denylist.

The configuration channel previews, diffs, applies, and idempotently reapplies
an authoritative bundle containing the same dedicated and shared engines. It
resolves an opaque E2E-only secret reference from the backend environment,
proves the unmapped shared quarantine, applies two source-owned mapping rows,
reconciles to `ready`, and authoritatively archives both engines and both
mappings. A canonical, tenant-scoped custom-role assignment is inserted
directly into the disposable PostgreSQL database only as test-fixture setup,
because the journey's subject is configuration provisioning rather than role
assignment. All engine reads, authorization decisions, reconciliation,
mapping, and cleanup still pass through the real HTTP services and canonical
authorization evaluator; the fixture row and disposable role are removed in
teardown.

Journey 8 creates a disposable custom engine role and reveal-once API-client
and service-account credentials for each channel. It assigns the custom role
to a direct user and API client, assigns the predefined Engine Operator role
to a group and service account, verifies all four canonical assignment rows,
and exercises Effective Access for the direct and group-derived users. The
machine credentials remain separate from browser-session authentication; their
HTTP deployment, rotation, expiry, and revocation behavior is covered by the
machine-principal lane and will be repeated in the relevant later journeys.
All Journey 8 assignments, credentials, and roles are removed or archived
before the channel removes its engine.

Journey 9 adds a time-bounded assignment for one mapped shared runtime
resource and evaluates it by its engine/resource/runtime-tenant selector. The
response must identify the exact assignment and custom role, the canonical
default tenant, the mapping ID and version, and `shared` topology. The test
then replaces that assignment with an already-expired assignment and proves
the same selector is denied with no active authorization sources. This also
proves that a shared engine-wide assignment is not treated as runtime-resource
inheritance.

The journey runner succeeds when every currently implemented journey passes,
but keeps the assembled artifact visibly incomplete while any of the 14
journeys or 30 required channel executions is missing. The separate
`test:engine-tenancy:release-evidence` gate fails until traceability, local
enforcement, mutation, three-browser functional, browser-accessibility,
authorization-matrix, five-database, 14-journey/30-channel, source-coverage,
documentation-review, and compatibility-window artifacts all pass for the
same clean commit.

The detailed artifacts are fail-closed as well:

- `browser-accessibility.json` must cover error announcements, contrast,
  200% zoom/reflow, and reduced motion across Chromium, Firefox, and WebKit;
- every database entry in `database-matrix.json` must name its database
  version and schema fingerprint and pass clean install, every upgrade
  baseline, interrupted retry, schema equivalence, service behavior, rollback,
  and cleanup;
- every one of the 14 `provisioning-journeys.json` entries must execute at
  least one supported channel, all 30 required channel executions must pass,
  and every other channel must be accounted for by its declared exclusion;
- `documentation-review.json` must include zero unresolved high-risk findings
  and complete executable-example and Markdown-link results in addition to the
  three approvals. Every approval must name the exact commit, reviewer,
  reviewer mode, ISO timestamp, and an existing sanitized Markdown record under
  `test/results/engine-tenancy-review/`; and
- `compatibility-window.json` must prove that missing external tenancy is
  rejected and that the removed warning is absent from HTTP and OpenAPI
  contracts.

Generate the retained-warning compatibility artifact with:

```bash
pnpm run test:engine-tenancy:compatibility-evidence
```

This is an executable contract for the completed external-registration
cutover, not a claim about deployed SSO providers or customer adoption. It
reruns the provisioning, HTTP rejection, and OpenAPI contract tests under the
local-safe environment.

Generate the automated documentation evidence with:

```bash
pnpm run test:engine-tenancy:documentation-review-evidence
```

Engineering, security, and an independent operator then follow the
[documentation review checklist](./engine-tenancy-documentation-review-checklist.md)
and use `record:engine-tenancy:documentation-review` to retain their approvals.
Each designated independent reviewer is recorded as either `human` or
`delegated-agent`; a delegated agent must be separate from the feature
implementation agent.
The generator preserves valid same-commit approvals, while the release index
rejects stale approvals, missing evidence files, incomplete reviewer metadata,
or hand-authored `approved` flags that do not satisfy the complete contract.

The release-qualification execution order, rollback conditions, and exit
conditions are defined by the machine-readable functional coverage manifest,
the test commands in this guide, and the retained release evidence index.
The complete five-database artifact and every other release artifact must name
the same clean commit. Independent documentation review remains a separate
gate.

## Prerequisites

- the repository-supported Node.js and pnpm versions;
- dependencies installed from the workspace lockfile;
- no production identity-provider or customer credentials;
- PostgreSQL only for integration/browser lanes that explicitly start the local
  service; the focused contract lanes use isolated mocks; and
- Docker with the five fixed localhost ports available for the database matrix.

Do not reuse production tenant IDs, URLs, tokens, or secrets in fixtures.

## Focused Lanes

Run the layers in this order:

```bash
pnpm run test:engine-tenancy:foundation
pnpm run test:engine-tenancy:engine-routes
pnpm run test:engine-tenancy:provisioning
pnpm run test:engine-tenancy:mappings
pnpm run test:engine-tenancy:authorization
pnpm run test:engine-tenancy:runtime
pnpm run test:engine-tenancy:transitions
pnpm run test:engine-tenancy:operations
pnpm run test:engine-tenancy:documentation
```

Run the browser enforcement lane against disposable services in CI:

```bash
pnpm run test:engine-tenancy:enforcement
```

For the complete guarded local-Docker journey, use
`test:engine-tenancy:local-evidence` as described below.

The standalone engine-route lane deliberately runs all engine administration
and external-provisioning HTTP tests with one worker and deterministic shuffled
test order (`seed 1729`). Provisioning, mapping, transition, compatibility, and
source-coverage workflows invoke this lane separately from schema suites. Every
shared route mock is restored before each case. This makes authorization and
repository isolation explicit and prevents a passing result from depending on
source order or another test file's module state.

The authorization lane:

- runs the request-authorization suite with deterministic shuffled test order
  (`seed 1729`) so one-shot data-source, permission, deployment-eligibility,
  and access-grant mocks cannot make the evidence depend on source order;

1. validates the functional-coverage manifest;
2. enforces 100% source coverage on
   `packages/shared/src/authz/tenant-role-policy.ts`;
3. executes tenant-role inheritance, runtime visibility, topology-aware engine
   discovery, Engine Set/project-target boundaries, Starbase project access,
   route, schema, config apply/diff/export, and Effective Access tests; and
4. executes the Access Control tenant-scope UI tests.

The pull-request authorization gate additionally runs the database-backed
direct-user, group-derived-user, API-client, and service-account matrices plus
the targeted mutation guard. Their sanitized result files are retained with
the browser evidence even when a later step fails.

The transition lane:

1. validates the functional-coverage manifest;
2. holds the pure classification and topology-transition policy modules to
   100% statements, branches, functions, and lines;
3. tests every valid transition and equivalent/invalid proposals;
4. tests expiry, stale hashes, missing acknowledgements, optimistic
   concurrency, transaction-side invalidation, source ownership, and audits;
5. proves topology-aware Engine Set rematerialization for platform, owning
   tenant, and all-tenant shared-engine cases; and
6. exercises diagnostics, exact preview acknowledgements, apply, and mapping
   preview/apply in the engine administration UI; and
7. checks routes, action inventory, canonical schemas, and OpenAPI together.

Actions with routes using different resource resolvers require an explicit
`resourceResolver` at every `requireAction` call. Missing resolver selection
fails before resource lookup or authorization evaluation. The route inventory
test checks literal backend call sites; the middleware also enforces the rule
for dynamically registered actions. Single-project VCS status routes select
`project.byId`; batch status routes explicitly select their collection resolver.

The runtime lane:

1. holds `requireAction.ts` and the Mission Control runtime-resource filter to
   100% statements, branches, functions, and lines;
2. proves broad grants still use resolved same-tenant filtering on shared
   engines;
3. covers collection, exact detail, referenced detail, batch, deployment, and
   migration allow/deny paths;
4. proves missing shared mapping access makes zero engine transport calls;
5. tests tenant-specific process start/decision evaluation and no-tenant
   behavior; and
6. executes the Mission Control route and authorization inventory suites.

The mapping lane holds `EngineTenantMappingService.ts` to 100% statements,
branches, functions, and lines. Its configuration-bundle matrix includes:

- schema defaults, duplicate identities, engine references, and strategy
  mismatch;
- tenant-key resolution and denial;
- create, update, no-op, disable, and authoritative omission;
- manual or foreign ownership conflict and `config_warn` drift;
- transaction-local mapping version and runtime-resource re-resolution;
- bounded follow-up reconciliation scheduling;
- ZIP import, startup tenant-resolver propagation, and OpenAPI file-envelope
  parity; and
- export/preview/diff round-trip with the original stable tenant key.

The operations lane:

1. validates the functional-coverage manifest;
2. holds the process-local fallback counter and aggregate Prometheus exporter
   to 100% statements, branches, functions, and lines;
3. covers every bounded topology, resolution-status, principal-type, and
   declaration label, including unknown and zero-value series;
4. proves only an actual request-context fall-through increments the default
   tenant counter; and
5. proves database collection failure keeps `/metrics` available, reports a
   failure gauge, preserves process-local counters, and never emits engine or
   tenant identifiers.

The documentation lane:

1. validates every tagged JSON example with the production Zod schema;
2. validates every published tenancy curl method/path against OpenAPI and its
   request body with the runtime schema;
3. rejects untagged curl/JSON examples, literal bearer tokens, and credential
   values that are not opaque secret references;
4. checks feature-document links, anchors, and documentation-index entries;
5. verifies the external decommission schema is identical across runtime,
   OpenAPI, and the integration guide; and
6. validates the functional-coverage manifest after documentation changes.

Run package type checks after any contract change:

```bash
pnpm --filter shared run build
pnpm --filter webmodeler-backend run typecheck
pnpm --filter webmodeler-frontend run typecheck
```

After the focused lanes are green, produce a same-clean-commit aggregate for
the security-critical modules:

```bash
pnpm run test:engine-tenancy:source-coverage
```

The runner refuses a dirty worktree, clears inherited database/secret
configuration in favor of `scripts/local-safe-test.env`, executes every
literal per-file 100% coverage lane, verifies the commit did not change, and writes
`test/results/engine-tenancy-release/source-coverage.json`. It covers
provisioning, mapping, tenant-role policy, request/runtime filtering,
classification/transition policy, operational metrics, API-client and
service-account services, the policy service, and API-client middleware. It
does not claim 100% source coverage for unrelated monorepo files.

## Required Authorization State-Space

`TEN-AUTHZ-016` is the fail-closed contract for this gate. Run its fast
registry/model validation with:

```bash
pnpm run test:authz:state-space-foundation
```

It compares `test/authz/authorization-state-space-contract.json` with the
production principal, resource, permission, role, action-operation, and
action-risk registries; verifies that every named invalidity, equivalence, and
execution rule points to a real test; and regenerates the independent
cross-boundary model. Adding a canonical value without classifying it fails
this lane. This fast contract does not substitute for the full retained
artifact.

Generate the current executable state-space report with:

```bash
pnpm run test:authz:state-space-evidence
```

For a machine that may run Docker and non-browser tests but is not authorized
to drive the authenticated browser flows, use:

```bash
pnpm run test:authz:state-space-local-evidence
```

This runs the same local build, registry, invalidity, request-authorization,
and PostgreSQL matrix lanes, but writes the separate
`test/results/engine-tenancy-release/authorization-matrix.local.json` with
status `incomplete` and `releaseStatus` `local-evidence-only`. It names the
deferred browser acceptance lanes and is intentionally ignored by the release
index. It is useful diagnostic evidence, never a substitute for the full
command.

The runner builds the shared registries and executes the canonical/invalidity
contracts, generated action/route contracts, permission and role contracts,
guarded PostgreSQL principal/scope/model matrix, three-browser stale-session
journey, and localhost decommission/recreation journey. It refuses a dirty
worktree and writes
`test/results/engine-tenancy-release/authorization-matrix.json`.

The implemented generation follows this order:

1. read dimensions only from production registries and store their hashes and
   counts;
2. classify each tuple with a versioned applicability rule—`supported` or a
   stable invalidity ID and reason;
3. derive the expected decision from a declarative model that does not call the
   production evaluator;
4. execute every supported cell and at least one witness for every invalidity
   class at the correct unit, PostgreSQL integration, HTTP, or browser layer;
5. expand any equivalence-compressed cell back to its represented canonical
   tuples and prove that the rule is behavior-preserving; and
6. retain `authorization-matrix.json` from the exact clean commit.

The current denominator is 143,236,800 raw tuples. Named applicability rules
reduce this to 52,560 compressed applicable behavior cells; 326 canonical
action, permission, and role cells are executed separately. The artifact
proves 53,295,840 behavior-preserving action/observation expansions, records
12 invalidity classes, and keeps all missing, skipped, quarantined, unknown,
and unexpected counters at zero. The full runner is required for release
evidence; a registry-only pass is not enough.

The artifact is complete only when:

```text
classified canonical values / canonical values = 100%
executed applicable cells / applicable cells = 100%
executed invalidity witnesses / invalidity classes = 100%
covered action, permission, role, resource and dimension values / canonical values = 100%
missing = skipped = quarantined = unknown = unexpected = 0
```

Custom roles do not require executing the raw powerset of independent
permissions. They do require every tenant-safe permission individually at every
supported scope, every prohibited permission rejection, every predefined role,
every cross-policy interaction, and a generator proof of independent union
behavior. Direct/group inheritance, users/machine principals, scope narrowing,
tenant isolation, future/expiry/revocation, edits, role deletion, and stale
sessions remain mandatory.

The focused matrix proves:

| Boundary | Positive case | Negative case |
| --- | --- | --- |
| Permission classification | every project permission and explicit runtime-safe engine subset | every platform and unsafe engine permission |
| Project inheritance | same-tenant project | sibling-tenant project |
| Dedicated engine | same-tenant dedicated engine | sibling tenant or unsafe permission |
| Shared runtime | resolved exact resource plus tenant scope | broad shared-engine/Engine Set, unresolved, stale, null, or sibling tenant |
| Assignment API | authenticated tenant replaces request value | caller-supplied sibling tenant cannot be persisted |
| Configuration | tenant role/assignment preview, diff, apply, export | unsafe tenant-role permission |
| Config mapping | stable tenant key, shared strategy, source-owned create/update/export | dedicated engine, strategy mismatch, foreign owner, unauthorized tenant, stale authoritative removal |
| Effective Access | sanitized mapping lineage | raw claims, credentials, or foreign inventory |
| UI | Current tenant for every supported principal | no raw tenant-ID field |
| Engine topology UI | canonical dedicated/shared create, diagnostics, exact preview acknowledgements, mapping dry run/apply | raw tenant entry, unacknowledged apply, source-owned mutation, or shared engine-wide access |
| Mission Control collection | resolved keys plus exact runtime-tenant scopes | broad shared grant, unresolved row, wrong runtime tenant, or unbounded response |
| Mission Control detail/mutation | exact resolved inventory and authorized live lineage | no mapping, ambiguous key tenant, uninventoried detail, batch, deployment, or migration |
| Classification | explicit dedicated/shared and safe engine-wide default proposal | ambiguous resource-aware and invalid topology |
| Topology transition | all four supported transitions | unchanged proposal, stale/expired hash, missing acknowledgement, source-owner bypass |
| Transition apply | atomic state change, quarantine/resolution, materialization invalidation, reconciliation | optimistic concurrency failure rolls back before dependent writes |
| Engine Set rematerialization | platform/owning-tenant dedicated sets and all tenant shared sets, each persisted in set scope | caller tenant cannot partially rewrite a platform set or grant shared runtime access |
| Operations | bounded engine/resource resolution gauges and actual default-fallback counters | no engine/tenant identifiers; persistence failure reports collection failure without breaking the scrape |

Any new canonical permission must make the classifier test fail until it is
explicitly reviewed as tenant-safe or prohibited.

## Local HTTP and Browser Evidence

### Resource Administration journeys

The seeded local authorization runner includes two complementary Resource
Administration journeys:

- `resource-administration-local.spec.ts` exercises Engine Sets, Runtime
  Resources, and Project Targets through the real browser and API, including
  reload persistence, Camunda-mock reconciliation, allow/deny deployment
  evaluation, archive confirmations, and 390 px layout checks.
- `resource-scope-assignments-local.spec.ts` creates Engine Set, Runtime
  Resource, and Runtime Resource Set assignments through the Assignments UI,
  then signs in as each scoped persona and verifies the allowed inventory and
  denied sibling boundary against the backend.

Both specs use the synthetic fixture written by Playwright global setup and
removed by global teardown. Cleanup includes E2E-owned Engine Set
materializations, Engine Sets, Project Targets, role assignments, projects,
and principals, so repeated local runs do not accumulate authorization state.
The deterministic Camunda service is addressed inside Compose as
`http://camunda-mock:9080/engine-rest`. Only the E2E Compose overlay enables
that named HTTP/private endpoint; do not copy those allowances into production
configuration.

Run the full seeded browser suite with:

```bash
pnpm run test:authz:local-smoke
```

For retained Resource Administration screenshots, set
`MANUAL_UI_SCREENSHOT_DIR` when running the resource-administration spec. The
canonical evidence naming is documented in
`identity-access-ui-evidence-report.md`.

When a running local stack is required, use isolated local tenants and engines.
The authorization PR workflow starts PostgreSQL, the backend, frontend, and a
Camunda-compatible mock before running Chromium. Scheduled jobs repeat the
smoke in Firefox and WebKit. For one retained local artifact covering all
three targets, run:

```bash
pnpm run test:authz:local-smoke:cross-browser
```

The command tests Chromium with the host Playwright installation and uses the
local TLS frontend for WebKit. On macOS it runs Firefox and WebKit in the
pinned Linux Playwright container by default: current macOS releases can
reject Playwright's ad-hoc-signed host executables before a test reaches the
application. The test container receives only an allowlisted PostgreSQL
connection, the TLS frontend and its frontend upstream, backend, and disposable
Camunda mock on a fresh Docker `--internal` network; it has no external egress
and its temporary network is removed on exit. Its Playwright image is
digest-pinned. On a first run, a separate bootstrap container may download the lockfile dependencies;
that bootstrap has no application credentials, mounts source read-only, and
never joins the application network. The isolated test container then installs
offline. Seed setup and teardown reject any non-local URL or database host
before opening a direct connection. It uses fresh synthetic records and direct
database cleanup. Set `PLAYWRIGHT_FIREFOX_EXECUTION=native` or
`PLAYWRIGHT_WEBKIT_EXECUTION=native` to require a host runtime; set either to
`container` to use the container deliberately on another operating system.

The local backend must be published on its loopback port for these browser
fixtures, including the direct Effective Access calls. The container fallback
also requires the local TLS frontend. From the repository root, create the
development CA and start the complete local test stack with:

```bash
bash infra/docker/keycloak/generate-local-tls.sh
docker compose --project-directory . --env-file .local/docker/env/docker.env \
  -f infra/docker/compose/docker-compose.yml \
  -f infra/docker/compose/docker-compose.e2e-mission-control.yml \
  -f infra/docker/compose/docker-compose.backend-expose.yml \
  -f infra/docker/compose/docker-compose.keycloak.yml \
  -f infra/docker/compose/docker-compose.keycloak-tls.yml \
  up -d --wait db backend frontend frontend-tls camunda-mock
```

This starts only the services needed by the local authorization suite; it does
not start a real IdP or use customer credentials. Leave the stack running for
the matrix and inspect `docker compose ... ps` if the fallback reports a
missing `frontend-tls` service.

`TEN-UI-006` runs the separate database-free accessibility matrix against the
same local frontend with:

```bash
pnpm run test:authz:accessibility:cross-browser
```

It executes four Access Control workflows plus five Identity Provider/Identity
Mapping workflows in Chromium, Firefox, and WebKit. The matrix covers assertive
error announcements, WCAG AA contrast on primary controls, 200% zoom/reflow,
reduced motion, keyboard-only identity-tab selection, and config-lock/config-
warning mutation behavior. The runner sets `E2E_SEED_USER=false`, so global
setup and teardown cannot open a database connection. It writes
`browser-accessibility.json` only after all 27 executions pass.

The cross-browser enforcement smoke also includes
`variable-access-control-local.spec.ts`. In every browser it proves that the
backend redacts variable values before they reach Mission Control, permits
value reading only with the corresponding permission, and permits an edit only
when the editor permission is present and the engine returns the next value.
This is a real browser-to-backend-to-Camunda-mock flow, not a frontend-only
visibility assertion.

For a principal that has `engine:instance:view` only on a runtime resource or
Runtime Resource Set, `/api/authz/me/permissions` exposes a deliberately
coarse `engines[].runtimePermissions` navigation marker. It contains neither a
runtime-resource key nor tenant lineage. The frontend may use that marker only
to admit the principal to the read-only Mission Control process/decision
sections; the backend still filters every picker, collection, detail, and
mutation against the resolved runtime inventory. The seeded browser smoke must
therefore prove both that the permitted process is selectable and that its
sibling is absent.

The scheduled adapter/backstop job runs the existing Camunda 7 and Operaton
native-authorization/sidecar suites through `pnpm run test:authz:adapter-backstop`.
The broader local command `pnpm run test:authz:extended-matrix` combines the
authorization state-space, custom-role matrix, variable boundary tests, and
both adapter paths when a full Docker-enabled matrix is needed before release.

On macOS, this matrix uses the same Firefox/WebKit container fallback as the
seeded authorization smoke. It retains the `E2E_SEED_USER=false` guarantee:
the container runs the accessibility suite only and global setup/teardown does
not open a database connection.

The executable local enforcement journey requires:

- a healthy Docker deployment at the default local frontend/backend URLs, or
  explicit local `PLAYWRIGHT_BASE_URL` and `ENGINE_TENANCY_API_URL` values;
- `.local/docker/env/docker.env` and the generated local CA;
- Playwright Chromium; and
- no `requires_review` or `conflict` classification rows.

Observe without applying existing `ready_for_apply` rows:

```bash
pnpm run test:engine-tenancy:local-evidence
```

Apply the evidence lane's single owned default-tenant proposal through preview
and the exact required acknowledgements:

```bash
ENGINE_TENANCY_APPLY_READY=true pnpm run test:engine-tenancy:local-evidence
```

The evidence fixture creates one disposable, unowned dedicated engine in
`migration_required`. Apply mode uses the platform engine-registration
permission to preview and classify that quarantined row without creating an
engine-scoped assignment. The owned-engine allowlist is asserted to contain
exactly that row: other existing proposals are reported but never changed.
The permission is not accepted for any other engine state and does not grant
engine or runtime visibility. The runner never applies a review or conflict
row. Both modes create and remove disposable dedicated/shared engines and
prove the shared unmapped-to-mapped lifecycle.

`TEN-MIGRATION-008` requires zero review/conflict rows and proves that exactly
the owned migration fixture changes to classified state. `TEN-RUNTIME-007`
requires zero active unmapped resources, mapped visibility after
reconciliation, and healthy aggregate metrics. Playwright keeps transient
screenshots/traces under `test/results/playwright`; the runner writes stable,
sanitized `requirement-evidence.json` and `local-enforcement.json` under
`test/results/engine-tenancy-release`. CI uploads `test/results` for 14 days.

`TEN-AUTHZ-008` proves that a null-owned dedicated engine is not a default-tenant
fallback in direct, collection, invitation, assignment, or runtime evaluation.
The request-authorization module is held to 100% statements, branches,
functions, and lines, including tenant-present and platform-scoped branches.
`TEN-AUTHZ-009`, `TEN-AUTHZ-010`, `TEN-AUTHZ-011`, and `TEN-AUTHZ-012` extend
that proof to engine lists, Engine Set selectors, project
accessed/pending/available lists, legacy project access, and project-engine
target creation. The positive side of the same matrix proves same-tenant
dedicated, authorized platform-wide dedicated, and shared connection discovery
remain available.

For a manual review:

1. create one dedicated engine in tenant A;
2. create one shared engine and map one runtime resource to tenant A and another
   to tenant B;
3. assign Tenant Viewer and a custom tenant role to separate principals;
4. verify same-tenant project/dedicated/shared-resource decisions;
5. verify sibling and unresolved resources deny;
6. inspect Effective Access mapping lineage; and
7. remove the assignment or mapping and verify access disappears immediately.

For a configuration-owned mapping, also run this lifecycle:

1. preview an additive bundle and confirm one
   `engine_tenant_mapping:create`;
2. apply and confirm one mapping-version increment plus a queued runtime
   reconciliation task;
3. export and verify the mapping, engine, and tenant keys are unchanged;
4. attempt a manual edit against `config_locked` and confirm denial;
5. repeat with `config_warn`, confirm diff reports update drift, and reapply;
6. omit the row from an authoritative bundle, review and submit the returned
   archive acknowledgement; and
7. confirm only that bundle's row is inactive while a seeded external row on
   the same engine remains active.

Capture only sanitized response bodies, mapping versions, test IDs, and browser
traces. Never retain tokens, credentials, raw SSO claims, or private endpoints.

## Failure Diagnosis

- A new permission fails the tenant policy test: classify it deliberately; do
  not widen the tenant set by prefix.
- A shared resource is absent: inspect resolution status and mapping version.
  `unmapped`, `conflict`, and `stale` are expected to remain invisible.
- A dedicated engine is absent: verify its persisted tenant and authenticated
  request tenant agree.
- Config preview rejects a tenant role: use only catalog entries marked
  `tenantSafe`.
- Effective Access lacks mapping lineage: verify the runtime row is resolved and
  the referenced engine still exists.
- A browser control is disabled: verify the actor has platform Access Control
  management permission; tenant roles do not delegate RBAC administration.

## Cleanup and Evidence

Use unique test tenant, engine, mapping, group, role, and assignment keys. Remove
them after both successful and failed local runs. CI retains failure diagnostics
for 14 days and publishes authorization decision coverage separately.

Playwright may clear only `test/results/playwright`. It must never clear
`test/results/engine-tenancy-release` or
`test/results/engine-tenancy-mutation`, because those directories combine
evidence produced by independent lanes.

The authoritative traceability source is
`test/authz/engine-tenancy-functional-coverage.json`; an undocumented or
unlinked test does not close a functional requirement.

The latest complete evidence summary is
[Engine Tenancy Functional Test Report](./engine-tenancy-functional-test-report.md).

### Project creation and existing-project Git connections

The create-project wizard validates local, online-repository and clone requests
and their canonical receipts before acknowledging success or navigating. Engine
import previews are metadata-only and must match the selected engine and their
file counts; the server still authorizes and prepares the actual import. Creation
owns the submitted form and authenticated session. Closing or replacing that form
suppresses late UI continuations without cancelling or undoing an issued write.
An uncertain receipt or failed access refresh requires reconciliation before retry.
A successful access refresh may add the created project's permissions, but must
still match the original authenticated session.

Existing projects use the project service-token connection settings. They do not
use the legacy metadata-only repository init/clone endpoints as proof of remote
repository creation or content import. Provider choices come from validated
provider records, including their seeded UUIDs, rather than provider type names.
New-project creation uses the single saved provider credential; ambiguous saved
credentials cannot silently select a different connection. Private token values
are not copied into project-creation requests or mutation caches. Server action
permissions, credential validation, endpoint policy and database isolation remain
authoritative.

### Existing-project file and archive imports

The project contents upload action owns the file-picker, file-read and receipt
continuation for the original project, folder, authenticated session and action
availability. A view or authority change suppresses remaining dispatch and UI
callbacks; it does not cancel an already issued server operation. Duplicate
selection is blocked while pending. Malformed receipts or failed post-write
refreshes require reconciliation before another upload in that view.

Diagram uploads parse XML and check the definitions namespace, extension/type
agreement and unsupported Zeebe extensions before sending the canonical create
request. This browser validation is feedback, not a server security boundary or
proof of engine execution. File creation checks destination-folder ownership and
inserts the file and initial version in one transaction. Metadata moves reject
foreign-project folders; file breadcrumb reads bind every ancestor to the file's
project and reject cycles. No migration, RLS policy or privilege change is needed.

ZIP imports preserve their existing project-root destination, even when a folder
is selected in the browser. Their exact metadata receipt is shared by the route,
OpenAPI and browser. Counts acknowledge the import request; independent contents
and version checks remain the verification of resulting state. An imported file
must still pass ordinary source-bound save and deployment verification.

### Project folder mutations and traversal

Folder creation, rename and move validate the destination and its complete
ancestry in the authorized project. Preview, archive paths and cascade deletion
traverse only that project's rows and reject cycles. Ordinary folder-edge writers,
file insertion/moves and archive import acquire the project row inside their
transaction before checking the tree; folder deletion collects and removes its
subtree under the same fence. PostgreSQL concurrency and rollback tests exercise
this behavior. Cross-database acceptance remains a separate release gate.

Folder operations leave version saving explicit. They do not launch a background
commit of unrelated project drafts. The move picker consumes the validated
complete folder list and stays disabled when that list cannot be verified.
Browser mutations validate canonical receipts and own their dialog, project and
authenticated-session continuations. An uncertain write stops further dispatch
in that reviewed view; a closed or replaced view suppresses late success without
undoing an issued request. Deletion requires a verified informational preview,
but that preview is not an atomic retained deletion plan. A no-content response
acknowledges the request; independently reading resulting state is still needed.
No migration, RLS policy, server permission or privilege is relaxed.

### Saving and publishing file removals

A removed file remains dirty until a complete project save records its deletion.
Uncommitted-status IDs include stable deleted-file IDs or retained legacy working
IDs as status markers; they are not permission to read or save a missing file.
File-scoped saves still require current project files and preserve the saved
state of unselected siblings, including their pending removals.

Complete saves reconcile only the requested project and its owned draft branch
before checkpointing. Reconciliation detects duplicate stable/legacy identities
before issuing writes, records removals as tombstones, and preserves the current
file's exact nullable folder metadata. An empty new project cannot create a
version or initialize a draft through a refused save. A project with a retained
active baseline can explicitly save a deletion-only version. Publication retains
those tombstones, so removed files are not reintroduced into the published tree.

The ordinary deployment-source checks still require an exact saved revision.
The Git exporter can delete a removed diagram path while exporting surviving
reviewed files; an empty-project Git push remains refused. No remote repository
wipe capability, schema migration, database policy or permission is introduced.
Checkpoint reconciliation and save are separate database steps; after a failure,
read the branch and version state before considering another save.

### Atomic saved-content restoration

Project and selected-file restore routes share a closed optional empty request
body; file scope is explicit in the selected-file URL. Restores verify active
snapshot contents against their retained hashes and resolve every current target
in the authorized project before writing. Missing, incompatible, aliased or
ambiguous targets stop the operation. Tombstones are skipped in project content
restore and cannot satisfy a selected-file restore.

Content restoration preserves current names and folder locations, retains files
added after the saved version, and does not recreate removed files. BPMN process
and DMN decision IDs are derived again from the restored XML using the ordinary
sanitization path. The restored contents, owned draft rows, new checkpoint, branch
head and file-version records share one TypeORM transaction. Failure at any of
those persistence stages rolls them back together. Branch initialization may
precede this transaction; it does not change file contents.

The transaction manager is an internal server dependency passed through the VCS
facade, never a request parameter. Transactional file-version bookkeeping errors
propagate rather than becoming successful restore receipts. Existing callers
that do not supply a transaction retain their established behavior. A lost commit
acknowledgement still requires independent state reconciliation before retry.

Local file-history restore uses the same project-row fence and commits the file
update and its new restore-history entry together. It derives diagram identities
again and returns a closed receipt bound to the requested file and version.
Deployed-snapshot restore validates stable or unambiguous legacy identity, raw
content hash and project/type before copying content into the draft. When both
commit and semantic file-version selectors are supplied, their retained mapping
must agree. This endpoint does not launch a background VCS update: an explicit
Save reconciles the draft and creates its checkpoint.

History and deployed-restore clients validate their response before clearing
private drafts, recording hotfix context or reloading. History refreshes must also
succeed. Continuations are bound to the initiating file, selection, permission
snapshot and browser session; replaced or closed views settle silently. An
unverified response or failed refresh blocks another submission in that view
until the caller reloads and reconciles the result. These UI fences do not grant
server authority or make an uncertain write safe to retry.

### Engine deployment deletion from file history

The history panel deletes the entire selected engine deployment, including its
definitions and resources; its scope can include files other than the displayed
file. Saved Starbase versions remain intact. The panel always sends
`cascade=false`, so running instances are not cascade-deleted and the engine can
refuse an in-use deployment. The existing engine deployment-delete action
authorizes the request independently of the project history permission.

Confirmation and refresh belong to the original engine/deployment, file,
principal, tenant and permission snapshot. Replaced views cannot receive late
completion callbacks. Each target can be submitted once in that view; a lost
acknowledgement or failed refresh requires reconciliation rather than another
DELETE. Both the engine adapter and the browser require HTTP 204 and a settled
empty response stream. Other success statuses are unverified and do not become
deletion acknowledgements. Historical deployment lineage is retained.

The legacy and canonical error-handler import paths share one `AppError` class.
Typed engine failures therefore retain their sanitized HTTP status across the
service/route boundary instead of becoming generic errors due to class-identity
drift. This does not change authorization, tenant policies or migration floors.

### Runtime navigation from saved history

Saved-history runtime links require one unambiguous artifact of the displayed
file type, a canonical key and engine identity, and a positive safe integer
version. Multiple matching definitions open the saved-file preview rather than
selecting a runtime definition by version rank.

Both bridge API clients parse the canonical decision response and bind returned
project, file, engine and target identities to the submitted selectors. Allowed
responses also require complete identities, no missing actions and matching
definition/kind lineage. Structured denials retain their reason when early
resolution cannot supply every identity. Browser response checks do not replace
the bridge service's authorization or the destination API's guards.

The history panel owns the latest bridge selection and its original file,
tenant URL, principal/session, permission snapshot and preview lifetime. Late
allowances, denials and errors cannot navigate or update a replaced view. Query
parameters are constructed from the captured artifact, without retargeting an
earlier decision to the current selection.

Mission Control's process overview/detail and decision overview/detail Edit
links share the reverse handoff. The selected edit-target response must match
the current engine, definition key, kind and version. Its project/file identities
and optional commit/file-version selectors are validated and copied before the
bridge request. Invalid, refreshing or noneditable metadata cannot dispatch.
Version changes (including switching away and back), instance/route changes,
permission/session replacement and target updates revoke older callbacks.

Navigation retains only the verified source selectors; absent commit or semantic
file-version values remain absent. Concurrent clicks in the same selection issue
one bridge evaluation. A current denial remains visible, while stale denials and
failures cannot update the replacement selection. These controls preserve the
server-owned runtime-resource edit-target and composite bridge checks; they do
not infer fine-grained runtime grants from the browser permission snapshot.

The Editor validates Mission Control source parameters independently. Exactly
one process or decision key, an engine and a canonical positive integer engine
version are required; repeated selectors, fractional/coerced versions and
noncanonical identities cannot start preview or hotfix actions. An ordinary
Editor URL does not become a deployed-source restore merely by adding commit
or file-version parameters. When both saved selectors are supplied, both must
match before the current draft can be treated as the exact baseline.

Preview requires an exact commit reference and uses only the existing saved
snapshot read path. A file-version-only source can use the server's guarded
hotfix resolver, but its preview action is unavailable with an explicit reason;
the client does not guess a commit from ranked or truncated history. Snapshot
labels describe the requested source, not a verified runtime correlation.
Dismissal, read-only view and save-first confirmation belong to the original
file, source URL, route, session and permission lifetime. Replacing that context,
including switching away and back, revokes retained actions and dialog state.
Existing server authorization, collaboration ownership and restore-receipt
verification remain mandatory.

The Editor's Mission Control action uses the same single-definition artifact
selection as saved history. It requires a deployment for the explicitly selected
engine and file, with one valid definition of the file's runtime kind. Multiple
matching deployments or definitions, invalid versions and absent selected-engine
lineage leave the action unavailable; the client never falls back to another
engine or chooses a definition by its version rank.

Before opening the runtime view, one refresh must retain the captured deployment
metadata, followed by the existing composite bridge decision for the exact
project, file, engine, definition ID and key. A failed refresh cannot adopt cached
metadata. A changed deployment requires a fresh user selection. The continuation
is bound to the file, selected engine, route, view, tenant, actor, session and
permission lifetime; duplicate clicks issue one evaluation, and stale results
cannot navigate or replace current notices. This read-only path does not change
the engine selection itself. Composite and destination APIs remain authoritative
for access; client metadata validation does not confer runtime permission.
Both Editor action rows wrap so the runtime link remains visible at narrow
viewports; browser checks must verify the button's viewport boundaries.

### Incoming runtime definition links

Mission Control resolves an incoming process or decision key and optional positive integer version against the selected engine's completed definition query before enabling definition-specific reads. Apply the key, exact version and optional process node together over persisted filters. A key-only link chooses the unique latest version. Missing, invalid, duplicate or ambiguous selectors retain the link and show an explicit clear action; they must not substitute another definition or version. Consuming selectors preserves the engine, source-instance and unrelated query parameters. Client selection does not replace server authorization.

Regression coverage must open links over a different persisted key/version, delay definition loading, reject unavailable and fractional versions, and verify the exact definition IDs used for diagrams, history, activity counts and edit-target lookup. Process count previews wait for the resolved ID when a version is selected. Replaced route/session/engine contexts cannot apply old continuations. Normal process filters retain the all-versions option.

### Starting a selected process version

The overview Start action requires a single resolved definition version. Its dialog binds the engine, immutable definition ID, key, version, route, actor, tenant, session and permission snapshot. Changing any of that context discards the old dialog; duplicate submits and old completions cannot apply to a replacement view. Invalid variable maps, reserved names and nonfinite JSON values fail before dispatch. A failed or mismatched acknowledgement blocks automatic resubmission; verify instances independently before starting another operation.

`POST /mission-control-api/process-definitions/{id}/start` takes the closed shared request (`engineId`, optional `businessKey` and engine-native `variables`) and uses the existing process-start action with the definition-ID runtime guard. The response must contain a nonempty instance ID and the exact `definitionId`. The compatibility `/key/{key}/start` endpoint continues to mean latest by key; the versioned UI does not use it. Tests must trace exact older-version execution, same-key cross-tenant denials, missing context, revoked permission, response loss, malformed receipts and stale dialog lifetimes. No entity or migration changes are involved.


### Migration review and engine transport

Migration instructions use `sourceActivityIds` and `targetActivityIds` arrays throughout the wizard, shared request schema and engine transport. Preserve every generated target and explicit false trigger flag; a cleared manual mapping stays unmapped. Inventory and Carbon selector initialization must retain a selected older source version. Auto-map is explicit and cannot replace an existing engine suggestion or manual choice.

A clean validation belongs to one detached plan, exact instance selection, variable set, execution options and authenticated context. Any change invalidates it, including a same-account session or permission replacement. Late generations and validations cannot populate a replacement draft. Review displays immutable options; both execution modes share a synchronous dispatch latch. Require the canonical direct or batch acknowledgement, and block automatic replay after an uncertain outcome. Server runtime-resource and action guards remain authoritative at execution.

Navigation selection storage is scoped to the authenticated user and tenant. Ignore the former global cache; never turn an invalid or different-engine handoff into an empty source-wide selection. Keep variable values and audit reasons out of session storage and query-cache keys.

Migration variables use global process scope. JSON is serialized once as engine `Json`; unsupported local scope and invalid numeric values are refused. The backend places variables inside the engine `migrationPlan` for direct and batch execution. Validate those same variables with the plan, consume `variableReports` as a name-keyed map, and surface its failures before execution. No entity, SQL migration, database privilege or tenant-policy changes are required.

## Historic process lookup errors

Exercise missing historic process IDs through both engine-wide and resource-aware
authorization. Only a typed engine GET 404 becomes a generic HTTP 404. The engine
tenant check and runtime-resource permission lookup must still run; a foreign
engine must be rejected before instance transport. Upstream 401/403, throttling,
transport and availability errors must retain their failure classification. Test
that unknown errors expose no engine URL, credentials or upstream response body.

Runtime process-instance reads use the same typed not-found classification as historic detail. Exercise both production compatibility and modular routers: engine-wide handler reads and resource-aware guard lookups must return generic `NOT_FOUND` only for a typed engine read 404. A process completing between authorization and the handler follows the same rule. Foreign engines remain denied before transport; upstream authentication, availability, write failures and lookalike errors must retain their original classification.

The source-to-OpenAPI check inventories all nine instance-read paths from both routers and verifies their explicit tenant and tenant-host compatibility operations, engine selectors, authentication, success contracts and safe errors. It also validates the complete strict authorization route inventory and requires each tenant alias to retain the canonical resolver and additional checks. Keep the frontend's engine-selected detail read aligned with these operations.

## Real engine access browser workflow

Run `pnpm run test:e2e:engine-access` against a running local application and
its disposable PostgreSQL database. Export the application's test database
environment, `NODE_ENV=test`, `ADMIN_EMAIL`, `ADMIN_PASSWORD`, and
`PLAYWRIGHT_BASE_URL`. The fixture requires a loopback PostgreSQL host and a
database name containing `test`. Set `PLAYWRIGHT_BROWSERS=chromium,firefox,webkit`
for the responsive browser matrix. Each browser creates its own engine and
person, signs in through the application, and removes its fixture after the run.
