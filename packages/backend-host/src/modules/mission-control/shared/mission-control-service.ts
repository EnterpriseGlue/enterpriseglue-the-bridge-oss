/**
 * Mission Control shared service
 */

import {
  BpmnEngineOperationError,
  camundaDelete,
  camundaGet,
  camundaPost,
  camundaPut,
  setJobDuedate,
  getExternalTasks,
  setExternalTaskRetries,
  getHistoricVariableInstances,
  getHistoricTaskInstances,
  getHistoricDecisionInstances,
  getUserOperationLog,
} from '@enterpriseglue/shared/services/bpmn-engine-client.js'
import { RequestBudget } from './instance-scope.js'
import { MAX_RUNTIME_RESOURCE_PAGE_SIZE } from './runtime-resource-filter.js'
import type { ProcessInstance, ActivityCountsByState, ActivityCountsByStateQueryParams } from '@enterpriseglue/shared/schemas/mission-control/process.js'
import type { HistoricActivityInstance } from '@enterpriseglue/shared/types/bpmn-engine-api.js'
import { readLiveProcessVariables } from './runtime-process-variables.js'

type ProcessStartTimeFilter = Pick<ActivityCountsByStateQueryParams, 'startedAfter' | 'startedBefore'>
type ProcessStartTimeRange = { after: number; before: number }

function getProcessStartTimeRange({ startedAfter, startedBefore }: ProcessStartTimeFilter): ProcessStartTimeRange | undefined {
  const after = Date.parse(startedAfter ?? '')
  const before = Date.parse(startedBefore ?? '')
  if (isNaN(after) && isNaN(before)) return
  return { after: isNaN(after) ? -Infinity : after, before: isNaN(before) ? Infinity : before }
}

// Engine history uses strict bounds. Both native counts and scanned pages
// must include the two instants displayed in the overview and its drill-downs.
export function engineStartBounds(filter: ProcessStartTimeFilter) {
  const range = getProcessStartTimeRange(filter)
  const format = (ms: number) => Number.isFinite(ms) && Math.abs(ms) <= 8.64e15
    ? new Date(ms).toISOString().replace(/Z$/, '+0000') : undefined
  return range ? { startedAfter: format(range.after - 1), startedBefore: format(range.before + 1) } : {}
}

function startsWithinRange(startTime: string | null | undefined, { after, before }: ProcessStartTimeRange) {
  const timestamp = Date.parse(startTime ?? '')
  return timestamp >= after && timestamp <= before
}

export function isCanceledProcessInstance({ deleteReason, state }: { deleteReason?: string | null; state?: string | null }) {
  return !!deleteReason || state === 'EXTERNALLY_TERMINATED' || state === 'INTERNALLY_TERMINATED'
}

export async function listProcessDefinitions(engineId: string, params: {
  key?: string
  tenantIdIn?: string[]
  withoutTenantId?: boolean
  nameLike?: string
  latest?: string
  maxResults?: number
}) {
  const { key, tenantIdIn, withoutTenantId, nameLike, latest, maxResults } = params
  const query: Record<string, any> = {}
  if (key) query.key = key
  if (tenantIdIn?.length) query.tenantIdIn = tenantIdIn
  if (withoutTenantId) query.withoutTenantId = true
  if (nameLike) query.nameLike = nameLike
  if (latest) query.latestVersion = latest === 'true' || latest === '1'
  if (maxResults !== undefined) query.maxResults = maxResults
  return camundaGet<any[]>(engineId, '/process-definition', query)
}

export async function getProcessDefinitionById(engineId: string, id: string) {
  return camundaGet<any>(engineId, `/process-definition/${encodeURIComponent(id)}`)
}

export async function getProcessDefinitionXmlById(engineId: string, id: string) {
  return camundaGet<any>(engineId, `/process-definition/${encodeURIComponent(id)}/xml`)
}

export async function resolveProcessDefinition(
  engineId: string,
  params: { key?: string; version?: string },
  runtimeTenantId?: string,
) {
  const { key, version } = params
  if (!key || !version) {
    throw new Error('key and version are required')
  }
  const defs = await camundaGet<any[]>(engineId, '/process-definition', {
    key,
    version: Number(version),
    ...(runtimeTenantId === undefined
      ? {}
      : runtimeTenantId
        ? { tenantIdIn: [runtimeTenantId] }
        : { withoutTenantId: true }),
  })
  if (!defs || defs.length === 0) {
    const err: any = new Error('Process definition not found')
    err.status = 404
    throw err
  }
  return defs[0]
}

export async function getActiveActivityCounts(engineId: string, definitionId: string) {
  const items = await camundaGet<any[]>(engineId, `/history/activity-instance`, { processDefinitionId: definitionId, unfinished: true })
  const counts: Record<string, number> = {}
  for (const a of items) {
    const id = a.activityId
    if (!id) continue
    counts[id] = (counts[id] || 0) + 1
  }
  return counts
}

class DiagramLimit extends Error {}

// In bounded mode each source is read once. A lookahead row detects overflow
// without asking the engine to globally order or count the definition.
async function* diagramBatches(budget: RequestBudget | undefined, ...args: Parameters<typeof engineBatches>) {
  if (!budget) return yield* engineBatches(...args)
  const [, path, query] = args
  const limit = 1000
  const rows = await budget.get<any[]>(path, { ...query, firstResult: 0, maxResults: limit + 1 })
  if (!Array.isArray(rows) || rows.length > limit) throw new DiagramLimit()
  if (rows.length) yield rows
}

