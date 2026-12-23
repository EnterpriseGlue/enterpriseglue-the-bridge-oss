import { bindBinaryReads, variableViewOptions } from '../../shared/api/variableView.js'
import { validateNumericVariableValue } from '../components/variableValues.js'
import { apiClient } from '../../../../shared/api/client.js'
import { fetchList } from '../../../../shared/api/fetchList.js';
export { fetchProcessDefinitionXml } from '../../shared/api/definitions.js'
import type {
  ActivityInstance,
  ProcessInstanceVariablesModifyRequest,
  ProcessInstanceRetryRequest,
  Variables,
  ProcessInstanceDetail as SharedProcessInstanceDetail,
  RuntimeActivityInstanceTree,
} from '@enterpriseglue/shared/schemas/mission-control/process.js'
import type { HistoricVariableInstance, VariableHistoryEntry } from '@enterpriseglue/shared/schemas/mission-control/history.js'
import type {
  ProcessDefinition,
  ExecutionDetails,
  Incident,
  Job,
  ExternalTask,
} from '../components/types.js'

// Types
export type ProcessInstanceDetail = SharedProcessInstanceDetail

const withEngineId = (path: string, engineId?: string) => {
  if (!engineId) return path
  const joiner = path.includes('?') ? '&' : '?'
  return `${path}${joiner}engineId=${encodeURIComponent(engineId)}`
}

// API Functions
export async function getProcessInstance(instanceId: string, engineId?: string): Promise<ProcessInstanceDetail> {
  return apiClient.get<ProcessInstanceDetail>(withEngineId(`/mission-control-api/process-instances/${instanceId}?includeActionDecisions=true`, engineId), undefined, { credentials: 'include' })
}

export async function getProcessInstanceVariables(instanceId: string, engineId?: string, signal?: AbortSignal): Promise<Variables> {
  const url = withEngineId(`/mission-control-api/process-instances/${instanceId}/variables`, engineId)
  const data = await apiClient.get<Variables>(url, undefined, signal ? { ...variableViewOptions, signal } : variableViewOptions)
  return bindBinaryReads(url, data)
}

export async function modifyProcessInstanceVariables(instanceId: string, body: ProcessInstanceVariablesModifyRequest): Promise<void> {
  // UI callers keep parsed JSON for editing and optimistic state. Serialize at
  // this shared write boundary so edit, add and bulk upload cannot diverge.
  const modifications = Object.fromEntries(Object.entries(body.modifications).map(([name, input]) => {
    // The API record parser excludes this reserved key. Reject the whole UI
    // write explicitly instead of reporting success after silently dropping it.
    if (name === '__proto__') throw new Error("Variable name '__proto__' is not supported")
    if (input && typeof input === 'object' && !Array.isArray(input)) {
      const variable = input as Record<string, unknown>
      validateNumericVariableValue(variable.value, String(variable.type))
      if (variable.type === 'Json' && Object.prototype.hasOwnProperty.call(variable, 'value')) {
        const value = JSON.stringify(variable.value, (_key, item) => {
          if (typeof item === 'number' && !Number.isFinite(item)) throw new Error('JSON variable numbers must be finite')
          return item
        })
        if (value === undefined) throw new Error('JSON variable value is required')
        return [name, { ...variable, value }]
      }
    }
    return [name, input]
  }))
  await apiClient.post<void>(`/mission-control-api/process-instances/${instanceId}/variables`, { ...body, modifications }, { credentials: 'include' })
}

export async function retryProcessInstance(instanceId: string, body: ProcessInstanceRetryRequest): Promise<void> {
  await apiClient.post<void>(`/mission-control-api/process-instances/${instanceId}/retry`, body, { credentials: 'include' })
}

export async function getProcessInstanceVariableHistory(instanceId: string, variableInstanceId: string, engineId?: string, signal?: AbortSignal): Promise<VariableHistoryEntry[]> {
  const url = withEngineId(`/mission-control-api/process-instances/${instanceId}/variable-history?variableInstanceId=${encodeURIComponent(variableInstanceId)}`, engineId)
  const data = await fetchList<VariableHistoryEntry>(url, undefined, signal ? { ...variableViewOptions, signal } : variableViewOptions)
  return bindBinaryReads(url, data)
}

export async function getProcessInstanceActivityHistory(instanceId: string, engineId?: string): Promise<ActivityInstance[]> {
  return fetchList<ActivityInstance>(withEngineId(`/mission-control-api/process-instances/${instanceId}/history/activity-instances`, engineId), undefined, { credentials: 'include' })
}

export async function getProcessInstanceActivityTree(instanceId: string, engineId?: string): Promise<RuntimeActivityInstanceTree> {
  return apiClient.get<RuntimeActivityInstanceTree>(withEngineId(`/mission-control-api/process-instances/${instanceId}/activity-instances`, engineId), undefined, { credentials: 'include' })
}

export async function getProcessInstanceExecutionDetails(
  instanceId: string,
  params: {
    activityInstanceId: string
    executionId?: string | null
    taskId?: string | null
  },
  engineId?: string
): Promise<ExecutionDetails> {
  const searchParams = new URLSearchParams()
  searchParams.set('activityInstanceId', params.activityInstanceId)
  if (params.executionId) searchParams.set('executionId', params.executionId)
  if (params.taskId) searchParams.set('taskId', params.taskId)
  const basePath = `/mission-control-api/process-instances/${instanceId}/execution-details?${searchParams.toString()}`
  const url = withEngineId(basePath, engineId)
  const data = await apiClient.get<ExecutionDetails>(url, undefined, variableViewOptions)
  return bindBinaryReads(url, data, true)
}

export async function getProcessInstanceIncidents(instanceId: string, engineId?: string): Promise<Incident[]> {
  return fetchList<Incident>(withEngineId(`/mission-control-api/process-instances/${instanceId}/incidents`, engineId), undefined, { credentials: 'include' })
}

export async function getProcessInstanceJobs(instanceId: string, engineId?: string): Promise<Job[]> {
  return fetchList<Job>(withEngineId(`/mission-control-api/process-instances/${instanceId}/jobs`, engineId), undefined, { credentials: 'include' })
}

export async function getProcessInstanceExternalTasks(instanceId: string, engineId?: string): Promise<ExternalTask[]> {
  return fetchList<ExternalTask>(withEngineId(`/mission-control-api/process-instances/${instanceId}/failed-external-tasks`, engineId), undefined, { credentials: 'include' })
}

// Historical data
export async function getHistoricalProcessInstance(instanceId: string, engineId?: string): Promise<ProcessInstanceDetail> {
  return apiClient.get<ProcessInstanceDetail>(withEngineId(`/mission-control-api/history/process-instances/${instanceId}`, engineId), undefined, { credentials: 'include' })
}

export async function getHistoricalVariableInstances(instanceId: string, engineId?: string, signal?: AbortSignal): Promise<HistoricVariableInstance[]> {
  const url = withEngineId(`/mission-control-api/history/variable-instances?processInstanceId=${encodeURIComponent(instanceId)}`, engineId)
  const data = await fetchList<HistoricVariableInstance>(url, undefined, signal ? { ...variableViewOptions, signal } : variableViewOptions)
  return bindBinaryReads(url, data)
}

export async function listProcessDefinitions(engineId?: string): Promise<ProcessDefinition[]> {
  const params = new URLSearchParams()
  if (engineId) params.set('engineId', engineId)
  return fetchList<ProcessDefinition>(`/mission-control-api/process-definitions?${params}`, undefined, { credentials: 'include' })
}
