import { bindBinaryReads, variableViewOptions } from '../../shared/api/variableView.js'
import { InstanceBrowsePageSchema, InstanceCountPendingSchema, InstanceCountResultSchema, type InstanceBrowseRequest, type InstanceCountRequest } from '@enterpriseglue/shared/schemas/mission-control/process.js'
import { ProcessInstancePageSchema, type ProcessInstancePage } from '@enterpriseglue/shared/schemas/mission-control/process.js'
import { apiClient } from '../../../../shared/api/client'
import { fetchList } from '../../../../shared/api/fetchList';
import type {
  ActivityCountByActivityId,
  ActivityCountsByState as SharedActivityCountsByState,
  ActivityCountsByStateQueryParams,
  ActivityInstance,
  ProcessDefinition as SharedProcessDefinition,
  ProcessInstance as SharedProcessInstance,
  ProcessInstanceExternalTask,
  ProcessInstanceJob,
  ProcessInstanceCollectionQueryParams as SharedProcessInstanceCollectionQueryParams,
  PreviewCountRequest,
  PreviewCountResponse,
  Variables,
} from '@enterpriseglue/shared/schemas/mission-control/process.js'
export { fetchProcessDefinitionXml } from '../../shared/api/definitions'

// Types
export type ProcessDefinition = SharedProcessDefinition

export type ProcessInstance = SharedProcessInstance

export type ActivityCountsByState = SharedActivityCountsByState

// API Functions
export async function listProcessDefinitions(engineId?: string): Promise<ProcessDefinition[]> {
  const params = new URLSearchParams()
  if (engineId) params.set('engineId', engineId)
  return fetchList<ProcessDefinition>(`/mission-control-api/process-definitions?${params}`, undefined, { credentials: 'include' })
}

export async function getActiveActivityCounts(definitionId: string, engineId?: string): Promise<ActivityCountByActivityId> {
  const params = engineId ? `?engineId=${encodeURIComponent(engineId)}` : ''
  return apiClient.get<Record<string, number>>(`/mission-control-api/process-definitions/${definitionId}/active-activity-counts${params}`, undefined, { credentials: 'include' })
}

export async function fetchActivityCountsByState(
  definitionId: string,
  { engineId, startedAfter, startedBefore, statusMode, bounded }: ActivityCountsByStateQueryParams = {},
): Promise<ActivityCountsByState> {
  const params = new URLSearchParams()
  if (engineId) params.set('engineId', engineId)
  if (statusMode) params.set('statusMode', statusMode)
  if (bounded) params.set('bounded', bounded)
  if (startedAfter) params.set('startedAfter', startedAfter)
  if (startedBefore) params.set('startedBefore', startedBefore)
  const query = params.size ? `?${params}` : ''
  return apiClient.get<ActivityCountsByState>(`/mission-control-api/process-definitions/${encodeURIComponent(definitionId)}/activity-counts-by-state${query}`, undefined, { credentials: 'include' })
}

export type GetProcessInstancesParams = Omit<
  Pick<
    SharedProcessInstanceCollectionQueryParams,
    | 'engineId'
    | 'processDefinitionId'
    | 'processDefinitionKey'
    | 'statusMode'
    | 'activityId'
    | 'startedAfter'
    | 'startedBefore'
  >,
  never
> & {
  active?: boolean
  completed?: boolean
  canceled?: boolean
  withIncidents?: boolean
  suspended?: boolean
  includeActionDecisions?: boolean
}

function processInstanceQuery(params: GetProcessInstancesParams) {
  const searchParams = new URLSearchParams()
  if (params.statusMode) searchParams.set('statusMode', params.statusMode)
  if (params.engineId) searchParams.set('engineId', params.engineId)
  if (params.active) searchParams.set('active', 'true')
  if (params.completed) searchParams.set('completed', 'true')
  if (params.canceled) searchParams.set('canceled', 'true')
  if (params.withIncidents) searchParams.set('withIncidents', 'true')
  if (params.suspended) searchParams.set('suspended', 'true')
  if (params.processDefinitionId) searchParams.set('processDefinitionId', params.processDefinitionId)
  if (params.processDefinitionKey) searchParams.set('processDefinitionKey', params.processDefinitionKey)
  if (params.activityId) searchParams.set('activityId', params.activityId)
  if (params.startedAfter) searchParams.set('startedAfter', params.startedAfter)
  if (params.startedBefore) searchParams.set('startedBefore', params.startedBefore)
  if (params.includeActionDecisions) searchParams.set('includeActionDecisions', 'true')
  return searchParams
}