async function countInstanceActivities(
  engineId: string,
  definitionId: string,
  range: ProcessStartTimeRange | undefined,
  distinct: boolean,
  budget?: RequestBudget,
): Promise<ActivityCountsByState> {
  type HistoricProcess = {
    id: string
    processDefinitionId: string
    startTime?: string | null
    endTime?: string | null
    state?: string
    deleteReason?: string | null
  }
  const result: ActivityCountsByState = {
    active: Object.create(null),
    incidents: Object.create(null),
    suspended: Object.create(null),
    canceled: Object.create(null),
    completed: Object.create(null),
  }
  const toEngineDate = (time: number) => Number.isFinite(time)
    ? new Date(time).toISOString().replace(/Z$/, '+0000')
    : undefined
  const summary = distinct ? {
    active: 0, incidents: 0, suspended: 0, completed: 0, canceled: 0,
    openIncidents: 0, direct: Object.create(null) as Record<string, number>,
    propagated: Object.create(null) as Record<string, number>,
  } : undefined
  if (summary) result.summary = summary
  const startedAfter = range && toEngineDate(range.after)
  const matching = new Map<string, HistoricProcess>()
  for await (const processes of diagramBatches(budget, engineId, '/history/process-instance', {
    processDefinitionId: definitionId,
    startedAfter,
    startedBefore: range && toEngineDate(range.before),
  }, distinct)) {
    for (const process of processes) {
      if (process.processDefinitionId === definitionId && (!range || startsWithinRange(process.startTime, range))) {
        matching.set(process.id, process)
      }
    }
  }
  const suspendedIds = new Set<string>()
  // A runtime instance need not have a history row yet. Only use history as
  // a prerequisite when the user explicitly filters on historic start time.
  if (distinct && !range) {
    for await (const live of diagramBatches(budget, engineId, '/process-instance', { processDefinitionId: definitionId }, true)) {
      for (const row of live) {
        if (row.definitionId !== definitionId) continue
        if (row.suspended) suspendedIds.add(row.id)
        if (!matching.has(row.id)) {
          matching.set(row.id, { id: row.id, processDefinitionId: definitionId })
        }
      }
    }
  }
  if (matching.size === 0) return result

  // A matching process can reach a node after the upper bound. The activity
  // queries use only the lower bound to reduce the amount of history read.
  const activityQuery = { processDefinitionId: definitionId, startedAfter }
  async function rows<T>(path: string, query: EngineQuery, sortBy: string) {
    if (!distinct) return camundaGet<T[]>(engineId, path, query)
    const result: T[] = []
    for await (const batch of diagramBatches(budget, engineId, path, query, true, sortBy)) result.push(...batch)
    return result
  }

  type Incident = { id: string; processInstanceId: string; activityId: string; causeIncidentId?: string; rootCauseIncidentId?: string }
  const [running, suspended, incidents, canceled] = await Promise.all([
    rows<HistoricActivityInstance>('/history/activity-instance', { ...activityQuery, unfinished: true }, 'activityInstanceId'),
    distinct && !range ? [] : rows<{ id: string }>('/process-instance', { processDefinitionId: definitionId, suspended: true }, 'instanceId'),
    rows<Incident>('/incident', { processDefinitionId: definitionId }, 'incidentId'),
    rows<HistoricActivityInstance>('/history/activity-instance', { ...activityQuery, canceled: true }, 'activityInstanceId'),
  ])

  function increment(state: Exclude<keyof ActivityCountsByState, 'summary' | 'coverage'>, activityId: string) {
    const counts = result[state]
    counts[activityId] = (counts[activityId] ?? 0) + 1
  }

  for (const row of suspended) suspendedIds.add(row.id)
  const incidentCounts = new Map<string, number>()
  const affected = new Set<string>()
  const roots = new Set<string>()
  const propagated = new Set<string>()
  const direct = new Set<string>()
  for (const { id, processInstanceId, activityId, causeIncidentId, rootCauseIncidentId } of incidents) {
    const process = matching.get(processInstanceId)
    if (!process || process.endTime) continue
    affected.add(processInstanceId)
    roots.add(rootCauseIncidentId || id)
    if (!activityId) continue
    const key = JSON.stringify([processInstanceId, activityId])
    const fromChild = [causeIncidentId, rootCauseIncidentId].some(cause => cause && cause !== id)
    if (summary && id && !fromChild && (causeIncidentId === id || rootCauseIncidentId === id) && !direct.has(key)) {
      direct.add(key)
      summary.direct[activityId] = (summary.direct[activityId] ?? 0) + 1
    }
    if (summary && id && !propagated.has(key) && fromChild) {
      propagated.add(key)
      summary.propagated[activityId] = (summary.propagated[activityId] ?? 0) + 1
    }
    if (!distinct || !incidentCounts.has(key)) increment('incidents', activityId)
    incidentCounts.set(key, (incidentCounts.get(key) ?? 0) + 1)
  }

  if (summary) {
    summary.openIncidents = roots.size
    for (const process of matching.values()) {
      if (process.endTime) summary[isCanceledProcessInstance(process) ? 'canceled' : 'completed']++
      else if (affected.has(process.id)) summary.incidents++
      else summary[suspendedIds.has(process.id) ? 'suspended' : 'active']++
    }
  }

  const seenLive = new Set<string>()
  for (const { processInstanceId, activityId } of running) {
    const process = matching.get(processInstanceId)
    if (!process || process.endTime || !activityId) continue
    const key = JSON.stringify([processInstanceId, activityId])
    if (distinct) {
      if (seenLive.has(key) || affected.has(processInstanceId)) continue
      seenLive.add(key)
    }
    if (suspendedIds.has(processInstanceId)) {
      increment('suspended', activityId)
      continue
    }
    const incidentsAtActivity = incidentCounts.get(key) ?? 0
    if (incidentsAtActivity > 0) {
      incidentCounts.set(key, incidentsAtActivity - 1)
      continue
    }
    increment('active', activityId)
  }

  const canceledAtActivity = new Set<string>()
  for (const { processInstanceId, activityId } of canceled) {
    const process = matching.get(processInstanceId)
    if (!process?.endTime || !isCanceledProcessInstance(process) || !activityId) continue
    const key = JSON.stringify([processInstanceId, activityId])
    if (canceledAtActivity.has(key)) continue
    canceledAtActivity.add(key)
    increment('canceled', activityId)
  }
  if (summary && !summary.completed) return result
  const seenEnd = new Set<string>()
  // The finished activity history is normally the largest collection by far.
  // Stream it in bounded pages rather than retaining every historic execution.
  for await (const completed of diagramBatches(budget, engineId, '/history/activity-instance',
    { ...activityQuery, finished: true }, distinct, 'activityInstanceId')) {
    for (const { processInstanceId, activityId, activityType, endTime } of completed) {
      const process = matching.get(processInstanceId)
      if (!process?.endTime || !endTime || isCanceledProcessInstance(process) || !activityId) continue
      if (activityType?.toLowerCase().includes('endevent') &&
        Math.abs(Date.parse(endTime) - Date.parse(process.endTime)) <= 1000) {
        if (distinct) {
          const key = JSON.stringify([processInstanceId, activityId])
          if (seenEnd.has(key)) continue
          seenEnd.add(key)
        }
        increment('completed', activityId)
      }
    }
  }
  return result
}

