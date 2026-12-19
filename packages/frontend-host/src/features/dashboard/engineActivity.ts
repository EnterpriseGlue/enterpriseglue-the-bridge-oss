import type { IncidentGroupPage, ProcessInstancePage } from '@enterpriseglue/shared/schemas/mission-control/process.js'
import { apiClient } from '../../shared/api/client'
import { withEngineContext } from '../mission-control/shared/engineContext'

export const processesPath = '/mission-control/processes'
export const states = {
  running: { active: true, withIncidents: true },
  active: { active: true },
  incidents: { withIncidents: true },
  completed: { completed: true },
  canceled: { canceled: true },
  suspended: { suspended: true },
  all: { active: true, suspended: true, withIncidents: true, completed: true, canceled: true },
}
export type MetricState = keyof typeof states

export function instancesPath(engine: string, state: MetricState, range?: { startedAfter: string; startedBefore: string }) {
  const params = new URLSearchParams({ view: 'instances', state })
  if (range) {
    params.set('from', range.startedAfter)
    params.set('to', range.startedBefore)
  }
  return withEngineContext(processesPath + '?' + params, engine)
}

export function incidentsPath(engine: string, group?: string, range?: { startedAfter: string; startedBefore: string }) {
  const params = new URLSearchParams({ view: 'incidents' })
  if (group) params.set('group', group)
  if (range) {
    params.set('from', range.startedAfter)
    params.set('to', range.startedBefore)
    params.set('focus', 'first')
  }
  return withEngineContext(processesPath + '?' + params, engine)
}

// Live counts are independent of the period breakdown. The group
// endpoint ranks across the full authorized inventory before slicing the page.
export async function engineActivity(engineId: string, canReadIncidents: boolean) {
  async function count(filters: Record<string, boolean>) {
    const page = await apiClient.get<ProcessInstancePage>('/mission-control-api/process-instances',
      { engineId, ...filters, includeTotal: true, maxResults: 1 })
    if (!Number.isSafeInteger(page.total) || page.total < 0) throw new Error('Invalid activity total')
    return page.total
  }
  const [running, groups] = await Promise.all([
    count(states.running),
    canReadIncidents ? apiClient.get<IncidentGroupPage>('/mission-control-api/incident-groups', { engineId, maxResults: 3 })
      .catch(() => undefined) : undefined,
  ])
  if (groups && Array.isArray(groups.items) && Number.isSafeInteger(groups.affected) && groups.affected >= 0) {
    return { running, affected: groups.affected, groups: groups.items.slice(0, 3), unavailable: false }
  }
  return { running, affected: await count(states.incidents), groups: [], unavailable: canReadIncidents }
}
