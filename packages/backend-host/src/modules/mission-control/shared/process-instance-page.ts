import { camundaGet, camundaPost } from '@enterpriseglue/shared/services/bpmn-engine-client.js'
import {
  PROCESS_INSTANCE_PAGE_SIZE,
  type ProcessInstance,
  type ProcessInstanceCollectionQueryParams,
  type ProcessInstancePage,
} from '@enterpriseglue/shared/schemas/mission-control/process.js'
import { compareInstanceIds, isHistoryReadForbidden, listProcessInstancesDetailed } from './mission-control-service.js'
import {
  filterRuntimeItemsByProcessDefinitionKeys,
  MAX_RUNTIME_RESOURCE_PAGE_SIZE,
  withAuthorizedRuntimeTenantQuery,
  type AuthorizedRuntimeResourceScope,
} from './runtime-resource-filter.js'

type EngineQuery = Record<string, unknown>

async function countFinishedHistory(engineId: string, filters: EngineQuery) {
  const result = await camundaPost<{ count: number }>(engineId, '/history/process-instance/count', filters)
  if (!Number.isSafeInteger(result?.count) || result.count < 0) throw new Error('Invalid history count')
  return result.count
}

async function nativeFinishedHistory(engineId: string, filters: EngineQuery, includeCanceled: boolean) {
  if (includeCanceled) return { filters, count: await countFinishedHistory(engineId, filters) }
  const completed = { ...filters, completed: true }
  const [finishedCount, completedCount] = await Promise.all([
    countFinishedHistory(engineId, filters), countFinishedHistory(engineId, completed),
  ])
  if (finishedCount !== completedCount) {
    const [external, internal] = await Promise.all([
      countFinishedHistory(engineId, { ...filters, externallyTerminated: true }),
      countFinishedHistory(engineId, { ...filters, internallyTerminated: true }),
    ])
    // Migrated history can lack a state. In that case the existing classification
    // uses the delete reason, so native state counts cannot describe the page.
    if (completedCount + external + internal !== finishedCount) return null
  }
  return { filters: completed, count: completedCount }
}

async function* orderedHistoryWindow(engineId: string, filters: EngineQuery, order: 'asc' | 'desc', start: number, end: number) {
  const sorting = [{ sortBy: 'startTime', sortOrder: order }, { sortBy: 'instanceId', sortOrder: 'asc' }]
  let previousLastId: string | undefined
  for (let offset = start; offset < end; offset += MAX_RUNTIME_RESOURCE_PAGE_SIZE) {
    const limit = Math.min(end - offset, MAX_RUNTIME_RESOURCE_PAGE_SIZE)
    const rows = await camundaPost<any[]>(engineId, `/history/process-instance?firstResult=${offset}&maxResults=${limit}`, { ...filters, sorting })
    if (!Array.isArray(rows) || rows.length > limit) throw new Error('Invalid engine history page')
    if (!rows.length) return
    const lastId = rows[rows.length - 1]?.id
    if (!lastId || lastId === previousLastId) throw new Error('Engine history page did not advance')
    yield rows
    if (rows.length < limit) return
    previousLastId = lastId
  }
}

// Runtime instances have no start time in the engine's REST representation.
// For a large newest-first list, use ordered unfinished history to find the
// candidates, then verify every ID against the live query. If history has gaps,
// the normal runtime scan includes those instances with their unknown start time.
async function newestActivePrefix(engineId: string, query: ProcessInstanceCollectionQueryParams, end: number) {
  const definition = {
    processDefinitionKey: query.processDefinitionKey, processDefinitionId: query.processDefinitionId,
    superProcessInstanceId: query.superProcessInstanceId,
  }
  const filters = { ...definition, active: true }
  const includesIncidents = query.withIncidents === 'true' || query.withIncidents === '1'
  // A suspended instance may have an open incident. The active-only history
  // prefix is valid only when it covers every requested live instance.
  if (includesIncidents && query.statusMode === 'instance') {
    const suspended = await camundaGet<{ count: number }>(engineId, '/process-instance/count', {
      ...definition, suspended: true, withIncident: true,
    })
    if (suspended.count !== 0) return null
  }
  const [active, incident] = await Promise.all([
    camundaGet<{ count: number }>(engineId, '/process-instance/count', filters),
    includesIncidents ? { count: 0 } : camundaGet<{ count: number }>(engineId, '/process-instance/count', { ...filters, withIncident: true }),
  ])
  if (!Number.isSafeInteger(active?.count) || !Number.isSafeInteger(incident?.count) ||
      incident.count < 0 || active.count < incident.count) throw new Error('Invalid runtime count')
  const count = active.count - incident.count
  if (!count) return { count, items: [] }
  if (count <= end) return null

  const items = new Map<string, ProcessInstance>()
  const history = orderedHistoryWindow(engineId, { ...definition, unfinished: true }, 'desc', 0, active.count)
  for await (const liveHistory of history) {
    await listProcessInstancesDetailed(engineId, query, async batch => {
      for (const row of batch) {
        if (Date.parse(row.startTime ?? '') > 0) items.set(row.id, row)
      }
    }, { liveHistory })
    if (items.size >= end) return { count, items: [...items.values()] }
  }
  return null
}

