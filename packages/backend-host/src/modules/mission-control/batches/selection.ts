import { z } from 'zod'
import type { Engine } from '@enterpriseglue/shared/infrastructure/persistence/entities/Engine.js'
import { AppError, Errors } from '@enterpriseglue/shared/middleware/errorHandler.js'
import { camundaGetWithConnection as read, camundaPostWithConnection as post } from '@enterpriseglue/shared/services/bpmn-engine-client.js'
import { JobIdentifier } from '@enterpriseglue/shared/schemas/mission-control/job-management.js'
import {
  Scope, Target, selectionLimit, operations, type Creation, type Preview, type TargetRow,
} from '@enterpriseglue/shared/schemas/mission-control/batch-management.js'
import { digest, lastReceipt, submitOnce } from '../shared/operation-receipts.js'
import { getDataSource } from '@enterpriseglue/shared/db/data-source.js'
import { Batch } from '@enterpriseglue/shared/infrastructure/persistence/entities/Batch.js'
import { generateId } from '@enterpriseglue/shared/utils/id.js'

export const area = 'batch-management'
export const changed = () => Errors.conflict('The selection or engine state changed. Refresh and review the scope again.')
export const malformed = () => new AppError('invalid_batch_response', 'Unable to verify engine data', 502)
export const binding = (e: Engine) => [e.id, e.tenantId, e.type, e.baseUrl]
const invalid = () => Errors.validation('Check the operation settings and target filters')
const limit = selectionLimit + 1
const optional = z.string().nullish()
const native = z.object({
  id: JobIdentifier, processDefinitionKey: optional, processDefinitionId: optional, processDefinitionName: optional,
  definitionId: optional, definitionKey: optional, decisionDefinitionKey: optional, decisionDefinitionId: optional, decisionDefinitionName: optional,
  businessKey: optional, type: optional, createUserId: optional, startTime: optional, endTime: optional,
  evaluationTime: optional, removalTime: optional, tenantId: optional, rootProcessInstanceId: optional,
  rootDecisionInstanceId: optional, suspended: z.boolean().optional(), ended: z.boolean().optional(),
})
type Native = z.infer<typeof native>

function row(n: Native, kind: string): TargetRow {
  const decision = kind === 'Decision history'
  const batch = kind === 'Batch history'
  const def = decision ? n.decisionDefinitionId : n.processDefinitionId ?? n.definitionId
  const key = batch ? n.createUserId || '' : decision ? n.decisionDefinitionKey : n.processDefinitionKey ?? n.definitionKey ?? (def?.includes(':') ? def.split(':')[0] : undefined)
  if (!batch && !key) throw malformed()
  return Target.parse({
    id: n.id, key, definition: def, business: n.businessKey, tenant: n.tenantId,
    name: batch ? n.type : (decision ? n.decisionDefinitionName : n.processDefinitionName) || key,
    time: decision ? n.evaluationTime : n.endTime || n.startTime,
    root: decision ? n.rootDecisionInstanceId : n.rootProcessInstanceId, removal: n.removalTime,
  })
}

