---
doc_class: technical
audience: maintainer, operator, developer
publication: github
lifecycle: as-built
---

# Release artifact staging and promotion

EnterpriseGlue releases build the distributable payload before Release Please
creates the immutable Git tag. A failed registry, signature, smoke, or chart
operation is recovered against the same release identity; it is not a reason
to create another patch version.

## Release sequence

1. The Release Please pull request passes the normal read-only CI and release
   readiness jobs.
2. The merge queue creates the exact commit that will become the release
   commit. After `CI` succeeds for that merge group, `Release Candidate Stage`
   verifies with read-only permissions that the merge delta contains only
   generated release files and that the host-chart version change is the exact
   deterministic result expected from the protected base.
3. The staging workflow builds the multi-architecture backend, frontend,
   plugin-installer, and Plugin Manager images. It packages the five
   plugin/API packages and four Helm charts. Before any registry-write job runs,
   the read-only trust-boundary job proves that the candidate is the exact
   merge commit based on the protected revision and that its delta contains
   only the four generated release files. Application image jobs then check out
   that immutable candidate without persisted Git credentials, verify the
   checkout SHA, and bind the actual build context to the same OCI revision.
   The candidate also contains the exact shared, backend-host, and
   frontend-host tarballs in addition to the five plugin/API packages. Plugin,
   host-package, and chart staging remains on the protected checkout; the host chart's
   two validated release fields are derived there deterministically.
