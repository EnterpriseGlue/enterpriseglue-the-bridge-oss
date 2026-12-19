---
doc_class: technical
audience: [developer, operator]
publication: github
lifecycle: reference
---

# Mission Control job operations

## Contract and scope

The Jobs workspace uses the host endpoint `/mission-control-api/job-management`. The explicit tenant form adds `/t/{tenantSlug}`. Use an authenticated session or bearer token with the appropriate engine and process permissions. The host resolves the active tenant, engine and native process grants on every call. Responses are marked `Cache-Control: no-store`. The existing jobs and job-definitions routes remain available to their current clients.

### Reads

Use `GET` with `engineId`, `view`, zero-based `firstResult` and `maxResults` between 1 and 24. The default page contains six items. The read permission is `engine:instance:view`. Counts and pages are separate engine calls and may differ during execution.

| View | Native resource | Contract |
| --- | --- | --- |
| `jobs` | `/job` and `/job/count` | Filter by exact process definition key or ID, instance ID, activity ID, job ID, retries and due range. The four counts are all, exhausted, timer and suspended. They can overlap. An exception with remaining retries is pending recovery. |
| `processes` | `/process-definition` | Resolve the process name and version to a deployed definition ID. |
| `definitions` | `/job-definition` | Requires `processDefinitionId`. Each row includes affected job and exhausted retry counts. |
| `history` | `/history/job-log` | Read creation, failure, success and deletion events. Use full engine history for this information. Missing events can also reflect access or retention. |
| `trace` and `historic-trace` | `/job/{jobId}/stacktrace` and `/history/job-log/{logId}/stacktrace` | Resolve the failed row before requesting its trace. Return only allowlisted frame names and an optional matching live incident ID. |

For example, query `?engineId=local&view=jobs&group=timers&processDefinitionKey=invoice&firstResult=0&maxResults=6`. Date filters use offset-aware timestamps. The adapter translates inclusive bounds to the native strict comparisons at millisecond precision.

Resource-aware reads partition by process key and native tenant, then verify the returned lineage. A request can cover at most 12 such partitions. Narrow a larger selection by exact process key. Maintenance and batch jobs can appear in the broad engine inventory. These rows have no writable process scope. Cleanup, external tasks and asynchronous cross-instance batches retain their own execution paths.

### Reviewed writes

Send a `POST` to `/{id}/{operation}` under the same base. The ID is the job or job definition being changed. Pass the engine ID, the row revision from the current page, a nonempty reason up to 300 characters and explicit confirmation. The revision is opaque. For example, submit the following payload to `/{jobId}/retry` after substituting the reviewed revision.

```json
{
  "engineId": "local",
  "confirmed": true,
  "reason": "Upstream dependency recovered",
  "revision": "<64 hexadecimal characters from the reviewed row>",
  "retries": 1
}
```

| Operation | Permission | Additional payload and native behavior |
| --- | --- | --- |
| `retry` or `definition-retry` | `engine:instance:retry` | Positive integer `retries` and optional `dueDate`. Omitting the date preserves the previous value. The latter operation targets exhausted jobs in one definition. |
| `execute` | `engine:instance:retry` | Execute synchronously. Inspect history for the outcome. Execution can repeat external effects. |
| `suspension` or `definition-suspension` | `engine:process:modify` | Boolean `suspended`. Definition requests also require `includeJobs`. |
| `due-date` | `engine:process:modify` | Send `dueDate` and `cascade` to set the date, or `creationDateBased` to recalculate a timer relative to creation or current time. |
| `priority` | `engine:process:modify` | Send an integer and explicit `includeJobs`. True includes existing jobs. False affects new jobs only and requires `futureOnlyPriority: true` on the definition. To restore the model for future jobs, send `priority: null` and `includeJobs: false`. |

### Optional future-only priority extension

On Camunda Run 7.24.0 and Operaton Run 2.1.0 and 2.2.0, the stock REST endpoint passes `includeJobs` to the three-argument Java method. That method applies a non-null override to existing jobs even when `includeJobs` is `false`. An empty queue at review time does not rule out concurrent creation. The [Run extension](../../infra/engine-extensions/job-priority/PriorityExtension.java) calls the two-argument `ManagementService.setOverridingJobPriorityForJobDefinition(id, priority)` in a single engine command. It never rewrites existing job priorities. It does not modify the stock endpoint.

