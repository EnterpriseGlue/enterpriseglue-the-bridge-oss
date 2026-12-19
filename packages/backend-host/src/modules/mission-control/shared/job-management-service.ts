import { z } from 'zod'
import type { Engine } from '@enterpriseglue/shared/infrastructure/persistence/entities/Engine.js'
import { AppError, Errors } from '@enterpriseglue/shared/middleware/errorHandler.js'
import { camundaGetWithConnection as read, camundaSendForConnection as send } from '@enterpriseglue/shared/services/bpmn-engine-client.js'
import { JobIdentifier, JobWorkspace, type JobRow, type WorkspaceQuery, type JobChange } from '@enterpriseglue/shared/schemas/mission-control/job-management.js'
import { digest, lastReceipt, submitOnce } from './operation-receipts.js'
import { sanitizedTrace } from './history-cleanup-actions.js'
import type { AuthorizedRuntimeResourceScope } from './runtime-resource-filter.js'

const text = z.string().nullish()
const nativeRow = z.object({
  id: JobIdentifier, processDefinitionId: text, processDefinitionKey: text, processInstanceId: text, tenantId: text,
  activityId: text, failedActivityId: text, jobType: text, jobConfiguration: text, jobDefinitionId: text,
  jobId: text, jobDefinitionType: text, jobDefinitionConfiguration: text, batchId: text,
  priority: z.number().nullish(), overridingJobPriority: z.number().nullish(), jobPriority: z.number().nullish(),
  retries: z.number().int().nullish(), jobRetries: z.number().int().nullish(), suspended: z.boolean().optional(),
  exceptionMessage: text, jobExceptionMessage: text, createTime: text, dueDate: text, jobDueDate: text, timestamp: text,
  failureLog: z.boolean().optional(), successLog: z.boolean().optional(), creationLog: z.boolean().optional(), deletionLog: z.boolean().optional(),
  name: text, key: text, version: z.number().optional(),
})
type Native = z.infer<typeof nativeRow>
type Filters = Record<string, string | boolean | number | undefined>
const invalid = () => new AppError('invalid_job_response', 'Unable to verify engine job data', 502)
const stale = () => Errors.conflict('Job state changed. Refresh and review the current scope.')
const at = (date: string) => new Date(date).toISOString().replace('Z', '+0000')
const iso = (value?: string | null) => value ? new Date(value).toISOString() : null
const pathId = (id: string) => encodeURIComponent(JobIdentifier.parse(id))
const area = (def: boolean, id: string) => (def ? 'definition-' : 'job-') + digest(id).slice(0, 24)
const owned = (j: Native) => !!j.processDefinitionId && !j.batchId
const keyOf = (j: Native) => j.processDefinitionKey ?? j.key
const label = (j: Native) => (j.name || j.key || j.id) + (j.version ? ' v' + j.version : '') + (j.tenantId ? ' · ' + j.tenantId : '')

// Stock REST forwards even an explicit false to a cascading overload. Only
// this separate endpoint can be used for a future-only write, even on a
// mixed cluster where the capability read may have hit a different node.
const futurePriorityPath = '/enterpriseglue/job-priority/v1'
const priorityCapability = z.object({ futureOnlyPriority: z.literal(1) }).strict()
async function supportsFuturePriority(engine: Engine) {
  try {
    return priorityCapability.safeParse(await read(engine, futurePriorityPath)).success
  } catch {
    return false
  }
}

async function count(engine: Engine, path: string, params: Filters) {
  const result = await read<{count: number}>(engine, path + '/count', params)
  if (!Number.isSafeInteger(result?.count) || result.count < 0) throw invalid()
  return result.count
}

async function one(engine: Engine, path: string, id: string) {
  const data = nativeRow.parse(await read(engine, path + '/' + pathId(id)))
  if (data.id !== id) throw invalid()
  return data
}

async function snapshot(engine: Engine, row: Native, definition: boolean) {
  const filter = { jobDefinitionId: row.id, processDefinitionId: row.processDefinitionId! }
  const [previous, existing, exhausted] = await Promise.all([
    lastReceipt(engine, area(definition, row.id)),
    definition ? count(engine, '/job', filter) : undefined,
    definition ? count(engine, '/job', { ...filter, noRetriesLeft: true }) : undefined,
  ])
  const revision = digest([engine.id, engine.baseUrl, engine.tenantId, row, existing, exhausted, previous?.id])
  return { previous, revision, existing, exhausted, blocked: previous?.status === 'pending' || previous?.status === 'unknown' }
}

