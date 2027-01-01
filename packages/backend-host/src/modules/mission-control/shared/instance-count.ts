import type { InstanceCountRequest, InstanceCountResult } from '@enterpriseglue/shared/schemas/mission-control/process.js'
import { AppError } from '@enterpriseglue/shared/middleware/errorHandler.js'
import { BpmnEngineOperationError } from '@enterpriseglue/shared/services/bpmn-engine-client.js'
import { HISTORY, RUNTIME, hasRuntime, hasHistory, partitions, predicates, RequestBudget, type BrowseContext, type Query } from './instance-scope.js'

type Unavailable = Extract<InstanceCountResult, { kind: 'unavailable' }>['reason']
export const unavailable = (reason: Unavailable): InstanceCountResult => ({ kind: 'unavailable', reason, countedAt: new Date().toISOString() })
export const BACKGROUND_COUNT_MS = 45_000

// One table total per engine in this backend process. Never queue work or
// share the result across callers, even if their visible filters match.
const counting = new Set<string>()

// Keep the slot until BOTH reads settle, including on an early rejection.
async function pair(first: Promise<number>, second: Promise<number>) {
  const [a, b] = await Promise.allSettled([first, second])
  for (const result of [a, b]) {
    if (result.status === 'rejected' && result.reason instanceof BpmnEngineOperationError &&
        [401, 403].includes(result.reason.details?.engineStatus)) throw result.reason
  }
  if (a.status === 'rejected') throw a.reason
  if (b.status === 'rejected') throw b.reason
  return [a.value, b.value] as const
}

// No offsets or internal time windows here. A timeout, unsupported predicate
// or state mismatch must never trigger the legacy all-pages fallback.
export async function countInstances(ctx: BrowseContext, { engineId, filters: f, background }: InstanceCountRequest): Promise<InstanceCountResult> {
  const groups = partitions(ctx, f)
  if (!groups.length) return { kind: 'exact', count: 0, countedAt: new Date().toISOString() }
  if (f.search || f.activityId || (hasRuntime(f) && (f.startedAfter || f.startedBefore))) return unavailable('filter')
  if (counting.has(engineId)) return unavailable('budget')
  const budget = new RequestBudget(engineId, background ? BACKGROUND_COUNT_MS : 6000, ctx.signal, ctx.tenantId)
  let calls = 0
  function count(path: typeof HISTORY | typeof RUNTIME, query: Query) {
    calls++
    return budget.count(path, query)
  }
  let total = 0
  counting.add(engineId)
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
          const [all, incidents] = await pair(live(selected), live({ ...additional, withIncident: true }))
          if (!f.withIncidents && incidents > all) return unavailable('inconsistent')
          total += f.withIncidents ? all + incidents : all - incidents
        }
      }
      if (hasHistory(f)) {
        const base = { ...predicates(f, part), finished: true }
        const history = (filter: Query) => count(HISTORY, { ...base, ...filter })
        if (f.completed && f.canceled) total += await history({})
        else {
          const [all, completed] = await pair(history({}), history({ completed: true }))
          if (all !== completed) {
            const [external, internal] = await pair(history({ externallyTerminated: true }), history({ internallyTerminated: true }))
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
  } finally {
    counting.delete(engineId)
  }
}
