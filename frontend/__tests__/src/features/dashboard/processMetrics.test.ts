import { beforeEach, describe, expect, it, vi } from 'vitest'
import { apiClient } from '@src/shared/api/client'
import { processMetrics } from '@src/features/dashboard/processMetrics'

vi.mock('@src/shared/api/client', () => ({ apiClient: { get: vi.fn() } }))
const get = vi.mocked(apiClient.get)
const signal = new AbortController().signal
const completed = { id: 'a', state: 'COMPLETED', startTime: '2026-03-01T00:00:00Z', endTime: '2026-03-01T00:10:00Z' }

describe('Engine process metrics', () => {
  beforeEach(() => get.mockReset())

  it('counts each state once and only times completed instances with valid dates', async () => {
    const items = [completed, { ...completed, id: 'b', endTime: null }, { ...completed, id: 'c', endTime: 'invalid' },
      { id: 'd', state: 'SUSPENDED', hasIncident: true }, { id: 'e', state: 'ACTIVE', hasIncident: true },
      { id: 'f', state: 'INCIDENT' }, { id: 'g', state: 'ACTIVE' }, { id: 'h', state: 'CANCELED' }]
    get.mockResolvedValueOnce({ items, total: items.length })
    await expect(processMetrics('orders', 7, signal)).resolves.toEqual({
      range: expect.objectContaining({ engineId: 'orders', startedAfter: expect.any(String), startedBefore: expect.any(String) }),
      active: 1, incidents: 2, suspended: 1, completed: 3, canceled: 1, total: 8, averageMs: 600000, measured: 1,
    })
    expect(get).toHaveBeenCalledTimes(1)
  })

  it('uses full filtered totals for a large engine and bounds duration sampling', async () => {
    get.mockResolvedValueOnce({ items: [completed], total: 2100 })
      .mockResolvedValueOnce({ items: [{ id: 'active' }], total: 90 })
      .mockResolvedValueOnce({ items: [{ id: 'incident' }], total: 8 })
      .mockResolvedValueOnce({ items: [completed], total: 2000 })
      .mockResolvedValueOnce({ items: Array.from({ length: 100 }, (_, i) => ({ ...completed, id: String(i) })), total: 1700 })
    await expect(processMetrics('orders', 30, signal)).resolves.toEqual({
      range: expect.objectContaining({ engineId: 'orders', startedAfter: expect.any(String), startedBefore: expect.any(String) }),
      active: 82, incidents: 8, suspended: 10, completed: 1700, canceled: 300, total: 2100, averageMs: 600000, measured: 100,
    })
    for (const [url, params, options] of get.mock.calls) {
      expect(url).toBe('/mission-control-api/process-instances')
      expect(params).toMatchObject({ engineId: 'orders', includeTotal: true,
        startedAfter: get.mock.calls[0][1]!.startedAfter, startedBefore: get.mock.calls[0][1]!.startedBefore })
      expect(params!.maxResults).toBeLessThanOrEqual(100)
      expect(options?.signal).toBe(signal)
    }
    expect(get.mock.calls.map(([, params]) => [params?.active, params?.withIncidents, params?.completed, params?.canceled]))
      .toEqual([[true, true, true, true], [true, true, undefined, undefined], [undefined, true, undefined, undefined],
        [undefined, undefined, true, true], [undefined, undefined, true, undefined]])
  })

  it('separates empty data from unavailable or inconsistent totals', async () => {
    get.mockResolvedValueOnce({ items: [], total: 0 })
      .mockRejectedValueOnce(new Error('History unavailable'))
      .mockResolvedValueOnce({ items: [completed], total: 0 })
    await expect(processMetrics('orders', 7, signal)).resolves.toMatchObject({ total: 0, averageMs: null })
    await expect(processMetrics('orders', 7, signal)).rejects.toThrow('History unavailable')
    await expect(processMetrics('orders', 7, signal)).rejects.toThrow('Invalid process totals')
  })
})
