# Mission Control engine selection

Mission Control runtime routes require an engine identifier. The frontend
resolves that identifier from the authorization-filtered
`GET /engines-api/engines` inventory before enabling engine-dependent queries.
The visible engine dropdown is a control for changing the resolved selection;
it is not responsible for bootstrapping application state.

## Resolution rules

On a cold application load or direct deep link, the frontend:

1. loads the accessible engine inventory;
2. retains the persisted engine only when it is still present in that
   inventory;
3. otherwise selects the first engine in the stable name, URL, and identifier
   ordering; and
4. clears a stale persisted selection when no accessible engines remain.

Until this resolution completes, runtime queries remain disabled and the page
shows its loading state. An empty inventory or failed inventory request is
shown explicitly rather than leaving an empty runtime shell. This behavior is
shared by the dashboard, Mission Control overview pages, detail routes, and
other consumers of `useSelectedEngine`.

## Overview definition filters

`ProSidebar` shares the process and decision inventory queries with their
respective overviews. `DefinitionFilter` groups rows by definition key, using
the highest numeric version for each label and version badge. Choosing a new
key updates the existing filter store in one operation and clears process node
state. Choosing the current key preserves the version, including the `null`
value for all versions. `ProSidebar` keeps separate process and decision
queries in memory, independent of the instance search. Opening the picker
selects the full query once. Reset clears the active query, and switching
engine or authorization scope clears both.

Deployment ordering uses timestamps from the latest rows. If needed and
permitted by `engine.deployments.read`, the open picker joins the engine's
deployment list by `deploymentId`. Its query cache is scoped to the engine
and the current engine selection scope. Undated rows sort last by name. If
no dates are available the picker reports the fallback to name order.

Both overviews use `TimeRangeFilter` and the same Carbon dialog. Each
overview reads and clears only its own date and time fields. The process
queries use `startedAfter` and `startedBefore`. Decision history uses
`evaluatedAfter` and `evaluatedBefore`. The client converts local dates and
times to UTC for the request, omits bounds without dates and defaults
missing times to 00:00 and 23:59. The upper bound includes the final
millisecond of its minute.

The process overview holds the current criteria in memory during navigation.
A reload starts with the default criteria unless a definition link provides
a selection. The host no longer registers `/engines-api/saved-filters` or its
item routes. Existing `saved_filters` rows remain in place. The overview
does not read or write those rows or the old browser storage key.

## Variable transport

Runtime variable reads verify the same engine's live process identity before
requesting variables. This gives absent or completed processes the ordinary
typed not-found response even when an engine's variables endpoint reports an
internal error for an absent process. A process that ends between reads is
classified as absent only after a further parent read proves 404; authentication,
transport and genuine engine errors retain their existing classification.

Instance collections accept both compound `key:version:id` definition identifiers
and opaque engine-generated identifiers. Opaque identifiers are resolved through
the same engine's definition metadata, cached per request, with exact identity,
key, version and runtime-tenant checks. The collection must never publish a
guessed definition key or a non-finite version. Tenant query filters and result
authorization filtering still apply.

The shared engine client requests `deserializeValues=false` for runtime, task,
and historic variable reads. Native `Json` values are parsed from their serialized
JSON representation before response presentation and permission-based redaction.
The shared frontend variable-write adapter serializes native JSON exactly once
for edits, creation and bulk uploads. Its callers pass parsed JSON values,
including JSON strings, numbers, booleans and null; UI state keeps those parsed
values after a successful save. Numeric writes reject non-finite values, fractional
integers, integers outside the signed 32-bit range, and `Long` values outside
JavaScript's exact integer range (±9007199254740991). Integer editors accept
whole decimal text. Add and edit use the same parser; typed bulk integers are
checked against their original JSON number text before it can be rounded.
Browsers without JSON source-text reviver support must provide typed bulk
integers as strings so they can be validated exactly. Nullable values remain
supported. Native JSON also rejects non-finite numbers before serialization can
turn them into null. The write adapter passes serialized Java `Object` payloads
through unchanged. The engine-compatible write API stays the same.

Variable maps retain supported names such as `constructor` and `toString` as
own fields, including bulk writes and completed-history snapshots. The write
adapter rejects `__proto__` before submitting the entire request because the API
record parser excludes that reserved key; a bulk write must not report success
after silently omitting an input. Historical name fields remain readable.
Navigating to another
process instance remounts its detail page so pending action drafts cannot be
applied to the new instance on the same engine. Unmounting invalidates local
completion callbacks for edits, retries and modifications. Already issued
operations still settle against their original target; their late responses
cannot refetch data or show action notifications under a different route.

### Read-only Java object fields

