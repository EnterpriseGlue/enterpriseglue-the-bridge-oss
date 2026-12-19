import type { IncidentGroupPage, ProcessInstancePage } from '@enterpriseglue/shared/schemas/mission-control/process.js'
import { apiClient } from '../../shared/api/client'
import type { MetricState, StartWindow } from '../mission-control/shared/processFilterLink'
import { instancePath, validId } from './workHistory'
import { withEngineContext } from '../mission-control/shared/engineContext'

export const processesPath = '/mission-control/processes'
export type { MetricState } from '../mission-control/shared/processFilterLink'
export type IncidentGroup = IncidentGroupPage['items'][number]

// Use the existing editable filters and definition link. Mission Control resolves
// the key and version against the selected engine's authorized definitions.
export function openProcesses(navigate: (path: string) => void, engine: string, state: MetricState,
  { range, group }: { range?: StartWindow; group?: IncidentGroup } = {}) {
  const params = new URLSearchParams()
  if (state === 'incidents' && group) {
    params.set('process', group.process)
    params.set('version', String(group.version))
    if (group.activity) params.set('node', group.activity)
  }
  params.set('state', state)
  if (range) {
    params.set('startedAfter', range.startedAfter)
    params.set('startedBefore', range.startedBefore)
  }
  navigate(withEngineContext(processesPath + '?' + params, engine))
}

// A summary can be up to a minute old. Only resolve a member on a click,
// and never treat the first member of a changed group as the user's choice.
export async function singleIncidentPath(engineId: string, group: IncidentGroup) {
  if (group.affected !== 1) return
  const page = await apiClient.get<IncidentGroupPage>('/mission-control-api/incident-groups', {
    engineId, groupId: group.id, process: group.process, version: group.version, maxResults: 2,
  })
  const current = page.items[0]
  const id = page.members?.[0]?.id
  if (page.total !== 1 || page.affected !== 1 || page.items.length !== 1 || page.members?.length !== 1 ||
    current?.id !== group.id || current.definitionId !== group.definitionId || current.affected !== 1 ||
    !validId(id)) return
  return instancePath(engineId, id)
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