async function targets(engine: Engine, input: Preview) {
  const { operation: op, filters: f } = input
  const kind = operations[op][2]
  const decision = kind === 'Decision history', batch = kind === 'Batch history', historic = kind === 'Finished processes'
  const process = !batch && !decision
  const path = batch ? '/history/batch' : decision ? '/history/decision-instance' : historic ? '/history/process-instance' : '/process-instance'
  if ((!process && (f.variable || f.values || f.business)) || !!f.variable !== !!f.values?.length) throw invalid()
  const byId = new Map<string, TargetRow>()
  let truncated = false
  // Use native IN predicates where available. Always check returned IDs and
  // eligibility locally as some engine versions ignore unfamiliar parameters.
  const subsets = !process && f.ids?.length ? f.ids : [undefined]
  for (const id of subsets) for (const value of f.values?.length ? f.values : [undefined]) {
    const params: Record<string, unknown> = batch ? { completed: true, batchId: id } :
      decision ? { decisionInstanceId: id, decisionDefinitionKeyIn: f.keys } :
      historic ? { finished: true, processInstanceIds: f.ids, processDefinitionKeyIn: f.keys, processInstanceBusinessKeyIn: f.business } :
      { [op === 'activate' ? 'suspended' : 'active']: true, processInstanceIds: f.ids, processDefinitionKeyIn: f.keys }
    if (!historic && process && f.business?.length === 1) params.businessKey = f.business[0]
    if (f.variable) params.variables = [{ name: f.variable, operator: 'eq', value }]
    const query = { ...params, maxResults: limit }
    // Some REST versions ignore multi-value business keys and creator filters.
    // Continue through the raw pages until the *matching* set exceeds the limit.
    const seen = new Set<string>()
    for (let firstResult=0; ; firstResult+=limit) {
      const result = process
        ? await post(engine, path + '?maxResults=' + limit + '&firstResult=' + firstResult, params)
        : await read(engine, path, { ...query, firstResult, ...(decision && f.keys ? { decisionDefinitionKeyIn: f.keys.join(',') } : {}) })
      const parsed = z.array(native).safeParse(result)
      if (!parsed.success || parsed.data.length > limit) throw malformed()
      for (const n of parsed.data) {
        if (seen.has(n.id)) throw changed()
        seen.add(n.id)
        if ((historic || batch) && !n.endTime) continue
        if (process && !historic && (n.ended || n.suspended !== (op === 'activate'))) continue
        const t = row(n, kind)
        if (f.ids?.length && !f.ids.includes(t.id) || f.keys?.length && !f.keys.includes(t.key)
            || f.business?.length && (!t.business || !f.business.includes(t.business))) continue
        byId.set(t.id, t)
        if (byId.size > selectionLimit) {
          truncated = true
          break
        }
      }
      if (truncated || parsed.data.length < limit) break
    }
    if (truncated) break
  }
  const eligible = [...byId.values()].sort((a,b) => a.id.localeCompare(b.id))
  const ids = input.selected
  if (input.all && (ids?.length || truncated) || ids && new Set(ids).size !== ids.length) throw invalid()
  const selected = ids?.length ? eligible.filter(r => ids.includes(r.id)) : eligible.slice(0,selectionLimit)
  if (ids?.length && selected.length !== ids.length) throw changed()
  return { selected, truncated, kind, path }
}

async function expand(engine: Engine, targets: TargetRow[], kind: string, path: string) {
  const found = new Map(targets.map(t => [t.id,t]))
  const decision = kind === 'Decision history'
  const roots = [...new Set(targets.map(t => t.root || t.id))]
  for (const root of roots) {
    const data = await read(engine, path, { [decision ? 'rootDecisionInstanceId' : 'rootProcessInstanceId']: root, maxResults: limit })
    const set = z.array(native).parse(data)
    for (const item of set) {
      const t = row(item, kind)
      if ((t.root || t.id) !== root || !decision && !item.endTime) throw changed()
      found.set(t.id,t)
    }
    if (!found.has(root)) {
      const item = native.parse(await read(engine, path + '/' + encodeURIComponent(root)))
      if (item.id !== root || !decision && !item.endTime) throw changed()
      found.set(root,row(item,kind))
    }
    if (found.size > selectionLimit) throw Errors.validation('The hierarchy exceeds the selection limit. Narrow the selection.')
  }
  return [...found.values()].slice(targets.length).sort((a,b) => a.id.localeCompare(b.id))
}