export async function getActivityCountsByState(engineId: string, definitionId: string, filter: ActivityCountsByStateQueryParams = {}) {
  const range = getProcessStartTimeRange(filter)
  const distinct = filter.statusMode === 'instance'
  if (filter.bounded === 'true') {
    const budget = new RequestBudget(engineId, 3000)
    try {
      return await countInstanceActivities(engineId, definitionId, range, true, budget)
    } catch (error) {
      if (!(error instanceof DiagramLimit) && !budget.signal.aborted) throw error
      return { coverage: 'unavailable' as const, active: {}, suspended: {}, incidents: {}, completed: {}, canceled: {} }
    }
  }
  if (range || distinct) return countInstanceActivities(engineId, definitionId, range, distinct)

  const [stats, suspendedInstances, canceledItems, completedItems] = await Promise.all([
    camundaGet<any[]>(engineId, `/process-definition/${encodeURIComponent(definitionId)}/statistics`, { incidents: true }),
    camundaGet<any[]>(engineId, `/process-instance`, { processDefinitionId: definitionId, suspended: true }),
    camundaGet<any[]>(engineId, `/history/activity-instance`, { processDefinitionId: definitionId, canceled: true }),
    camundaGet<any[]>(engineId, `/history/activity-instance`, { processDefinitionId: definitionId, finished: true, canceled: false }),
  ])

  const result: Record<string, Record<string, number>> = {
    active: {},
    incidents: {},
    suspended: {},
    canceled: {},
    completed: {},
  }

  const suspendedIds = (suspendedInstances || []).map((p: any) => p?.id).filter(Boolean) as string[]
  const suspendedCounts: Record<string, number> = {}

  const collectActivityIds = (node: any, out: string[]) => {
    if (!node) return
    const actId = node.activityId
    if (actId) out.push(actId)
    const children = Array.isArray(node.childActivityInstances) ? node.childActivityInstances : []
    for (const c of children) collectActivityIds(c, out)
  }

  for (const pid of suspendedIds) {
    try {
      const tree = await camundaGet<any>(engineId, `/process-instance/${encodeURIComponent(pid)}/activity-instances`)
      const ids: string[] = []
      collectActivityIds(tree, ids)
      for (const id of ids) {
        suspendedCounts[id] = (suspendedCounts[id] || 0) + 1
      }
    } catch {
      // ignore a single instance failure
    }
  }

  for (const s of stats || []) {
    const actId = s?.id
    if (!actId) continue

    const instances = typeof s?.instances === 'number' ? s.instances : 0

    let incidentAtAct = 0
    const rawIncidents = (s as any)?.incidents
    if (typeof rawIncidents === 'number') {
      incidentAtAct = rawIncidents
    } else if (Array.isArray(rawIncidents)) {
      for (const it of rawIncidents) {
        const c = typeof it?.incidentCount === 'number' ? it.incidentCount : 0
        incidentAtAct += c
      }
    }
    if (incidentAtAct > 0) result.incidents[actId] = incidentAtAct

    const suspendedAtAct = suspendedCounts[actId] || 0
    if (suspendedAtAct > 0) result.suspended[actId] = suspendedAtAct

    const activeAtAct = Math.max(0, instances - suspendedAtAct - incidentAtAct)
    if (activeAtAct > 0) result.active[actId] = activeAtAct
  }

  const canceledSeenByActivity = new Map<string, Set<string>>()
  for (const a of canceledItems || []) {
    const actId = a.activityId
    if (!actId) continue

    const processInstanceId = typeof a?.processInstanceId === 'string' && a.processInstanceId
      ? a.processInstanceId
      : null

    if (!processInstanceId) {
      result.canceled[actId] = (result.canceled[actId] || 0) + 1
      continue
    }

    let seen = canceledSeenByActivity.get(actId)
    if (!seen) {
      seen = new Set<string>()
      canceledSeenByActivity.set(actId, seen)
    }
    if (seen.has(processInstanceId)) continue
    seen.add(processInstanceId)
    result.canceled[actId] = (result.canceled[actId] || 0) + 1
  }

  for (const a of completedItems || []) {
    const actId = a.activityId
    const actType = a.activityType
    if (!actId) continue
    if (actType && actType.toLowerCase().includes('endevent')) {
      result.completed[actId] = (result.completed[actId] || 0) + 1
    }
  }

  return result
}

