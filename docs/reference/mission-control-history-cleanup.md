---
doc_class: technical
audience: [developer, operator]
publication: github
lifecycle: reference
---

# Mission Control history cleanup API

The OSS host reads and manages Camunda 7 and Operaton history cleanup through the engine REST API. The host needs no schema migration, configuration bundle change or background worker.

## Request contract

`GET /t/{tenantSlug}/mission-control-api/history-cleanup` and the compatibility route `GET /mission-control-api/history-cleanup` use the same tenant router. The latter uses the resolved tenant context. On pooled deployments it requires the verified tenant hostname. Both accept the existing session cookie or bearer authentication.

```http
GET /t/default/mission-control-api/history-cleanup?engineId=invoice-test&category=process&period=week&page=1 HTTP/1.1
Accept: application/json
```

| Query parameter | Validation |
| --- | --- |
| `engineId` | Required engine identifier, up to 255 characters |
| `inventory` | Optional `full` for a bounded snapshot of all three categories instead of a single page |
| `category` | `process` by default, `decision` or `batch` |
| `period` | `day` by default, `week` or `month` |
| `page` | Integer from 1 to 10000, default 1 |

The route requires both engine-level `engine:instance:view` and `engine:edit` and their policy checks on the same connection. It rejects shared, resource-aware, unresolved and foreign engines because cleanup telemetry has no tenant or definition filter. Null engine type follows the legacy Camunda 7 convention. A single loaded connection supplies all upstream calls through the usual transport policy and audit context.

## Response and diagnostics

A successful response has `Cache-Control: no-store`. The [sample response](../examples/mission-control-history-cleanup.json) shows one version with an unavailable batch counter. The client separates cache entries by principal, tenant context, engine and filters. The observation time marks the beginning of the read. The engine can change between queries.

- `window` contains the enabled flag and window timestamps from `/history/cleanup/configuration`. Enabled cleanup can have no automatic window.
- `jobs` describes entries from `/history/cleanup/jobs`. After a successful configuration read, HTTP 404 on this collection means an empty list under the engine REST contract. An inaccessible or malformed job list otherwise appears as null. Only the presence of an exception is exposed. A due date does not establish that a job ran.
- `report` contains up to 20 rows ordered by finished count. A 21st upstream row establishes whether another page exists. Process and decision rows identify a definition version and native tenant. Batches group by operation type. Retention uses days and a missing value stays null. The estimates reflect the selected report only. They are unsuitable as an exact preview of an engine-wide deletion.
- `metrics` reports the three engine cleanup counters since UTC midnight, Monday or the first day of the month. A null counter or report means the upstream read failed or returned invalid data. Zero is the engine-reported value and cannot establish that metrics collection is enabled.

Invalid selectors return 400, unauthenticated requests 401, denied scope 403 and missing engines 404. A missing or malformed configuration fails the overview with 502. When diagnosing an unavailable section, check that the corresponding read is allowed on the selected engine or sidecar. Preserve endpoint policy and avoid logging credentials or raw exception bodies.

## Reviewed changes

The same tenant and engine prerequisites apply to every operation below. The engine owner and delegate have the new permissions by default. Ordinary job retry permission does not authorize cleanup. The direct process-job mutation routes check that the target belongs to a process and is outside a batch.

Use the same base path with `inventory=full` for a review. The response includes `inventory`, `revision` and the most recent `receipt`. The report for a category is null if its row count differs from the corresponding engine count, IDs are missing or duplicated, the result exceeds 500 rows, or the upstream read fails. Search and paging run locally on these complete inventories. For larger inventories the paged API remains available for inspection. Report counts describe rows. Eligible totals sum the cleanable counts across rows.

Each POST body includes `engineId`, the reviewed `revision`, a nonempty `reason` of up to 300 characters and `confirmed: true`. The revision covers the connection, prior receipt, schedule, workers and report rows. EG compares a new snapshot immediately before submitting. Review is optimistic because the engine can change independently. A conflict returns 409 and requires another review.