// Construct native requests from the reviewed IDs only. Never pass through a
// caller-supplied path, query, hierarchy flag or arbitrary native payload.
export function payload(input: Preview, ids: string[], reason?: string) {
  const { operation: op, options: o } = input
  const removal = op.endsWith('Removal')
  const allow = removal ? ['mode','date',...(op === 'batchRemoval' ? [] : ['hierarchical'])] :
    op === 'variables' ? ['variables'] : op === 'message' ? ['messageName'] :
    op === 'jobs' || op === 'external' ? ['retries'] : op === 'cancelInstances' ? ['skipCustomListeners'] : []
  if (Object.keys(o).some(k => !allow.includes(k))) throw invalid()
  const scope = operations[op][2]
  const field = op === 'jobs' ? 'processInstances' : scope === 'Finished processes' ? 'historicProcessInstanceIds' :
    scope === 'Decision history' ? 'historicDecisionInstanceIds' : op === 'batchRemoval' ? 'historicBatchIds' : 'processInstanceIds'
  const body: Record<string, unknown> = { [field]: ids }
  if (op === 'suspend' || op === 'activate') body.suspended = op === 'suspend'
  if (op === 'jobs' || op === 'external') {
    if (!o.retries) throw invalid()
    body.retries = o.retries
  }
  if (op === 'message') {
    if (!o.messageName) throw invalid()
    body.messageName = o.messageName
  }
  if (op === 'variables') {
    if (!o.variables || new Set(o.variables.map(v => v.name)).size !== o.variables.length) throw invalid()
    body.variables = Object.fromEntries(o.variables.map(({name,value}) => [name,{
      type: typeof value === 'string' ? 'String' : typeof value === 'number' ? 'Integer' : 'Boolean',
      value: reason ? value : '[masked]',
    }]))
  }
  if (op === 'cancelInstances' || op.startsWith('delete')) body.deleteReason = reason || '[review reason]'
  if (op === 'cancelInstances') body.skipCustomListeners = !!o.skipCustomListeners
  if (removal) {
    if (!o.mode || (o.mode === 'absolute') !== !!o.date) throw invalid()
    if (op !== 'batchRemoval') body.hierarchical = !!o.hierarchical
    body[o.mode + 'RemovalTime'] = o.date ? new Date(o.date).toISOString().replace('Z','+0000') : true
  }
  return body
}

async function review(engine: Engine, input: Preview) {
  const { operation, options, filters } = input
  const { selected, kind, truncated, path } = await targets(engine, input)
  const reviewing = !!(input.all || input.selected?.length)
  const ids = selected.map(r => r.id)
  const request = payload(input, ids)
  const related = reviewing && options.hierarchical ? await expand(engine,selected,kind,path) : []
  const warning = operation.startsWith('delete') || operation === 'cancelInstances' || options.mode === 'cleared'
    || !!options.date && Date.parse(options.date) <= Date.now()
  const previous = await lastReceipt(engine,area)
  const revision = digest([binding(engine), previous, operation, options, filters, input.all || false, selected, related, warning])
  const scope = Scope.parse({ rows: selected, related: related.map(r => r.id), warning, revision, truncated,
    request: reviewing ? 'POST ' + operations[operation][1] + '\n' + JSON.stringify(request,null,2) : undefined })
  return { scope, previous, ids }
}
export async function preview(engine: Engine, input: Preview) {
  return (await review(engine,input)).scope
}

export async function create(engine: Engine, user: string, input: Creation) {
  if (!input.all && !input.selected?.length) throw invalid()
  const {scope,previous,ids} = await review(engine,input)
  if (input.revision !== scope.revision || !ids.length || scope.warning && !input.acknowledge) throw changed()
  const op = input.operation
  const body = payload(input, ids, input.reason)
  let trackingFailed = false
  const result = await submitOnce(engine,area,user,previous,op,scope.revision,input.reason,
    { count: ids.length, related: scope.related.length, selection: digest(ids) },async () => {
      const batch = z.object({ id: JobIdentifier, type: z.string(), totalJobs: z.number(), jobsCreated: z.number(),
        batchJobDefinitionId: JobIdentifier, seedJobDefinitionId: JobIdentifier, monitorJobDefinitionId: JobIdentifier,
        invocationsPerBatchJob: z.number() }).parse(await post(engine,operations[op][1],body))
      const now = Date.now()
      try {
        await (await getDataSource()).getRepository(Batch).insert({
          id: generateId(), engineId: engine.id, camundaBatchId: batch.id, createdBy: user, type: batch.type,
          payload: JSON.stringify({ operation: op, count: ids.length }), totalJobs: batch.totalJobs, jobsCreated: batch.jobsCreated,
          batchJobDefinitionId: batch.batchJobDefinitionId, seedJobDefinitionId: batch.seedJobDefinitionId,
          monitorJobDefinitionId: batch.monitorJobDefinitionId, invocationsPerBatchJob: batch.invocationsPerBatchJob,
          status: 'RUNNING', progress: 0, createdAt: now, updatedAt: now,
        })
      } catch { trackingFailed = true }
      return { status: 'accepted', resultId: batch.id }
    })
  return { ...result,trackingFailed }
}
