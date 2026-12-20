import { describe, expect, it, vi } from 'vitest'
import { camundaGet } from '@enterpriseglue/shared/services/bpmn-engine-client.js'
import { ProcessOverviewQuerySchema } from '@enterpriseglue/shared/schemas/mission-control/process.js'
import { processOverview } from '../../../../../packages/backend-host/src/modules/mission-control/shared/process-overview.js'

vi.mock('@enterpriseglue/shared/services/bpmn-engine-client.js', () => ({ camundaGet: vi.fn() }))

const start = Date.parse('2026-01-01T00:00:00Z')
const day = 86_400_000
const iso = (offset: number) => new Date(start + offset).toISOString()
const scopes = [{ resourceKey: 'orders', runtimeTenantId: 'blue' }]

describe('authorized process overview', () => {
  it('counts each visible instance once, including inclusive endpoints and an internal boundary', async () => {
    const live = ['active', 'incident', 'suspended', 'hidden'].map((id, i) => ({
      id, suspended: i === 2, definitionId: 'orders:2:live', tenantId: i === 3 ? 'foreign' : 'blue', startTime: iso(i * day),
    }))
    const history = [3 * day, 4 * day, 5 * day, 7 * day, -1, 7 * day + 1].map((time, i) => ({
      id: 'finished-' + i, processDefinitionId: 'orders:2:live', processDefinitionKey: 'orders',
      tenantId: 'blue', startTime: iso(time), endTime: [iso(time + 60_000), null, 'invalid'][i],
      state: i === 3 ? 'EXTERNALLY_TERMINATED' : 'COMPLETED',
    }))
    vi.mocked(camundaGet).mockImplementation(async (_engine, path, params = {}) => {
      expect(params.tenantIdIn).toEqual(['blue'])
      if (params.processInstanceIds) {
        return live.filter(row => params.processInstanceIds.split(',').includes(row.id) &&
          (path === '/history/process-instance' || row.id !== 'active'))
      }
      expect(params.processDefinitionKey).toBe('orders')
      if (path === '/process-instance') return live.filter(row => row.suspended === params.suspended)
      expect(path).toBe('/history/process-instance')
      expect(Date.parse(params.startedAfter)).toBe(start - 1)
      expect(Date.parse(params.startedBefore)).toBe(start + 7 * day + 1)
      return history
    })
    expect(await processOverview('engine', '7', ['orders'], scopes, start + 7 * day)).toEqual({
      startedAfter: iso(0), startedBefore: iso(7 * day), starts: [1, 1, 1, 1, 1, 1, 1],
      active: 1, incidents: 1, suspended: 1, completed: 3, canceled: 1, measured: 1, averageMs: 60_000,
    })
  })

  it('uses the full filtered collection but samples only the latest 100 completions across engine pages', async () => {
    const history = Array.from({ length: 154 }, (_, i) => ({
      id: 'h-' + i, processDefinitionId: 'orders:2:live', processDefinitionKey: 'orders',
      startTime: iso(i * 1000), endTime: iso(i * 1000 + (i < 54 ? 20000 : 1000)), tenantId: i === 153 ? 'foreign' : 'blue',
    }))
    vi.mocked(camundaGet).mockImplementation(async (_engine, path, params = {}) => {
      expect(params.maxResults).toBe(100)
      return path === '/process-instance' ? [] : history.slice(params.firstResult, params.firstResult + params.maxResults)
    })
    expect(await processOverview('engine', '30', ['orders', 'orders'], scopes, start + 30 * day))
      .toMatchObject({ starts: [153, 0, 0, 0, 0, 0], completed: 153, measured: 100, averageMs: 1190 })
  })

  it('fails closed with no authorized keys and rejects arbitrary windows or tenant selectors', async () => {
    vi.mocked(camundaGet).mockClear()
    expect(await processOverview('engine', '90', [], [], start + 90 * day))
      .toMatchObject({ starts: Array(9).fill(0), measured: 0, averageMs: null })
    expect(camundaGet).not.toHaveBeenCalled()
    for (const params of [{ days: '1' }, { days: '30', tenantIdIn: ['private'] }, { days: '90', processDefinitionKey: 'foreign' }]) {
      expect(ProcessOverviewQuerySchema.safeParse({ engineId: 'engine', ...params }).success).toBe(false)
    }
  })
})
