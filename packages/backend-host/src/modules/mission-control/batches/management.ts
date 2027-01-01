import { z } from 'zod'
import { In, Not } from 'typeorm'
import { Errors } from '@enterpriseglue/shared/middleware/errorHandler.js'
import { getDataSource } from '@enterpriseglue/shared/db/data-source.js'
import type { Engine } from '@enterpriseglue/shared/infrastructure/persistence/entities/Engine.js'
import { effects, recordEffect } from './effects.js'
import { markBatchPollerViewer } from '../../../poller/batchPoller.js'
import { Batch } from '@enterpriseglue/shared/infrastructure/persistence/entities/Batch.js'
import { JobIdentifier as id } from '@enterpriseglue/shared/schemas/mission-control/job-management.js'
import {
  BatchInventory, ManagedBatch, selectionLimit, type BatchRow, type InventoryQuery, type Change, type FailedJob,
} from '@enterpriseglue/shared/schemas/mission-control/batch-management.js'
import {
  camundaGetWithConnection as read, camundaSendForConnection as send, BpmnEngineOperationError,
} from '@enterpriseglue/shared/services/bpmn-engine-client.js'
import { digest, submitOnce, lastReceipt } from '../shared/operation-receipts.js'
import { sanitizedTrace } from '../shared/trace.js'
import { area, binding, changed, malformed } from './selection.js'