export async function previewProcessInstanceCount(engineId: string, body: any) {
  const data = await camundaPost<any>(engineId, '/process-instance/count', body)
  return { count: typeof data?.count === 'number' ? data.count : 0 }
}

type EngineQuery = Record<string, unknown>
type InstanceBatch = (rows: ProcessInstance[]) => Promise<void>

// The legacy array response uses the caller's single engine request. For a merged
// page, advance each source by its raw row count, even if every row is filtered out.
export async function* engineBatches(engineId: string, path: string, params: EngineQuery, scan: boolean, sortBy = 'instanceId') {
  if (!scan) {
    const rows = await camundaGet<any[]>(engineId, path, params)
    for (let i = 0; i < rows.length; i += MAX_RUNTIME_RESOURCE_PAGE_SIZE) {
      yield rows.slice(i, i + MAX_RUNTIME_RESOURCE_PAGE_SIZE)
    }
    return
  }
  let previousLastId: string | undefined
  for (let firstResult = 0; ; firstResult += MAX_RUNTIME_RESOURCE_PAGE_SIZE) {
    const rows = await camundaGet<any[]>(engineId, path, {
      ...params, firstResult, maxResults: MAX_RUNTIME_RESOURCE_PAGE_SIZE, sortBy, sortOrder: 'asc',
    })
    if (!Array.isArray(rows) || rows.length > MAX_RUNTIME_RESOURCE_PAGE_SIZE ||
        (rows.length && (!rows[rows.length - 1]?.id || rows[rows.length - 1].id === previousLastId))) {
      throw new Error('Invalid engine collection page')
    }
    if (rows.length) yield rows
    if (rows.length < MAX_RUNTIME_RESOURCE_PAGE_SIZE) return
    previousLastId = rows[rows.length - 1].id
  }
}

export function compareInstanceIds(a: string, b: string) {
  return a < b ? -1 : a > b ? 1 : 0
}

export function isHistoryReadForbidden(error: unknown) {
  return error instanceof BpmnEngineOperationError && error.details?.engineStatus === 403 &&
    error.details?.operationClass === 'engine.read'
}

