import { z } from 'zod'
import { type Engine } from '@enterpriseglue/shared/infrastructure/persistence/entities/Engine.js'
import { camundaGetWithConnection } from '@enterpriseglue/shared/services/bpmn-engine-client.js'
import { JobIdentifier as id } from '@enterpriseglue/shared/schemas/mission-control/job-management.js'
import { inspectHistoryCleanup } from '../shared/history-cleanup-service.js'
import { digest } from '../shared/operation-receipts.js'
import { observeLocks } from './locks.js'
import type { Evidence } from './state.js'

const count = z.number().int().nonnegative()
const job = z.object({
  id, retries: count, processDefinitionId: id.nullish(), processInstanceId: id.nullish(),
  executionId: id.nullish(), batchId: id.nullish(), lockOwner: z.string().nullish(), lockExpirationTime: z.string().nullish(),
})
const stats = z.object({ id, failedJobs: count })
const limit = 500
async function optional<T>(read: () => Promise<T>) {
  try { return await read() } catch { return null }
}

export async function collect(engine: Engine, now: number, daily: boolean): Promise<Evidence> {
  const get = (path: string, params?: Record<string, unknown>) => camundaGetWithConnection(engine, path, params)
  const size = async (path: string, params?: Record<string, unknown>) => z.object({count}).parse(await get(path + '/count', params)).count
  const page = { maxResults: limit + 1, firstResult: 0 }
  async function inventory<T extends {id:string}>(path: string, countPath: string, schema: z.ZodType<T>, params = {}) {
    const [items, total] = await Promise.all([get(path, { ...params, ...page }), size(countPath, params)])
    const rows = z.array(schema).max(limit).parse(items)
    if (total !== rows.length || new Set(rows.map(r => r.id)).size !== total) throw new Error('Partial inventory')
    return rows
  }
  const [cleanup, batches, exhausted, jobs, incidents] = await Promise.all([
    optional(() => inspectHistoryCleanup(engine, {
      engineId: engine.id, period: 'day', category: 'process', page: 1, inventory: 'full',
    }, new Date(now), !daily)),
    optional(() => inventory('/batch/statistics', '/batch', stats)),
    optional(() => inventory('/job', '/job', job, { noRetriesLeft: true })),
    optional(() => inventory('/job', '/job', job)),
    optional(() => size('/incident', {incidentType:'failedJob'})),
  ])
  const processJob = (j: z.infer<typeof job>) => !j.batchId && !!j.processDefinitionId && !!j.processInstanceId
  const candidates = jobs?.filter(processJob)
  const locks = candidates
    ? await optional(() => observeLocks(candidates, now, () => get('/enterpriseglue/job-locks/v1')))
    : null
  const orphans = candidates && candidates.length <= 25 && candidates.every(j => !!j.executionId)
    ? await optional(async () => {
      const missing = []
      const instances = new Map<string, Set<string>>()
      for (const j of candidates) {
        const processInstanceId = j.processInstanceId!
        let executions = instances.get(processInstanceId)
        if (!executions) {
          const rows = await inventory('/execution', '/execution', z.object({id, processInstanceId: id}), {processInstanceId})
          if (rows.some(e => e.processInstanceId !== processInstanceId)) throw new Error('Unexpected process scope')
          executions = new Set(rows.map(e => e.id))
          instances.set(processInstanceId, executions)
        }
        if (!executions.has(j.executionId!)) missing.push({id: j.id, fingerprint: digest([processInstanceId, j.executionId])})
      }
      return missing
    }) : null
  const total = (key: 'process'|'decision'|'batch') => cleanup?.inventory?.[key]?.reduce((sum, r) => sum + r.cleanable, 0) ?? null
  return {
    window: cleanup?.window ?? null, failed: cleanup?.jobs ?? null, incidents, batches, locks, orphans,
    retries: exhausted?.every(j => !j.retries) ? exhausted.filter(processJob).map(j => j.id) : null,
    removals: cleanup ? { process: cleanup.metrics.processes, decision: cleanup.metrics.decisions, batch: cleanup.metrics.batches } : null,
    sample: daily ? {at: now, process: total('process'), decision: total('decision'), batch: total('batch')} : undefined,
  }
}