const text = z.string().nullish()
const number = z.number().int().nonnegative()
const count = z.object({ count: number })
const batch = z.object({
  id, type: z.string(), totalJobs: number, jobsCreated: number.optional(), batchJobsPerSeed: number,
  invocationsPerBatchJob: number, startTime: text, endTime: text, removalTime: text, executionStartTime: text,
  tenantId: text, createUserId: text, suspended: z.boolean().optional(), seedJobDefinitionId: id,
  monitorJobDefinitionId: id, batchJobDefinitionId: id, remainingJobs: number.optional(), failedJobs: number.optional(),
})
const job = z.object({
  id, batchId: id, jobDefinitionId: id, retries: number, suspended: z.boolean(),
  exceptionMessage: text, tenantId: text, createTime: text, dueDate: text,
})
type Native = z.infer<typeof batch>
type Job = z.infer<typeof job>
const local = async () => (await getDataSource()).getRepository(Batch)
const pathId = (s: string) => encodeURIComponent(id.parse(s))
const date = (n: number | null) => n ? new Date(Number(n)).toISOString() : null
const unavailable = () => Errors.validation('A batch identifier is required')
const tracking = (b: Batch, revision: string) => ManagedBatch.parse({
  id: b.camundaBatchId || b.id, trackingId: b.id, type: b.type, user: b.createdBy, state: b.status,
  started: date(b.createdAt), ended: date(b.completedAt), total: b.totalJobs, remaining: b.remainingJobs,
  failed: b.failedJobs, created: b.jobsCreated, items: b.invocationsPerBatchJob, revision,
})
function display(n: Native, revision: string, linked?: Batch, stats?: Native): BatchRow {
  const state = n.endTime ? linked?.status === 'CANCELED' ? 'Canceled' : 'Completed' :
    n.suspended ? 'Suspended' : stats?.failedJobs ? 'Blocked' :
      stats?.remainingJobs === 0 && n.jobsCreated === n.totalJobs ? 'Finishing' : 'Running'
  return ManagedBatch.parse({
    id: n.id, type: n.type, trackingId: linked?.id, user: n.createUserId || linked?.createdBy, tenant: n.tenantId,
    started: n.startTime, execution: n.executionStartTime, ended: n.endTime, removal: n.removalTime,
    total: n.totalJobs, created: n.jobsCreated, items: n.invocationsPerBatchJob, perSeed: n.batchJobsPerSeed,
    seed: n.seedJobDefinitionId, monitor: n.monitorJobDefinitionId, executionDefinition: n.batchJobDefinitionId,
    remaining: stats?.remainingJobs, failed: stats?.failedJobs, state, revision,
  })
}
function assertMember(n: Native, j: Job): FailedJob['phase'] {
  if (j.batchId !== n.id || j.tenantId !== n.tenantId) throw changed()
  if (j.jobDefinitionId === n.batchJobDefinitionId) return 'Execution'
  if (j.jobDefinitionId === n.monitorJobDefinitionId) return 'Monitor'
  if (j.jobDefinitionId === n.seedJobDefinitionId) return 'Seed'
  throw changed()
}
async function one(engine: Engine, key: string, historic = false) {
  const n = batch.parse(await read(engine,(historic ? '/history/batch/' : '/batch/') + pathId(key)))
  if (n.id !== key || historic && !n.endTime) throw changed()
  return n
}
async function failures(engine: Engine, n: Native) {
  const definitions = [n.seedJobDefinitionId,n.batchJobDefinitionId,n.monitorJobDefinitionId]
  const groups = await Promise.all(definitions.map(async jobDefinitionId => {
    const result: Job[] = []
    const seen = new Set<string>()
    while (true) {
      const page = z.array(job).parse(await read(engine, '/job', {
        jobDefinitionId, noRetriesLeft:true, firstResult:result.length, maxResults:selectionLimit,
        sortBy:'jobId', sortOrder:'asc',
      }))
      for (const j of page) {
        assertMember(n,j)
        if (j.jobDefinitionId !== jobDefinitionId || j.retries !== 0 || seen.has(j.id)) throw changed()
        seen.add(j.id)
        result.push(j)
      }
      if (page.length < selectionLimit) return result
    }
  }))
  const all = groups.flat().sort((a,b) => a.id.localeCompare(b.id))
  if (new Set(all.map(j => j.id)).size !== all.length) throw malformed()
  return all
}
function failure(n: Native, j: Job): FailedJob {
  const phase = assertMember(n,j)
  const code = /^(?:[\w.]+\.)?([A-Za-z]+(?:Exception|Error))\b/.exec(j.exceptionMessage || '')?.[1]
  return {
    id: j.id, definition: j.jobDefinitionId, phase, retries: j.retries, time: j.createTime,
    eligible: phase === 'Execution' && !n.suspended && !j.suspended && j.retries === 0,
    error: code && ['OptimisticLockingException','ProcessEngineException','SocketTimeoutException'].includes(code)
      ? code : j.exceptionMessage ? 'Exception details redacted' : 'No retries left',
  }
}
function revision(engine: Engine, data: unknown, previous: unknown) {
  return digest([binding(engine), data, previous])
}
function version(n: Native) {
  // Keep the basis identical across the list, item and statistics endpoints.
  const { remainingJobs,failedJobs,...rest } = n
  return rest
}
export async function inspect(engine: Engine, q: InventoryQuery) {
  const { view,batchId,offset,limit } = q
  const receipt = await lastReceipt(engine,area)
  const result = (rows: BatchRow[],total: number,extra: object = {}) =>
    BatchInventory.parse({ rows,total,failures: [],receipt,...extra })
  if (view === 'receipt') return result([],0)
  if (view === 'tracking') {
    await markBatchPollerViewer()
    const [list,total] = await (await local()).findAndCount({
      where: { engineId: engine.id, type: Not('MC_INSTANCE_COUNT'), ...(batchId ? { id: batchId } : {}) },
      order: { createdAt: 'DESC', id: 'ASC' }, skip: offset,take: limit,
    })
    const rows = list.map(b => tracking(b,revision(engine,[b.id,b.camundaBatchId,b.createdAt],receipt)))
    await effects(engine,rows)
    return result(rows,total)
  }
  if (view === 'failures' || view === 'trace') {
    if (!batchId) throw unavailable()
    const n = await one(engine,batchId)
    const jobs = await failures(engine,n)
    const hash = revision(engine,[version(n),jobs],receipt)
    let trace: string[] | null = null
    if (view === 'trace') {
      const match = jobs.find(j => j.id === q.jobId)
      if (!match) throw changed()
      trace = sanitizedTrace(await read(engine,'/job/' + pathId(match.id) + '/stacktrace'), 'full')
    }
    const current = display(n,hash)
    await effects(engine,[current])
    return result([current],jobs.length,{
      failures: jobs.slice(offset,offset+limit).map(j => failure(n,j)), revision: hash,trace,
      incomplete: offset + limit < jobs.length,
    })
  }
  const history = view === 'history'
  const path = history ? '/history/batch' : '/batch'
  const query = { ...(batchId ? { batchId } : {}), ...(history ? { completed: true } : {}) }
  const page = { ...query, firstResult:offset, maxResults:limit, sortBy:'batchId', sortOrder:'desc' }
  const [list,size,statistics] = await Promise.all([
    read(engine,path,page),
    read(engine,path+'/count',query),
    history ? [] : read(engine,'/batch/statistics',page)
      .then(s => z.array(batch).parse(s)).catch(() => []),
  ])
  const entries = z.array(batch).parse(list)
  if (entries.some(n => batchId && batchId !== n.id || history && !n.endTime)) throw malformed()
  const keys = entries.map(b => b.id)
  if (new Set(keys).size !== entries.length) throw malformed()
  const records = keys.length ? await (await local()).findBy({engineId:engine.id, camundaBatchId:In(keys)}) : []
  // Native pages may shift independently. Join by identity, never by row index.
  const stats = new Map(statistics.map(s => [s.id,s]))
  const rows = entries.map(n => {
    const candidate = stats.get(n.id)
    const matched = candidate && candidate.batchJobDefinitionId === n.batchJobDefinitionId &&
      candidate.tenantId === n.tenantId && candidate.totalJobs === n.totalJobs ? candidate : undefined
    return display(n,revision(engine,version(n),receipt),records.find(b => b.camundaBatchId === n.id),matched)
  })
  await effects(engine,rows)
  return result(rows,count.parse(size).count)
}