// Keep tenant partitions separate. Combining withoutTenantId with tenantIdIn
// has different semantics across the native collection endpoints.
export function partitions(query: WorkspaceQuery, keys?: string[], scopes?: AuthorizedRuntimeResourceScope[]) {
  if (!keys && !scopes) return [{}] as Filters[]
  if (!keys || !scopes) throw Errors.forbidden('Incomplete runtime scope')
  const visible = scopes.filter(s => keys.includes(s.resourceKey)
    && (!query.processDefinitionKey || query.processDefinitionKey === s.resourceKey))
  const unique = [...new Map(visible.map(s => [JSON.stringify([s.resourceKey, s.runtimeTenantId]), s])).values()]
  if (unique.length > 12) throw Errors.validation('Narrow the search to one process key')
  return unique.map(({ resourceKey, runtimeTenantId }): Filters => {
    if (runtimeTenantId.includes(',')) throw Errors.forbidden('Ambiguous tenant filter')
    return {
      [query.view === 'processes' ? 'key' : 'processDefinitionKey']: resourceKey,
      ...(runtimeTenantId ? { tenantIdIn: runtimeTenantId } : { withoutTenantId: true }),
    }
  })
}

function matches(row: Native, part: Filters) {
  const key = part.processDefinitionKey || part.key
  return !key || (keyOf(row) === key && (row.tenantId ?? '') === (part.tenantIdIn || ''))
}

function project(row: Native, view: WorkspaceQuery['view'], definition?: Native, process?: Native): JobRow {
  const historic = view === 'history'
  const def = view === 'definitions'
  const catalog = view === 'processes'
  const event = row.failureLog ? 'Failed' : row.successLog ? 'Succeeded' : row.deletionLog ? 'Deleted' : 'Created'
  return {
    id: row.id, processDefinitionId: catalog ? row.id : row.processDefinitionId ?? null,
    process: catalog ? label(row) : process ? label(process) : row.processDefinitionKey || (row.batchId ? 'Batch' : 'Engine job'),
    instance: row.processInstanceId ?? null, def: def ? row.id : row.jobDefinitionId ?? null,
    activity: row.failedActivityId || row.activityId || definition?.activityId || row.jobDefinitionId || (row.batchId ? 'Batch job' : 'Engine job'),
    type: row.jobType || row.jobDefinitionType || definition?.jobType || (row.batchId ? 'Batch' : 'Job'),
    config: row.jobConfiguration || row.jobDefinitionConfiguration || definition?.jobConfiguration || null,
    paused: !!row.suspended, priority: (def ? row.overridingJobPriority : historic ? row.jobPriority : row.priority) ?? null,
    retries: (historic ? row.jobRetries : row.retries) ?? null,
    due: iso(historic ? row.jobDueDate : row.dueDate), created: iso(historic ? row.timestamp : row.createTime),
    failure: !!(row.failureLog || row.exceptionMessage || row.retries === 0),
    ...(historic && { event, jobId: row.jobId }),
  }
}

async function diagnose(engine: Engine, q: WorkspaceQuery, parts: Filters[]) {
  const history = q.view === 'historic-trace'
  const id = (history ? q.logId : q.jobId)
  if (!id) throw Errors.validation('Missing failure identifier')
  const path = history ? '/history/job-log' : '/job'
  const candidates = await Promise.all(parts.map(async part => {
    const rows = z.array(nativeRow).max(1).parse(await read(engine, path, {
      ...part, [history ? 'logId' : 'jobId']: id, maxResults: 1,
    }))
    return rows.find(row => row.id === id && owned(row) && matches(row, part))
  }))
  const row = candidates.find(Boolean)
  if (!row || !(history ? row.failureLog : row.exceptionMessage || row.retries === 0)) throw Errors.notFound('Failed job')
  const jobId = history ? row.jobId : id
  const [trace, incidents] = await Promise.all([
    read(engine, path + '/' + pathId(id) + '/stacktrace').catch(() => null),
    jobId ? read<Native[]>(engine, '/incident', { configuration: jobId, incidentType: 'failedJob', maxResults: 1 }).catch(() => []) : [],
  ])
  const incident = incidents.find(i => i.processDefinitionId === row.processDefinitionId && i.tenantId === row.tenantId
    && 'configuration' in i && i.configuration === jobId)
  return JobWorkspace.parse({ rows: [], total: 0, incident: incident?.id, trace: sanitizedTrace(trace) })
}

