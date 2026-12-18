import { z } from 'zod'
import { Errors } from '@enterpriseglue/shared/middleware/errorHandler.js'
import {
  camundaGetWithConnection,
  BpmnEngineOperationError,
  type EngineConnectionInput,
} from '@enterpriseglue/shared/services/bpmn-engine-client.js'
import {
  cleanupPageSize, HistoryCleanupResponse, type CleanupQuery, type CleanupOverview,
} from '@enterpriseglue/shared/schemas/mission-control/history-cleanup.js'

type Connection = EngineConnectionInput & { id: string }
const count = z.number().int().nonnegative()
// Both REST engines use compact offsets such as +0800. Normalize to RFC 3339.
const instant = z.string().transform(value => value.replace(/([+-]\d{2})(\d{2})$/, '$1:$2'))
  .pipe(z.string().datetime({ offset: true })).nullable()
const configuration = z.object({
  enabled: z.boolean(),
  batchWindowStartTime: instant,
  batchWindowEndTime: instant,
})
const cleanupJobs = z.array(z.object({
  id: z.string().min(1),
  dueDate: instant,
  retries: count,
  suspended: z.boolean(),
  exceptionMessage: z.string().nullish(),
})).transform(jobs => jobs.map(({ exceptionMessage, ...job }) => ({
  ...job, hasException: Boolean(exceptionMessage),
})))

const reportPaths = {
  process: '/history/process-definition/cleanable-process-instance-report',
  decision: '/history/decision-definition/cleanable-decision-instance-report',
  batch: '/history/batch/cleanable-batch-report',
}

function parseReport(category: CleanupQuery['category'], data: unknown, limit = cleanupPageSize) {
  const title = { process: 'ProcessInstance', decision: 'DecisionInstance', batch: 'Batches' }[category]
  const records = z.array(z.record(z.string(), z.unknown())).max(limit + 1).parse(data)
  const rows = records.slice(0, limit).map(record => ({
    definitionId: category === 'batch' ? null : z.string().nullish().parse(record[category + 'DefinitionId']),
    key: z.string().min(1).parse(record[category === 'batch' ? 'batchType' : category + 'DefinitionKey']),
    name: z.string().nullish().parse(record[category + 'DefinitionName']) ?? null,
    version: category === 'batch' ? null : count.parse(record[category + 'DefinitionVersion']),
    tenantId: z.string().nullish().parse(record.tenantId) ?? null,
    ttlDays: count.nullable().parse(record.historyTimeToLive),
    finished: count.parse(record['finished' + title + 'Count']),
    cleanable: count.parse(record['cleanable' + title + 'Count']),
  }))
  return { rows, hasNext: records.length > limit }
}

const inventoryLimit = 500

// Each category has a single bounded snapshot. An extra row detects truncation.
// Report counts describe rows and must never be treated as eligible instances.
async function inventoryFor(engine: Connection, category: CleanupQuery['category']) {
  return optionalSection(async () => {
    const path = reportPaths[category]
    const [page, total] = await Promise.all([
      camundaGetWithConnection(engine, path, {
        firstResult: 0, maxResults: inventoryLimit + 1, sortBy: 'finished', sortOrder: 'desc',
      }),
      camundaGetWithConnection(engine, path + '/count'),
    ])
    const { rows, hasNext } = parseReport(category, page, inventoryLimit)
    const keys = rows.map(row => category === 'batch' ? row.key : row.definitionId)
    if (hasNext || rows.length !== z.object({ count }).parse(total).count
      || keys.some(key => !key) || new Set(keys).size !== rows.length) return null
    return rows
  })
}

async function inventory(engine: Connection) {
  const [process, decision, batch] = await Promise.all([
    inventoryFor(engine, 'process'), inventoryFor(engine, 'decision'), inventoryFor(engine, 'batch'),
  ])
  return { process, decision, batch }
}

function periodStart(now: Date, period: CleanupQuery['period']) {
  const start = new Date(now)
  start.setUTCHours(0, 0, 0, 0)
  if (period === 'week') start.setUTCDate(start.getUTCDate() - (start.getUTCDay() + 6) % 7)
  if (period === 'month') start.setUTCDate(1)
  return start.toISOString()
}

async function optionalSection<T>(read: () => Promise<T>): Promise<T | null> {
  try {
    return await read()
  } catch {
    // The audited client retains operation failures. Never return engine error
    // bodies, exception messages or a fabricated zero for an unavailable read.
    return null
  }
}

export async function inspectHistoryCleanup(
  engine: Connection, query: CleanupQuery, now = new Date(), skipInventory = false,
): Promise<CleanupOverview> {
  const get = (path: string, params?: Record<string, string | number>) =>
    camundaGetWithConnection(engine, path, params)

  // Validate this endpoint first. The plural jobs route uses 404 for an
  // empty collection, which alone cannot establish cleanup support.
  const config = await optionalSection(async () => configuration.parse(await get('/history/cleanup/configuration')))
  if (!config) throw Errors.camunda('Unable to read the engine history cleanup configuration')

  const start = periodStart(now, query.period)
  const observedAt = now.toISOString()
  const metric = (suffix: string) => optionalSection(async () => {
    const data = await get('/metrics/history-cleanup-removed-' + suffix + '/sum', {
      startDate: start.replace('Z', '+0000'), endDate: observedAt.replace('Z', '+0000'),
    })
    return z.object({ result: count }).parse(data).result
  })

  const [jobs, report, processes, decisions, batches, all] = await Promise.all([
    optionalSection(async () => {
      try {
        return cleanupJobs.parse(await get('/history/cleanup/jobs'))
      } catch (error) {
        if (error instanceof BpmnEngineOperationError && error.details?.engineStatus === 404) return []
        throw error
      }
    }),
    query.inventory ? null : optionalSection(async () => parseReport(query.category, await get(reportPaths[query.category], {
      firstResult: (query.page - 1) * cleanupPageSize,
      maxResults: cleanupPageSize + 1,
      sortBy: 'finished',
      sortOrder: 'desc',
    }))),
    metric('process-instances'), metric('decision-instances'), metric('batch-operations'),
    query.inventory && !skipInventory ? inventory(engine) : undefined,
  ])

  return HistoryCleanupResponse.parse({
    engineId: engine.id, observedAt,
    window: { enabled: config.enabled, start: config.batchWindowStartTime, end: config.batchWindowEndTime },
    inventory: all, jobs, report, metrics: { start, processes, decisions, batches },
  })
}