export async function listProcessInstancesDetailed(engineId: string, query: any, onBatch?: InstanceBatch,
  sources: { finishedHistory?: AsyncIterable<any[]>; liveHistory?: any[]; incidentInventory?: boolean } = {}) {
  const {
    processDefinitionKey,
    processDefinitionId,
    superProcessInstanceId,
    active,
    suspended,
    withIncidents,
    completed,
    canceled,
    activityId,
    startedAfter,
    startedBefore,
    tenantIdIn,
    withoutTenantId,
    maxResults,
  } = query as {
    processDefinitionKey?: string
    processDefinitionId?: string
    superProcessInstanceId?: string
    active?: string
    suspended?: string
    withIncidents?: string
    completed?: string
    canceled?: string
    activityId?: string
    startedAfter?: string
    startedBefore?: string
    tenantIdIn?: string[]
    withoutTenantId?: boolean
    maxResults?: number
  }

  const distinct = query.statusMode === 'instance'
  const wantActive = active === 'true' || active === '1'
  const wantSuspended = suspended === 'true' || suspended === '1'
  const wantIncidents = withIncidents === 'true' || withIncidents === '1'
  const wantCompleted = completed === 'true' || completed === '1'
  const wantCanceled = canceled === 'true' || canceled === '1'

  const out: ProcessInstance[] = []
  const range = getProcessStartTimeRange({ startedAfter, startedBefore })
  async function emit(rows: ProcessInstance[]) {
    const matches = range ? rows.filter(row => startsWithinRange(row.startTime, range)) : rows
    if (onBatch) await onBatch(matches)
    else out.push(...matches)
  }
  const seen = new Set<string>()
  const definitionMetadata = new Map<string, Promise<{ key: string; version: number; tenantId: string | null; name?: string }>>()
  async function definitionIdentity(id: unknown, expectedKey: unknown, tenantId: unknown): Promise<{ key: string; version: number; name?: string }> {
    if (typeof id !== 'string' || !id) throw new Error('Process definition identity is unavailable')
    // Short definitions use key:version:id. Engines may use an opaque ID when
    // that compound value exceeds their identifier limit; it is not a key.
    const compound = /^(.+):([1-9][0-9]*):[^:]+$/.exec(id)
    const parsed = compound && Number.isSafeInteger(Number(compound[2]))
      ? { key: compound[1]!, version: Number(compound[2]) } : null
    if (parsed && typeof expectedKey === 'string' && expectedKey !== parsed.key) throw new Error('Process definition identity mismatch')
    if (parsed && !query.search) return parsed
    let pending = definitionMetadata.get(id)
    if (!pending) {
      pending = getProcessDefinitionById(engineId, id).then(definition => {
        if (definition?.id !== id || typeof definition.key !== 'string' || !definition.key ||
          !Number.isSafeInteger(definition.version) || definition.version < 1 ||
          (definition.tenantId !== undefined && definition.tenantId !== null && typeof definition.tenantId !== 'string')) throw new Error('Process definition identity is unavailable')
        return { key: definition.key as string, version: definition.version as number, name: typeof definition.name === 'string' ? definition.name : undefined,
          tenantId: typeof definition.tenantId === 'string' ? definition.tenantId : null }
      })
      definitionMetadata.set(id, pending)
    }
    // A definition name is optional for text search when the ID already
    // provides the lineage and the engine withholds the definition metadata.
    let definition
    try {
      definition = await pending
    } catch (error) {
      if (parsed && error instanceof BpmnEngineOperationError && [403, 404].includes(error.details?.engineStatus)) return parsed
      throw error
    }
    if ((typeof expectedKey === 'string' && expectedKey !== definition.key) ||
      (typeof tenantId === 'string' ? tenantId : null) !== (typeof definition.tenantId === 'string' ? definition.tenantId : null)) {
      throw new Error('Process definition identity mismatch')
    }
    return { key: definition.key, version: definition.version, name: definition.name }
  }

  // The engine's withIncident predicate is instance-wide. Scope badge drill-down
  // to the failing activity, including async-before jobs with no live activity.
  let incidentNodeIds: Set<string> | undefined
  if (distinct && activityId && processDefinitionId && wantIncidents) {
    incidentNodeIds = new Set()
    for await (const batch of engineBatches(engineId, '/incident', {
      processDefinitionId, activityId, tenantIdIn, withoutTenantId,
    }, true, 'incidentId')) {
      for (const item of batch) {
        if (item.activityId === activityId && item.processInstanceId) incidentNodeIds.add(item.processInstanceId)
      }
    }
  }
  const liveIds = sources.liveHistory && new Set<string>(sources.liveHistory.map(row => row.id))
  async function pushRuntime(params: Record<string, any>) {
    for await (const runtime of engineBatches(engineId, '/process-instance', {
      ...params, tenantIdIn, withoutTenantId, maxResults: liveIds?.size ?? maxResults,
      ...(liveIds && { processInstanceIds: [...liveIds].join(',') }),
    }, !!onBatch && !liveIds)) {
      const rows: ProcessInstance[] = []
      for (const r of runtime) {
        if (incidentNodeIds && params.withIncident && !incidentNodeIds.has(r.id)) continue
        if (seen.has(r.id) || (liveIds && !liveIds.has(r.id))) continue
        seen.add(r.id)
        const definition = await definitionIdentity(r.definitionId, processDefinitionKey, r.tenantId)
        rows.push({
          id: r.id, processDefinitionKey: definition.key, version: definition.version,
          ...(sources.incidentInventory && { processDefinitionId: r.definitionId }),
          ...(definition.name ? { processDefinitionName: definition.name } : {}),
          businessKey: r.businessKey, superProcessInstanceId: r.superProcessInstanceId || null,
          rootProcessInstanceId: r.rootProcessInstanceId || null, startTime: null, endTime: null,
          state: r.suspended ? 'SUSPENDED' : 'ACTIVE', tenantId: r.tenantId ?? null,
        })
      }
      if (!rows.length) continue
      // A withIncident inventory already establishes membership and doesn't need history.
      if (sources.incidentInventory && params.withIncident && !range) {
        await emit(rows)
        continue
      }
      const ids = rows.map(row => row.id).join(',')
      // Both Camunda collection endpoints accept processInstanceIds. Querying
      // instances withIncident also bounds the result to one record per instance.
      const lookup = { processInstanceIds: ids, tenantIdIn, withoutTenantId, maxResults: rows.length }
      const [incidents, history] = await Promise.all([
        params.withIncident ? Promise.resolve(rows) : camundaGet<any[]>(engineId, '/process-instance', { ...lookup, withIncident: true }),
        sources.liveHistory ? Promise.resolve(sources.liveHistory) : camundaGet<any[]>(engineId, '/history/process-instance', lookup).catch(error => {
          if (isHistoryReadForbidden(error)) return []
          throw error
        }),
      ].map(request => onBatch ? request : request.catch(() => [])))
      const incidentIds = new Set(incidents.map(item => item.id))
      const historicById = new Map(history.map(item => [item.id, item]))
      for (const row of rows) {
        const historic = historicById.get(row.id)
        if (historic && (historic.tenantId ?? null) === row.tenantId) {
          row.startTime = historic.startTime ?? null
          row.superProcessInstanceId ??= historic.superProcessInstanceId ?? null
        }
        if (params.withIncident || incidentIds.has(row.id) || incidentNodeIds?.has(row.id)) row.hasIncident = true
      }
      await emit(rows.filter(row => {
        if (incidentNodeIds) {
          if (row.hasIncident) return incidentNodeIds.has(row.id)
          return row.state === 'SUSPENDED' ? wantSuspended : wantActive
        }
        return wantIncidents || (!distinct && params.suspended) || !row.hasIncident
      }))
    }
  }

  const runtimeFilters = {
    ...(processDefinitionKey && { processDefinitionKey }),
    ...(processDefinitionId && { processDefinitionId }),
    ...(superProcessInstanceId && { superProcessInstanceId }),
    ...(activityId && { activityIdIn: activityId }),
  }
  if (wantActive) await pushRuntime({ ...runtimeFilters, active: true, suspended: false })
  if (wantSuspended) await pushRuntime({ ...runtimeFilters, suspended: true })
  if (wantIncidents && distinct) {
    if (incidentNodeIds) {
      if (incidentNodeIds.size) await pushRuntime({ ...runtimeFilters, activityIdIn: undefined, withIncident: true })
    } else if (!wantActive || !wantSuspended) {
      await pushRuntime({ ...runtimeFilters, withIncident: true, ...(wantActive ? { suspended: true } : wantSuspended ? { active: true } : {}) })
    }
  } else if (wantIncidents && !wantActive) await pushRuntime({ ...runtimeFilters, withIncident: true, active: true })

  if (wantCompleted || wantCanceled) {
    const histParams: Record<string, any> = {
      finished: true,
      tenantIdIn,
      withoutTenantId,
      maxResults,
    }
    Object.assign(histParams, engineStartBounds({ startedAfter, startedBefore }))
    if (processDefinitionKey) histParams.processDefinitionKey = processDefinitionKey
    if (processDefinitionId) histParams.processDefinitionId = processDefinitionId
    if (superProcessInstanceId) histParams.superProcessInstanceId = superProcessInstanceId

    let endEventEndTimesByProcId: Map<string, number> | null = null
    let canceledAtNodeProcIds: Set<string> | null = null

    if (activityId && (wantCompleted || wantCanceled)) {
      if (wantCompleted) {
        try {
          const activityParams: Record<string, any> = { activityId, finished: true }
          if (processDefinitionKey) activityParams.processDefinitionKey = processDefinitionKey
          if (processDefinitionId) activityParams.processDefinitionId = processDefinitionId
          endEventEndTimesByProcId = new Map()
          for await (const activities of engineBatches(engineId, '/history/activity-instance', { ...activityParams, tenantIdIn, withoutTenantId }, !!onBatch, 'activityInstanceId')) {
            for (const a of activities) {
              if (!String(a.activityType).toLowerCase().includes('endevent') || !a.endTime) continue
              const latest = endEventEndTimesByProcId.get(a.processInstanceId) ?? -Infinity
              endEventEndTimesByProcId.set(a.processInstanceId, Math.max(latest, Date.parse(a.endTime)))
            }
          }
        } catch (error) {
          if (onBatch) throw error
        }
      }

      if (wantCanceled) {
        try {
          const activityParams: Record<string, any> = { activityId, canceled: true }
          if (processDefinitionKey) activityParams.processDefinitionKey = processDefinitionKey
          if (processDefinitionId) activityParams.processDefinitionId = processDefinitionId
          canceledAtNodeProcIds = new Set()
          for await (const activities of engineBatches(engineId, '/history/activity-instance', { ...activityParams, tenantIdIn, withoutTenantId }, !!onBatch, 'activityInstanceId')) {
            for (const a of activities) canceledAtNodeProcIds.add(a.processInstanceId)
          }
        } catch (error) {
          if (onBatch) throw error
        }
      }
    }

    for await (const hist of sources.finishedHistory ?? engineBatches(engineId, '/history/process-instance', histParams, !!onBatch)) {
      const rows: ProcessInstance[] = []
      for (const h of hist) {
        const isCanceled = isCanceledProcessInstance(h)

        if (activityId) {
          if (isCanceled) {
            if (!wantCanceled) continue
            if (canceledAtNodeProcIds && !canceledAtNodeProcIds.has(h.id)) continue
            if (!canceledAtNodeProcIds) continue
          } else {
            if (!wantCompleted) continue
            if (!endEventEndTimesByProcId) continue
            const actEnd = endEventEndTimesByProcId.get(h.id)
            if (!actEnd || !h.endTime) continue
            const procEnd = new Date(h.endTime).getTime()
            if (Math.abs(actEnd - procEnd) > 1000) continue
          }
        }

        if ((wantCanceled && isCanceled) || (wantCompleted && !isCanceled)) {
          if (seen.has(h.id)) continue
          seen.add(h.id)
          const definition = await definitionIdentity(h.processDefinitionId, h.processDefinitionKey, h.tenantId)
          rows.push({
            id: h.id,
            processDefinitionKey: definition.key,
            version: definition.version,
            businessKey: h.businessKey,
            ...(definition.name ? { processDefinitionName: definition.name } : {}),
            superProcessInstanceId: h.superProcessInstanceId || null,
            rootProcessInstanceId: h.rootProcessInstanceId || null,
            startTime: h.startTime || null,
            endTime: h.endTime || null,
            state: isCanceled ? 'CANCELED' : 'COMPLETED',
            tenantId: typeof h.tenantId === 'string' ? h.tenantId : null,
          })
        }
      }
      await emit(rows)
    }
  }

  return out.sort((a, b) => (Date.parse(b.startTime || '') || 0) - (Date.parse(a.startTime || '') || 0) || compareInstanceIds(a.id, b.id))
}

