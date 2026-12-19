import { beforeEach, describe, expect, it, vi } from 'vitest'
import { readBatchProgress } from '@modules/mission-control/batches/statistics.js'
import { camundaGet, getBatchStatistics } from '@enterpriseglue/shared/services/bpmn-engine-client.js'

vi.mock('@enterpriseglue/shared/services/bpmn-engine-client.js', () => ({
  camundaGet: vi.fn(), getBatchStatistics: vi.fn(),
}))

const ended = { id: 'one', totalJobs: 4, endTime: '2026-12-17T14:00:00Z', batchJobDefinitionId: 'execution' }

describe('batch reconciliation', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    vi.mocked(getBatchStatistics).mockResolvedValue(null)
  })
  it('only confirms a finished batch with matching execution evidence', async () => {
    vi.mocked(camundaGet).mockResolvedValueOnce(ended).mockResolvedValueOnce({ count: 4 })
    expect(await readBatchProgress('engine', 'one')).toMatchObject({ remainingJobs: 0, completedJobs: 4 })
    expect(camundaGet).toHaveBeenLastCalledWith('engine', '/history/job-log/count', {
      jobDefinitionId: 'execution', successLog: true,
    })
  })
  it.each([{ ...ended, id: 'other' }, { ...ended, endTime: null }, ended])(
    'keeps missing, canceled or inconsistent progress unknown', async row => {
      vi.mocked(camundaGet).mockResolvedValueOnce(row).mockResolvedValueOnce({ count: 3 })
      expect(await readBatchProgress('engine', 'one')).toBeNull()
    })
})
