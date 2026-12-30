import { beforeEach, describe, expect, it, vi } from 'vitest'
import { camundaPost } from '@enterpriseglue/shared/services/bpmn-engine-client.js'
import { browseInstances, countInstances } from '../../../../../packages/backend-host/src/modules/mission-control/shared/instance-browse.js'
import type { ProcessInstance, InstanceBrowseRequest } from '@enterpriseglue/shared/schemas/mission-control/process.js'

vi.mock('@enterpriseglue/shared/services/bpmn-engine-client.js', () => ({
  camundaPost: vi.fn(), BpmnEngineOperationError: class extends Error {},
}))
const ctx = { userId: 'u', tenantId: 't', keys: null, scopes: undefined, redact: async (rows: ProcessInstance[]) => rows }
const base: InstanceBrowseRequest = { engineId: 'e', filters: { completed: true } }
const now = Date.now() - 10_000
const post = vi.mocked(camundaPost)
const row = (n: number) => ({
  id: 'pi' + n, startTime: new Date(now - Math.floor(n / 4)).toISOString(),
  endTime: new Date(now - Math.floor(n / 4) + 1).toISOString(),
  processDefinitionId: 'orders:1:def', processDefinitionKey: 'orders', processDefinitionVersion: 1,
  state: n === 1 || n === 2 ? null : 'COMPLETED', deleteReason: n === 1 ? 'canceled' : null,
})
beforeEach(() => {
  post.mockReset().mockImplementation(async (_id, path, f) => {
    expect(path).toContain('/history/process-instance?')
    const offset = Number(new URLSearchParams(path.split('?')[1]).get('firstResult'))
    const start = Math.max(0, now - Date.parse(f.startedBefore)) * 4 + offset
    return Array.from({ length: 100 }, (_, i) => row(start + i))
  })
})
describe('bounded instance browsing', () => {
  it('resumes inside a tie without duplicating matches and keeps a completion without state', async () => {
    const first = await browseInstances(ctx, base)
    expect(first.continuation).toBe('more')
    expect(post).toHaveBeenCalledTimes(1)
    const second = await browseInstances(ctx, { ...base, cursor: first.nextCursor })
    expect([...first.items,...second.items].map(r => r.id)).toEqual(Array.from({ length: 100 }, (_, i) => row(i ? i + 1 : 0).id))
    expect(post).toHaveBeenCalledTimes(2)
    await expect(browseInstances({ ...ctx, userId: 'other' }, { ...base, cursor: first.nextCursor })).rejects.toThrow()
    await expect(browseInstances(ctx, { ...base, cursor: first.nextCursor, filters: { canceled: true } })).rejects.toThrow()
    expect(post).toHaveBeenCalledTimes(2)
  })
  it('stops sparse searches without reporting an empty history', async () => {
    const page = await browseInstances(ctx, { ...base, filters: { completed: true, search: 'unmatched' } })
    expect(page).toMatchObject({ items: [], continuation: 'unknown', nextCursor: expect.any(String) })
    expect(post).toHaveBeenCalledTimes(2)
  })
  it('counts the entire interval independently of page boundaries', async () => {
    post.mockResolvedValue({ count: 2_000_000 })
    expect(await countInstances(ctx, base)).toMatchObject({ count: 2_000_000 })
    for (const [, path, f] of post.mock.calls) {
      expect(path).toEqual('/history/process-instance/count')
      expect(f).not.toHaveProperty('startedAfter')
    }
  })
})