export function listProcessInstances(params: GetProcessInstancesParams): Promise<ProcessInstance[]> {
  const searchParams = processInstanceQuery(params)
  return fetchList<ProcessInstance>(`/mission-control-api/process-instances?${searchParams.toString()}`, undefined, { credentials: 'include' })
}

export async function listProcessInstancePage(params: GetProcessInstancesParams & {
  firstResult: number; maxResults: number; search?: string; sortOrder: 'asc' | 'desc'
}): Promise<ProcessInstancePage> {
  const query = processInstanceQuery(params)
  query.set('includeTotal', 'true')
  query.set('firstResult', String(params.firstResult))
  query.set('maxResults', String(params.maxResults))
  query.set('sortOrder', params.sortOrder)
  if (params.search) query.set('search', params.search)
  const response = await apiClient.get<unknown>(`/mission-control-api/process-instances?${query}`, undefined, { credentials: 'include' })
  return ProcessInstancePageSchema.parse(response)
}

export async function browseProcessInstances(body: InstanceBrowseRequest, signal?: AbortSignal) {
  // Ignore a superseded subscription before opening the HTTP request.
  await Promise.resolve()
  signal?.throwIfAborted()
  const result = await apiClient.post<unknown>('/mission-control-api/process-instances/query', body, { credentials: 'include', signal })
  return InstanceBrowsePageSchema.parse(result)
}

function waitForCount(ms: number, signal: AbortSignal) {
  signal.throwIfAborted()
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort)
      resolve()
    }, ms)
    function abort() {
      clearTimeout(timer)
      reject(signal.reason)
    }
    signal.addEventListener('abort', abort, { once: true })
  })
}

export async function countProcessInstances(body: Pick<InstanceCountRequest, 'engineId' | 'filters'>, caller?: AbortSignal) {
  // A waiting tab has no queued server work. Stop admission attempts after
  // two minutes and give an admitted job its own bounded polling window.
  const waitingUntil = Date.now() + 120_000
  const deadline = AbortSignal.timeout(180_000)
  const signal = caller ? AbortSignal.any([caller, deadline]) : deadline
  let jobId: string | undefined
  await Promise.resolve()
  for (;;) {
    signal.throwIfAborted()
    const result = await apiClient.post<unknown>('/mission-control-api/process-instances/query/count',
      { ...body, background: true, jobId }, { credentials: 'include', signal })
    const status = InstanceCountPendingSchema.safeParse(result)
    if (!status.success) return InstanceCountResultSchema.parse(result)
    if (status.data.kind === 'waiting') {
      if (jobId || Date.now() >= waitingUntil) throw new Error('Count unavailable')
      await waitForCount(3000 + Math.floor(Math.random() * 1000), signal)
      if (Date.now() >= waitingUntil) throw new Error('Count unavailable')
    } else {
      if (jobId && jobId !== status.data.jobId) throw new Error('Count changed')
      jobId = status.data.jobId
      await waitForCount(1000, signal)
    }
  }
}

export async function fetchPreviewCount(body: PreviewCountRequest): Promise<PreviewCountResponse> {
  return apiClient.post<PreviewCountResponse>('/mission-control-api/process-instances/preview-count', body, { credentials: 'include' })
}

// Instance-specific APIs
export async function fetchInstanceVariables(instanceId: string, engineId?: string, signal?: AbortSignal): Promise<Variables> {
  const params = engineId ? `?engineId=${encodeURIComponent(engineId)}` : ''
  const url = `/mission-control-api/process-instances/${instanceId}/variables${params}`
  const data = await apiClient.get<Variables>(url, undefined, signal ? { ...variableViewOptions, signal } : variableViewOptions)
  return bindBinaryReads(url, data)
}

export async function listInstanceActivityHistory(instanceId: string, engineId?: string): Promise<ActivityInstance[]> {
  const params = engineId ? `?engineId=${encodeURIComponent(engineId)}` : ''
  return fetchList<ActivityInstance>(`/mission-control-api/process-instances/${instanceId}/history/activity-instances${params}`, undefined, { credentials: 'include' })
}

export async function listInstanceJobs(instanceId: string, engineId?: string): Promise<ProcessInstanceJob[]> {
  const params = engineId ? `?engineId=${encodeURIComponent(engineId)}` : ''
  return fetchList<ProcessInstanceJob>(`/mission-control-api/process-instances/${instanceId}/jobs${params}`, undefined, { credentials: 'include' })
}

export async function listInstanceExternalTasks(instanceId: string, engineId?: string): Promise<ProcessInstanceExternalTask[]> {
  const params = engineId ? `?engineId=${encodeURIComponent(engineId)}` : ''
  return fetchList<ProcessInstanceExternalTask>(`/mission-control-api/process-instances/${instanceId}/failed-external-tasks${params}`, undefined, { credentials: 'include' })
}
