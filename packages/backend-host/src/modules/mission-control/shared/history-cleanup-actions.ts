import { z } from 'zod'
import type { Engine } from '@enterpriseglue/shared/infrastructure/persistence/entities/Engine.js'
import { Errors } from '@enterpriseglue/shared/middleware/errorHandler.js'
import {
  camundaGetWithConnection as read, camundaPutWithConnection as put, camundaPostWithConnection as post,
} from '@enterpriseglue/shared/services/bpmn-engine-client.js'
import {
  CleanupFailure, HistoryCleanupQuery, type CleanupOverview, type CleanupQuery,
  type Receipt, type UpdateRetention, type RetryCleanup, type RunCleanup,
} from '@enterpriseglue/shared/schemas/mission-control/history-cleanup.js'
import { inspectHistoryCleanup } from './history-cleanup-service.js'
import { digest, lastReceipt, submitOnce } from './operation-receipts.js'

const area = 'history-cleanup'
const refresh = () => Errors.conflict('The reviewed state has changed. Refresh and review again.')
type Input = z.infer<typeof UpdateRetention> | z.infer<typeof RunCleanup> | z.infer<typeof RetryCleanup>

// A 200 from /history/cleanup is a scheduling receipt. Only report worker
// execution when all current workers have matching later history events.
async function reconcileExecution(engine: Engine, data: CleanupOverview, receipt: Receipt | null) {
  if (receipt?.status !== 'accepted' || receipt.action !== 'run' || !receipt.resultId
    || !data.jobs?.some(job => job.id === receipt.resultId) || data.jobs.length > 16) return receipt
  const states = await Promise.all(data.jobs.map(async job => {
    if (job.retries === 0) return 'failed'
    if (job.hasException || (job.dueDate && Date.parse(job.dueDate) <= Date.now())) return 'pending'
    const logs = await read(engine, '/history/job-log', {
      jobId: job.id, sortBy: 'timestamp', sortOrder: 'desc', maxResults: 1,
    }).catch(() => null)
    const event = Array.isArray(logs) ? logs[0] : null
    if (event?.jobId !== job.id || !(Date.parse(event.timestamp) >= Date.parse(receipt.submittedAt))) return 'pending'
    return event.successLog === true ? 'verified' : 'pending'
  }))
  if (states.includes('failed')) return { ...receipt, status: 'failed' as const }
  if (states.every(state => state === 'verified')) return { ...receipt, status: 'verified' as const }
  return receipt
}

export async function overview(engine: Engine, query: CleanupQuery): Promise<CleanupOverview> {
  const data = await inspectHistoryCleanup(engine, query)
  if (!query.inventory) return data
  const receipt = await reconcileExecution(engine, data, await lastReceipt(engine, area))
  // Exclude the observation timestamp and display filters. Canonicalize ties
  // in the engine's sort order to keep the review valid across identical reads.
  const reports = Object.values(data.inventory!).map(rows => rows?.map(row => digest(row)).sort())
  const revision = digest([engine.tenantId, engine.id, engine.baseUrl, engine.type, data.window,
    data.jobs?.map(job => digest(job)).sort(), reports, receipt])
  return { ...data, revision, receipt }
}

async function failedWorker(engine: Engine, jobId: string) {
  const workers = z.array(z.object({ id: z.string(), retries: z.number(), suspended: z.boolean() }))
    .parse(await read(engine, '/history/cleanup/jobs'))
  const worker = workers.find(job => job.id === jobId)
  if (!worker || worker.retries !== 0) throw refresh()
  return worker
}

export { sanitizedTrace } from './trace.js'
import { sanitizedTrace } from './trace.js'

export async function diagnoseCleanup(engine: Engine, jobId: string) {
  await failedWorker(engine, jobId)
  const [incidents, trace] = await Promise.all([
    read(engine, '/incident', { incidentType: 'failedJob', configuration: jobId, maxResults: 1 }).catch(() => null),
    read(engine, '/job/' + encodeURIComponent(jobId) + '/stacktrace').catch(() => null),
  ])
  const incident = Array.isArray(incidents) && incidents.find(row => row?.configuration === jobId)
  const time = Date.parse(incident?.incidentTimestamp)
  return CleanupFailure.parse({ jobId, trace: sanitizedTrace(trace),
    incidentAt: Number.isFinite(time) ? new Date(time).toISOString() : null })
}

export async function submitCleanup(engine: Engine, userId: string, action: string, input: Input) {
  const data = await overview(engine, HistoryCleanupQuery.parse({ engineId: engine.id, inventory: 'full' }))
  if (data.revision !== input.revision) throw refresh()
  const submit = submitOnce.bind(null, engine, area, userId, data.receipt, action)
  if ('definitionId' in input) {
    const row = data.inventory?.[input.category]?.find(r => r.definitionId === input.definitionId)
    if (!row || row.version !== input.version || row.ttlDays !== input.previous) throw refresh()
    if (input.days === input.previous || (!input.days && !input.acknowledgeRisk)) {
      throw Errors.validation('Review the proposed retention and acknowledge any risk')
    }
    const path = '/' + input.category + '-definition/' + encodeURIComponent(input.definitionId)
    const matches = async (days: number | null) => {
      const current = await read<Record<string, unknown>>(engine, path)
      return current.id === input.definitionId && current.key === row.key && current.version === row.version
        && current.tenantId === row.tenantId && current.historyTimeToLive === days
    }
    if (!await matches(input.previous)) throw refresh()
    return submit(input.definitionId, input.reason,
      { category: input.category, version: input.version, previous: input.previous, days: input.days }, async () => {
        await put(engine, path + '/history-time-to-live', { historyTimeToLive: input.days })
        return { status: await matches(input.days).catch(() => false) ? 'verified' : 'unknown' }
      })
  }
  if (!data.window.enabled || !data.jobs) throw refresh()
  if ('jobId' in input) {
    if ((await failedWorker(engine, input.jobId)).suspended) throw refresh()
    return submit(input.jobId, input.reason, { retries: 1 }, async () => {
      await put(engine, '/job/' + encodeURIComponent(input.jobId) + '/retries', { retries: 1 })
      const workers = await read<{ id: string; retries: number }[]>(engine, '/history/cleanup/jobs').catch(() => null)
      const worker = workers?.find(job => job.id === input.jobId)
      return { status: worker?.retries ? 'verified' : 'accepted' }
    })
  }
  if (data.receipt?.status === 'accepted' || !data.inventory || Object.values(data.inventory).some(rows => !rows)
    || data.jobs.some(job => job.suspended || !job.retries || job.hasException
      || (job.dueDate && Date.parse(job.dueDate) <= Date.now()))) throw refresh()
  const totals = Object.fromEntries(Object.entries(data.inventory).map(([key, rows]) =>
    [key, rows!.reduce((sum, row) => sum + row.cleanable, 0)]))
  if (!Object.values(totals).some(total => total > 0)) throw refresh()
  return submit(engine.id, input.reason, { totals }, async () => {
    const response = await post(engine, '/history/cleanup?immediatelyDue=true')
    const result = z.object({ id: z.string().min(1) }).safeParse(response)
    return result.success ? { status: 'accepted', resultId: result.data.id } : { status: 'unknown' }
  })
}
