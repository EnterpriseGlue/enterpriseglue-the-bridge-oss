import type { ProcessInstance, ProcessOverview } from '@enterpriseglue/shared/schemas/mission-control/process.js'
import { compareInstanceIds, listProcessInstancesDetailed } from './mission-control-service.js'
import {
  filterRuntimeItemsByProcessDefinitionKeys, withAuthorizedRuntimeTenantQuery,
  type AuthorizedRuntimeResourceScope,
} from './runtime-resource-filter.js'

// Never mix tenantless runtime resources and named tenants in one selector.
// Recheck lineage even when the engine claims to have applied the filter.
export async function scanAuthorizedInstances(engineId: string, query: Record<string, unknown>,
  keys: string[] | null | undefined, scopes: AuthorizedRuntimeResourceScope[] | undefined,
  visit: (batch: ProcessInstance[]) => void, incidentInventory = false) {
  async function collect(key?: string, scope?: AuthorizedRuntimeResourceScope[]) {
    const params = key ? withAuthorizedRuntimeTenantQuery({ ...query, processDefinitionKey: key }, scope, key) : query
    await listProcessInstancesDetailed(engineId, params, async rows => {
      visit(await filterRuntimeItemsByProcessDefinitionKeys(engineId, rows, key ? [key] : undefined, scope))
    }, { incidentInventory })
  }
  if (!keys) return collect()
  for (const key of new Set(keys)) {
    const tenants = new Set(scopes?.filter(s => s.resourceKey === key).map(s => s.runtimeTenantId))
    if (!tenants.size) await collect(key, scopes)
    for (const runtimeTenantId of tenants) await collect(key, [{ resourceKey: key, runtimeTenantId }])
  }
}

// The same rolling window drives the chart, totals and every drill-down.
// Only the duration sample is capped. Never estimate a trend from a list page.
export async function processOverview(engineId: string, days: '7' | '30' | '90',
  keys?: string[] | null, scopes?: AuthorizedRuntimeResourceScope[], now = Date.now()): Promise<ProcessOverview> {
  const day = 86_400_000
  const start = now - Number(days) * day
  const width = { '7': 1, '30': 5, '90': 10 }[days] * day
  const starts = Array<number>((now - start) / width).fill(0)
  const range = { startedAfter: new Date(start).toISOString(), startedBefore: new Date(now).toISOString() }
  const counts = { active: 0, incidents: 0, suspended: 0, completed: 0, canceled: 0 }
  const recent: { id: string; start: number; duration: number }[] = []
  await scanAuthorizedInstances(engineId, {
    ...range, active: 'true', withIncidents: 'true', suspended: 'true', completed: 'true', canceled: 'true',
  }, keys, scopes, rows => {
    for (const row of rows) {
      const time = Date.parse(row.startTime ?? '')
      if (!Number.isFinite(time) || time < start || time > now) continue
      const bucket = Math.min(starts.length - 1, Math.floor((time - start) / width))
      starts[bucket] = starts[bucket]! + 1
      switch (row.state) {
        case 'ACTIVE': counts[row.hasIncident ? 'incidents' : 'active']++; break
        case 'INCIDENT': counts.incidents++; break
        case 'SUSPENDED': counts.suspended++; break
        case 'CANCELED': counts.canceled++; break
        case 'COMPLETED':
          counts.completed++
          recent.push({ id: row.id, start: time, duration: Date.parse(row.endTime ?? '') - time })
          break
        default: throw new Error('Unknown process state')
      }
    }
    recent.sort((a, b) => b.start - a.start || compareInstanceIds(a.id, b.id))
    if (recent.length > 100) recent.length = 100
  })
  const valid = recent.filter(row => Number.isFinite(row.duration) && row.duration >= 0)
  return { ...range, starts, ...counts, measured: valid.length,
    averageMs: valid.length ? valid.reduce((sum, row) => sum + row.duration, 0) / valid.length : null }
}
