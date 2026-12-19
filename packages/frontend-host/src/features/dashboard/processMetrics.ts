import type { ProcessInstance, ProcessInstancePage } from '@enterpriseglue/shared/schemas/mission-control/process.js'
import { apiClient } from '../../shared/api/client'

export const metricPageSize = 100
export const periods = [7, 30, 90] as const

function completionTimes(rows: ProcessInstance[]) {
  const durations: number[] = []
  for (const row of rows) {
    if (row.state !== 'COMPLETED' || !row.startTime || !row.endTime) continue
    const ms = Date.parse(row.endTime) - Date.parse(row.startTime)
    if (Number.isFinite(ms) && ms >= 0) durations.push(ms)
  }
  return {
    measured: durations.length,
    averageMs: durations.length ? durations.reduce((sum, value) => sum + value, 0) / durations.length : null,
  }
}

export async function processMetrics(engineId: string, days: typeof periods[number], signal: AbortSignal) {
  const now = Date.now()
  const range = {
    engineId, includeTotal: true,
    startedAfter: new Date(now - days * 86_400_000).toISOString(),
    startedBefore: new Date(now).toISOString(),
  }
  async function read(filters: Record<string, boolean>, maxResults = metricPageSize) {
    const page = await apiClient.get<ProcessInstancePage>('/mission-control-api/process-instances',
      { ...range, ...filters, maxResults }, { signal })
    if (!Array.isArray(page.items) || !Number.isSafeInteger(page.total) || page.total < page.items.length) {
      throw new Error('Invalid process totals')
    }
    return page
  }

  const { items, total } = await read({ active: true, suspended: true, withIncidents: true, completed: true, canceled: true })
  if (items.length === total) {
    const counts = { active: 0, incidents: 0, suspended: 0, completed: 0, canceled: 0 }
    for (const item of items) {
      switch (item.state) {
        case 'ACTIVE': counts[item.hasIncident ? 'incidents' : 'active']++; break
        case 'INCIDENT': counts.incidents++; break
        case 'SUSPENDED': counts.suspended++; break
        case 'COMPLETED': counts.completed++; break
        case 'CANCELED': counts.canceled++; break
        default: throw new Error('Missing process state')
      }
    }
    return { range, total, ...counts, ...completionTimes(items) }
  }

  // Never extrapolate rates from a page. The collection returns authorized
  // totals for the same start window. Avoid paging through an entire engine.
  const [running, affected, ended, finished] = await Promise.all([
    read({ active: true, withIncidents: true }, 1),
    read({ withIncidents: true }, 1),
    read({ completed: true, canceled: true }, 1),
    read({ completed: true }),
  ])
  const active = running.total - affected.total
  const suspended = total - running.total - ended.total
  const canceled = ended.total - finished.total
  if (Math.min(active, suspended, canceled) < 0) throw new Error('Process totals changed during refresh')
  return { range, total, active, incidents: affected.total, suspended, completed: finished.total, canceled,
    ...completionTimes(finished.items) }
}