export async function change(engine: Engine, user: string, action: string, input: Change) {
  const { batchId, reason, jobIds, suspended, retries, acknowledge } = input
  const previous = await lastReceipt(engine,area)
  const hash = (data: unknown) => revision(engine,data,previous)
  const submit = submitOnce.bind(null,engine,area,user,previous,action,batchId,reason)
  if (['remove','skip','cancel','delete-history'].includes(action) && !acknowledge) throw Errors.validation('Confirm the permanent impact')
  if (action === 'remove') {
    const repo = await local()
    const where = { id:batchId,engineId:engine.id, type: Not('MC_INSTANCE_COUNT') }
    const record = await repo.findOneBy(where)
    if (!record || hash([record.id,record.camundaBatchId,record.createdAt]) !== input.revision) throw changed()
    return submit({ recordId:batchId },async () => ({ status:(await repo.delete(where)).affected === 1 ? 'verified' : 'failed' }))
  }
  const history = action === 'delete-history'
  const n = await one(engine,batchId,history)
  if (action === 'retry' || action === 'skip') {
    if (n.suspended) throw changed()
    const all = await failures(engine,n)
    if (hash([version(n),all]) !== input.revision) throw changed()
    // A large retry-all is one native async request over the exact reviewed IDs.
    // Never substitute an unbounded engine query for a missing selection.
    if (input.expectedFailures !== undefined) {
      if (action !== 'retry' || !input.all || jobIds || !retries || !all.length ||
          all.length !== input.expectedFailures || all.some(j => j.suspended)) throw changed()
      const selectedIds = all.map(j => j.id)
      return submit({ count: all.length, selection: digest(selectedIds), retries }, async () => {
        const scheduled = z.object({id}).parse(await send(engine,'POST','/job/retries',{
          jobIds: selectedIds, retries,
        }))
        return {status:'accepted',resultId:scheduled.id}
      })
    }
    if (!jobIds?.length || new Set(jobIds).size !== jobIds.length || input.all && all.length !== jobIds.length) throw changed()
    const selected = all.filter(j => jobIds.includes(j.id))
    if (selected.length !== jobIds.length || selected.some(j => j.suspended)) throw changed()
    if (action === 'skip' && (selected.length !== 1 || input.all || !failure(n,selected[0]).eligible)) throw changed()
    if (action === 'retry' && !retries) throw Errors.validation('Provide the number of retries')
    const accepted: string[] = [], rejected: string[] = []
    const outcome = await submit({ jobIds, retries, phase: selected[0].jobDefinitionId },async () => {
      for (const j of selected) {
        const path = '/job/' + pathId(j.id)
        try {
          const fresh = job.parse(await read(engine,path))
          if (fresh.id !== j.id || fresh.retries !== 0 || fresh.suspended || assertMember(n,fresh) !== assertMember(n,j)) {
            rejected.push(j.id)
            continue
          }
          if (action === 'retry') await send(engine,'PUT',path+'/retries',{retries})
          else {
            await send(engine,'DELETE',path)
            await recordEffect(engine,user,batchId,'skip',j.id)
          }
          accepted.push(j.id)
        } catch (e) {
          if (!(e instanceof BpmnEngineOperationError) || ![400,403,404,409].includes(Number(e.details?.engineStatus))) throw e
          rejected.push(j.id)
        }
      }
      if (accepted.length) await (await local()).update({engineId:engine.id,camundaBatchId:batchId,status:'FAILED'},
        {status:'RUNNING',lastError:null,completedAt:null,updatedAt:Date.now()})
      return { status: accepted.length ? 'accepted' : 'failed',resultId: batchId, accepted,rejected }
    })
    return { ...outcome,accepted,rejected }
  }
  if (hash(version(n)) !== input.revision) throw changed()
  if (action === 'suspension') {
    if (suspended === undefined || n.suspended === suspended) throw changed()
    return submit({ suspended },async () => {
      await send(engine,'PUT','/batch/'+pathId(batchId)+'/suspended',{ suspended })
      if ((await one(engine,batchId)).suspended !== suspended) return {status:'unknown'}
      await (await local()).update({engineId:engine.id,camundaBatchId:batchId},
        {status:suspended?'SUSPENDED':'RUNNING',updatedAt:Date.now()})
      return {status:'verified',resultId:batchId}
    })
  }
  if (action !== 'cancel' && !history) throw Errors.validation('Unsupported batch change')
  const path = (history ? '/history/batch/' : '/batch/') + pathId(batchId)
  return submit({ preserveHistory:!history },async () => {
    await send(engine,'DELETE',path+(history ? '' : '?cascade=false'))
    try {
      await read(engine,path)
      return { status:'unknown' }
    } catch (e) {
      if (!(e instanceof BpmnEngineOperationError) || Number(e.details?.engineStatus) !== 404) throw e
    }
    if (!history) await recordEffect(engine,user,batchId,'cancel')
    if (!history) await (await local()).update({engineId:engine.id,camundaBatchId:batchId},
      {status:'CANCELED',updatedAt:Date.now(),completedAt:Date.now()})
    return { status:'verified',resultId:batchId }
  })
}