export async function inspectJobs(engine: Engine, q: WorkspaceQuery, keys?: string[], scopes?: AuthorizedRuntimeResourceScope[]) {
  const parts = partitions(q, keys, scopes)
  if (q.view === 'trace' || q.view === 'historic-trace') return diagnose(engine, q, parts)
  const jobs = q.view === 'jobs'
  const catalog = q.view === 'processes'
  const definitions = q.view === 'definitions'
  const path = jobs ? '/job' : catalog ? '/process-definition' : definitions ? '/job-definition' : '/history/job-log'
  if (definitions && !q.processDefinitionId) throw Errors.validation('Select a process version')
  if (q.from && q.to && Date.parse(q.from) > Date.parse(q.to)) throw Errors.validation('Invalid due range')
  // Both REST profiles support strict comparators only. Include the two
  // selected instants at the engine's millisecond precision.
  const dates = [
    q.from && 'gt_' + at(new Date(Date.parse(q.from) - 1).toISOString()),
    q.to && 'lt_' + at(new Date(Date.parse(q.to) + 1).toISOString()),
  ].filter(Boolean).join(',')
  const base: Filters = catalog ? { key: q.processDefinitionKey } : {
    processDefinitionId: q.processDefinitionId, processDefinitionKey: q.processDefinitionKey,
    ...(!definitions && { jobId: q.jobId, processInstanceId: q.processInstanceId }),
    ...(jobs && { activityId: q.activityId, dueDates: dates || undefined,
      ...(q.retries === 'remaining' ? { withRetriesLeft: true } : q.retries === 'exhausted' ? { noRetriesLeft: true } : {}) }),
  }
  const groups: Filters[] = jobs ? [{}, { noRetriesLeft: true }, { timers: true }, { suspended: true }] : [{}]
  const index = jobs ? ['all','failed','timers','suspended'].indexOf(q.group || 'all') : 0
  const counts = groups.map(() => 0)
  const records: Native[] = []
  let offset = q.firstResult
  for (const part of parts) {
    const filters = { ...base, ...part }
    const sizes = await Promise.all(groups.map(group => group.noRetriesLeft && base.withRetriesLeft
      ? 0 : count(engine, path, { ...filters, ...group })))
    sizes.forEach((v, i) => { counts[i] += v })
    if (offset >= sizes[index]) { offset -= sizes[index]; continue }
    const remaining = q.maxResults - records.length
    if (!remaining) continue
    const response = await read(engine, path, { ...filters, ...groups[index], firstResult: offset, maxResults: remaining,
      sortBy: jobs ? 'jobId' : definitions ? 'jobDefinitionId' : catalog ? 'version' : 'timestamp',
      sortOrder: jobs || definitions ? 'asc' : 'desc' })
    const page = z.array(nativeRow).max(remaining).parse(response)
    if (page.some(row => !matches(row, part) || (q.processDefinitionId && !catalog && row.processDefinitionId !== q.processDefinitionId)
      || (q.processInstanceId && !definitions && !catalog && row.processInstanceId !== q.processInstanceId))) throw invalid()
    records.push(...page)
    offset = 0
  }

  let partial = false
  const cache = new Map<string, Promise<Native | undefined>>()
  function related(path: string, id?: string | null) {
    if (!id) return
    const key = path + id
    if (!cache.has(key)) cache.set(key, one(engine, path, id).catch(() => { partial = true; return undefined }))
    return cache.get(key)
  }
  const futureOnlyPriority = definitions && records.length > 0 && await supportsFuturePriority(engine)
  const rows: JobRow[] = []
  for (const record of records) {
    const [def, process] = await Promise.all([
      jobs && owned(record) ? related('/job-definition', record.jobDefinitionId) : undefined,
      !catalog && owned(record) ? related('/process-definition', record.processDefinitionId) : undefined,
    ])
    if (def && (def.processDefinitionId !== record.processDefinitionId || def.tenantId !== record.tenantId)) throw invalid()
    if (process && (process.key !== record.processDefinitionKey || process.tenantId !== record.tenantId)) throw invalid()
    const row = project(record, q.view, def, process)
    if ((jobs || definitions) && owned(record) && process) {
      const { previous, ...review } = await snapshot(engine, record, definitions)
      Object.assign(row, review)
      if (definitions) row.futureOnlyPriority = futureOnlyPriority
    }
    rows.push(row)
  }
  return JobWorkspace.parse({ rows, total: counts[index], counts: jobs ? counts : undefined, partial })
}