export async function getProcessInstanceById(engineId: string, id: string) {
  return camundaGet<any>(engineId, `/process-instance/${encodeURIComponent(id)}`)
}

export async function getProcessInstanceVariables(engineId: string, id: string, includeFormat = false) {
  // This compatibility handler is mounted before the newer process-instance
  // router. Its endpoint must therefore read the same live state that the
  // variable editor updates. History is an audit trail and can legitimately
  // lag a runtime write; using it here made an accepted edit appear lost.
  const runtimeVariables = await readLiveProcessVariables(engineId, id)
  const out: Record<string, { value: any; type: string; valueInfo?: unknown }> = Object.create(null)
  for (const [name, variable] of Object.entries(runtimeVariables || {})) {
    if (!name || variable === undefined) continue
    if (variable && typeof variable === 'object' && !Array.isArray(variable)) {
      const value = Object.prototype.hasOwnProperty.call(variable, 'value') ? variable.value : variable
      out[name] = {
        value,
        type: variable.type || (value !== null && value !== undefined ? typeof value : 'Unknown'),
        ...(variable.valueRedacted === true ? { valueRedacted: true } : {}),
        ...(includeFormat && variable.type === 'Object' && variable.valueInfo?.serializationDataFormat
          ? { valueInfo: { serializationDataFormat: variable.valueInfo.serializationDataFormat } } : {}),
      }
    } else {
      out[name] = {
        value: variable,
        type: variable !== null ? typeof variable : 'Unknown',
      }
    }
  }
  return out
}

