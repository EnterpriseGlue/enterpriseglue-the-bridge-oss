import { afterEach, describe, expect, it, vi } from 'vitest'
import { markBatchPollerViewer, stopBatchPoller } from '../../../packages/backend-host/src/poller/batchPoller.js'
import { readBatchProgress } from '@modules/mission-control/batches/statistics.js'

const { repo } = vi.hoisted(() => ({
  repo: { count: vi.fn(), find: vi.fn(), update: vi.fn() },
}))
vi.mock('@enterpriseglue/shared/db/data-source.js', () => ({
  getDataSource: async () => ({ getRepository: () => repo }),
}))
vi.mock('@enterpriseglue/shared/services/bpmn-engine-client.js', () => ({ getBatchInfo: async () => null }))
vi.mock('@modules/mission-control/batches/statistics.js', () => ({ readBatchProgress: vi.fn() }))

describe('tracking reconciliation', () => {
  afterEach(() => {
    stopBatchPoller()
    vi.useRealTimers()
    vi.clearAllMocks()
  })
  it.each([
    [true, 0, 'RUNNING', 99],
    [false, 0, 'COMPLETED', 100],
    [false, 1, 'COMPLETED', 100],
  ] as const)('requires monitor confirmation and keeps skipped work out of successful jobs (%s, %i)', async (awaitingMonitor, skippedJobs, status, progress) => {
    vi.useFakeTimers()
    repo.count.mockResolvedValue(1)
    repo.find.mockResolvedValue([{id:'record',engineId:'engine',camundaBatchId:'native',status:'RUNNING'}])
    const completedJobs = 4 - skippedJobs
    vi.mocked(readBatchProgress).mockResolvedValue({
      id:'native', totalJobs:4, completedJobs, remainingJobs:0, failedJobs:0, awaitingMonitor, skippedJobs,
    })
    await markBatchPollerViewer(100)
    await vi.advanceTimersByTimeAsync(100)
    expect(repo.update).toHaveBeenCalledWith({id:'record',status:'RUNNING'},expect.objectContaining({status,progress,completedJobs}))
  })
})
