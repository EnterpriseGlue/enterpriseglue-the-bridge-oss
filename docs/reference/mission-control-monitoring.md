---
doc_class: technical
audience: [developer, operator]
publication: github
lifecycle: reference
---

# Mission Control monitoring contract

The OSS host observes Camunda 7 and Operaton through the registered connection and its audited engine client. The worker performs read-only engine calls. It never starts cleanup, changes retries, releases locks or deletes jobs. Schedule configuration belongs to the engine. There is no dependency on an explanation plugin or external notification service.

## HTTP surface

Mount both operations under `/t/{tenantSlug}/mission-control-api/monitoring` and the compatibility path `/mission-control-api/monitoring`. The compatibility path uses the resolved tenant. Pooled deployments require verified tenant context. Authentication uses the access cookie or bearer token. Responses use `Cache-Control: no-store`.

| Request | Action | Required access |
| --- | --- | --- |
| `GET ?engineId=…` | `engine.runtime.monitoring.read` | `engine:instance:view` and `engine:edit` |
| `POST /acknowledge` | `engine.runtime.monitoring.acknowledge` | Read access plus `engine:instance:retry` |

Both operations require a ready, dedicated, engine-wide connection owned by the current tenant. Resource-only and shared grants are insufficient. The POST body contains `engineId`, the alert occurrence UUID in `alertId`, the reviewed 64-character hex `revision`, a single-line `reason` of 1–180 characters and `confirmed: true`. No user-supplied connection URL, query, routing policy or recipient is accepted.

A successful response includes the selected engine ID, revision, observation time, window, counters, per-source coverage, unknown signals, daily counts and alert occurrences. Timestamps for observations and alert activity are Unix milliseconds. Window boundaries are engine timestamps with offsets. Invalid input returns 400, missing authentication 401, unauthorized scope 403 and an absent engine or tenant 404. A conflicting revision, stale observation, insufficient evidence, closed or already acknowledged occurrence returns 409. Re-read the current state after uncertain delivery. Do not automatically replay the POST.

## Collection and evidence

The worker runtime scans active tenants, with the default tenant fallback for a standalone installation without a registry. The HTTP reader can fill an absent or due observation. A successful sample is reused for five minutes. A read failure leaves that signal unknown. An existing alert survives missing evidence. The response marks snapshots ten minutes old as stale.

| Source | Native reads and limits |
| --- | --- |
| Cleanup | `/history/cleanup/configuration`, `/history/cleanup/jobs` and UTC daily removal counter sums. A worker with zero retries is exhausted. An unsuspended, enabled worker more than 15 minutes past due warrants investigation. |
| History | Daily [eligibility inventories](mission-control-history-cleanup.md) for processes, decisions and batches. The first scheduled sample of each UTC day supplies the counts. A partial category stays null. |
| Jobs | `/job` and `/job/count` with and without the exhausted-retries filter, plus `/incident/count` for failed jobs. Keep batch work separate from process jobs. |
| Batches | `/batch/statistics` checked against `/batch/count`. Each failed batch produces one occurrence with the number of failed jobs. |

