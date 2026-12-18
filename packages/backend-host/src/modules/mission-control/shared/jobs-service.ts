/**
 * Mission Control jobs service
 */

import { Errors } from '@enterpriseglue/shared/middleware/errorHandler.js'
import {
  getJobs,
  getJob,
  executeJob,
  setJobRetries,
  setJobSuspensionState,
  getJobDefinitions,
  setJobDefinitionRetries,
  setJobDefinitionSuspensionState,
} from '@enterpriseglue/shared/services/bpmn-engine-client.js'
export { filterRuntimeItemsByProcessDefinitionKeys } from './runtime-resource-filter.js'

export async function listJobs(engineId: string, params: any) {
  return getJobs<any[]>(engineId, params)
}

export async function getJobById(engineId: string, id: string) {
  return getJob<any>(engineId, id)
}

// An engine-wide grant to operate process jobs must never authorize cleanup
// workers. These and other engine jobs have no owning process definition.
async function assertProcessJob(engineId: string, id: string) {
  const job = await getJob<{ id: string; processDefinitionId?: string; batchId?: string }>(engineId, id)
  if (job?.id !== id || !job.processDefinitionId || job.batchId) {
    throw Errors.forbidden('Use the dedicated workflow for engine maintenance and batch jobs')
  }
}

export async function executeJobById(engineId: string, id: string) {
  await assertProcessJob(engineId, id)
  return executeJob(engineId, id)
}

export async function setJobRetriesById(engineId: string, id: string, body: any) {
  await assertProcessJob(engineId, id)
  return setJobRetries(engineId, id, body)
}

export async function setJobSuspensionStateById(engineId: string, id: string, body: any) {
  await assertProcessJob(engineId, id)
  return setJobSuspensionState(engineId, id, body)
}

export async function listJobDefinitions(engineId: string, params: any) {
  return getJobDefinitions<any[]>(engineId, params)
}

export async function setJobDefinitionRetriesById(engineId: string, id: string, body: any) {
  return setJobDefinitionRetries(engineId, id, body)
}

export async function setJobDefinitionSuspensionStateById(engineId: string, id: string, body: any) {
  return setJobDefinitionSuspensionState(engineId, id, body)
}