describe('portable history scopes and boundaries', () => {
  const grant = (runtimeTenantId: string) => ({ resourceKey: 'orders', runtimeTenantId })
  const scope = { ...ctx, keys: ['orders'], scopes: [grant('north'), grant('')] }
  const dated = (n: number, days: number, tenantId: string | null = null) => ({
    ...row(n), tenantId, startTime: new Date(now - days * 86_400_000 - n).toISOString(),
  })
  const data = [dated(3, 0), dated(4, 0, 'south'), dated(5, 0, 'north'), dated(6, 70), dated(7, 1111, 'north')]
  beforeEach(() => {
    post.mockImplementation(async (_id, path, f) => {
      const params = new URLSearchParams(path.split('?')[1])
      const offset = Number(params.get('firstResult'))
      const limit = Number(params.get('maxResults'))
      const selected = data.filter(x => (!f.withoutTenantId || !x.tenantId) && (!f.tenantIdIn || f.tenantIdIn.includes(x.tenantId)) &&
        (!f.startedAfter || Date.parse(x.startTime) >= Date.parse(f.startedAfter)) && Date.parse(x.startTime) <= Date.parse(f.startedBefore))
      return (f.sorting[0].sortOrder === 'asc' ? selected.reverse() : selected).slice(offset, offset + limit)
    })
  })

  it.each(['asc', 'desc'] as const)('merges sparse named and tenantless grants %s with bounded progress', async sortOrder => {
    let cursor: string | undefined
    const seen: string[] = []
    for (let turn = 0; turn < 15; turn++) {
      post.mockClear()
      const page = await browseInstances(scope, { ...base, sortOrder, limit: 1, cursor })
      expect(post.mock.calls.length).toBeLessThanOrEqual(2)
      for (const [, , filter] of post.mock.calls) {
        expect(filter.processDefinitionKeyIn).toEqual(['orders'])
        expect(filter.withoutTenantId === true || filter.tenantIdIn?.[0] === 'north').toBe(true)
      }
      seen.push(...page.items.map(r => r.id))
      if (page.continuation === 'end') { cursor = undefined; break }
      expect(page.nextCursor).toBeTruthy()
      cursor = page.nextCursor
    }
    expect(cursor).toBeUndefined()
    const ids = ['pi3', 'pi5', 'pi6', 'pi7']
    expect(seen).toEqual(sortOrder === 'asc' ? ids.reverse() : ids)
  })

  it('emits the first sparse match even if nothing started in the last day', async () => {
    const page = await browseInstances(ctx, { ...base, filters: { completed: true, startedBefore: new Date(now - 2*86_400_000).toISOString() } })
    expect(page.items.map(row => row.id)).toEqual(['pi6'])
    expect(post).toHaveBeenCalledTimes(2)
  })

  it('rejects cursor tampering, expiry, changed grants and removed anchors', async () => {
    const first = await browseInstances(ctx, { ...base, limit: 1 })
    const request = { ...base, cursor: first.nextCursor!, limit: 1 }
    await expect(browseInstances(ctx, { ...request, cursor: request.cursor.slice(0, -6) + 'mutate' })).rejects.toMatchObject({ code: 'invalid_cursor' })
    await expect(browseInstances(scope, request)).rejects.toMatchObject({ code: 'cursor_stale' })
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now + 1_000_000)
    try { await expect(browseInstances(ctx, request)).rejects.toMatchObject({ code: 'cursor_stale' }) }
    finally { clock.mockRestore() }
    post.mockResolvedValue([])
    await expect(browseInstances(ctx, request)).rejects.toMatchObject({ code: 'cursor_stale' })
  })

  it('filters after masking, excludes wrong tenants and keeps long-running instances by finish date', async () => {
    const item = { ...dated(9, 300, 'north'), businessKey: 'hidden', endTime: new Date(now).toISOString() }
    post.mockResolvedValue([item, { ...item, id: 'pi10', tenantId: 'west' }])
    const filters = { completed: true, finishedAfter: new Date(now - 1000).toISOString() }
    const reader = { ...ctx, scopes: [grant('north')], redact: async (rows: ProcessInstance[]) => rows.map(r => ({ ...r, businessKey: '***' })) }
    expect((await browseInstances(reader, { ...base, filters })).items.map(r => r.id)).toEqual(['pi9'])
    expect(post.mock.calls[0]![2]).not.toHaveProperty('startedAfter')
    expect((await browseInstances(reader, { ...base, filters: { ...filters, search: 'hidden' } })).items).toEqual([])
    expect(await countInstances(reader, { engineId: 'e', filters: { ...filters, search: 'hidden' } })).toMatchObject({ kind: 'unavailable' })
  })

  it('retains suspended incidents but drops a concurrent completion from live membership', async () => {
    const incident = { id: 'pi5', definitionId: 'orders:1:def', suspended: true }
    post.mockResolvedValueOnce([3,5].map(n => ({ ...dated(n, 0), endTime: null })))
      .mockResolvedValueOnce([incident]).mockResolvedValueOnce([incident]).mockResolvedValueOnce([])
    const page = await browseInstances(ctx, { ...base, filters: { active: true, withIncidents: true, completed: true } })
    expect(page.items).toMatchObject([{ id: 'pi5', state: 'SUSPENDED', hasIncident: true }])
    expect(post.mock.calls[1]![2].processInstanceIds).toEqual(['pi3', 'pi5'])
  })

  it('can show authorized live rows when no history is recorded', async () => {
    post.mockResolvedValueOnce([]).mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ id: 'live', definitionId: 'orders:1:abc', suspended: false }]).mockResolvedValueOnce([])
    const page = await browseInstances(ctx, { ...base, filters: { active: true, completed: true } })
    expect(page).toMatchObject({ coverage: 'liveOnly', items: [{ id: 'live', startTime: null }] })
  })

  it('counts disjoint classes and rejects a native status breakdown that misses legacy rows', async () => {
    post.mockResolvedValueOnce({ count: 10 }).mockResolvedValueOnce({ count: 2 })
      .mockResolvedValueOnce({ count: 23 }).mockResolvedValueOnce({ count: 23 })
    expect(await countInstances(ctx, { ...base, filters: { active: true, withIncidents: true, completed: true } }))
      .toMatchObject({ kind: 'observed', count: 35 })
    expect(post.mock.calls[1]![2]).toEqual({ suspended: true, withIncident: true })
    post.mockResolvedValueOnce({ count: 301 }).mockResolvedValueOnce({ count: 299 })
      .mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 })
    expect(await countInstances(ctx, base)).toMatchObject({ kind: 'unavailable', reason: 'inconsistent' })
    expect(post.mock.calls.every(([, path]) => path.endsWith('/count'))).toBe(true)
  })
})