export async function listProcessInstanceActivityHistory(engineId: string, id: string) {
  const pageSize = 200
  let firstResult = 0
  const all: any[] = []
  while (true) {
    const page = await camundaGet<any[]>(engineId, '/history/activity-instance', {
      processInstanceId: id,
      sortBy: 'startTime',
      sortOrder: 'asc',
      firstResult,
      maxResults: pageSize,
    })
    if (!Array.isArray(page) || page.length === 0) break
    all.push(...page)
    if (page.length < pageSize) break
    firstResult += page.length
  }
  return all
}

export async function getProcessInstanceExecutionDetails(
  engineId: string,
  processInstanceId: string,
  params: {
    activityInstanceId: string
    executionId?: string | null
    taskId?: string | null
  }
) {
  const { activityInstanceId, executionId, taskId } = params

  const [variables, tasks, decisions, userOperations] = await Promise.all([
    getHistoricVariableInstances<any[]>(engineId, {
      processInstanceId,
      activityInstanceIdIn: [activityInstanceId],
      sortBy: 'instanceId',
      sortOrder: 'desc',
    }).catch(() => []),
    getHistoricTaskInstances<any[]>(engineId, {
      processInstanceId,
      activityInstanceIdIn: [activityInstanceId],
      sortBy: 'startTime',
      sortOrder: 'desc',
      maxResults: 20,
    }).catch(() => []),
    getHistoricDecisionInstances<any[]>(engineId, {
      processInstanceId,
      activityInstanceIdIn: [activityInstanceId],
      sortBy: 'evaluationTime',
      sortOrder: 'desc',
      maxResults: 20,
    }).catch(() => []),
    executionId
      ? getUserOperationLog<any[]>(engineId, {
          processInstanceId,
          executionId,
          sortBy: 'timestamp',
          sortOrder: 'desc',
          maxResults: 20,
        }).catch(() => [])
      : Promise.resolve([]),
  ])

  const filteredTasks = taskId ? (tasks || []).filter((task: any) => String(task?.id || '') === String(taskId)) : (tasks || [])

  return {
    activityInstanceId,
    executionId: executionId || null,
    taskId: taskId || null,
    variables: variables || [],
    tasks: filteredTasks || [],
    decisions: decisions || [],
    userOperations: userOperations || [],
  }
}

export async function listProcessInstanceJobs(engineId: string, id: string) {
  return camundaGet<any[]>(engineId, '/job', { processInstanceId: id, withException: true })
}

export async function getHistoricProcessInstanceById(engineId: string, id: string) {
  return camundaGet<any>(engineId, `/history/process-instance/${encodeURIComponent(id)}`)
}

export async function listHistoricProcessInstances(engineId: string, params: any) {
  return camundaGet<any[]>(engineId, '/history/process-instance', params)
}