The engine transport retains serialized Java `Object` values, including when
the same response contains native `Json`. Malformed native JSON still produces
a sanitized engine-response error. This follows the
[Operaton REST variable contract](https://docs.operaton.org/docs/documentation/reference/rest/overview/variables/).

Mission Control sends `Prefer: java-object-view=fields` on variable GETs for
the process overview, instance details, execution details and history. The
backend also supports this preference on task variable reads. The preference
ends at the host. Without it, API clients receive serialized values when
masking is disabled for that read. When masking is enabled, opaque Java streams
and recognized binary content are withheld before any external PII provider is invoked. The
legacy response uses `value: null` and `valueRedacted: true` for that row.
The backend checks variable-value permissions and historic tenant scope before
rendering any fields. It applies the configured PII policy to the resulting
structure, then returns the existing non-cacheable variable response.
Metadata-only readers receive neither the stream nor the preview.

Only an `Object` with `valueInfo.serializationDataFormat` equal to
`application/x-java-serialized-object` takes this path. Its `value` becomes a
read-only JSON representation of stored fields. The host never loads consumer
classes or invokes Java code. The result reflects the
[Java serialization stream](https://docs.oracle.com/en/java/javase/17/docs/specs/serialization/protocol.html)
and may differ from computed Java getter properties. Supported values include
default-serialized records, primitives, arrays, enums, common JDK lists, sets
and maps. Large longs and decimal values use strings for precision.
The UI disables editing for these binary object previews. Native `Json` and
JSON-backed `Object` variables retain their existing write paths.

Each stream is limited to 512 KiB of Base64, 32 nesting levels and 10,000
items. Expanded results share a limit of 25,000 items and 1,048,576 UTF-16
code units per batch. Invalid or over-limit streams and layouts without
verified boundaries return an unavailable or limited preview. No preview
changes the stored value.

### Large and binary variables

An opted-in read can return `binaryPreview` with a safe kind, status and
optional decoded byte count. Files, byte arrays, recognized images, PDFs and
other opaque Base64 stay metadata-only. The response omits filenames and
payloads. Only a declared Java object can be decoded. Metadata-only grants and
adapter restrictions take priority and suppress even this preview metadata.

Java streams over 32 KiB of encoded text and up to 512 KiB return a
`deferred` status, a null value and an opaque `ref`. To open one, repeat
the same GET with `Prefer: java-object-view=fields, java-object-ref=<ref>`.
The server repeats authorization, checks the current stream and applies the
current masking policy. The reference is scoped to the reader and request.
It grants no access. Render a detail only when the matching row and reference
return `loaded`. Clear stale results when the row changes or becomes restricted.
An invalid selection header returns HTTP 400. Store no variable responses in
shared caches.

Engines may still send the entire inline payload on each request. The host
streams unescaped Base64 strings out of variable JSON before parsing the
retained response. The opted-in read budget is 16 MiB of incoming variable
data and 5 MiB of retained JSON, shared across scoped history requests.
Other engine reads retain the 5 MiB limit. Exceeding a transport budget
returns a sanitized HTTP 502. A single over-limit Java stream within the
transport budget returns `limit` so other variables remain available.

Each host process admits 16 simultaneous preview reads. Excess requests
receive HTTP 503 and `Retry-After: 1`. Each decode batch admits up to 256
streams and 1 MiB of encoded input. Four workers can run concurrently with
12 queued batches. The two-second deadline includes queue time. Worker
limits are 64 MiB old generation, 8 MiB young generation and a 2 MiB stack.
These are per-worker V8 limits. They do not bound total process memory.
Handle `busy`, `timeout` and `unavailable` as failed previews and allow
a fresh read. Never fall back to displaying serialized bytes.

### Typed variable inspection

An opted-in, authorized Java response can also include `javaPreview`. Its
`available` status is separate from the decoded value so a legitimate Java
string can equal the legacy fallback text. The optional `className` identifies
the stream descriptor. Each `fields` entry has a `path` array of field names
or zero-based indices and a `type` from the serialized field declaration.
For example, `{"path":["document","sizeBytes"],"type":"int"}` describes a
nested integer. Reference and array signatures map to Java names. An erased
`List` has no declared element type in the stream. A null value retains its
field declaration. The JSON column describes the value after conversion
and masking. Type paths and names pass through the same PII policy as values.

The data-only reader also recognizes UUID, natural-order TreeSet and
string-keyed TreeMap, and the JDK `java.time.Ser` layouts for dates, times,
offsets, zones, instants, periods and durations. Dates use years 0000 through
9999. The host never resolves a zone or executes a comparator. Preview
metadata counts against the response text budget. Unavailable previews use
one of `unsupported`, `invalid` or `limit` and have no field list.

### Partial Java previews

For a readable object, `javaPreview.omitted` is present only when fields or
items could not be interpreted. Each entry pairs a `path` with a fixed
`reason`. At those paths, `null` is a structural placeholder. A null at
any other path is an actual null. Clients must test `omitted` before
offering JSON export or treating the projection as complete. The viewer
marks unavailable rows and disables both the JSON tab and copying a value.
An authorized caller might receive the following metadata for a partial
object.

```json
{
  "status": "available",
  "fields": [{"path": ["attachment"], "type": "java.lang.Object"}],
  "omitted": [{"path": ["attachment"], "reason": "custom"}]
}
```

An unavailable preview may include `diagnostic` with one of the same
fixed codes. Diagnostics do not log bytes, exception messages, field values
or class names.

| Code | Reader behaviour |
| --- | --- |
| `cycle` | Stop at the handle of a reference to an object still under construction. |
| `custom` | Skip only fieldless, length-framed primitive blocks with a verified end marker. |
| `comparator` | Consume the known sorted collection layout without invoking its comparator. |
| `map-key` | Suppress the map if its keys cannot be safely represented. |
| `layout` | The reader does not recognize this layout. A class token alone cannot supply a value. |

If no readable value remains, the entire preview is unavailable. Unknown
custom methods with declared fields, unknown unframed data, truncation,
trailing bytes or invalid references never trigger a search for the next
marker. The reader rejects the stream. It accounts for every expanded
occurrence of a shared reference before constructing paths.

### Standard types and maps

SQL timestamps preserve nine fractional digits. SQL dates and times do
not carry the producer's time zone. The projection uses UTC, sets
`utcProjection` and displays a notice. Gregorian calendars carry an
instant and a zone ID. Standard XML calendar fields are rendered as text
without parsing an XML document. Other supported values include currency,
locale, URI, StringBuilder, atomic values and BitSet indices.

The reader normalizes empty, singleton, synchronized and unmodifiable
collections, Vector, ArrayDeque, CopyOnWriteArrayList, ConcurrentHashMap,
EnumMap, EnumSet and Properties. For application subclasses with additional
state, the base collection and extra fields appear under `items` and `fields`.
String and enum names remain object keys. Numeric, boolean and null keys
use a list of key/value records. In a mixed map, `stringEntries` retains
the original names for masking, and `entries` keeps typed keys separate.
A numeric key and a text key with the same spelling retain both values.

Each runtime, historic and timeline request has its own authorization
boundary. A rejected refresh clears the matching result. The UI resolves
history selections by ID against current rows, cancels obsolete reads and
discards open details when authority is lost. For mixed collections the
enclosing permission and each individual `valueRedacted` marker govern
inspection, editing and copying. Historic rows retain their positions even
when an adapter omits or repeats IDs. No additional read endpoint is needed.

An engine `valueRedacted` marker takes precedence over value grants with
or without the preview preference. Only the metadata allowlist survives,
including when an adapter attaches additional fields. For process-specific
historic collections and execution details, the adapter must return the
matching `processInstanceId`. Timeline updates must also match
`variableInstanceId`. When the detail query returns no updates, the fallback
snapshot must match the process and its own variable `id`. Rows without
those identifiers are withheld. Collection requests spanning processes
still use their resource and tenant grants.

When masking is active for a read, the host inspects JSON text carried by
an `Object` with `application/json` using the same nested field policy as
native JSON. The API preserves its text representation. Malformed JSON
in that format is restricted when it cannot be inspected. After an object
write, the viewer uses the refreshed response so an unmasked draft cannot
replace masked fields. An open viewer loses its contents on the next
metadata-only or denied refresh. Previously copied data remains outside
the application.

The Java reader marks the class descriptor and decoded clock values in
memory until masking. Only a reader-created `className` skips the accidental
`ssn` substring match on that key. The descriptor text still passes through
the configured detectors. For a decoded clock, only local phone and SSN
matches confined to the seconds and fractional seconds are discarded.
The clock and plain-text caches are separate. A matching string, a field
declaration or incoming preview metadata cannot grant this treatment.
Sensitive field names still mask the entire field. External provider
findings remain authoritative.

On a process-specific field view the host computes the optional
`isProcessExecution` flag before masking identifiers. It compares each
execution ID with the verified process ID and drops any adapter-provided
flag. The active history menu and completed snapshots use this result to
distinguish global rows from local ones even when masked IDs look alike.
The flag is for display only. Every timeline read still requires the
existing permission and process and variable identity checks.

### Verification

The PR Mission Control regression suite checks the Java fixtures, permission
and PII boundaries, request headers and read-only UI alongside native JSON.
The regression suite reads 48 fixtures for each of JDK 17, 21 and 25.
Identical streams share the JDK 17 bytes. Different encodings are stored
under their own version. No JVM is needed to run the committed cases.
To verify them, set `JDK17_HOME`, `JDK21_HOME` and `JDK25_HOME` and use
Bash from the repository root. Add `--write` to the last command only when
intentionally updating the corpus. Review changes in serialized bytes,
including time-zone rules, alongside the independent expected values.

```bash
out="$(mktemp -d)"
source_file=test/e2e/mock-camunda/fixtures/JavaPreviewCases.java
for version in 17 21 25; do
  home="JDK${version}_HOME"
  "${!home}/bin/java" "$source_file" > "$out/cases${version}.tsv"
done
node scripts/generate-java-preview-fixtures.mjs "$out"
```

The focused real-engine check requires an independently started disposable,
loopback Operaton fixture and removes only its own deployment:

```bash
OPERATON_VARIABLE_FIXTURE_URL=http://127.0.0.1:18080/engine-rest \
  pnpm run test:operaton-variable-values
```

The required release-candidate Operaton browser job runs the same check against
its existing pinned loopback fixture before browser acceptance. It exercises
the frontend write adapter and shared read transport against real engine
persistence. A BPMN output creates a Java list alongside native JSON. The
browser test verifies both values and Java update history on a completed
instance. A second fixture pauses at a user task. The test checks the
history response and UI for a metadata viewer and an investigator with
process-scoped roles while the instance is active, suspended and completed.
That fixture includes a deferred Java list and a 4 MiB binary value.
Operaton 2.1.0 inlines the bytes in the runtime variable map and omits
them from historic variable instances. With no payload or size available,
the viewer shows only the binary type. It does not retrieve the attachment.
The transport fixture stubs the host HTTP hop. The browser test uses real
host authorization. Live tenant isolation still requires its own gate.
Failure blocks candidate qualification.

The variable-access browser suite uses seeded PostgreSQL assignments and a
synthetic Camunda adapter. It checks access to global, local and historical
values, partial previews, a restricted row, an invalid stream, cross-process snapshot
rejection and the editor write path. Expiring only the investigator grant
leaves a metadata grant and exercises a successful refresh. A separate
simulated HTTP 403 covers a denied refresh.

## Process instance table

The Processes overview opts into a fixed table layout through the compact
table's viewport class. Keep column sizing tied to the column IDs. The name
column absorbs remaining space, and the table viewport scrolls horizontally
when its columns no longer fit. Only clipped names need a keyboard stop and a
tooltip. The Decisions overview retains the shared component's default sizing.

Both identifier links retain the full value for filtering, clipboard access
and navigation with the current engine. Only the visible label is shortened.
The browser test in `test/e2e/mission-control-instance-table.spec.ts` exercises
these rows at desktop and narrow widths with a simulated engine.

## Browser coverage

The process paging test in `test/e2e/mission-control-process-paging.spec.ts`
clicks the first row's checkbox label directly. Keep this first click in the
WebKit check. Hovering the row in advance can hide a lost click when React
replaces the label between pointer press and release. The process table keeps
the selection column's renderers at module scope and reads the current page's
selection from a table-local context.

The process-instance smoke test deliberately removes the persisted
`engine-selector` value before navigating directly to a detail URL. It then
requires successful responses for the accessible-engine inventory, historic
instance, variables, activity history, and process-definition XML. Keep this
fresh-session condition when adding or refactoring Mission Control routes so a
passing test cannot depend on visiting another page first.

## Authentication and deployment response lifetime

`AuthProvider` invalidates asynchronous authentication work when a session is
replaced or cleared, including storage events and logout. User and permission
refreshes only apply their latest result for the current session. Late success,
unauthorized, unverified-user and failure responses cannot restore the earlier
browser identity or replace a newer permission snapshot. The optional
`sessionRevision` context field exposes the current lifetime to action views;
server cookies and authorization remain authoritative.

Browser continuations also use a monotonic in-memory session revision. Explicit
sign-in replacement, logout, cross-tab storage changes, changed permission or
action-availability snapshots and provider teardown invalidate older work,
including A-to-B-to-A transitions. Permission observations that change only
`generatedAt` retain their cache and view state. Private query caches are
cancelled and cleared when authority changes or becomes unavailable, including
same-account sign-in replacement.

Process-detail drafts and the save-version/deploy flow bind the session and
permission snapshot as well as their resource target. Engine-task callbacks
check their render and effect lifetime before dispatch and again on settlement;
unmounted callbacks cannot start a new task. Effect replay under React
StrictMode still permits a current task.

Automatic 401 refresh/replay belongs to the session and tenant that started the
request. Only matching callers share one pending refresh. A replacement session
cannot adopt its result; a stale refresh cannot clear or redirect the newer
login, and stale callers receive `BrowserSessionChangedError` before replay.
An aborted caller does not replay, while an uncancelled caller may finish the
same-session shared refresh. Current-cookie XSRF handling remains unchanged.
Session bootstrap uses that same local session/tenant binding before accepting
a user response or starting its next request. Protected session reads use only
the interceptor's single refresh/replay. Public authentication pages restore an
expired cookie with one explicit refresh after HTTP 401; HTTP 403, service
failures and invalid responses do not initiate refresh. A failed replay stops
bootstrap instead of starting another refresh cycle.
These are client continuation fences, not server credentials or authorization.
They cannot undo already-issued requests or HTTP-only cookie response effects.
Review the current session before resubmitting; stale work is not automatically
replayed under a replacement identity.

The save-version/deploy dialog captures project, file selection, engine and
mode at submission. Project/file/session changes, closing the dialog and
unmounting invalidate later dispatch and completion handling, including an
A-to-B-to-A change. Mutation variables carry the original target, and a save
receipt must identify a commit before the second stage starts. Already-issued
requests may still take effect; stale completion suppression is not cancellation
or authorization to retry a deployment.

For engine proxy deployments, `options.vcsCommitId` is checked before any engine
call. The commit must belong to the authorized project. Every selected file
must have one non-deleted snapshot with the exact file ID, name, type, folder,
source content and valid existing VCS hash. Whole-project deployment also requires
the complete saved BPMN/DMN file set, so deleting a file after saving cannot
silently deploy a smaller project. Explicit file subsets remain supported. Content drift or an absent,
foreign-project, corrupt or ambiguous snapshot returns HTTP 409 before engine
side effects. Save and review a new version before submitting again. Successful
receipts link only this verified revision; a legacy request without a revision
retains captured file/content lineage with no inferred VCS commit ID. No database
schema change or historical receipt rewrite is required.

The focused PostgreSQL revision test uses its own disposable database:

```bash
bash scripts/run-native-tenancy-postgres-rls.sh --deployment-revision
```

It is also included in the default PostgreSQL regression lane. The test verifies
actual TypeORM reads and rejection of drift and sibling-project revisions; it
does not establish live tenant routing, runtime-role/RLS or engine acceptance.

## Saved diagram revision reads

The editor's deployed-version view and Git version preview use
`GET /vcs-api/projects/:projectId/commits/:commitId/files`. The shared response
schema includes stable `mainFileId`, folder, name, format, change type and content.
The service joins the commit to the requested project in SQL after the route's
existing project authorization. Restore reads use the same project binding, and
updates require the target file to belong to that project and affect one row
before recording a checkpoint. Restore remains a multi-file operation; these
checks do not make it an atomic transaction.

Local file-version preview caches include the project, file and version identity
and use a separate namespace from Git commit snapshots. Equal version/commit IDs
cannot supply one another's preview or restore readiness.

Browser snapshot selection prefers the exact stable file ID, including after a
rename. Only older rows without a stable ID may use a unique exact name, format
and folder match. Missing, deleted, ambiguous or empty snapshots never fall back
to another file in the commit. The deployed-version view uses dedicated BPMN/DMN
viewers, separate from the editable draft and autosave. The DMN viewer uses the
bundled WOFF icon font under a distinct family so modern browsers do not attempt
the vendor stylesheet's legacy EOT fallback. A missing commit identity
or unavailable snapshot produces an explicit unavailable state; a version number
alone does not infer a commit or display the current draft as deployed content.

The PostgreSQL deployment-revision lane also checks snapshot reads with actual
TypeORM queries: own-project reads succeed and sibling-project commit IDs return
no snapshots. Local component, transport and database tests remain distinct from
the authenticated editor journey and live tenant-isolation acceptance.

## File-scoped checkpoint restore

The file version panel uses
`POST /vcs-api/projects/:projectId/commits/:commitId/files/:fileId/restore`.
An older host has no such route and returns 404 without running whole-project
restore. The client does not fall back to the project restore endpoint. The strict request contract is illustrated in
[`vcs-file-restore.json`](../examples/vcs-file-restore.json). Snapshot selection
uses the same shared stable-ID/unique-legacy matcher as preview. Reads retain
duplicate identities so ambiguity reaches the matcher instead of being resolved
by current working-file timestamps. Missing, deleted, empty, wrong-format and
ambiguous selected snapshots stop before a file update.

The update and working-file synchronization are restricted to the selected file
and authorized project. The checkpoint keeps the existing `source=file-save` marker with an
explicit file-version scope, which older hosts already recognize. Its message
identifies the restore. File-scoped saves and restore checkpoints copy unselected
entries from the previous saved tree, including deletion markers. They never
snapshot sibling working drafts: those drafts remain dirty until explicitly
saved. An explicit file scope must contain distinct, existing files from the
authorized project; an empty, missing-member or ambiguous scope is rejected
before a checkpoint is written. The OpenAPI request uses the same validation
schema as the route. File history and legacy history backfill exclude incidental
sibling snapshots.
The original `/commits/:commitId/restore` endpoint retains whole-project scope.
These operations do not form an atomic multi-step transaction. A failed or lost
response may require reconciliation; it is not permission to retry automatically.

Browser restore captures project, file, revision, save mode and session/permission
lifetime. It verifies the preceding save acknowledgement, then rechecks that
lifetime before restore and completion handling. Switching away and back, closing
the preview, unmounting or replacing authority stops a pending continuation.
Already-issued writes may take effect; a late response cannot clear the new
view's draft state or reload it.

Create Version captures its target, mode, description and authority before
preparation. It rechecks the mount, view and browser-session lifetime before
sending a request and handling its result. Cancellation invalidates a pending
continuation; an already-issued write may still settle. Success requires the
expected version identifier in the response. A late response cannot close a
replacement modal or invalidate its queries.

## Saved-tree publication and dirty status

Publishing a draft uses its saved head snapshots, including file metadata and
deleted-file markers. It does not use the draft working rows. The service binds
the draft and saved head to the requested project and owner, rejects missing or
ambiguous identities and content/hash drift, and checks both branch heads again
before changing main. Repeated publication reuses main file identities rather
than appending duplicate active/deleted rows. A new user draft copies the saved
main tree; publishing leaves existing working drafts and main application files
unchanged. File folder IDs are retained, and known cross-project file or folder
references are rejected. This is file-tree publication; folder metadata does not
have a versioned snapshot representation.

A publish conflict returns HTTP 409. A draft must first have an owned saved
commit; an inherited main head alone is not a new draft version. Existing Git
push/import paths already save a complete draft before publishing. Publication
remains a non-atomic multi-step operation: the final head checks do not establish
a database lease, and a failed/lost response still requires reconciliation.

Dirty status compares one exact stable identity, or one unique legacy path,
with saved content, hash, name, type and folder. A deleted or ambiguous baseline
never makes a current file clean. Missing/foreign project baselines reject before
snapshot reads. Folder ancestor traversal terminates even when retained folder
rows contain a cycle. Empty file content can match an exact valid baseline; a
viewer still requires displayable diagram content.

The deployment revision guard independently compares the published snapshots
with the captured deployment source. An unsaved sibling cannot claim the
published commit identifier, including in a whole-project deployment.

## Version-bound Git deployment

The deploy dialog forwards the saved version ID to
`POST /git-api/deploy-from-version`. That route requires both the saved UUID and
an engine target and applies the existing project permission and CI target
eligibility checks. It shares the deployment handler with the legacy route.
An older host returns 404 before a Git push; the client never falls back to
`/git-api/deploy`. Legacy callers of the old route remain supported: the updated
server creates a complete owned checkpoint and stops if that checkpoint fails.

Git and engine deployment share the same exact project/revision/file verifier.
Git capture reads the current BPMN/DMN export once, verifies the complete saved
diagram set, then owns the captured file content and folder metadata across
provider awaits. A later draft edit cannot change the outgoing payload. Hashing
a versioned export does not reuse file timestamps to infer unchanged content.
Paths reject missing/cyclic folders, traversal components and duplicate exported
names. Folder names are captured at dispatch; VCS does not store historical folder
names. Direct unversioned Git synchronization remains its existing current-state
operation.

A versioned deployment never creates a replacement checkpoint after pushing.
Its receipt and deployment record retain the reviewed ID. The client validates
receipt identity, counters, revision and any requested tag before announcing
success. An unknown unchanged-remote head, missing commit SHA or failed requested
tag stops acknowledgement. A provider may have acted before a failed response;
there is no automatic retry or claim of atomic Git/database settlement. Reconcile
uncertain effects before repeating the operation. Browser-session changes also
stop the continuation between save and push, before a React rerender is required.

## Manual and bulk Git sync continuations

The project sync dialog and project-list batch use the same request/receipt
adapter. It owns the project, direction and description before transport and
requires the canonical successful receipt, consistent effect counts/direction,
and a nonempty commit SHA for a pushed change. A resolved response containing
an error or missing receipt fields is not reported as success. A valid unchanged
acknowledgement remains supported.

The dialog binds pending work to its mount, open lifetime, selected project,
repository, current authority and browser session. Personal credential validation
and repository queries include authority in their keys; a previous user's result
cannot enable a new user's action. Closing or replacing the view suppresses late
callbacks and cache updates. Inputs are disabled for the owned pending attempt.

The project-list batch snapshots its selected projects and request fields before
the first call, rejects malformed/duplicate connected selections before any call,
and checks its lifetime/session before each project and on settlement. Closing,
reopening, changing selection/direction or changing authority stops the old queue.
A replacement view does not inherit the old attempt's busy state or result. Each
owned failed project is reported once, disconnected projects are skipped, and
only verified acknowledgements clear the confirmed selection. No failed project
is retried automatically.

These are continuation and acknowledgement checks. Already-issued HTTP requests
may act after cancellation; an uncertain response requires reconciliation. The
server remains authoritative for permissions, credentials and provider effects.
The existing local sync-status read is not a remote-provider verification gate.

Sync permission checks remain directional: an allowed push action does not grant
pull permission. Explicit sync restrictions prevent confirmation even while
membership presentation is loading. UI permission fallbacks cannot override a
server-supplied restriction; independently permitted pull-only users remain
supported.


## Project Git connection settings

Connection settings read and validate the canonical redacted connection status
before caching or showing repository controls. The status cache is keyed by
project and current browser authority. Loading, denied or malformed status does
not present an unverified connect form.

The form's private token inputs, selected repository and pending results belong
to one project, open lifetime and authority. Changing that boundary clears the
form; closing it invalidates pending UI continuations. Browser-session changes
also prevent dispatch and late settlement before a React rerender is required.
Only one connection change can be pending, and its target inputs stay disabled.
Token-bearing requests are kept out of the query mutation cache.

Connect, token replacement and disconnect use the canonical request and receipt
schemas. Connect additionally checks that the acknowledgement names the requested
namespace/repository. Only a verified current acknowledgement clears private
inputs and invalidates connection, repository, sync-status and project consumers.
An invalid receipt keeps the current form available for review, without reporting
success. These checks do not cancel an issued request or independently prove
provider/database effects; reconcile uncertainty before repeating a change.
Existing server authorization, token validation and database controls remain
mandatory.


## Personal Git credential and OAuth continuations

Personal credential lists use the canonical redacted schema and current user
identity before entering an authority-bound cache. The settings page and project
wizard share the request/receipt adapter. PAT responses must identify the expected
owner, provider and credential kind; token replacement also checks the reviewed
credential ID. Rename addresses the credential ID, while disconnect intentionally
addresses the provider and requires the existing HTTP 204 contract. Multiple
canonical credentials for one provider remain readable; the provider-based token
endpoint cannot safely choose among them, so an ambiguous replacement is blocked
before transport. Server token validation and authorization remain authoritative.

Credential forms own their private inputs and pending UI by user/session and
view lifetime. Closing or replacing a dialog suppresses late notifications and
cache updates. The wizard also owns its provider/credential selection: an older
list or namespace read cannot replace a newer verified selection. Token-bearing
requests stay outside the query mutation cache, and displayed errors redact the
submitted token. Acknowledgements do not establish atomic provider/database
settlement; cancellation cannot undo an issued request.

Git OAuth opens one owned popup and obtains the authorization URL and state from
the existing authenticated authorize endpoint. Completion uses exact-origin,
exact-popup messaging bound to that state. The parent validates the callback's
redacted receipt and then reads the credential from the authenticated API before
showing success. A global storage marker or a closed popup cannot acknowledge
connection. Both the settings page and project wizard consume this same flow.
The popup listener, close check and ten-minute admission timer are removed on
settlement, cancellation, session/view changes or unmount; only the owned popup
is closed.

The callback consumes its code once per mounted flow, including StrictMode effect
replay, removes code/state from the address bar, validates its response, and sends
no token or authorization code to the opener. It does not log raw provider errors
or update storage-based success flags. Existing server-side state verification,
user matching and token exchange remain mandatory. Actual provider redirects,
cookie/origin configuration and backend OAuth-state lifetime across replicas
still require deployment-specific acceptance; local popup fixtures do not prove
those properties.

The shared browser client settles an HTTP 204 response's empty stream before
returning its acknowledgement. Stream failure rejects the call; it does not
become success merely because response headers arrived. This also prevents a
completed disconnect from leaving an unread browser transport that later aborts.

## Process status queries

The overview uses independent read-only POSTs for the table. The diagram
uses GET with `statusMode=instance&bounded=true`. These routes also mount under `/t/{tenantSlug}`. The tenant slug, session, engine
selector (`engineId`) and runtime grants are checked on each request.

| Path under `/mission-control-api` | Required runtime action | Response |
| --- | --- | --- |
| `/process-definitions/{id}/activity-counts-by-state` | `engine.runtime.process-definitions.read` | Five maps keyed by BPMN activity ID and an optional `summary` |
| `POST /process-instances/query` | `engine.runtime.process-instances.read` | Up to 50 authorized rows and a continuation |
| `POST /process-instances/query/count` | `engine.runtime.process-instances.read` | Synchronous count or background start and status, including measurement time |
| `GET /process-instances` | `engine.runtime.process-instances.read` | Compatibility collection or `{ items, total }` with `includeTotal=true` |

Omitting `statusMode` preserves the original aggregation and filtering behavior.
In instance mode the definition ID fixes the version. Optional `startedAfter`
and `startedBefore` bounds apply to the process start time. The five summary
totals classify each instance once. Open incidents take precedence over active
and suspended states. The instance row retains its engine state for operation
eligibility. `summary.openIncidents` counts distinct root incident IDs, falling
back to the incident ID. `summary.propagated` counts distinct parents per
activity where a cause or root points to another incident. `summary.direct`
counts confirmed local origins. A parent can appear in both origin maps
while contributing only once to the incident badge.

Count maps deduplicate the pair of instance ID and activity ID. A process
can visit several nodes in parallel. Never derive the definition total by
adding the node counts. Finished counts use terminal end events within one
second of process completion. Badge selection supplies `processDefinitionId`,
`activityId` and one requested state. Incident filtering includes suspended
parents and failures recorded before the activity started. The table applies
its own text search and pagination after filtering. The diagram and the table
read independently and can briefly differ as an engine advances. Missing
history limits the available activity and start-time data.

### Process table query and count

Both POST bodies accept the same engine ID and filter object. This example
requests Active, Incidents and Completed across definitions.

```json
{
  "engineId": "example",
  "filters": { "active": true, "withIncidents": true, "completed": true }
}
```

Only the page route accepts `cursor`, `limit`, `sortBy`, `sortOrder` and
`includeActionDecisions`. The two requests run independently. Both apply
the current grants and return private, non-cacheable responses. Tenantless
grants stay separate. Keys may share a request only for identical tenant
sets. The host checks returned lineage and masks values before text search.

The Processes view replaces a failed instance page and its navigation with
an error state. A transient failure retries the same query. For `cursor_stale`
or `invalid_cursor`, the full refresh drops the continuation, restarts on
page one and clears the table total without changing filters. A `browse_budget`
response needs narrower filters. A local 403 and an `ENGINE_OPERATION_REJECTED`
response with an upstream 403 require different access checks. The UI uses
the status and known codes to avoid rendering upstream response bodies.

Check `POST /process-instances/query` separately from `/query/count`.
Count and diagram failures leave successfully loaded rows available.
Diagram and definition retries target their own queries.
On split origins, a successful `OPTIONS` preflight only permits the browser
to send the `POST`. For an HTML 502, correlate the proxy's upstream status
and timing with the backend `http_request` event for the POST. Check whether
it completed or aborted. A proxy can replace an upstream error page, and
the browser may hide the response if it lacks the required CORS headers.

The reader uses portable Operaton or Camunda REST primitives. Each page
has three seconds, eight engine requests and at most two process history
batches of 100 candidates each. It starts with a day, narrows dense
windows and seeks across gaps. The default order is descending start time
then ascending instance ID. History-only finish bounds switch the table
to end-time order and preserve start bounds. Live membership and current
incidents come from runtime queries on bounded ID sets. Missing history
can produce a labeled, ID-ordered live-only view for a single grant group
without time or activity filters.

A response with `continuation: more` has a verified next match. With
`unknown`, the consumer may continue even after an empty page. Both carry
`nextCursor`. Only `end` proves exhaustion. Restart on a stale cursor (409)
or narrow the filter if the tie replay exceeds 5,000 candidates (422).
The opaque cursor binds user, tenant, grants, engine, filter, order and
page size. It expires after 15 minutes. Keep it out of logs and URLs.
Resuming replays the last consumed ID within its timestamp group. Concurrent
cleanup or changes in membership can invalidate that anchor. Paging does
not hold a database snapshot.

The browser opens, filters, refreshes and pages the table without a
`/query/count` request. On page one, `continuation: end` with full coverage
proves the exact visible total, including zero. Otherwise **Calculate total**
requests an aggregate for the current grants, engine and filters. The result
persists across pages in that scope. Changing the scope or refreshing the
list stops browser polling. An admitted count may finish in the background.
Search after masking, activity filters and runtime start bounds cannot be
counted by the engine. A live-only fallback cannot prove the history total.

Both tenant and unprefixed mounts use the existing POST path for all
count operations. A request with just `engineId` and `filters` remains
synchronous with a six-second budget. The browser sends `background: true`.

| HTTP | Response | Client behavior |
|---|---|---|
| 202 | `{"kind":"waiting"}` | Another job owns the engine. Retry the start after at least three seconds with jitter. No work has been queued. |
| 202 | `{"kind":"pending","jobId":"…"}` | Repeat the same POST with the returned `jobId`, original filters and `background: true` after one second. |
| 200 | `exact`, `observed` or `unavailable` | Stop polling. Display the measurement time or the unavailable state. |
| 404 | Unknown, expired or out-of-scope job | Stop polling. A manual retry starts a new request. |

Every poll rechecks permission and binds the result to the user, tenant,
engine ID, effective grants and filters. A status request cannot start work.
The browser waits up to two minutes for admission. It limits the full
operation to three minutes. A background count has 45 seconds across all
engine reads. This longer timeout applies only to background table totals.

The host uses the existing TypeORM `batches` table for encrypted internal
records of type `MC_INSTANCE_COUNT`. A unique primary key reserves one
aggregate per engine ID across replicas, including synchronous callers.
Separate connection IDs have independent limits. A synchronous contender
receives `unavailable` with reason `budget`. No database connection is held
for the duration of a remote count. Each aggregate may issue two parallel
engine reads. HTTP cancellation does not guarantee immediate SQL termination.
No native engine batch is created. The batch poller and batch management
interfaces exclude internal records.

The lease expires after 60 seconds if a worker fails. A new request can
reclaim it. Results expire after two minutes and subsequent background
completions remove expired records for that engine. Backend replicas must
share the database and encryption key and have synchronized clocks.

A count omits internal windows and page positions. A single native count
is `exact` at measurement time. Combining disjoint reads produces
`observed`. For example, Active plus Incidents counts active instances
and suspended instances with incidents. An eight-call ceiling applies
across grant groups. An unsupported filter,
unreconciled historic state or timeout returns `unavailable`. Never sum
diagram activity badges to infer the table total.

The bounded diagram request reads each required source once, with a
lookahead after 1,000 records. It returns `coverage: unavailable` and
omits the summary if the budget is exceeded. Disregard the maps in that
response. The diagram uses start bounds, so the client suppresses these
counts while filtering on finish time. Legacy callers can omit `bounded`.

Upgrade all backend replicas before enabling the new frontend. Gateways
must allow the two optional body fields, repeated status POSTs and HTTP
202 with `Retry-After`. Roll back the frontend first and drain admitted
counts before replacing the backend. Application and engine schemas are
unchanged.

### Reproducing the history qualification

Use isolated loopback Operaton 2.1 engines with history enabled. The
test fixtures under `backend/test/qualification/fixtures/instance-browse`
write synthetic engine data and must only run on disposable databases.
They are outside application builds and migration paths.

1. Set `EG_HISTORY_SCALE_URL` to the local engine REST URL, for example
   `http://127.0.0.1:56154/engine-rest`. Run `node template.mjs` from the
   fixture directory. It deploys and completes one process.
2. Run `oracle.sql` as SCALE in the test PDB or `postgres.sql` as scale
   in database scale. Set `EG_HISTORY_SCALE_ROWS` to 2000000 or 10000000
   respectively. History copies share timestamps in groups of four.
3. From `backend`, run `pnpm exec vitest run test/qualification/instance-browse-scale.test.ts --config vitest.config.ts --maxWorkers=1 --silent=false`.
   Use `EG_HISTORY_SCALE_LOAD=true` for 100 measured pages per filter with
   ten readers, followed by ten simultaneous synchronous service counts and
   next pages. This tests the engine reads separately from job admission.
   The harness replaces the engine configuration lookup and uses the actual
   REST transport, persistence and engine queries. For GET compatibility,
   set `EG_MC_RUNTIME_QUERY_METHOD=GET` and point the test URL at a
   loopback proxy that rejects POST on `/process-instance` and
   `/process-instance/count` while allowing history POSTs. Verify both
   denials separately before measuring traffic. Also test automatic selection
   with the setting unset. Return 405 with `Allow: GET` for runtime POSTs.
   Verify the first request logs the switch, subsequent requests use GET,
   and a new connection starts with POST. A 403 must never switch methods.
4. To add incidents and legacy records, run `node live.mjs` in the fixture
   directory, execute `legacy.sql` once in the same schema and set
   `EG_HISTORY_SCALE_LEGACY=true`. Repeat the test. The cancellation
   with a missing state is excluded from Completed.
5. For persisted host lookups, build the backend host and set
   `EG_HISTORY_SCALE_HOST_URLS` to a comma-separated list of those
   loopback endpoints. Run the existing engine tenancy database matrix
   with HTTP permitted for the exact loopback host in the disposable
   test environment. Its service stage checks paging, an exact 52-row
   range, tenant isolation and cursor rejection after a grant change.
6. To exercise asynchronous admission, point two backend processes at
   the same isolated host database, with a shared encryption key. Start
   background counts for ten distinct authorized users on both replicas.
   Use Completed and Canceled together for a single exact history read.
   Hold the first engine count response at the proxy until all ten users
   have received HTTP 202 and followed the next page cursor. Expect one
   pending job and nine waiting callers. Release the response and poll
   through the other replica. Respect the retry intervals and verify the
   full fixture size for every caller. Check that changing the user or
   filters returns 404 for a valid ticket.
7. Repeat with Completed alone and a start upper bound 45 seconds before
   the template start. This excludes the template and its four nearest
   copies, including the two legacy rows. Expect an observed total of
   the fixture size minus five. This job uses two parallel engine reads.
   Without that bound the legacy states cannot be reconciled, so verify
   that the total stays unavailable and paging still works.
   Keep the default matrix independent of the optional engine fixtures.
6. For authenticated browser coverage, use an isolated host stack and
   the local PostgreSQL E2E seed configuration. Set `E2E_CAMUNDA_BASE_URL`
   to the legacy fixture and `EG_HISTORY_SCALE_BROWSER=true`. Run
   `test/e2e/mission-control-scale.spec.ts` with `test/e2e/playwright.config.ts`.
   It checks the definition picker, 100 distinct mixed rows across two
   pages and the Completed filter through the signed-in browser.

### Compatibility GET paging for active instances and incidents

For an engine-wide, newest-first query with Active and Incidents selected,
the runtime total in instance mode is the active count plus the count of
suspended instances with an open incident. Active instances with incidents
already contribute to the first count. Counting incident records themselves
would count an instance more than once if it has several incidents.

The host reads unfinished history in start-time order, breaking ties by
instance ID. For each window of up to 100 IDs it checks current runtime
membership and incident status. It stops once it has enough verified rows
for the requested offset and page size. A suspended incident alone must
never force a scan of all active instances. Completed rows are merged with
these candidates before slicing the requested page.

When history cannot supply enough start times, the runtime scan preserves
undated instances. Resource-scoped reads still verify tenant and definition
lineage before counting. For older finished history whose state counts
do not reconcile, the host still checks individual delete reasons to
distinguish cancellation from completion. These paths can require more reads.

The overview and instance detail use the same unscaled `DiagramStatus`
overlays. `layoutStatusBadges` reserves 48 × 24 CSS pixels for one or two
digits, with a 16 px Carbon icon and 14 px tabular numerals. Longer values
can widen a column or the full group if nearby labels and BPMN markers
remain clear. Compact counts and the breakdown dialog retain exact values
in their accessible names.

The process table and instance summary share `InstanceActions`. Only explicit
denials for every applicable action produce the read-only indicator. Missing
decisions keep the corresponding buttons disabled. Bulk selection and pending
retries temporarily disable individual row buttons, including keyboard
activation. Terminal rows render no runtime controls. `RuntimeActionIcons`
keeps process, job and batch controls consistent. Resume still uses the
engine's `activate` operation and Cancel still requires confirmation. The
Carbon `Edit` pencil opens the existing modification flow for the running
instance, even when the summary displays a selected activity.

React Query keys separate engines, definition versions, start bounds and
instance filters. Refreshing the list refreshes diagram counts and clears the
on-demand table total. The sidebar
summary lives only for the mounted overview. Child navigation uses recorded
`calledProcessInstanceId` values in the current engine and tenant. Each
child detail read is independently authorized.

Invalid query or context returns 400, unauthenticated access 401, denied
access 403 and missing resources 404. Engine and host failures follow the
existing operation error responses.
