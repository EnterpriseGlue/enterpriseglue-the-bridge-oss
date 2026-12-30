import type { InstanceCountRequest, InstanceCountResult } from '@enterpriseglue/shared/schemas/mission-control/process.js'
import { AppError } from '@enterpriseglue/shared/middleware/errorHandler.js'
import { BpmnEngineOperationError } from '@enterpriseglue/shared/services/bpmn-engine-client.js'
import { HISTORY, RUNTIME, hasRuntime, hasHistory, partitions, predicates, RequestBudget, type BrowseContext, type Query } from './instance-scope.js'

type Unavailable = Extract<InstanceCountResult, { kind: 'unavailable' }>['reason']
const unavailable = (reason: Unavailable): InstanceCountResult => ({ kind: 'unavailable', reason, countedAt: new Date().toISOString() })

// No offsets or internal time windows here. A timeout, unsupported predicate
// or state mismatch must never trigger the legacy all-pages fallback.
export async function countInstances(ctx: BrowseContext, { engineId, filters: f }: InstanceCountRequest): Promise<InstanceCountResult> {
  const groups = partitions(ctx, f)
  if (!groups.length) return { kind: 'exact', count: 0, countedAt: new Date().toISOString() }
  if (f.search || f.activityId || (hasRuntime(f) && (f.startedAfter || f.startedBefore))) return unavailable('filter')
  const budget = new RequestBudget(engineId, 6000, ctx.signal)
  let calls = 0
  async function count(path: string, query: Query): Promise<number> {
    calls++
    const result = await budget.post<{count: number}>(path + '/count', query)
    if (!Number.isSafeInteger(result?.count) || result.count < 0) throw new Error('Invalid engine count')
    return result.count
  }
  let total = 0
  try {
    for (const part of groups) {
      if (hasRuntime(f)) {
        const base = predicates(f, part, false)
        const live = (filter: Query) => count(RUNTIME, { ...base, ...filter })
        if (f.active && f.suspended && f.withIncidents) total += await live({})
        else if (!f.active && !f.suspended) total += await live({ withIncident: true })
        else {
          const selected = f.active && f.suspended ? {} : f.active ? { active: true } : { suspended: true }
          const additional = f.withIncidents ? (f.active ? { suspended: true } : { active: true }) : selected
          const [all, incidents] = await Promise.all([live(selected), live({ ...additional, withIncident: true })])
          if (!f.withIncidents && incidents > all) return unavailable('inconsistent')
          total += f.withIncidents ? all + incidents : all - incidents
        }
      }
      if (hasHistory(f)) {
        const base = { ...predicates(f, part), finished: true }
        const history = (filter: Query) => count(HISTORY, { ...base, ...filter })
        if (f.completed && f.canceled) total += await history({})
        else {
          const [all, completed] = await Promise.all([history({}), history({ completed: true })])
          if (all !== completed) {
            const [external, internal] = await Promise.all([history({ externallyTerminated: true }), history({ internallyTerminated: true })])
            if (completed + external + internal !== all) return unavailable('inconsistent')
          }
          total += f.completed ? completed : all - completed
        }
      }
    }
    if (!Number.isSafeInteger(total)) return unavailable('inconsistent')
    return { kind: calls === 1 ? 'exact' : 'observed', count: total, countedAt: new Date().toISOString() }
  } catch (error) {
    if (error instanceof BpmnEngineOperationError && [401,403].includes(error.details?.engineStatus)) throw error
    if (error instanceof AppError && error.code === 'browse_budget') return unavailable('budget')
    return unavailable(budget.signal.aborted ? 'timeout' : 'engine')
  }
}