export async function getProcessInstanceVariableHistory(engineId: string, processInstanceId: string, variableInstanceId: string) {
  const details = await camundaGet<any[]>(engineId, '/history/detail', {
    processInstanceId,
    variableInstanceId,
    variableUpdates: true,
  })

  // The route authorized this process, not arbitrary history records.
  // Validate both identifiers before projection removes ownership metadata.
  // Never substitute request IDs for missing evidence from the adapter.
  if (Array.isArray(details) && details.length > 0) {
    return details
      .filter((entry: any) => entry?.processInstanceId === processInstanceId
        && entry.variableInstanceId === variableInstanceId)
      .map((entry: any) => ({
        id: String(entry?.id || `${variableInstanceId}-${entry?.time || ''}-${entry?.revision || ''}`),
        variableInstanceId: entry.variableInstanceId,
        variableName: String(entry?.variableName || ''),
        value: entry?.value,
        ...(entry?.valueRedacted === true ? { valueRedacted: true } : {}),
        valueInfo: entry?.valueInfo,
        type: entry?.variableType || entry?.type || null,
        time: entry?.time || null,
        activityInstanceId: entry?.activityInstanceId || null,
        executionId: entry?.executionId || null,
        taskId: entry?.taskId || null,
        revision: typeof entry?.revision === 'number' ? entry.revision : null,
        serializerName: entry?.serializerName || null,
      }))
      .sort((a: any, b: any) => {
        const aTime = a.time ? new Date(a.time).getTime() : 0
        const bTime = b.time ? new Date(b.time).getTime() : 0
        if (bTime !== aTime) return bTime - aTime
        return (b.revision || 0) - (a.revision || 0)
      })
  }

  const snapshot = await camundaGet<any>(engineId, `/history/variable-instance/${encodeURIComponent(variableInstanceId)}`)

  if (snapshot?.id !== variableInstanceId || snapshot.processInstanceId !== processInstanceId) {
    return []
  }

  return [{
    id: String(snapshot.id),
    variableInstanceId: String(snapshot.id),
    variableName: String(snapshot.name || ''),
    value: snapshot.value,
    ...(snapshot.valueRedacted === true ? { valueRedacted: true } : {}),
    valueInfo: snapshot.valueInfo,
    type: snapshot.type || null,
    time: snapshot.createTime || null,
    activityInstanceId: snapshot.activityInstanceId || null,
    executionId: snapshot.executionId || null,
    taskId: snapshot.taskId || null,
    revision: null,
    serializerName: null,
  }]
}

export async function listHistoricVariableInstances(engineId: string, params: any) {
  return camundaGet<any[]>(engineId, '/history/variable-instance', params)
}

export async function listProcessInstanceIncidents(engineId: string, id: string) {
  return camundaGet<any[]>(engineId, '/incident', { processInstanceId: id })
}

export async function suspendProcessInstanceById(engineId: string, id: string) {
  return camundaPut(engineId, `/process-instance/${encodeURIComponent(id)}/suspended`, { suspended: true })
}

export async function activateProcessInstanceById(engineId: string, id: string) {
  return camundaPut(engineId, `/process-instance/${encodeURIComponent(id)}/suspended`, { suspended: false })
}

export async function deleteProcessInstanceById(engineId: string, id: string) {
  return camundaDelete(engineId, `/process-instance/${encodeURIComponent(id)}`)
}

export async function listFailedExternalTasks(engineId: string, processInstanceId: string) {
  const allExtTasks = await getExternalTasks<any[]>(engineId, { processInstanceId })
  return (allExtTasks || []).filter((et: any) => {
    const hasNoRetries = et.retries === 0 || et.retries === null
    const hasError = et.errorMessage || et.errorDetails
    return hasNoRetries && hasError
  })
}

export async function retryProcessInstanceFailures(engineId: string, processInstanceId: string, body: { jobIds?: string[]; externalTaskIds?: string[]; dueDate?: string; retries?: number }) {
  const { jobIds, externalTaskIds, dueDate, retries } = body || {}

  const newRetries = typeof retries === 'number' && retries >= 0 ? retries : 1

  if (Array.isArray(jobIds) && jobIds.length > 0) {
    for (const jid of jobIds) {
      await camundaPut(engineId, `/job/${encodeURIComponent(jid)}/retries`, { retries: newRetries })
      if (dueDate) {
        await setJobDuedate(engineId, jid, { duedate: dueDate, cascade: false })
      }
    }
  }

  if (Array.isArray(externalTaskIds) && externalTaskIds.length > 0) {
    for (const etid of externalTaskIds) {
      await setExternalTaskRetries(engineId, etid, { retries: newRetries })
    }
  }

  if ((!jobIds || jobIds.length === 0) && (!externalTaskIds || externalTaskIds.length === 0)) {
    const incidents = await camundaGet<any[]>(engineId, '/incident', { processInstanceId })

    const hasJobIncidents = incidents.some((inc: any) => inc.incidentType === 'failedJob')
    const hasExtTaskIncidents = incidents.some((inc: any) => inc.incidentType === 'failedExternalTask')

    if (hasJobIncidents) {
      const jobs = await camundaGet<any[]>(engineId, '/job', { processInstanceId, withException: true })
      for (const job of jobs || []) {
        await camundaPut(engineId, `/job/${encodeURIComponent(job.id)}/retries`, { retries: newRetries })
        if (dueDate) {
          await setJobDuedate(engineId, job.id, { duedate: dueDate, cascade: false })
        }
      }
    }

    if (hasExtTaskIncidents) {
      const extTasks = await getExternalTasks<any[]>(engineId, { processInstanceId })
      const failedExtTasks = (extTasks || []).filter((et: any) => {
        return (et.retries === 0 || et.retries === null) && (et.errorMessage || et.errorDetails)
      })
      for (const et of failedExtTasks) {
        await setExternalTaskRetries(engineId, et.id, { retries: newRetries })
      }
    }
  }
}
