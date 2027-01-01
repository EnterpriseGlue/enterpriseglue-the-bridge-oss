import { camundaPost, camundaGet } from '@enterpriseglue/shared/services/bpmn-engine-client.js'
import { AppError } from '@enterpriseglue/shared/middleware/errorHandler.js'
import { createLogger } from '@enterpriseglue/shared/utils/structuredLogger.js'
import type { InstanceFilters, ProcessInstance } from '@enterpriseglue/shared/schemas/mission-control/process.js'
import type { AuthorizedRuntimeResourceScope } from './runtime-resource-filter.js'

export interface BrowseContext {
  userId: string
  tenantId: string | null
  keys: string[] | null
  scopes?: AuthorizedRuntimeResourceScope[]
  redact: (rows: ProcessInstance[]) => Promise<ProcessInstance[]>
  signal?: AbortSignal
}
export type Partition = { keys?: string[], tenants?: string[] }
export type Query = Record<string, unknown>
export const HISTORY = '/history/process-instance'
export const RUNTIME = '/process-instance'
type Collection = typeof RUNTIME | typeof HISTORY | '/history/activity-instance'
type PageBounds = { firstResult: number, maxResults: number }
const MAX_RUNTIME_QUERY_BYTES = 6 * 1024
const logger = createLogger('mission-control')
export const hasRuntime = (f: InstanceFilters) => !!(f.active || f.suspended || f.withIncidents)
export const hasHistory = (f: InstanceFilters) => !!(f.completed || f.canceled)
export const engineDate = (time: number) => new Date(time).toISOString().replace(/Z$/, '+0000')

// A Cartesian product of all keys and all tenant IDs would also request
// unauthorized combinations. Coalesce only identical grants.
export function partitions(ctx: BrowseContext, f: InstanceFilters): Partition[] {
  if (!hasRuntime(f) && !hasHistory(f)) return []
  if (!ctx.keys && !ctx.scopes) return [{}]
  const keys = new Set(ctx.keys ?? ctx.scopes?.map(s => s.resourceKey))
  const grants = new Map<string, Partition>()
  for (const key of [...keys].sort()) {
    if (f.processDefinitionKey && f.processDefinitionKey !== key) continue
    const tenants = ctx.scopes?.filter(s => s.resourceKey === key).map(s => s.runtimeTenantId)
    const groups = tenants ? [tenants.filter(Boolean), tenants.filter(t => t === '')] : [undefined]
    for (const group of groups) {
      if (group && !group.length) continue
      const ids = group && [...new Set(group)].sort()
      const name = JSON.stringify(ids ?? null)
      const entry = grants.get(name) ?? { keys: [], tenants: ids }
      entry.keys!.push(key)
      grants.set(name, entry)
    }
  }
  return [...grants.values()]
}

export function predicates(f: InstanceFilters, part: Partition, history = true): Query {
  const query: Query = {}
  if (f.processDefinitionId) query.processDefinitionId = f.processDefinitionId
  // Runtime and history use different names for the parent instance filter.
  if (f.superProcessInstanceId) query[history ? 'superProcessInstanceId' : 'superProcessInstance'] = f.superProcessInstanceId
  if (part.keys) query.processDefinitionKeyIn = part.keys
  else if (f.processDefinitionKey) query.processDefinitionKey = f.processDefinitionKey
  if (part.tenants?.[0] === '') query.withoutTenantId = true
  else if (part.tenants) query.tenantIdIn = part.tenants
  if (history) {
    for (const key of ['startedAfter', 'startedBefore', 'finishedAfter', 'finishedBefore'] as const) {
      if (f[key]) query[key] = engineDate(Date.parse(f[key]))
    }
    if (!hasRuntime(f)) query.finished = true
    if (!hasHistory(f)) query.unfinished = true
  }
  return query
}

export function owns(part: Partition, f: InstanceFilters, key: string, definitionId: string, tenant?: string | null) {
  return (!part.keys || part.keys.includes(key)) && (!part.tenants || part.tenants.includes(tenant ?? '')) &&
    (!f.processDefinitionKey || key === f.processDefinitionKey) && (!f.processDefinitionId || definitionId === f.processDefinitionId)
}

