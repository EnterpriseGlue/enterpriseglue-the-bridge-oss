import { camundaGet, getBatchStatistics } from '@enterpriseglue/shared/services/bpmn-engine-client.js'

import { verifiedSkips } from './effects.js'

// Small batches can leave the runtime collection before EG polls. An end
// timestamp alone also occurs after cancellation. Count successful execution
// jobs for this exact historical definition before reporting completion.
export async function readBatchProgress(engineId: string, id: string) {
  const active = await getBatchStatistics<{
    id: string; totalJobs?: number; remainingJobs?: number; failedJobs?: number; completedJobs?: number
  }>(engineId, id)
  if (active) return { ...active, awaitingMonitor: active.remainingJobs === 0 }
  if (!id || id === '.' || id === '..' || id.startsWith('local-retry-')) return null
  try {
    const historic = await camundaGet<{
      id: string; endTime: string | null; totalJobs: number; batchJobDefinitionId: string
    }>(engineId, '/history/batch/' + encodeURIComponent(id))
    if (historic?.id !== id || !historic.endTime || !Number.isFinite(Date.parse(historic.endTime))
      || !Number.isSafeInteger(historic.totalJobs) || historic.totalJobs < 1
      || typeof historic.batchJobDefinitionId !== 'string' || !historic.batchJobDefinitionId) return null
    const logs = await camundaGet<{ count: number }>(engineId, '/history/job-log/count', {
      jobDefinitionId: historic.batchJobDefinitionId, successLog: true,
    })
    if (!Number.isSafeInteger(logs?.count) || logs.count < 0 || logs.count > historic.totalJobs) return null
    const skippedJobs = logs.count === historic.totalJobs ? 0 : await verifiedSkips(engineId,id)
    if (logs.count + skippedJobs !== historic.totalJobs) return null
    return { id, skippedJobs, awaitingMonitor: false, totalJobs: historic.totalJobs, completedJobs: logs.count, remainingJobs: 0, failedJobs: 0 }
  } catch {
    // Missing, inaccessible or expired history is inconclusive.
    return null
  }
}
