---
doc_class: technical
audience: [developer, operator]
publication: github
lifecycle: reference
---

# Mission Control batch operations

## Scope and authorization

The host exposes `/mission-control-api/batch-management` and its tenant form `/t/{tenantSlug}/mission-control-api/batch-management`. Both accept an authenticated session or bearer token. Responses use `Cache-Control: no-store`. The host derives the connection from the engine ID and the authenticated tenant. Camunda 7 and Operaton connections must be dedicated, ready and configured for engine-wide access. A shared engine cannot reliably authorize an entire batch by a process definition.

The inventory and review require instance read and batch management access (`engine:instance:view` and `engine:edit`). Submitting a change also checks the action for that operation. Variable filters and variable updates require variable-value read access. Removal-time changes require `engine:history:retention`. Deleting history or skipping an execution job requires `engine:instance:delete`. The action definitions in `packages/shared/src/authz/permission-action-definitions/engine.ts` and the generated OpenAPI describe the individual routes. Existing scoped clients can continue to use `/mission-control-api/batches`. Its detail response includes `failedJobCount` and takes a one-based `failurePage` with five entries per page.

## Inventory

GET the base endpoint with `engineId`, `view`, optional `batchId`, zero-based `offset` and `limit` from 1 to 100. Omit paging for a default of 50 rows. The three inventories have independent identities and lifetimes. For unfiltered history and tracking the browser can step through groups. Active inventory, search and filters follow the engine pages from the beginning. Changed totals, duplicate IDs, a changed receipt or differing failure revisions invalidate the collection. Refresh to take a new snapshot.

| View | Data and interpretation |
| --- | --- |
| `active` | Native `/batch` and count, joined to one `/batch/statistics` request per page by batch ID, tenant, execution definition and total size. Missing statistics leave counts unknown. Zero remaining executions can precede the monitor. |
| `history` | Native `/history/batch` and count with `completed=true`. Requires retained batch history, normally FULL, and engine read access. End time also appears on cancellations. |
| `tracking` | Host Batch rows filtered by engine. Here `batchId` is the tracking ID. Host tracking can lag the engine and may be missing for externally submitted work. |
| `failures` | Supply the native batch ID. Looks up exhausted jobs on its seed, execution and monitor definitions. Results carry a revision across pages. |
| `trace` | Also supply `jobId`. The host checks membership before calling `/job/{id}/stacktrace` and returns only allowlisted stack frames. |
| `receipt` | Latest request or outcome for this engine's batch workspace. Match the action and the reviewed revision for creation. |

The viewer poller checks execution job logs after runtime removal. It requires successful execution counts plus recorded skips to match the historic total. A removed or inaccessible history record gives no such evidence. The host retains its own skip and cancel events in the existing audit log. External cancellations and skipped work may be indistinguishable from a normal end when the engine supplies only an end time.

## Review and creation

POST [a preview payload](../examples/mission-control-batch-preview.json) to `/preview`. The first query can omit selection. For review supply explicit `selected` IDs or `all: true`. Alternatives within one filter are combined with OR and distinct fields with AND. Variable comparisons use equality. Only IDs and definition keys or creator IDs are eligible for saved and shared filters. A saved query or link records which private fields must be supplied again. The host refuses empty alternative lists. The browser requires the omitted business key or variable criteria before calling preview. Reset explicitly clears these requirements. A truncated result cannot authorize all matches. The host bounds a review to 500 targets including related records. Narrow the query if a hierarchy exceeds this limit.

Review shows the masked native request, related IDs and a revision. POST the same input to the corresponding suffix with `revision`, `reason`, `confirmed: true` and a boolean `acknowledge`. Set the latter to true for warnings including irreversible deletions, clearing a date and a fixed date in the past. The host rechecks eligibility, hierarchy and permissions, then sends explicit IDs. The caller cannot choose a native endpoint. Refresh before retrying a stale review.

