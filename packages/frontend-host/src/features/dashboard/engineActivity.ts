import type { IncidentGroupPage, ProcessInstancePage } from '@enterpriseglue/shared/schemas/mission-control/process.js'
import { apiClient } from '../../shared/api/client'
import { useProcessesFilterStore } from '../mission-control/shared/stores/processesFilterStore'
import { withEngineContext } from '../mission-control/shared/engineContext'

export const processesPath = '/mission-control/processes'
const states = {
  active: 'Active', incidents: 'Incidents', suspended: 'Suspended', completed: 'Completed', canceled: 'Canceled',
}
export type MetricState = keyof typeof states | 'running' | 'all'
type StartWindow = { startedAfter: string; startedBefore: string }
type Group = IncidentGroupPage['items'][number]

function localParts(iso?: string) {
  if (!iso) return ['', '']
  const date = new Date(iso)
  const pad = (n: number) => String(n).padStart(2, '0')
  return [date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate()),
    pad(date.getHours()) + ':' + pad(date.getMinutes())]
}

// Use the existing editable filters and definition link. Mission Control resolves
// the key and version against the selected engine's authorized definitions.
export function openProcesses(navigate: (path: string) => void, engine: string, state: MetricState,
  { range, group }: { range?: StartWindow; group?: Group } = {}) {
  const params = new URLSearchParams()
  if (state === 'incidents' && group) {
    params.set('process', group.process)
    params.set('version', String(group.version))
    if (group.activity) params.set('node', group.activity)
  }
  const [dateFrom, timeFrom] = localParts(range?.startedAfter)
  const [dateTo, timeTo] = localParts(range?.startedBefore)
  const selectedStates = Object.entries(states)
    .filter(([id]) => state === 'all' || id === state || (state === 'running' && (id === 'active' || id === 'incidents')))
    .map(([id, label]) => ({ id, label }))
  useProcessesFilterStore.setState({
    selectedProcess: null, selectedVersion: null, flowNode: '', flowNodes: [], searchValue: '',
    selectedStates, dateFrom, timeFrom, dateTo, timeTo,
    startWindow: range && { startedAfter: range.startedAfter, startedBefore: range.startedBefore },
  })
  navigate(withEngineContext(processesPath + '?' + params, engine))
}

export async function firstIncident(engineId: string, range: StartWindow) {
  const { startedAfter, startedBefore } = range
  const page = await apiClient.get<IncidentGroupPage>('/mission-control-api/incident-groups',
    { engineId, startedAfter, startedBefore, maxResults: 1 })
  return page.items[0]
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
    count({ active: true, withIncidents: true }),
    canReadIncidents ? apiClient.get<IncidentGroupPage>('/mission-control-api/incident-groups', { engineId, maxResults: 3 })
      .catch(() => undefined) : undefined,
  ])
  if (groups && Array.isArray(groups.items) && Number.isSafeInteger(groups.affected) && groups.affected >= 0) {
    return { running, affected: groups.affected, groups: groups.items.slice(0, 3), unavailable: false }
  }
  return { running, affected: await count({ withIncidents: true }), groups: [], unavailable: canReadIncidents }
}
