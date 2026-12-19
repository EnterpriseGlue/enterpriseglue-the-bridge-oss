import { beforeEach, describe, expect, it, vi } from 'vitest'
import { apiClient } from '@src/shared/api/client'
import { processMetrics } from '@src/features/dashboard/processMetrics'

vi.mock('@src/shared/api/client', () => ({ apiClient: { get: vi.fn() } }))
const get = vi.mocked(apiClient.get)
const signal = new AbortController().signal
const empty = {
  startedAfter: '2026-01-01T00:00:00.000Z', startedBefore: '2026-01-08T00:00:00.000Z',
  starts: [0, 0, 0, 0, 0, 0, 0], active: 0, incidents: 0, suspended: 0, completed: 0, canceled: 0, measured: 0, averageMs: null,
}

describe('Engine process metrics', () => {
  beforeEach(() => get.mockReset())

  it.each([[7, 7], [30, 6], [90, 9]] as const)('uses contiguous inclusive drill-down ranges for %d days', async (days, count) => {
    const startedBefore = new Date(Date.parse(empty.startedAfter) + days * 86_400_000).toISOString()
    const starts = Array(count).fill(0)
    starts[0] = 500
    starts[count - 1] = 1600
    get.mockResolvedValueOnce({ ...empty, starts, startedBefore, active: 82, incidents: 8, suspended: 10,
      completed: 1700, canceled: 300, measured: 100, averageMs: 600000 })
    const data = await processMetrics('orders', days, signal)
    expect(data).toMatchObject({ total: 2100, measured: 100, averageMs: 600000,
      range: { engineId: 'orders', startedAfter: empty.startedAfter, startedBefore } })
    expect(data.buckets.map(item => item.count)).toEqual(starts)
    expect(data.buckets[0].startedAfter).toBe(empty.startedAfter)
    expect(data.buckets[count - 1].startedBefore).toBe(startedBefore)
    for (let i = 1; i < count; i++) {
      expect(Date.parse(data.buckets[i].startedAfter)).toBe(Date.parse(data.buckets[i - 1].startedBefore) + 1)
    }
    expect(get).toHaveBeenCalledTimes(1)
    expect(get).toHaveBeenCalledWith('/mission-control-api/process-overview', { engineId: 'orders', days }, { signal })
  })

  it('separates empty data from unavailable, inconsistent or stale totals', async () => {
    get.mockResolvedValueOnce(empty).mockRejectedValueOnce(new Error('History unavailable'))
    await expect(processMetrics('orders', 7, signal)).resolves.toMatchObject({ total: 0, averageMs: null })
    await expect(processMetrics('orders', 7, signal)).rejects.toThrow('History unavailable')
    for (const invalid of [{ completed: 1 }, { measured: 1 }, { averageMs: 1 }, { starts: Array(6).fill(0) },
      { startedBefore: '2026-02-01T00:00:00.000Z' }]) {
      get.mockResolvedValueOnce({ ...empty, ...invalid })
      await expect(processMetrics('orders', 7, signal)).rejects.toThrow('Inconsistent process overview')
    }
  })
})
