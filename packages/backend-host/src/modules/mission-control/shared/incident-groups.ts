import { createHash } from 'node:crypto'
import type { IncidentGroupPage, IncidentGroupQuery } from '@enterpriseglue/shared/schemas/mission-control/process.js'
import { engineBatches, listProcessInstancesDetailed } from './mission-control-service.js'
import {
  filterRuntimeItemsByProcessDefinitionKeys, withAuthorizedRuntimeTenantQuery,
  type AuthorizedRuntimeResourceScope,
} from './runtime-resource-filter.js'

type Member = NonNullable<IncidentGroupPage['members']>[number]
type Group = IncidentGroupPage['items'][number] & { members: Map<string, Member> }
type Definition = { process: string; version: number; tenant: string | null; ids: Set<string> }

function oldestFirst(a: Member, b: Member) {
  return (a.oldest ?? Infinity) - (b.oldest ?? Infinity) || a.id.localeCompare(b.id)
}

// Query only authorized definitions. An incident record alone does not establish
// that its instance is active, visible in this tenant, or even still present.
export async function pageIncidentGroups(engineId: string, query: IncidentGroupQuery,
  keys?: string[] | null, scopes?: AuthorizedRuntimeResourceScope[]): Promise<IncidentGroupPage> {
  const definitions = new Map<string, Definition>()
  const matches = (value: string, filter?: string) => !filter || value.toLowerCase().includes(filter.trim().toLowerCase())
  async function collect(key?: string, scope?: AuthorizedRuntimeResourceScope[]) {
    const filters = { withIncidents: 'true', processDefinitionKey: key }
    const params = key ? withAuthorizedRuntimeTenantQuery(filters, scope, key) : filters
    await listProcessInstancesDetailed(engineId, params, async rows => {
      const visible = await filterRuntimeItemsByProcessDefinitionKeys(engineId, rows, key ? [key] : undefined, scope)
      for (const row of visible) {
        if (row.state !== 'ACTIVE') continue
        const { processDefinitionId: id, processDefinitionKey: process, version } = row
        const tenant = typeof row.tenantId === 'string' ? row.tenantId : null
        if (typeof id !== 'string' || !process || !version) throw new Error('Missing incident lineage')
        if (!matches(process, query.process) || (query.version && version !== query.version)) continue
        const def = definitions.get(id) ?? { process, version, tenant, ids: new Set<string>() }
        if (def.tenant !== tenant || def.process !== process || def.version !== version) throw new Error('Inconsistent incident lineage')
        def.ids.add(row.id)
        definitions.set(id, def)
      }
    }, { incidentInventory: true })
  }
  if (!keys) await collect()
  else for (const key of new Set(keys)) {
    const tenants = new Set(scopes?.filter(s => s.resourceKey === key).map(s => s.runtimeTenantId))
    if (!tenants.size) await collect(key, scopes)
    for (const runtimeTenantId of tenants) await collect(key, [{ resourceKey: key, runtimeTenantId }])
  }

  const groups = new Map<string, Group>()
  for (const [processDefinitionId, def] of definitions) {
    const { process, version, tenant, ids } = def
    const found = new Set<string>()
    function add(instance: string, activity?: string, timestamp?: string) {
      if (!matches(activity ?? '', query.activity)) return
      const id = createHash('sha256').update(JSON.stringify([engineId, tenant, process, version, activity])).digest('hex')
      if (query.groupId && id !== query.groupId) return
      const group: Group = groups.get(id) ?? { id, process, version, activity, affected: 0, members: new Map() }
      const member: Member = group.members.get(instance) ?? { id: instance }
      const time = Date.parse(timestamp ?? '')
      if (Number.isFinite(time)) {
        member.oldest = Math.min(time, member.oldest ?? Infinity)
        group.oldest = Math.min(time, group.oldest ?? Infinity)
      }
      group.members.set(instance, member)
      group.affected = group.members.size
      groups.set(id, group)
    }
    for await (const batch of engineBatches(engineId, '/incident', { processDefinitionId }, true, 'incidentId')) {
      for (const incident of batch) {
        const instance = incident.processInstanceId
        if (!ids.has(instance) || (incident.processDefinitionId != null && incident.processDefinitionId !== processDefinitionId)
          || ('tenantId' in incident && (incident.tenantId ?? null) !== tenant)) continue
        found.add(instance)
        add(instance, incident.activityId || undefined, incident.incidentTimestamp ?? incident.timestamp)
      }
    }
    // An engine may omit details between reads. Never infer age from instance start.
    for (const instance of ids) if (!found.has(instance)) add(instance)
  }

  const cutoff = Date.now() - (query.minAgeMinutes ?? 0) * 60_000
  const ordered = [...groups.values()].filter(g => !query.minAgeMinutes || (g.oldest != null && g.oldest <= cutoff))
    .sort((a, b) => (query.order === 'oldest' ? 0 : b.affected - a.affected) || oldestFirst(a, b))
  const affected = new Set<string>()
  for (const group of ordered) for (const id of group.members.keys()) affected.add(id)
  const start = query.firstResult ?? 0
  const end = start + (query.maxResults ?? 20)
  const page = query.groupId ? ordered : ordered.slice(start, end)
  return {
    total: ordered.length, affected: affected.size,
    items: page.map(({ members, ...summary }) => summary),
    ...(query.groupId && { members: [...(page[0]?.members.values() ?? [])].sort(oldestFirst).slice(start, end) }),
  }
}