| Operation | Host suffix | Native POST |
| --- | --- | --- |
| `suspend`, `activate` | `/suspend`, `/activate` | `/process-instance/suspended-async` |
| `jobs` | `/retries` | `/process-instance/job-retries` |
| `external` | `/retries` | `/external-task/retries-async` |
| `variables` | `/variables` | `/process-instance/variables-async` |
| `message` | `/message` | `/process-instance/message-async` |
| `cancelInstances` | `/cancel-instances` | `/process-instance/delete` |
| `deleteProcesses` | `/delete-instances` | `/history/process-instance/delete` |
| `deleteDecisions` | `/delete-instances` | `/history/decision-instance/delete` |
| `processRemoval` | `/removal-time` | `/history/process-instance/set-removal-time` |
| `decisionRemoval` | `/removal-time` | `/history/decision-instance/set-removal-time` |
| `batchRemoval` | `/removal-time` | `/history/batch/set-removal-time` |

Retries are positive integers. Variable entries accept strings, signed 32-bit integers and booleans. Message correlation uses a message name. Cancellation can skip custom listeners. Removal time supports `calculated`, `absolute` with a UTC date, and `cleared`. Process and decision operations can include the root hierarchy. Calculated values depend on engine retention configuration. Clearing a removal time leaves the definition's retention policy unchanged.

## Recovery and lifecycle

Use the current row or failure revision and the same confirmation fields for changes. Each suffix below accepts POST. The host validates each native ID and rechecks the batch, definition, tenant, suspension and retries immediately before a recovery write. Inspect rejected IDs after a partial retry. Refresh and review the remaining jobs before further action.

| Suffix | Effect |
| --- | --- |
| `/suspension` | PUT `/batch/{id}/suspended` and read back the flag. |
| `/retry` | PUT `/job/{id}/retries` per selected job, or POST `/job/retries` to queue a separate native batch for the complete failure set. |
| `/skip` | DELETE one exhausted execution job. Its assigned items remain unprocessed. Seed and monitor jobs are protected. |
| `/cancel` | DELETE `/batch/{id}?cascade=false` and check runtime removal. Previously completed work remains in effect. |
| `/delete-history` | DELETE `/history/batch/{id}` for an ended batch and check removal. |
| `/remove` | Remove only the local tracking ID on the specified engine. The native batch, history and audit records survive. |

A retry of up to 500 selected jobs supplies `jobIds` and `retries`. An explicit `all: true` with those IDs must match the full failure set. For larger sets the UI instead supplies `all: true`, `expectedFailures` and `retries`, omitting `jobIds`. The host pages all three job definitions, checks every job against the batch and the original review revision, and submits the verified IDs only if the count still matches. The returned `resultId` identifies the **retry batch**. Monitor that batch and then verify the original batch. An accepted scheduling request alone does not confirm recovery. The separate 500-target limit for creating a new process, decision or history operation is unchanged.

The existing audit log stores a request before submission and a separate outcome. An accepted creation returns a native ID. Monitor the batch until engine history confirms its end. If tracking insertion fails, the native ID remains usable. If a client loses the response, check the receipt before submitting again. A pending or unknown request blocks further batch writes for that engine. Reconcile the request, audit evidence and native engine state with the operator. There is no automatic replay or time-based unlock. Rollback of the host leaves submitted jobs in the engine. Recover deleted history from a backup.

## Verification

The backend integration suites require an isolated PostgreSQL test database and two **disposable** loopback engines with FULL history. Set `EG_DISPOSABLE_OPERATIONS=true`, `EG_CLEANUP_CAMUNDA_PORT` and `EG_CLEANUP_OPERATON_PORT`. Use the integration test setup for database configuration and run the batch files under `backend/test/integration` with Vitest. The API and built-frontend suites require the job executor disabled and `EG_BATCH_MANUAL_EXECUTOR=true`. The browser suite requires installed Playwright Chromium, Firefox and WebKit. The executor suite uses a separate pair with background execution enabled and a short batch polling interval and `EG_BATCH_AUTOMATIC_EXECUTOR=true`. With a built frontend and Chromium, `EG_BATCH_EXECUTOR_BROWSER=true` drives retry through the UI and verifies the receipt, trace, resulting batch and individual process history. Set `EG_BATCH_OPERATON_22_PORT` to include the version-checked Operaton 2.2 executor in the same suite. Set `EG_BATCH_LARGE_RECOVERY=true` in the manual API run to exercise 501 failed execution jobs, stale counts, asynchronous retries and both completion records. Fixtures deploy processes and decisions, mutate jobs and delete generated records. Destroy these isolated environments after testing.
