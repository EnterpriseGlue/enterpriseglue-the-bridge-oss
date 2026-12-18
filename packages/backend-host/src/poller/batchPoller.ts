import { backgroundTasks } from '../backgroundTasks.js';
import { getDataSource } from '@enterpriseglue/shared/db/data-source.js'
import { Batch } from '@enterpriseglue/shared/infrastructure/persistence/entities/Batch.js'
import { In } from 'typeorm'
import { readBatchProgress } from '../modules/mission-control/batches/statistics.js'
import { getBatchInfo } from '@enterpriseglue/shared/services/bpmn-engine-client.js'

let timer: ReturnType<typeof setInterval> | null = null
let lastViewerAt: number | null = null
const viewerTtlMs = Number(process.env.BATCH_VIEWER_TTL_MS || 15000)

function hasActiveViewer(now = Date.now()) {
  if (!lastViewerAt) return false
  if (!Number.isFinite(viewerTtlMs) || viewerTtlMs <= 0) return false
  return (now - lastViewerAt) <= viewerTtlMs
}

export async function markBatchPollerViewer(intervalMs = Number(process.env.BATCH_POLL_INTERVAL_MS || 5000)) {
  lastViewerAt = Date.now()
  await startBatchPollerIfActive(intervalMs)
}

export async function startBatchPollerIfActive(intervalMs = Number(process.env.BATCH_POLL_INTERVAL_MS || 5000)) {
  if (timer) return timer
  if (!Number.isFinite(intervalMs) || intervalMs <= 0) return null
  if (!hasActiveViewer()) return null
  try {
    const dataSource = await getDataSource()
    const batchRepo = dataSource.getRepository(Batch)
    const activeCount = await batchRepo.count({
      where: { status: In(['RUNNING', 'PENDING']) },
    })
    if (activeCount === 0) return null
  } catch {
    return null
  }
  return startBatchPoller(intervalMs)
}

export function startBatchPoller(intervalMs = Number(process.env.BATCH_POLL_INTERVAL_MS || 5000)) {
  if (timer) return timer
  if (!Number.isFinite(intervalMs) || intervalMs <= 0) return null
  timer = backgroundTasks.every(async () => {
    try {
      if (!hasActiveViewer()) {
        stopBatchPoller()
        return
      }
      const dataSource = await getDataSource()
      const batchRepo = dataSource.getRepository(Batch)
      // Load active batches directly
      const active = await batchRepo.find({
        where: { status: In(['RUNNING', 'PENDING']) },
      })
      if (active.length === 0) {
        stopBatchPoller()
        return
      }
      const now = Date.now()
      for (const row of active) {
        try {
          // Skip batches without engineId (legacy data)
          if (!row.engineId) continue
          let engine: any = null
          let stats: any = null
          if (!row.camundaBatchId) continue
          try { engine = await getBatchInfo<any>(row.engineId, row.camundaBatchId) } catch { /* use statistics */ }
          stats = await readBatchProgress(row.engineId, row.camundaBatchId)
          if (!stats) continue
          let status = row.status
          let progress = row.progress || 0
          // Prefer engine totals but derive a fallback from stats; never downgrade to 0 if stats missing
          const engTotal = typeof engine?.totalJobs === 'number' ? engine.totalJobs : stats.totalJobs ?? null
          const sCompleted = typeof stats?.completedJobs === 'number' ? stats.completedJobs : undefined
          const sFailed = typeof stats?.failedJobs === 'number' ? stats.failedJobs : undefined
          const skipped = stats.skippedJobs ?? 0
          const sRemaining = typeof stats?.remainingJobs === 'number' ? stats.remainingJobs : undefined
          const completedJobsNum = (sCompleted ?? row.completedJobs ?? 0)
          // Failed executions are already included in remainingJobs.
          const remainingJobsNum = (sRemaining ?? row.remainingJobs ?? null)
          const derivedTotal = (typeof remainingJobsNum === 'number')
            ? (completedJobsNum + remainingJobsNum)
            : null
          const totalJobs = engTotal ?? row.totalJobs ?? derivedTotal ?? 0

          // Progress: use engine total if available; otherwise derive from stats
          if (totalJobs > 0) {
            progress = Math.max(0, Math.min(100, Math.round((completedJobsNum / totalJobs) * 100)))
          } else if (derivedTotal && derivedTotal > 0) {
            progress = Math.max(0, Math.min(100, Math.round((completedJobsNum / derivedTotal) * 100)))
          } else if (remainingJobsNum === 0) {
            // Edge: engine hasn't populated totals but stats say done
            progress = 100
          }

          let completedAt: number | null = row.completedAt || null
          if (!stats.awaitingMonitor && sRemaining === 0 && sFailed === 0 && sCompleted !== undefined &&
            totalJobs > 0 && sCompleted + skipped === totalJobs) {
            status = 'COMPLETED'
            progress = 100
            completedAt = completedAt || now
          } else if (sFailed !== undefined && sFailed > 0 && sRemaining === sFailed) {
            status = 'FAILED'
          } else {
            progress = Math.min(progress, 99)
          }
          // Prepare persisted stats (do not overwrite with zero; on completion, fill missing fields)
          let persistCompleted = (typeof sCompleted === 'number' ? sCompleted : row.completedJobs) ?? null
          let persistFailed = (typeof sFailed === 'number' ? sFailed : row.failedJobs) ?? null
          let persistRemaining = (typeof sRemaining === 'number' ? sRemaining : row.remainingJobs) ?? null
          if (status === 'COMPLETED') {
            // Fill in missing snapshot values based on totals
            const baseTotal = totalJobs || derivedTotal || (typeof row.totalJobs === 'number' ? row.totalJobs : null)
            if (persistFailed == null) persistFailed = 0
            if (persistRemaining == null) persistRemaining = 0
            if (typeof baseTotal === 'number') {
              const computedCompleted = Math.max(0, baseTotal - skipped - (persistFailed || 0) - (persistRemaining || 0))
              const currentCompleted = typeof persistCompleted === 'number' ? persistCompleted : 0
              // Keep the higher of measured or computed to avoid downgrade to 0
              persistCompleted = Math.max(currentCompleted, computedCompleted)
            } else if (persistCompleted == null) {
              persistCompleted = 0
            }
          }
          await batchRepo.update({ id: row.id, status: row.status }, {
            totalJobs: (engTotal ?? derivedTotal ?? row.totalJobs) ?? null,
            jobsCreated: (typeof engine?.jobsCreated === 'number' ? engine.jobsCreated : row.jobsCreated) ?? null,
            completedJobs: persistCompleted,
            failedJobs: persistFailed,
            remainingJobs: persistRemaining,
            invocationsPerBatchJob: engine?.invocationsPerBatchJob ?? row.invocationsPerBatchJob ?? null,
            seedJobDefinitionId: engine?.seedJobDefinitionId ?? row.seedJobDefinitionId ?? null,
            monitorJobDefinitionId: engine?.monitorJobDefinitionId ?? row.monitorJobDefinitionId ?? null,
            batchJobDefinitionId: engine?.batchJobDefinitionId ?? row.batchJobDefinitionId ?? null,
            status,
            progress,
            updatedAt: now,
            completedAt,
          })
        } catch (e) {
          // swallow; will retry next iteration
        }
      }
    } catch {
      // swallow poller errors; avoid crashing
    }
  }, intervalMs)
  return timer
}

export function stopBatchPoller() {
  if (timer) backgroundTasks.cancel(timer)
  timer = null
}