export async function pageProcessInstances(engineId: string, query: ProcessInstanceCollectionQueryParams,
  keys: string[] | null, scopes: AuthorizedRuntimeResourceScope[] | undefined,
  redact: (rows: ProcessInstance[]) => Promise<ProcessInstance[]>,
): Promise<ProcessInstancePage> {
  const { firstResult = 0, maxResults = PROCESS_INSTANCE_PAGE_SIZE, sortOrder = 'desc' } = query
  const end = firstResult + maxResults
  const search = query.search?.trim().toLowerCase()
  const seen = new Set<string>()
  let total = 0
  const candidates: ProcessInstance[] = []
  function compare(a: ProcessInstance, b: ProcessInstance) {
    const timeA = Date.parse(a.startTime ?? '') || 0
    const timeB = Date.parse(b.startTime ?? '') || 0
    return (sortOrder === 'asc' ? timeA - timeB : timeB - timeA) || compareInstanceIds(a.id, b.id)
  }
  async function collect(rows: ProcessInstance[]) {
    const visible = search ? await redact(rows) : rows
    for (const [i, row] of visible.entries()) {
      if (search && ![row.id, row.processDefinitionName, row.processDefinitionKey, row.businessKey, row.superProcessInstanceId]
        .some(value => typeof value === 'string' && value.toLowerCase().includes(search))) continue
      const original = rows[i]!
      if (seen.has(original.id)) continue
      seen.add(original.id)
      total++
      candidates.push(original)
    }
    candidates.sort(compare)
    if (candidates.length > end) candidates.length = end
  }

  const enabled = (value: string | undefined) => value === 'true' || value === '1'
  const completed = enabled(query.completed)
  const canceled = enabled(query.canceled)
  let skippedHistory = 0
  if (keys) {
    for (const key of new Set(keys)) {
      // Query tenantless and named runtime tenants separately. Engines can
      // interpret both filters together as an intersection.
      const keyScopes = scopes?.filter(scope => scope.resourceKey === key)
      const groups = keyScopes?.length ? [...new Set(keyScopes.map(scope => scope.runtimeTenantId))] : [undefined]
      for (const tenant of groups) {
        const scope = tenant === undefined ? scopes : [{ resourceKey: key, runtimeTenantId: tenant }]
        const scopedQuery = withAuthorizedRuntimeTenantQuery({ ...query, processDefinitionKey: key }, scope, key)
        await listProcessInstancesDetailed(engineId, scopedQuery, async batch => {
          await collect(await filterRuntimeItemsByProcessDefinitionKeys(engineId, batch, [key], scope))
        })
      }
    }
  } else if (!search && !query.activityId && !query.tenantIdIn && !query.withoutTenantId) {
    const runtimeQuery = { ...query, completed: undefined, canceled: undefined }
    const canUseLivePrefix = enabled(query.active) && !enabled(query.suspended) &&
      sortOrder === 'desc' && !query.startedAfter && !query.startedBefore
    const prefix = canUseLivePrefix ? await newestActivePrefix(engineId, runtimeQuery, end).catch(error => {
      if (isHistoryReadForbidden(error)) return null
      throw error
    }) : null
    if (prefix) {
      await collect(prefix.items)
      total = prefix.count
    } else {
      await listProcessInstancesDetailed(engineId, runtimeQuery, collect)
    }
    const runtimeCount = total
    const filters = {
      finished: true,
      processDefinitionKey: query.processDefinitionKey, processDefinitionId: query.processDefinitionId,
      superProcessInstanceId: query.superProcessInstanceId,
      startedAfter: engineDate(query.startedAfter), startedBefore: engineDate(query.startedBefore),
    }
    const historicQuery = { ...query, active: undefined, suspended: undefined, withIncidents: undefined }
    const native = completed ? await nativeFinishedHistory(engineId, filters, canceled) : null
    if (native) {
      // At most runtimeCount live rows can precede this offset in the merged order.
      skippedHistory = Math.min(native.count, Math.max(0, firstResult - runtimeCount))
      const history = orderedHistoryWindow(engineId, native.filters, sortOrder, skippedHistory, Math.min(end, native.count))
      await listProcessInstancesDetailed(engineId, historicQuery, collect, { finishedHistory: history })
      total = runtimeCount + native.count
    } else if (completed || canceled) {
      await listProcessInstancesDetailed(engineId, historicQuery, collect)
    }
  } else {
    await listProcessInstancesDetailed(engineId, query, collect)
  }
  const offset = firstResult - skippedHistory
  return { items: await redact(candidates.slice(offset, offset + maxResults)), total }
}

function engineDate(value: string | undefined) {
  const timestamp = Date.parse(value ?? '')
  return Number.isFinite(timestamp) ? new Date(timestamp).toISOString().replace(/Z$/, '+0000') : undefined
}