// Runtime GET accepts one sort and comma-delimited lists. Never drop a filter
// or split an identifier into multiple grants to make a query fit in the URL.
function runtimeParams(body: Query, page?: PageBounds) {
  const params: Record<string, string> = {}
  const unsupported = () => new AppError('browse_budget', 'Narrow the process scope or use POST for runtime queries.', 422)
  for (const [key, value] of Object.entries(body)) {
    if (key === 'sorting') {
      if (!Array.isArray(value) || value.length !== 1 || value[0]?.sortBy !== 'instanceId' ||
          !['asc', 'desc'].includes(value[0].sortOrder)) throw unsupported()
      params.sortBy = value[0].sortBy
      params.sortOrder = value[0].sortOrder
    } else if (['processInstanceIds', 'processDefinitionKeyIn', 'tenantIdIn', 'activityIdIn'].includes(key)) {
      if (!Array.isArray(value) || !value.length ||
          value.some(id => typeof id !== 'string' || !id || id.trim() !== id || id.includes(','))) throw unsupported()
      params[key] = value.join(',')
    } else if (['active', 'suspended', 'withIncident', 'withoutTenantId'].includes(key) && typeof value === 'boolean') {
      params[key] = String(value)
    } else if (['processDefinitionId', 'processDefinitionKey', 'superProcessInstance'].includes(key) && typeof value === 'string' && value) {
      params[key] = value
    } else throw unsupported()
  }
  if (page) {
    params.firstResult = String(page.firstResult)
    params.maxResults = String(page.maxResults)
  }
  // Leave room for the engine base path and headers. Do not truncate IDs.
  if (new URLSearchParams(params).toString().length > MAX_RUNTIME_QUERY_BYTES) throw unsupported()
  return params
}

export class RequestBudget {
  private calls = 0
  private readonly runtimeGet: boolean
  readonly signal: AbortSignal
  constructor(private engine: string, private ms: number, caller?: AbortSignal) {
    const ids = process.env.EG_MC_RUNTIME_GET_ENGINE_IDS?.split(',')
    this.runtimeGet = engine.length > 0 && ids?.some(id => id.trim() === engine) === true
    const timeout = AbortSignal.timeout(ms)
    this.signal = caller ? AbortSignal.any([caller, timeout]) : timeout
  }
  get remaining() { return 8 - this.calls }
  private reserveCall() {
    this.signal.throwIfAborted()
    if (!this.remaining) throw new AppError('browse_budget', 'Narrow your process or time filters', 422)
    this.calls++
  }
  async get<T>(path: string, query: Query): Promise<T> {
    this.reserveCall()
    return camundaGet<T>(this.engine, path, query, this.signal)
  }
  private async read(path: Collection, body: Query, page?: PageBounds) {
    const endpoint = page ? path : path + '/count'
    const useGet = path === RUNTIME && this.runtimeGet
    this.reserveCall()
    try {
      const suffix = page ? '?firstResult=' + page.firstResult + '&maxResults=' + page.maxResults : ''
      // Only a background count needs a longer transport timeout. The
      // combined signal still bounds the whole job across every partition.
      const timeout: [number] | [] = !page && this.ms > 6000 ? [this.ms] : []
      const result = useGet
        ? await camundaGet(this.engine, endpoint, runtimeParams(body, page), this.signal, ...timeout)
        : await camundaPost(this.engine, endpoint + suffix, body, this.signal, ...timeout)
      if (page && (!Array.isArray(result) || result.length > page.maxResults)) {
        throw new AppError('invalid_page', 'Invalid engine page', 502)
      }
      if (!page) {
        const count = (result as { count?: unknown })?.count
        if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0) {
          throw new AppError('invalid_count', 'Invalid engine count', 502)
        }
        return count
      }
      return result
    } catch (error) {
      // The response closing cancels sibling requests. Avoid reporting those
      // as additional engine outages. Never log query strings or engine bodies.
      if (!this.signal.aborted && error instanceof AppError && error.statusCode === 502) {
        const status = error.details?.engineStatus
        logger.event('warn', 'Process instance engine read failed', {
          event: { action: 'process_instance_read', outcome: 'failure', code: error.code },
          engine: { method: useGet ? 'GET' : 'POST', endpoint, ...(Number.isInteger(status) && { status }) },
        })
      }
      throw error
    }
  }
  async count(path: typeof HISTORY | typeof RUNTIME, body: Query): Promise<number> {
    return await this.read(path, body) as number
  }
  async rows<T>(path: Collection, body: Query, max: number, offset = 0): Promise<T[]> {
    return await this.read(path, body, { firstResult: offset, maxResults: max }) as T[]
  }
}