4. PostgreSQL, MySQL, SQL Server, Oracle, and Spanner execute as independent
   TypeORM qualification shards. The aggregate requires all five observations,
   matching canonical schema fingerprints, and passing service behavior.
   Exposed-backend, authentication, vulnerability, package, chart, and
   plugin-toolchain checks run against the staged payload as well. The exact
   backend must pass the [previous release upgrade](#previous-release-upgrade).
   The PostgreSQL candidate images run the Mission Control mock-engine browser
   journey, including process overview, detail, BPMN, variables, execution
   markers, API responses, and strict console diagnostics.
5. A pinned supported Operaton image qualifies engine version and health,
   process overview, completed process detail, BPMN rendering, final variables,
   and strict browser console/page/network diagnostics against the candidate
   source.
6. The workflow publishes a signed
   `enterpriseglue-release-candidate/v1` receipt at
   `ghcr.io/enterpriseglue/enterpriseglue-oss-release-candidate:sha-<commit>`
   and records the `Release candidate staged` commit status.
7. Branch protection permits the Release Please merge only after that status
   succeeds. The merge does not publish. An explicitly authorized publication
   dispatch validates the complete frozen batch, generated notes and signed
   candidate, refreshes security evidence for both architectures, and stores a
   signed publication identity before Release Please creates the tag and GitHub
   release at the release PR merge commit.
8. `Docker Images` verifies the signed receipt and adds the immutable release
   tags to the already-qualified image digests. It does not rebuild them. The
   workflow verifies that both public release tags still resolve to the signed
   candidate digests, then advances GHCR `latest` and the Docker Hub release
   and `latest` tags without repeating candidate qualification.
9. The protected host-chart and plugin-toolchain workflows copy the signed
   candidate chart manifests into their production repositories, sign the
   production subjects, and verify the exact archives. The plugin-toolchain
   workflow also publishes the distribution lock at
   `ghcr.io/enterpriseglue/releases/enterpriseglue-oss-distribution:<release-tag>`,
   verifies its bytes, and signs its immutable digest for Cloud release-manifest
   consumption.
10. The workflow attaches the signed lock blob, receipts, deployment kit,
    static frontend, and offline archive to the existing GitHub release.
11. `Publish Plugin/API Packages` and `Publish Host Packages` automatically
    consume their exact signed candidate tarballs on the release event. Host
    publication waits until every plugin/API dependency version is visible in
    the registry. The host publisher verifies canonical registry payload
    identity, publishes only missing versions in dependency order, and
    attests them.

The candidate repository and `candidate-vX.Y.Z-<commit>` image tags are
staging identities. Consumers must use released semantic tags or digest
references from a published distribution lock.

Candidate Helm charts use
`ghcr.io/enterpriseglue/release-candidates/charts/<full-source-revision>/<chart>:<chart-version>`.
The full revision is the verified merge-group source, not the protected checkout
or an abbreviated SHA. Different candidates can propose the same unpublished
semantic chart version without sharing a mutable staging tag. Existing candidate
payloads must compare canonically before reuse; a mismatch fails before signing.
An unchanged already-public semantic version is compared and copied by its exact
public digest into the candidate namespace, preserving digest identity despite
archive timestamp differences. A changed public payload requires a new version.
After successful comparison the signed bundle retains the exact fetched chart
archive bytes, so retries cannot drift from the referenced OCI chart layer.

If Helm reports that the destination could not find the uploaded digest while
tagging a new chart, staging checks that digest in the same candidate repository.
After a write, an explicit missing manifest permits three more reads with delays
of one, two and four seconds. The helper checks the chart name, version, Helm
media types and exact archive checksum, then downloads and compares the chart.
This recovery requires the bytes from the current upload.

For an existing chart, staging and promotion copy the chart and its attached
manifests by digest to the destination repository without a version tag.
ORAS can report a missing digest when it reads a newly copied manifest before
the registry makes it visible. The workflow resumes the recursive copy only
after it verifies that the missing digest belongs to the source and resolves
at the destination. Each digest permits one resume, with at most eight copy
attempts per chart including the initial transfer. A successful transfer and
the complete set of source manifest digests at the destination are required
before assigning the version tag. A readable chart alone cannot prove that
the signature attachments were copied.

On registries that use a tag to list attachments, a sequence of updates can
lose entries when a read returns an older list. The transfer pins the source
index at `sha256-<chart digest without prefix>` and checks it against the discovered
manifest digests. It copies the content without incremental index updates.
For each direct attachment it checks the destination bytes against the digest
and confirms that the attachment names the chart as its subject. It then
rechecks the source, installs the complete index once if absent and verifies
the index digest and discovery results. A conflicting index, a nested graph
that the index cannot describe or an uncertain write stops the transfer.
A direct digest lookup alone cannot replace discovery.

The workflow serializes staging by source revision. After verification it
checks the version tag again, reuses a matching tag or assigns a missing tag
once, then verifies the digest before signing. A conflicting tag, unknown
registry response, authentication error or exhausted retry budget stops the
release.

Run the chart checks independently before expensive builds with a new output
directory from the repository root.

~~~bash
output="$(mktemp -d)"
bash scripts/plan-plugin-toolchain-charts.sh "$output"
bash scripts/release-chart-preflight.sh "$output"
~~~

Release readiness and the release canary run this check with read-only GHCR
access. Each reused plugin chart is copied to disposable loopback storage.
The preflight verifies the published chart archive, version, digest and full
attachment list through tag-based discovery. New versions have no published
source to copy. The separate local registry drill covers new uploads, missing
tags and native attachment discovery. Protected staging tests all four actual
chart transfers before building plugin images and retains the signing gates.

Protected host and plugin chart promotion require the known chart name under
the signed receipt's exact `sourceRevision` namespace and compare the referenced
OCI archive to the candidate archive before copying or reusing public tags. A
different source, chart name, registry, or old unscoped staging reference is
rejected. Public chart repositories, semantic versions, and candidate-to-public
digest equality are unchanged.

Backend and frontend candidate images are each split into amd64 and arm64 jobs.
The four jobs use separate registry-backed BuildKit caches and publish temporary
architecture digests. Only after every job succeeds does the reusable workflow
assemble, sign, attest, and verify the multi-architecture manifests. Arm64
application images run on `ubuntu-24.04-arm` and amd64 application images on
`ubuntu-24.04`; both native platforms remain mandatory. Treat unavailable
native runner capacity as a release blocker rather than silently reintroducing
an emulated critical path.

The weekly `Release Canary` invokes this same reusable image path in dedicated
scratch repositories and runs the non-publishing release-readiness drill. It
must be green before enabling material image-publication or alias-recovery
control changes. Authorization-only changes use the mandatory read-only
pre-merge authorization canary documented in
[the release-note process](../development/release-notes-process.md). It is evidence
for workflow permissions and control flow, not permission to skip the exact
candidate checks above.

The canary also maintains only `recovery-baseline` and `recovery-active` tags
in the dedicated canary repositories. It creates a deliberate partial alias
update, requires the mismatch to be visible, restores the baseline digest
pair, and verifies unavailable candidate/registry inputs fail closed. It never
writes an application release tag or production `latest` alias.

## Previous release upgrade

The required image qualification job runs
`node scripts/release-config-bundle-docs.mjs "$RELEASE_TAG"` before the
upgrade. It checks every configuration diagnostic against the versioned
operator reference, including its heading, impact, action and GitHub URL.
Publication repeats the check against the frozen release source before
creating the tag. A missing section or a mismatched release tag stops the run.

Every release candidate must upgrade the latest published stable GitHub
release on PostgreSQL. The qualification job resolves its versioned distribution
in GHCR, verifies the publisher signature and lock bytes, and matches the Git
tag to the source revision. It pulls both backends by digest and checks their
revision and version labels. A draft, a prerelease, an unsigned distribution,
or an unavailable baseline blocks qualification.

The job starts the previous backend with a synthetic SAML bundle and an
isolated PostgreSQL database. It then replaces the backend with the candidate
and starts the candidate a second time. All three starts use the same database,
read-only file, expected SHA-256 and generated secrets. Each must reach
`/ready` with successful secret checks and completed reconciliation. The
original apply receipt, canonical hash, provider configuration and provider
timestamp must survive both starts. The fixture explicitly sets
`requireSignedResponse` to `false` and omits `allowVerifiedEmailLinking`
to expose changes in defaults. The drill exercises startup and persistence.
Protocol sign-in and the five-database matrix have separate checks.

Inspect `upgrade` in the signed candidate receipt for the two image identities,
previous distribution digest, PostgreSQL image, fixture hash and results.
Before tag creation the publisher resolves the signed baseline again and
compares it with the approved previous tag and the receipt. If the baseline
advanced, qualify a new candidate against it. If startup failed, identify the
failing stage in the qualification log and reproduce it with
`scripts/release-upgrade-bundle.json`. Preserve the original receipts and
fix the compatibility issue before retrying.

The non-publishing release canary runs the same upgrade and restart with its
scratch backend. A successful canary is required before enabling changes to
this gate. Only the exact release candidate can produce publication evidence.
Reconciliation can still read signed receipts from before 0.48.2 that lack
the upgrade field. New signing and publication always require the check.

## Checking the application release

The image workflow derives the `ENTERPRISEGLUE_RELEASE_VERSION` build
argument from the candidate's `image_version` (`vX.Y.Z` becomes `X.Y.Z`).
Both production Dockerfiles receive that value. Vite embeds it in the loaded
frontend bundle through `VITE_ENTERPRISEGLUE_RELEASE_VERSION`. The static
archive inherits the same value. The backend reads the release from its
image environment. Preserve this value when deploying the image.

An authenticated account or tenant session can request
`GET /api/auth/me/version`. The response is private and uncached. Its only
field, `version`, contains the responding backend's release, `development`
for a local development build, or `null` when the release is unavailable.
Untagged production builds leave the release unset. The plugin host
compatibility default and the npm package versions have separate lifecycles.

When checking a rollout, compare both values under Account with the
candidate tag. A tab opened before promotion can still run an older bundle.
If a fresh tab still reports different releases, check the static asset
deployment and the serving replicas against the promoted image digests.
Version labels alone cannot verify artifact provenance.

## Runtime library security

The backend, frontend, and managed-shard bootstrap runtimes install the signed
Chainguard zlib package at
`1.3.2.1_rc20260921-r0` or later to address CVE-2026-85091. Their library bytes
remain owned by that package; the backend no longer replaces them with a locally
rebuilt zlib 1.3.2 library. Explicit version floors invalidate older cached
frontend layers and update the bootstrap image's pinned predecessor library.
The expired scanner exception is removed, so the
existing all-severity candidate and publication scans evaluate this advisory
without suppression on both architectures.

## Required repository rule

Configure `Release candidate staged` as a required status for `main`, including
merge-queue commits. Ordinary pull requests receive a successful no-op status;
Release Please pull requests receive a preliminary success on the pull-request
head and must stage the exact merge-group commit before it can leave the queue.

Configure the merge queue's merge method as **merge**, not squash or rebase.
The qualified merge-group commit must become the exact `main` commit so the
signed receipt, OCI revision labels, Git tag, and GitHub release all identify
one immutable source revision. The repository's auto-merge workflows request
the same method. Changing the commit after qualification invalidates the
candidate and is not supported.

Do not replace this status with a release-event job. A release event occurs
after the tag exists and cannot prevent a partially published version.

## Weekly security patch batch

The scheduled Release Please preparation runs on Wednesdays at 03:30 UTC.
Review eligible security fixes together in the pending release PR. Check that
the complete batch recommends a patch version and verify the exact candidate.
Publish the approved batch through the protected release workflow and record
its publication and deployment evidence. Use the same batch to carry forward
any scoped security exceptions due for remediation.

## Recovery

First identify the exact release tag and its 40-character source commit. Do not
move or recreate the tag.

- If candidate staging failed before merge, rerun that exact failed workflow
  run or let the merge queue recreate the candidate. Do not manually dispatch
  an unmerged merge-group SHA. Candidate image, chart, and bundle tags are
  immutable: an existing payload is compared and reused.
  Retry only after classifying the actual failure: a transient signing failure
  does not make an earlier chart comparison mismatch safe. A conflicting
  candidate requires a reviewed source fix and newly qualified queue candidate;
  never overwrite the existing candidate or public semantic tag.
- For a chart failure, identify the chart, version and destination repository
  from the log. Compare the version tag with the source chart digest. The
  missing digest in a recursive copy can also identify an attachment.
  Compare the output of `oras discover --format json` on the source and
  destination chart digests before retrying. Investigate any conflicting tag
  or missing attachment. Do not assign a tag by hand.
- When Rekor reports an equivalent entry while signing, candidate staging
  checks for a registry signature from the expected GitHub workflow on the
  exact digest. If the signature is absent, Cosign starts one fresh keyless
  signing attempt and verifies the result. Invalid signatures, other registry
  errors, and another signing failure stop qualification.
- Manual `Release Candidate Stage` recovery accepts only the current protected
  `main` commit and its matching `release_tag`. This supports a release commit
  that has already reached `main` without allowing a privileged workflow to
  execute code from an arbitrary revision.
- If `Docker Images` failed after the release was created, dispatch it with the
  same `source_ref` and `release_tag`. It re-verifies the signed candidate and
  promotes the same digests. A product or browser failure in the signed
  candidate requires a forward patch release; do not move the published tag.
- If the host-chart or plugin-toolchain workflow failed, dispatch the failed
  workflow with the same `source_ref` and `release_tag`. Existing production
  versions and the distribution-lock OCI subject must match the release
  payload or the workflow fails closed.
  For a candidate-backed toolchain, recovery authenticates the existing
  distribution and preserves its original embedded toolchain receipt. Its
  source, versions, image/chart subjects and chart archive hashes must match
  the freshly verified candidate. The original publisher run remains in that
  immutable receipt; the current attempt's provenance is retained separately.
  Every other byte of the regenerated distribution lock must still match.
  Only the exact missing-signature diagnostic permits a bounded verification
  read retry after signing; invalid signatures and other registry errors stop
  immediately. This retry never signs again. Failed publisher attempts retain
  the small original/current receipts and distribution-lock diagnostics.
  A completely absent distribution attachment set is recoverable. A partial
  set requires independent reconciliation of existing bytes before retry;
  missing files never authorize overwriting unverified existing attachments.
- If public plugin packages still need publication, dispatch
  `Publish Plugin/API Packages` with the same `source_ref`, `release_tag`, and
  `dry_run=false`. The workflow publishes the retained candidate tarballs in
  dependency order. If host packages still need publication, dispatch
  `Publish Host Packages` from protected `main` with the same `source_ref`,
  `release_tag`, and `dry_run=false`; it consumes the host tarballs from that
  same signed candidate.

Create a new patch release only when shipped content must change. Authentication
failures, registry timeouts, runner loss, signature retries, and incomplete
alias promotion are recovery events for the existing release.

## Oracle image publication and recovery

Every approved release requires the Oracle Thick-mode backend image.
The GitHub release can exist while Oracle qualification is still running.
Check the latest signed publication observation before announcing completion.
Its Oracle entry requires a successful publisher, the signed image and receipt,
and the matching Linux AMD64 and ARM64 image IDs. Earlier observations that
omit Oracle describe only the core artifacts. An Oracle failure requires
the separate recovery procedure below.

The release workflow queues the Oracle publisher for the approved tag and
commit after verifying the GitHub release and publishing its detailed notes.
Its job summary links to the Oracle run. A handoff retry links an existing run
for the same release and surfaces its failure for operator recovery.

The Oracle workflow's signed GHCR receipt confirms availability. A queued run
is still awaiting qualification and publication. For an already released
version, dispatch the Oracle workflow separately with its exact `source_ref`
and `release_tag` after publication approval.

The Oracle qualification workflow uses the pinned browser helper from the
released source when available. A frozen release that declares the earlier
Chromium installation step is qualified with Chromium from its own Playwright
lockfile. Both paths run the release's Oracle SSO rehearsal and encryption
negotiation checks on the retained image.

`oracle-image-release.yml` publishes the required Oracle backend only from an
existing stable release source. Its pinned Cosign OCI 1.1 signing mode requires
`COSIGN_EXPERIMENTAL=1` in the publisher environment. The pinned `attest` command
does not accept `--registry-referrers-mode`; CycloneDX attestations use its
supported default storage. The release canary checks every publisher Cosign
invocation against that exact CLI and publishes and verifies an SBOM attestation
only on its scratch backend digest before a control repair can merge.

The Oracle publisher reads the upload helper from the protected workflow
revision. The retained image archives, scan policy and application source
remain bound to the released revision. Before any image upload, the publisher
checks both qualification receipts and repeats both security scans. For each
architecture it verifies the saved configuration against the scanned image ID
and each uncompressed layer against the ordered digests in that configuration.

The publisher uploads one blob at a time and checks its registry digest and
size. After an explicit `BLOB_UNKNOWN` rejection, it checks immediately and
again after 1, 2 and 4 seconds. Only consistent missing responses for that
exact digest allow one more upload of that blob. An acknowledged upload
with no visible blob, a second rejection, a conflicting descriptor or an
uncertain registry response stops publication. Inspect the reported digest
and the run's architecture tag before deciding on recovery.

Only a complete set of blobs can receive a run-specific architecture tag.
The publisher signs each verified manifest by digest. It checks both platform
entries in the combined index and confirms the stable tag is still absent
before publishing it. The tag must resolve to the exact index digest.
The release canary runs this upload path on both architectures in the
scratch backend repository. It pulls the resulting images and checks their
configuration IDs.

When publication fails before the stable Oracle image tag exists, supply
`qualification_run_id` to reuse the original run's retained AMD64 and ARM64
images. The run must be a completed first-party publication dispatch on
`main` for the exact released tag and source, with both native qualification
jobs passing and both artifacts unexpired. The publisher run title records
the release source even when the original protected workflow ran on a later
commit. Recovery skips rebuilding and requalifying images,
checks the retained image IDs, architecture, host version and nonzero AES256
session evidence, then refreshes security scans before signing and publishing.
An existing stable image tag or an unknown registry response stops writes.
This recovery does not replace the application release, signed core candidate,
packages, charts or release notes.
The retained publication receipt records the released source, protected
controller revision, original qualification run and unchanged architecture
image IDs separately.

The Oracle publisher signs the receipt as an attestation on the immutable
GHCR digest and verifies the signed payload before reporting success. The
GitHub Actions archive provides a supplementary copy of the receipt and scan
reports. An archive failure raises a workflow warning. Required scans,
signatures, provenance, and registry receipt verification still gate success.

Retrieve the receipt using the published digest and the protected workflow
identity.

```bash
cosign verify-attestation \
  --type https://enterpriseglue.ai/attestations/oracle-image-publication/v1 \
  --certificate-identity https://github.com/EnterpriseGlue/enterpriseglue-the-bridge-oss/.github/workflows/oracle-image-release.yml@refs/heads/main \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com \
  'ghcr.io/enterpriseglue/enterpriseglue-the-bridge-oss-backend-oracle@sha256:<digest>' |
  jq -r '.payload | @base64d | fromjson | .predicate'
```

For an older image without this receipt attestation, verify the published
manifest, its two platform signatures, build provenance, and per-platform
SBOM attestations directly in GHCR. Keep the version tag pinned while
recovering this evidence.

```bash
gh workflow run oracle-image-release.yml --ref main \
  -f source_ref=<frozen-release-SHA> -f release_tag=vX.Y.Z \
  -f qualification_run_id=<completed-original-publication-run>
```

## Backward compatibility

The application runtime, configuration, APIs, database schema, image names,
semantic tags, Helm repositories, and package names are unchanged. Protected
recovery workflows retain their legacy build-and-compare or immutable-tag
verification path for source commits created before this candidate workflow
existed. New release commits fail closed when their signed candidate receipt
is absent or does not match.

Strict source-scoped chart consumers do not accept an older signed candidate's
unscoped chart references. Historical candidate recovery must use the matching
historical protected release workflow/source; do not relabel an old receipt or
copy its chart into a new candidate namespace as a workaround. The explicit
pre-candidate legacy recovery path remains separate and does not require helper
scripts that were absent from those historical checkouts.

An explicit `security_rebuild=true` Docker Images dispatch remains available
for a non-release, commit-tagged rebuild. It cannot be combined with semantic
candidate promotion and does not advance public release aliases. Explicit
builds retain the PostgreSQL browser, exposed-backend, Oracle, and vulnerability
gates because they do not carry a signed, pre-qualified candidate receipt.

For classifier policy, selected CI lanes, browser diagnostics, and weekly
queue/runtime/cancellation metrics, see
[CI and release routing](../development/ci-and-release-routing.md).

## Frozen publication identity and resumable recovery

If a pre-tag run uploaded its immutable identity but signing failed, ordinary
publication refuses the unsigned record. An explicit publication dispatch may
set `identity_signature_recovery_run` to the original failed run number, while
preserving the frozen source, candidate, document and approved PR batch. The
protected workflow authenticates that run's exact path, owning repository,
source and step outcomes, verifies its retained GitHub artifact digest, and
reconstructs the approved record from its authority and candidate inputs.
Both the Git tag and GitHub release must still be absent. Current exact-image
security and the usual publication approval remain mandatory.

Only a genuine missing-signature response permits one signing attempt. The
registry record must match every authenticated original byte before signing;
its identity must also match the freshly approved proposal. Registry errors,
invalid signatures, artifact drift and changed destinations stop the operation.
The identity tag is never rewritten, transparency logging stays enabled, and
the newly attached signature must independently verify before tag creation.
The scratch publication-ledger canary exercises this path without public tags,
package publication or production aliases. Publication-only source repairs
still require the reviewed `recovery_prs` list.

The release source and publication workflow revision are distinct. The release
source remains the qualified merge-group/release-PR commit; its batch,
versioned document, changelog, candidate digest, tarballs and charts are frozen.
A later protected workflow may publish that same candidate only when an
explicit `recovery_prs` list covers every intervening first-party merged PR and
all of its changes pass `isPublicationRepairPath`. Application sources, package
manifests, dependency locks, Dockerfiles, chart payloads, migrations and scanner
policy are excluded. Unknown paths and unapproved intervening PRs stop recovery.

Release Please 17.6.0, pinned by the maintained action's lockfile, builds each
release with the merged release PR's SHA and passes it as `target_commitish`.
The workflow verifies that target against the frozen source; it does not retag
an existing release. Historical pending labels are reconciled only when Git
proves their merge commit is included in the previous published baseline.

Before tag creation, the workflow writes a signed, immutable identity at
`ghcr.io/enterpriseglue/enterpriseglue-oss-release-publication:identity-sha-<source>`.
It binds the candidate digest, included PRs, previous stable tag, detailed-note
and changelog hashes, exact artifact inventory, and publication destinations.
The execution authority records the protected workflow SHA and reviewed repair
PRs separately. Retries must match the identity exactly; a changed batch,
document, candidate or destination requires a separately qualified identity.

Each observation is retained with its own signed
`attempt-sha-<source>-<run>-<attempt>-<phase>` tag. Qualified, approved,
publishing, partially published and published are separate states. Published
requires the exact GitHub tag and notes, immutable OCI versions and configured
aliases, signatures, eight canonical registry package payloads, signed
distribution and archives, and successful publisher workflow acceptance.
Missing, pending, failed, unknown and conflicting destinations remain visible.
Automatic observations never dispatch publishers.

For a newly pushed candidate receipt, publication identity, observation or
distribution lock, the publisher hashes the exact OCI manifest exported by ORAS.
It checks the tag immediately and waits 1, 2, 4 and 8 seconds between reads
only if ORAS reports that exact reference missing. The read budget is 30 seconds.
The tag must resolve to the exported manifest digest before signing. The
scratch canary uses the same check, including its unsigned test fixture.

If the tag stays missing, inspect the reported digest and the tag with
`oras resolve` using read-only access. A conflicting digest, malformed response,
access failure or uncertain upload stops the step. The check never repeats
an upload or a signing request. Preserve the failed run and follow the
authenticated recovery procedure above for an unsigned identity.

Automatic image-to-chart/toolchain handoffs identify the upstream workflow by
the exact `.github/workflows/docker-images.yml` path and first-party repository
bindings, not by its display name. GitHub may place a configured `run-name`
such as `Docker Images / vX.Y.Z / <source>` in `workflow_run.name`. Successful
event, source, protected-main, published-tag and signed-candidate checks still
apply; a matching title cannot authorize another workflow or repository.
The maintained [workflow-run payload schema](https://github.com/octokit/webhooks/blob/aa80c24a3f55354465b8b1438d33dd5602956d0d/payload-schemas/api.github.com/common/workflow-run.schema.json)
requires these identity fields. Each failed binding exits explicitly rather
than depending on Bash's version-sensitive compound-command `errexit` behavior.

Package observations require the Node setup's fixed GitHub Packages registry
and `@enterpriseglue` scope as well as the existing ephemeral token. A token
environment variable alone is not npm registry configuration. Publication
artifacts use a named-file inventory for authority records and all ten scan
reports plus vulnerability database metadata; they never traverse the
root-owned Trivy cache. Observation/distribution evidence remains retained.

For an explicitly authorized recovery after the GitHub release exists:

```bash
gh workflow run release-publication-reconcile.yml --ref main \
  -f source_ref=<frozen-40-character-release-sha> \
  -f resume=true -f 'recovery_prs=[<reviewed-repair-pr-numbers>]'
```

This reloads and verifies the signed identity and candidate, renews exact-source
and document checks, and refreshes all five image roles on both architectures.
The scanner is pinned, its database must still be current, and severity/ignore
policy is unchanged. Database, browser and package qualification may be reused
for unchanged inputs; current security acceptance cannot be inferred from
unchanged bytes alone. Only incomplete publishers are dispatched. Active runs
are observed without duplicate dispatch, immutable conflicts and unknown
registry state stop writes, and image recovery triggers toolchain publication
after image success. Package publishers retain dependency order and verify
existing canonical payloads before publishing missing versions.

The toolchain publisher can use the protected workflow revision to recognize a
reviewed name for the Carbon font build plugin in older frozen source. The
front-end guard still checks external font removal, pinned font dependencies,
and the font content security policy. The publisher restores the exact checker
from the frozen checkout before preparing publication artifacts.

Before the GitHub release exists, retry the original explicit `release-please`
dispatch with its frozen source, tag, release PR and required code PRs, adding
only the reviewed `recovery_prs`. A created GitHub release does not establish
complete registry publication. No recovery path rebuilds the candidate from a
new main checkout or changes a published semantic tag.

`Release Canary` runs the production image workflow in scratch repositories,
checks exact signed digests, detects/restores partial scratch aliases, exercises
write-once publication identity and duplicate-attempt reuse, rejects identity
conflicts, and retains non-publisher package/chart evidence. A first-party PR
can be selected through an explicit dispatch before merge; automatic/fork PR
execution cannot obtain scratch write authority. Canary records are marked as
fixtures and cannot be saved to the production publication repository.

## Replacing a reserved candidate before its first publication

When current security evidence or new code requires different artifact bytes,
publication-only recovery is forbidden. If neither the semantic Git tag nor
GitHub release exists, an explicit preparation dispatch may supersede the old
merged reservation and generate another Release Please PR at the same reserved
version:

```bash
gh workflow run release-please.yml --ref main \
  -f publish_release=false -f prepare_replacement=true \
  -f source_ref=<current-protected-main-sha> -f release_tag=<reserved-vX.Y.Z> \
  -f release_pr=<old-unpublished-release-pr>
```

The gate verifies the current protected source, the old owned release PR,
reserved manifest version, fragment-derived version and absence of both tag
and release. Only then is the old reservation marked `autorelease: superseded`.
The preparation helper adds a managed `BEGIN_COMMIT_OVERRIDE` / `Release-As`
directive to the latest reviewed first-party code PR in that source. The pinned
Release Please action ignores its `release-as` input in manifest mode; the
library's supported commit override enforces the reserved version instead.
Existing human overrides require review and are never overwritten. Code review
content is preserved, and generated Release Please bodies remain managed by
Release Please. After publication, the release baseline excludes the commit
carrying this directive, so later release versions advance normally.

Label reconciliation removes only pending/triggered states actually attached
to the old reservation. An absent legacy label definition does not block
replacement preparation.
Automatic push/schedule runs never select this mode. The generator reconstructs
concise and detailed notes from all fragments since the last published tag,
using the published changelog's historical bytes rather than retaining old
unpublished sections. No generated documents are edited by hand.

The replacement release PR still needs protected queue acceptance. Its exact
metadata delta contains the detailed document, changelog and deterministic host
chart patch; the manifest is included only if its version changes. An unchanged
manifest must equal the same reserved version. A semantic tag pointing to any
other source blocks replacement. All new candidate images, packages, charts,
database/browser proof and signatures are qualified for the replacement SHA.
Superseded metadata-only release merges are recorded separately from the code
PR batch; a release merge containing code cannot use this exemption. After
reviewing the new candidate and complete batch, publish through the ordinary
explicit release dispatch. A version that already has a tag or release always
requires a forward release instead.
