import type { ProcessInstance, ProcessInstanceIncident, ProcessInstancePage } from '@enterpriseglue/shared/schemas/mission-control/process.js'
import { apiClient } from '../../shared/api/client'
import { fetchList } from '../../shared/api/fetchList'
import { validId } from './workHistory'

export type IncidentGroup = { process: string; version?: number; activity?: string; oldest?: number; ids: string[] }

export function groupIncidents(rows: ProcessInstance[], details: Map<string, ProcessInstanceIncident[]>) {
  const groups = new Map<string, IncidentGroup>()
  for (const row of rows) {
    const process = (typeof row.processDefinitionName === 'string' && row.processDefinitionName) || row.processDefinitionKey || 'Process'
    const incidents = details.get(row.id)
    for (const item of incidents?.length ? incidents : [null]) {
      const activity = item?.activityId || undefined
      const key = JSON.stringify([row.tenantId, row.processDefinitionKey || row.id, row.version, activity])
      const group: IncidentGroup = groups.get(key) || { process, version: row.version, activity, ids: [] }
      if (!group.ids.includes(row.id)) group.ids.push(row.id)
      const time = Date.parse(item?.incidentTimestamp || '')
      if (Number.isFinite(time) && (group.oldest === undefined || time < group.oldest)) group.oldest = time
      groups.set(key, group)
    }
  }
  return [...groups.values()].sort((a, b) => b.ids.length - a.ids.length || (a.oldest ?? Infinity) - (b.oldest ?? Infinity))
}

// Use the same tenant/resource-filtered collection as Mission Control. No
// startedAfter cutoff: an older process may have a new open incident.
export async function engineActivity(engineId: string, canReadIncidents: boolean) {
  const url = '/mission-control-api/process-instances'
  const [running, affected] = await Promise.all([
    apiClient.get<ProcessInstancePage>(url, { engineId, active: true, withIncidents: true, includeTotal: true, maxResults: 1 }),
    apiClient.get<ProcessInstancePage>(url, { engineId, withIncidents: true, includeTotal: true, maxResults: 50, sortOrder: 'asc' }),
  ])
  if (!Array.isArray(affected.items) || !Number.isSafeInteger(affected.total) || affected.total < affected.items.length ||
      !Number.isSafeInteger(running.total) || running.total < 0) throw new Error('Invalid activity totals')
  const rows = affected.items.filter(row => validId(row.id) && (row.hasIncident || row.state === 'INCIDENT'))
  const details = new Map<string, ProcessInstanceIncident[]>()
  // Avoid an unbounded request per instance. For large queues group by process
  // and version alone. Never substitute a process start time for incident age.
  if (canReadIncidents && rows.length <= 5) {
    const results = await Promise.allSettled(rows.map(async row => {
      const list = await fetchList<ProcessInstanceIncident>(url + '/' + encodeURIComponent(row.id) + '/incidents', { engineId })
      details.set(row.id, list)
    }))
    // A resolved incident can disappear between the list and detail calls.
    // Keep authorized totals, but avoid partially grouping by activity.
    if (results.some(result => result.status === 'rejected')) details.clear()
  }
  return { running: running.total, affected: affected.total, groups: groupIncidents(rows, details), sampled: rows.length }
}
