import { camundaPost, camundaGet } from '@enterpriseglue/shared/services/bpmn-engine-client.js'
import { AppError } from '@enterpriseglue/shared/middleware/errorHandler.js'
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
  if (f.superProcessInstanceId) query.superProcessInstanceId = f.superProcessInstanceId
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

export class RequestBudget {
  private calls = 0
  readonly signal: AbortSignal
  constructor(private engine: string, ms: number, caller?: AbortSignal) {
    const timeout = AbortSignal.timeout(ms)
    this.signal = caller ? AbortSignal.any([caller, timeout]) : timeout
  }
  get remaining() { return 8 - this.calls }
  async get<T>(path: string, query: Query): Promise<T> {
    this.signal.throwIfAborted()
    if (!this.remaining) throw new AppError('browse_budget', 'Narrow your process or time filters', 422)
    this.calls++
    return camundaGet<T>(this.engine, path, query, this.signal)
  }
  async post<T>(path: string, body: Query): Promise<T> {
    this.signal.throwIfAborted()
    if (!this.remaining) throw new AppError('browse_budget', 'Narrow your process or time filters', 422)
    this.calls++
    return camundaPost<T>(this.engine, path, body, this.signal)
  }
  async rows<T>(path: string, body: Query, max: number, offset = 0): Promise<T[]> {
    const rows = await this.post<T[]>(path + '?firstResult=' + offset + '&maxResults=' + max, body)
    if (!Array.isArray(rows) || rows.length > max) throw new AppError('invalid_page', 'Invalid engine page', 502)
    return rows
  }
}
