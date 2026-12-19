import { describe, expect, it, vi } from 'vitest'
import { camundaGet } from '@enterpriseglue/shared/services/bpmn-engine-client.js'
import { IncidentGroupQuerySchema } from '@enterpriseglue/shared/schemas/mission-control/process.js'
import { pageIncidentGroups } from '../../../../../packages/backend-host/src/modules/mission-control/shared/incident-groups.js'

vi.mock('@enterpriseglue/shared/services/bpmn-engine-client.js', () => ({ camundaGet: vi.fn() }))

const query = { engineId: 'engine' }
const scopes = [{ resourceKey: 'orders', runtimeTenantId: 'blue' }]

describe('authorized incident groups', () => {
  it('ranks after the last engine page and verifies membership before grouping, filtering and paging', async () => {
    const active = Array.from({ length: 158 }, (_, i) => ({
      id: 'instance-' + i, definitionId: 'orders:2:live', tenantId: i === 157 ? 'foreign' : 'blue',
    }))
    const records = active.map(({ id, tenantId }, index) => ({
      id: 'incident-' + index, processInstanceId: id, processDefinitionId: 'orders:2:live', tenantId,
      incidentTimestamp: new Date(1700000000000 + index * 60000).toISOString(),
      activityId: index < 51 ? 'Validate' : 'Pay', incidentMessage: 'sensitive',
    }))
    records.push({ ...records[0], id: 'duplicate' }, { ...records[1], id: 'another', activityId: 'Notify' },
      { ...records[1], id: 'other-tenant', tenantId: 'foreign', activityId: 'Private' },
      { ...records[0], id: 'other-def', processDefinitionId: 'foreign', activityId: 'Private' })
    vi.mocked(camundaGet).mockImplementation(async (_engine, path, params = {}) => {
      expect(params.maxResults).toBe(100)
      if (path === '/process-instance') {
        expect(params).toMatchObject({ active: true, withIncident: true, tenantIdIn: ['blue'], processDefinitionKey: 'orders' })
        return active.slice(params.firstResult, params.firstResult + params.maxResults)
      }
      expect(path).toBe('/incident')
      expect(params).toMatchObject({ processDefinitionId: 'orders:2:live', sortBy: 'incidentId' })
      return records.slice(params.firstResult, params.firstResult + params.maxResults)
    })
    const page = await pageIncidentGroups('engine', { ...query, maxResults: 1 }, ['orders'], scopes)
    expect(camundaGet).toHaveBeenCalledTimes(4)
    expect(page).toEqual({ total: 3, affected: 157, items: [
      { id: expect.any(String), definitionId: 'orders:2:live', process: 'orders', version: 2, activity: 'Pay', affected: 106, oldest: Date.parse(records[51].incidentTimestamp) },
    ] })
    const groupId = page.items[0].id
    const detail = await pageIncidentGroups('engine', { ...query, groupId, firstResult: 100, maxResults: 10 }, ['orders'], scopes)
    expect(detail.members?.map(item => item.id)).toEqual(active.slice(151, 157).map(item => item.id))
    expect(detail.affected).toBe(106)
    expect(JSON.stringify(detail)).not.toContain('sensitive')
    expect((await pageIncidentGroups('engine', { ...query, order: 'oldest' }, ['orders'], scopes)).items.map(g => g.activity))
      .toEqual(['Validate', 'Notify', 'Pay'])
    expect((await pageIncidentGroups('engine', { ...query, process: 'Ord', activity: 'val', version: 2, minAgeMinutes: 60 }, ['orders'], scopes)).affected).toBe(51)
    expect((await pageIncidentGroups('engine', { ...query, version: 1 }, ['orders'], scopes)).total).toBe(0)
    expect(await pageIncidentGroups('engine', { ...query, groupId }, [], [])).toEqual({ total: 0, affected: 0, items: [], members: [] })
  })

  it('separates versions and runtime tenants, and leaves missing ages unknown', async () => {
    const rows = ['orders:1:a', 'orders:2:a', 'orders:1:b'].map((definitionId, i) => ({
      id: String(i), definitionId, tenantId: definitionId.slice(-1),
    }))
    vi.mocked(camundaGet).mockImplementation(async (_engine, path) => path === '/process-instance' ? rows : [])
    const result = await pageIncidentGroups('engine', query)
    expect(new Set(result.items.map(item => item.id)).size).toBe(3)
    expect(result.items.every(item => item.affected === 1 && !item.oldest)).toBe(true)
    expect((await pageIncidentGroups('engine', { ...query, minAgeMinutes: 60 })).total).toBe(0)
  })

  it('retains the started window on a direct model link and keeps live results independent', async () => {
    const live = ['early', 'current', 'unknown'].map(id => ({ id, definitionId: 'orders:2:live', tenantId: 'blue' }))
    vi.mocked(camundaGet).mockImplementation(async (_engine, path) => {
      if (path === '/process-instance') return live
      if (path === '/history/process-instance') return live.slice(0, 2).map((row, index) => ({
        ...row, startTime: index ? '2026-02-04T00:00:00Z' : '2026-01-31T23:59:59Z',
      }))
      expect(path).toBe('/incident')
      return live.map(row => ({ id: 'incident-' + row.id, processInstanceId: row.id, activityId: 'pay' }))
    })
    const { items: [group] } = await pageIncidentGroups('engine', query, ['orders'], scopes)
    expect(group.affected).toBe(3)
    const filtered = await pageIncidentGroups('engine', { ...query, groupId: group.id,
      startedAfter: '2026-02-01T00:00:00Z', startedBefore: '2026-02-08T00:00:00Z' }, ['orders'], scopes)
    expect(filtered).toMatchObject({ total: 1, affected: 1, items: [{ ...group, affected: 1 }], members: [{ id: 'current' }] })
  })

  it('rejects invalid page, filter, and scope overrides', () => {
    for (const invalid of [{ firstResult: -1 }, { maxResults: 51 }, { version: 0 }, { groupId: 'foo' },
      { startedAfter: 'bad' }, { order: 'random' }, { tenantIdIn: ['foreign'] }]) {
      expect(IncidentGroupQuerySchema.safeParse({ ...query, ...invalid }).success).toBe(false)
    }
  })
})