export type ChangeKind = 'retry' | 'suspension' | 'execute' | 'due-date' | 'definition-retry' | 'definition-suspension' | 'priority'

export async function changeJob(engine: Engine, userId: string, id: string, action: ChangeKind, input: JobChange,
  scopes?: AuthorizedRuntimeResourceScope[]) {
  const definition = action.startsWith('definition-') || action === 'priority'
  const path = definition ? '/job-definition' : '/job'
  const record = await one(engine, path, id)
  if (!owned(record) || !record.processDefinitionKey || (scopes && !scopes.some(scope =>
    scope.resourceKey === record.processDefinitionKey && scope.runtimeTenantId === (record.tenantId || '')))) {
    throw Errors.forbidden('Use the dedicated workflow for engine maintenance and batch jobs')
  }
  const state = await snapshot(engine, record, definition)
  if (state.revision !== input.revision || engine.id !== input.engineId) throw stale()
  const url = path + '/' + pathId(id)
  let suffix: string
  let sendFuturePriority: (() => Promise<unknown>) | undefined
  let method: 'PUT' | 'POST' = 'PUT'
  let body: Record<string, unknown> | undefined
  let verify: (current: Native) => boolean
  if (action === 'execute') {
    if (record.suspended) throw stale()
    method = 'POST'
    suffix = '/execute'
    verify = () => false
  } else if (action === 'due-date' && ('creationDateBased' in input || 'dueDate' in input)) {
    const recalculate = 'creationDateBased' in input
    if (recalculate || ('cascade' in input && input.cascade)) {
      if (!record.jobDefinitionId) throw stale()
      const def = await one(engine, '/job-definition', record.jobDefinitionId)
      if (def.processDefinitionId !== record.processDefinitionId || !def.jobType?.toLowerCase().includes('timer')) throw stale()
    }
    if (recalculate) {
      suffix = '/duedate/recalculate?creationDateBased=' + input.creationDateBased
      method = 'POST'
      verify = current => Boolean(current.dueDate)
    } else {
      const due = input.dueDate!
      suffix = '/duedate'
      body = { duedate: at(due), cascade: 'cascade' in input && input.cascade }
      verify = current => iso(current.dueDate) === iso(due)
    }
  } else if ((action === 'retry' || action === 'definition-retry') && 'retries' in input) {
    if (definition ? !state.exhausted : (record.retries !== 0 || record.suspended)) throw stale()
    suffix = '/retries'
    body = { retries: input.retries, ...(input.dueDate && { dueDate: at(input.dueDate) }) }
    verify = current => current.retries === input.retries && (!input.dueDate || iso(current.dueDate) === iso(input.dueDate))
  } else if (action === 'priority' && 'priority' in input) {
    if (input.priority !== null && !input.includeJobs) {
      if (!await supportsFuturePriority(engine)) {
        throw Errors.conflict('Future-only priority is unavailable. Check the engine extension and refresh.')
      }
      const priority = input.priority
      suffix = futurePriorityPath
      sendFuturePriority = () => send(engine, 'PUT', futurePriorityPath + '/' + pathId(id), priority)
    } else {
      suffix = '/jobPriority'
    }
    body = { priority: input.priority, includeJobs: input.includeJobs }
    verify = current => current.overridingJobPriority === input.priority
  } else if (action.endsWith('suspension') && 'suspended' in input) {
    if (record.suspended === input.suspended) throw stale()
    suffix = '/suspended'
    body = { suspended: input.suspended, ...('includeJobs' in input && { includeJobs: input.includeJobs }) }
    verify = current => current.suspended === input.suspended
  } else throw Errors.validation('Unexpected job action')

  return submitOnce(engine, area(definition, id), userId, state.previous, action, id, input.reason,
    { processDefinitionId: record.processDefinitionId, existing: state.existing, exhausted: state.exhausted, suffix, body }, async () => {
      if (sendFuturePriority) await sendFuturePriority()
      else await send(engine, method, url + suffix, body)
      // Execution may consume the job before the read. An accepted write is
      // never reported as a successful execution without a matching event.
      if (action === 'execute') return { status: 'accepted' }
      if (action === 'definition-retry') {
        const remaining = await count(engine, '/job', { jobDefinitionId: id, noRetriesLeft: true }).catch(() => null)
        return { status: remaining === 0 ? 'verified' : 'accepted' }
      }
      const current = await one(engine, path, id).catch(() => null)
      return { status: current && verify(current) ? 'verified' : 'accepted' }
    })
}