1. Use a trusted local copy of the exact Run distribution for each target. Build on a machine with JDK 17, Bash, unzip and sed. The [build script](../../infra/engine-extensions/job-priority/build.sh) compiles against the libraries in the matching distribution. The output contains only the extension and Spring Boot registration metadata.

   ```sh
   bash infra/engine-extensions/job-priority/build.sh camunda7 "$CAMUNDA_HOME/internal/camunda-bpm-run-core.jar" "$OUTPUT"
   bash infra/engine-extensions/job-priority/build.sh operaton "$OPERATON_HOME/internal/operaton-bpm.jar" "$OUTPUT"
   ```

2. Install only the matching `eg-job-priority-camunda7.jar` or `eg-job-priority-operaton.jar` in the Run distribution's `configuration/userlib/` on each serving node. Restart with REST enabled. This integration targets the listed Run distributions. Test other versions separately before use.
3. Secure the engine REST API with authentication and engine authorization. The extension runs in the same Jersey application, resolves the engine using its REST provider and uses the caller's engine permissions. It requires read access to the target job definition and permission to update its priority. Restrict direct engine access to trusted clients. An unauthenticated engine exposes the extension with the same network access as its other writes. Limit access through the proxy or sidecar to the routes below for authorized connections.
4. Verify `GET /enterpriseglue/job-priority/v1` under the configured engine REST base and, when applicable, under `/engine/{name}`. A supported response is `{"futureOnlyPriority":1}`. The host checks this when listing definitions and again before each future-only write. The Carbon dialog enables the unchecked option only when all selected rows support it.
5. The host sends `PUT /enterpriseglue/job-priority/v1/{id}` with an integer JSON scalar in the JavaScript safe integer range. The extension returns HTTP 204. The host reads the native definition again and audits the requested priority and inclusion choice. If the capability check fails, the host refuses the future-only write with HTTP 409. If another node lacks the extension, the distinct write path fails without retrying through stock REST. Check per-target receipts after a partial update.
6. To remove support, remove the extension JAR from each node and restart. Previously set overrides remain in the engine until explicitly cleared. The host retains the explicit inclusion and reset operations.

On fresh disposable loopback instances with authentication, authorization and the distribution's sample admin account enabled, verify anonymous denial, read-only denial, a named-engine write, inheritance and reset. The fixture creates a process, a reader, a grant and jobs. Dispose of the instances after testing.

```sh
EG_DISPOSABLE_OPERATIONS=true node infra/engine-extensions/job-priority/verify.mjs "$CAMUNDA_AUTH_PORT" "$OPERATON_AUTH_PORT"
```

### Receipts and errors

The server compares a fresh snapshot immediately before submission. The revision covers the selected engine, target, previous audit intent and relevant counts. Concurrent engine execution can still move a job between review and delivery. A version-wide operation collects all definition pages and issues separate authorized changes. The same applies to selected jobs. Partial completion is possible. Inspect individual receipts before taking further action.

HTTP 400 indicates invalid input, 401 missing authentication, 403 denied access, 404 missing scope or target, 409 a stale or unresolved review, and 502 an engine read or verification error. A 200 receipt distinguishes accepted, verified, failed and unknown outcomes. Verification covers the requested job or definition. Verify existing jobs separately when including them. An accepted retry does not establish successful execution. Do not automatically replay uncertain requests. Reconcile pending or unknown delivery against the engine and the existing audit log.

No host database migration or configuration bundle changes are required. Preserve the audit records on rollback. Redeploying a previous compatible host does not undo engine changes or their external effects.

## Reproducing the live integration test

Run against the stock pair with `EG_EXPECT_PRIORITY_EXTENSION=false`, then against the extended pair with `EG_EXPECT_PRIORITY_EXTENSION=true`. The latter test asserts that old jobs keep their priorities and both jobs of a newly started instance inherit the new version priority. The host browser fixture uses isolated engines without native authentication. The separate extension fixture above covers authenticated engines.

Build the matching frontend. Supply an isolated migrated PostgreSQL test database, local Chromium and two disposable loopback engines with full history and an active job executor. Set `EG_CLEANUP_CAMUNDA_PORT`, `EG_CLEANUP_OPERATON_PORT` and `EG_DISPOSABLE_OPERATIONS=true`. The fixture deploys synthetic processes and changes their jobs. Run `pnpm --dir backend exec vitest run test/integration/mission-control-jobs.live.test.ts --config vitest.integration.config.ts --maxWorkers=1`. The controlled Playwright suite in `test/e2e/mission-control-jobs.spec.ts` separately covers read-only and partial-failure states.
