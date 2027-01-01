# EnterpriseGlue Codex workflow plugin

EnterpriseGlue development skills are versioned in
`plugins/enterpriseglue-dev-workflows`. The repository marketplace manifest is
`.agents/plugins/marketplace.json`; personal copies under `~/.codex/skills` are
not the source of truth.

## Validate

From any EnterpriseGlue worktree:

```bash
bash plugins/enterpriseglue-dev-workflows/scripts/validate.sh
```

CI runs `pnpm run test:codex-plugin`, which checks the plugin/marketplace
contract, all skill metadata, portability, and bundled deterministic helpers.
The local validation script additionally runs Codex's official plugin and skill
validators.

Documentation changes also run `pnpm run guard:documentation-boundary`. See the
[documentation publication policy](documentation-publication-policy.md) for
the repository, Product Hub, customer CMS, and CI-evidence boundaries.

## Install or update

Install the repository marketplace once, using the repository root that
contains `.agents/plugins/marketplace.json`:

```bash
codex plugin marketplace add /absolute/path/to/enterpriseglue-the-bridge-oss
codex plugin add enterpriseglue-dev-workflows@enterpriseglue
```

After pulling an updated plugin, reinstall it and start a new Codex thread so
the updated skills are loaded. Do not hand-edit the marketplace or installed
plugin cache. Remove or move aside legacy personal `~/.codex/skills/enterpriseglue-*`
copies before reinstalling because personal skills can shadow the maintained
plugin.

## Repository lifecycle guard

The shared `references/repository-lifecycle.json` file is the source of truth
for active and retired core repositories. Lifecycle-sensitive skills read that
registry before selecting repository scope. The bundled
`scripts/check-repository-lifecycle.mjs` guard blocks status, CI, dependency,
release, deployment, and write operations against retired repositories. Only an
explicit `historical-read` operation can inspect a retired repository, and it
must also pass `--allow-historical`.

The standalone EE repository is retired and excluded by default. Forward work
belongs in the OSS host or the independently owned plugin repository.

## Included workflows

The delivery commands have separate human authorization boundaries:
`/new-change` ends with verified local changes; `/ship` pushes and merges code
PRs; `/release` publishes one approved batch of merged PRs. Do not automatically
advance from one command to the next. Code PRs keep their technical docs and
release fragments, while the release command owns the combined versioned
document, exact candidate qualification, tag and package/image publication.
Release Please PRs cannot be merged by the shipping default or PR autopilot.
See [Release-note and versioning process](release-notes-process.md) for the
non-publishing preparation and explicit batch publication dispatch.

### Release security inventory

Run the following read-only check before release preparation and again
before publication. The GitHub CLI needs access to Dependabot alerts,
issues, releases, Actions runs and their artifacts in the OSS repository.

```bash
node plugins/enterpriseglue-dev-workflows/skills/enterpriseglue-release/scripts/check-release-security.mjs
```

Exit 0 means no open alerts, drift issue or nightly image findings. Exit 1
means the check could not establish complete evidence. Exit 2 lists items
for review, including lower severities in a successful nightly run. Keep
the output private. Compare the published image digests, scan dates and
affected dependency paths with the proposed release. A fix on main can
already cover a finding in the published image. Verify it in the candidate
scans and check the new published images before closing the issue.
See [Security dependency updates](../runbooks/security-dependency-updates.md)
for runtime verification.

### Workflow coverage