Each inventory accepts up to 500 unique entries. Count mismatches, duplicate IDs, invalid responses and truncated pages cannot confirm recovery. Lock monitoring requires the same active lease for at least 30 minutes. See [Job lock evidence](#job-lock-evidence) for Run installations. The execution check covers up to 25 process jobs with execution references. It checks `/execution` against `/execution/count` for each process instance and flags three repeated misses as a possible orphan. After a gap, an unresolved lock or missing execution stays open while the worker gathers fresh evidence. Verify visibility before diagnosis. Monitoring stores no engine exception, stack trace, process variable, lock owner or connection secret.

Seven consecutive daily counts and a positive starting count permit a process backlog alert at 15% growth. The chart projects seven days from the mean change across the selected contiguous observations. A gap resets the usable series. Counts do not establish storage size or savings.

## Job lock evidence

Camunda Run 7.24.0 and Operaton Run 2.2.0 omit both lock fields from the stock job JSON. The Java engine exposes the lease on `AcquirableJobEntity`, outside its public `Job` interface. For these versions, install the optional [read-only Run extension](../../infra/engine-extensions/job-locks/JobLocksExtension.java) to project the authorized job query. Other distributions and versions need separate compatibility checks. Connectors already returning complete `lockOwner` and `lockExpirationTime` fields for every process job continue to work directly. A pair of explicit nulls identifies an unlocked job.

Build with JDK 17, Bash, unzip and sed against a trusted copy of the exact target distribution.

```bash
bash infra/engine-extensions/build.sh job-locks camunda7 "$CAMUNDA_HOME/internal/camunda-bpm-run-core.jar" "$OUTPUT"
bash infra/engine-extensions/build.sh job-locks operaton "$OPERATON_HOME/internal/operaton-bpm.jar" "$OUTPUT"
```

- Install only the matching `eg-job-locks-camunda7.jar` or `eg-job-locks-operaton.jar` under `configuration/userlib/` on each serving node, then restart Run with REST authentication and engine authorization enabled. The job priority extension is independent. This JAR provides no writes.
- Grant the EG connection identity read access to the monitored process jobs. Verify that the authenticated REST request reaches the intended engine. If a proxy or sidecar restricts routes, allow the GET below for that connection. The existing engine client supplies credentials. Restrict network access to trusted callers.
- Verify `GET /enterpriseglue/job-locks/v1` under the configured REST base or `GET /engine/{engine}/enterpriseglue/job-locks/v1` for a named engine. A successful response is JSON with `Cache-Control: no-store`. An empty result is `{"version":1,"jobs":[]}`. Every visible process job has an `id` and boolean `locked`. A locked job also has a 64-character hexadecimal `token` bound to that job, owner and expiry and an `expiresAt` value in Unix milliseconds. The raw owner stays in the engine. The host persists only a digest for lease comparison.
- REST authentication rejects anonymous callers with 401. The extension refuses missing engine authentication or disabled authorization with 403. An unknown engine returns 404. A query over 500 jobs, incompatible entity or inconsistent lease returns 503. Engine authorization filters the query. A principal with no visible jobs receives an empty list.
- EG compares the exact set of process job IDs with its bounded native inventory. It excludes batch jobs and ignores expired leases. Unsupported, unavailable, invalid, duplicated or mismatched results produce unknown coverage. An incomplete observation resets the continuity timer and cannot resolve an existing alert. A new owner or changed expiry starts a fresh observation period. Monitoring does not alter lock duration, retry the job or release the lease.
- To roll back, remove this JAR from each node and restart. On stock Run, lock monitoring returns to partial coverage. Other signals continue independently. No host schema or credentials change is needed.

## Storage, delivery and rollback

The TypeORM `EngineHealth` repository stores diagnostic rows with status `monitoring-v1`. Connectivity readers exclude that status. The primary key binds each row to a digest of the owning tenant, engine, endpoint, transport and registration time. The summary revision serializes collection and acknowledgement in one transaction with alert state, audit and in-app notification inserts. Losing collectors read the winning snapshot. The active engine binding is checked again at persistence.

The store retains 30 UTC days of counts and 30 days of recovered occurrences, pruned during collection. Active alerts are grouped by rule and target. Two consecutive clear observations close one occurrence. Recurrence creates a new UUID. The engine owner receives one generic in-app notification per sample with new or due alerts. Reminders wait at least 30 minutes. Acknowledgement pauses them for that occurrence only. Handoff notes are visible to authorized engine operators. Keep secrets and personal data out of notes. Audit events identify the occurrence, rule, hashed target and acting user where applicable.

No migration or new configuration key is required. During rollback, stop the monitoring worker and retain the connectivity status filter in any reader that can access monitoring rows. Preserve audit records. Avoid mixing older unfiltered health readers with the new worker.

## Verification

Run the monitoring state and OpenAPI tests in the backend suite. The opt-in integration suite `backend/test/integration/mission-control-monitoring.live.test.ts` requires disposable loopback Camunda 7.24 and Operaton 2.2 engines with full history and background job execution disabled. Supply their ports in `EG_CLEANUP_CAMUNDA_PORT` and `EG_CLEANUP_OPERATON_PORT`, set `EG_DISPOSABLE_OPERATIONS=true` and `EG_BATCH_MANUAL_EXECUTOR=true`, and use an isolated PostgreSQL database with no registered engines. Set `EG_MONITOR_BROWSER=true` after building the frontend for the three-browser workflow. Fixtures deploy models and change test job retries.

For the positive lock test, use separate disposable authenticated Run instances on the same loopback ports with the matching lock extensions, the standard fixture administrator, full history and active executors. Configure the fixture job lock time to 3,600,000 ms. Keep that override confined to the test environment. Set `EG_DISPOSABLE_OPERATIONS=true`, `EG_TEST_JOB_LOCKS=true` and `EG_MONITOR_BROWSER=true`, then run the following from the host root with the isolated database configured.

```bash
pnpm --dir backend exec vitest run test/integration/mission-control-job-locks.live.test.ts --config vitest.integration.config.ts --maxWorkers=1
```

The fixture deploys a short Groovy script task, observes a real executor acquisition and uses a controlled observation clock for the 30-minute threshold. It tests both engine mounts, an unprivileged principal, the authenticated EG UI, acknowledgement, natural completion and recovery. Destroy only the disposable fixtures after testing.