| Suffix | Permission | Request and engine effect |
| --- | --- | --- |
| `GET /failure` | Read prerequisites | Query by `engineId` and `jobId`. Verify exhausted cleanup membership. Return the incident time and allowlisted stack frame names. |
| `POST /retry` | `engine:history:retry` | Supply `jobId`. Recheck a nonsuspended, exhausted cleanup worker and restore one retry through `PUT /job/{id}/retries`. |
| `POST /retention` | `engine:history:retention` | Supply `category` (process or decision), `definitionId`, `version`, `previous`, `days` and `acknowledgeRisk`. Compare the deployed version, native tenant and prior TTL. Update its `history-time-to-live` resource and read back. Zero or null requires explicit risk acknowledgement. Clearing depends on engine configuration. Existing removal times can remain unchanged. |
| `POST /run` | `engine:history:run` | Require `permanentDeletion: true`, an enabled engine, complete reports, eligible data and healthy workers. Request `POST /history/cleanup?immediatelyDue=true`. The operation is engine-wide and can include case history and other records outside the estimates. |

EG writes an intent and outcome to the existing audit log. The intent ID is unique to the tenant, engine, operation family and prior receipt, so concurrent submissions cannot both claim the same predecessor. Keep the audit records together. Do not include credentials or personal data in reasons. A pending or unknown delivery blocks another submission. Inspect the audit intent, engine job log, current worker or definition and removal counters before any manual reconciliation. There is no automatic replay or timeout-based unlock.

An accepted run records scheduling only. A refreshed snapshot can confirm worker execution with a later matching success event for each current worker. This requires job history and supports up to 16 parallel workers. Without evidence the run remains accepted. Removal counters and historic resource reads establish actual effects separately. Rolling back the host cannot restore deleted history.

## Local verification

The route and generated contract tests cover access checks, response filtering, compact timezone offsets, disabled cleanup and partial failures. The live integration suite requires a migrated, disposable PostgreSQL test database and two loopback REST engines with seeded deployments. Supply both `EG_CLEANUP_CAMUNDA_PORT` and `EG_CLEANUP_OPERATON_PORT` and run the following command from the repository root.

```sh
pnpm --dir backend exec vitest run test/integration/mission-control-history-cleanup.live.test.ts --config vitest.integration.config.ts
```

This suite creates temporary EG users and engine registrations. The default read lane expects nonempty process, decision and historic batch reports. The Playwright suite in `test/e2e/mission-control-history-cleanup.spec.ts` separately exercises the UI with controlled responses.

Set `EG_DISPOSABLE_OPERATIONS=true` only on isolated, disposable loopback fixtures. This lane performs permanent engine-wide cleanup, adjusts worker retries and changes deployed retention. Use fresh engines with full history, cleanup metrics, a future cleanup window and an active executor. Build the matching frontend first and install the project Chromium runtime. The test serves the production bundle and real EG API on one ephemeral loopback port and uses a seeded access cookie. Optional `EG_OPERATIONS_EVIDENCE` selects a screenshot artifact directory outside the source tree.

### Retention policy fixtures

Run the disposable lane twice on each engine, with separate fixtures and evidence directories. Set the engine property only at fixture startup. EG does not change it.

| Engine property | Test environment | Expected outcome |
| --- | --- | --- |
| `enforceHistoryTimeToLive=false` | `EG_CLEANUP_EXPECT_ENFORCEMENT=false` | Both version 2 definitions return an explicit null TTL. The refreshed inventory shows no retention period. |
| `enforceHistoryTimeToLive=true` | `EG_CLEANUP_EXPECT_ENFORCEMENT=true` | Both attempts return failed receipts. The process remains at 45 days and the decision at zero. |

The tests check the acknowledgement requirement in the browser and the API, verify the recorded target and old and new values, and independently query both definition versions through the native REST API. Version 1 must retain its original TTL. A successful HTTP response alone does not establish a successful edit. A rejected clear must never be retried as zero days. No deployed environment should have its retention policy relaxed for this test.

See the [Camunda 7 REST contract](https://docs.camunda.org/rest/camunda-bpm-platform/7.24/) and [Operaton cleanup semantics](https://docs.operaton.org/docs/documentation/user-guide/process-engine/history/history-cleanup/).