The plugin contains the existing EnterpriseGlue lifecycle skills plus focused
documentation-governance, PR-readiness, UI-evidence, access-governance
verification, contract-parity, and plugin-development skills. The OSS
repository is the sole product-host workflow target; product-specific
capabilities route to their owning plugin repositories. Legacy OSS-to-EE and
EE-sync triggers remain only as safe redirects and do not authorize EE writes.
The staging-delivery workflow treats EnterpriseGlue Cloud as an independently
evidenced delivery target and reports publication, image assembly, candidate
installation, staging default promotion, and production promotion separately.
When the protected Cloud environments opt into pre-launch single-release mode,
the workflow permits only an empty paused Preview to be withdrawn automatically,
then advances the exact healthy latest deployment to the staging default and
retires its predecessor so one route remains. F01 stays an acceptance and
production gate instead of blocking staging iteration, and production behavior
is unchanged.
For staging-only early retirement it also distinguishes lifecycle
classification from actual drain compatibility: stale or missing compatibility
must be refreshed through exact retained-release probes and an atomic
control-plane record before the ordinary drain begins. If a mutation retains
the shared lock, the workflow requires incident-bound failed-run artifacts and
fresh live-state proof before a generation-conditional takeover; it never
releases a lock merely because it is old.
Retained runtime identity is derived from the signed deployment evidence rather
than a remembered version. The normal retirement deletion boundary validates the
current plan schema and uses the repository's supported TSX loader. If a run has
already completed database retirement, sole-route publication and gateway
rollout but stopped before its first Kubernetes deletion, the staging workflow
selects a narrower incident-bound continuation: it re-attests the signed sole
runtime and exact original residuals, prunes only those UID/resourceVersion-bound
objects, and cannot replay the completed database, tenant, route, gateway or
control-plane effects.
After the staging control plane exists, provisioning registrations, release
readiness targets and the shard heartbeat are release-activation-owned. The
staging skill requires Terraform to read and preserve the serving API/worker
values, reject disagreement or partial service state, and use protected
environment metadata only as a bootstrap seed and recovery mirror. This keeps
an unrelated infrastructure apply from silently restoring an older release.
`agents/openai.yaml` metadata is generated and validated for every skill.

Repository scripts and tests remain the authority for deterministic behavior;
skills select and orchestrate those commands rather than duplicating product
logic.

## Local-first verification cadence

The new-change, test and ship skills integrate one independently reviewable
capability with its related tests and technical documentation. Focused checks
support development; the full relevant local gate runs against the frozen
ready-PR or candidate revision, followed by one protected submission. Split for
repository ownership, review size, risk or independent rollout boundaries.

Reuse passing evidence while source, dependencies, configuration and environment
remain applicable. After edits, rerun affected checks and the full gate when
impact warrants. Persistence feedback includes the deployment's primary database;
required portability, browser, image, security and aggregate acceptance remain
milestone gates. Unavailable local checks must complete in protected CI or
authorized staging. These rules preserve shipping, publication and deployment
authorization boundaries and do not establish live end-to-end acceptance.

## Bounded diagnosis and delivery preflight

Before qualification or staging mutation, the delivery skill checks available
exact-composition security evidence, retained mutation ownership, unresolved
work, route capacity and approvals. A known blocker stops dependent dispatches,
not unrelated local implementation. General skill guidance never expands an
incident's narrower privacy or mutation permissions.

Each diagnostic identifies the decision it can change and a stopping condition.
When safe evidence cannot distinguish remaining causes, report the missing
evidence or approval rather than accumulating probes, incident-specific PRs or
unchanged reruns. Timeouts and durable active records do not prove terminal
external effects. CI failure diagnosis precedes any justified bounded retry.

The legacy CI-debug, dependency and test entrypoints defer to maintained skills:
they no longer offer retired repository targets, destructive checkout recipes,
CI/docs testing exemptions or shipping known failures. Dependency changes use
the declared package manager and named major-upgrade approvals. Security evidence
also records scanner/database freshness; unchanged image bytes alone are not
current acceptance. Report merge, publication, installation, routing and live
E2E qualification separately.

The maintained release workflow supports signed publication records and
explicit recovery of a frozen candidate. `/ship` remains the authority for code
PRs; `/release` binds the candidate, documents and batch, with publication-only
repair PRs recorded separately. Watch workflows distinguish partial publication
from completed publication and never infer installation or routing from either.
