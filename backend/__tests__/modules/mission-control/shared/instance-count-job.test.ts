import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AppError } from '@enterpriseglue/shared/middleware/errorHandler.js'
import { getDataSource } from '@enterpriseglue/shared/db/data-source.js'
import { countInstances } from '@modules/mission-control/shared/instance-browse.js'
import { dispatchInstanceCount } from '@modules/mission-control/shared/instance-count-job.js'
import type { BrowseContext } from '@modules/mission-control/shared/instance-scope.js'

vi.mock('@enterpriseglue/shared/db/data-source.js', () => ({ getDataSource: vi.fn() }))
vi.mock('@modules/mission-control/shared/instance-browse.js', () => ({ countInstances: vi.fn() }))

const reader: BrowseContext = {
  userId: 'ana', tenantId: 'team', keys: ['orders'], scopes: [{ resourceKey: 'orders', runtimeTenantId: 'east' }],
  redact: async rows => rows,
}
const request = { engineId: 'one', background: true, filters: { completed: true } }
const result = { kind: 'exact' as const, count: 10_000_000, countedAt: new Date().toISOString() }
const measure = vi.mocked(countInstances)
type Row = { id: string, engineId: string, createdAt: number, payload: string }
const records = new Map<string, Row>()
const repo = {
  async findOneBy(where: Row) {
    const row = records.get(where.id)
    return row?.engineId === where.engineId ? row : null
  },
  async insert(row: Row) {
    if (records.has(row.id)) throw new Error('conflicting primary key')
    records.set(row.id, row)
  },
  async delete(where: Row) {
    if (records.get(where.id)?.createdAt === where.createdAt) records.delete(where.id)
  },
}
function hold() {
  let finish!: (value: typeof result) => void
  measure.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  return () => finish(result)
}
const tick = () => new Promise(resolve => setImmediate(resolve))

describe('distributed process count admission', () => {
  beforeEach(() => {
    records.clear()
    vi.mocked(getDataSource).mockResolvedValue({ getRepository: () => repo } as any)
    measure.mockReset().mockResolvedValue(result)
  })
  afterEach(() => { vi.restoreAllMocks() })

  it('detaches from the HTTP response, admits one worker and rechecks every polling scope', async () => {
    const finish = hold()
    const caller = new AbortController()
    const jobs = await Promise.all(Array.from({ length: 10 }, (_, i) =>
      dispatchInstanceCount({ ...reader, userId: i ? 'reader-' + i : reader.userId, signal: caller.signal }, request)))
    caller.abort()
    const accepted = jobs[0]!
    if (accepted.kind !== 'pending') throw new Error('expected a count job')
    expect(jobs.slice(1)).toEqual(Array(9).fill({ kind: 'waiting' }))
    const poll = { ...request, jobId: accepted.jobId }
    expect(await dispatchInstanceCount(reader, request)).toEqual(accepted)
    expect(await dispatchInstanceCount(reader, poll)).toEqual(accepted)
    expect(await dispatchInstanceCount(reader, { ...request, background: false })).toMatchObject({ reason: 'budget' })
    expect(measure).toHaveBeenCalledTimes(1)
    expect(measure.mock.calls[0]![0].signal).toBeUndefined()
    expect(measure.mock.calls[0]![0].redact).not.toBe(reader.redact)
    expect((await dispatchInstanceCount(reader, { ...request, engineId: 'two' })).kind).toBe('pending')
    finish()
    await tick()
    expect(await dispatchInstanceCount(reader, poll)).toEqual(result)
    for (const change of [{ userId: 'other' }, { tenantId: 'other' }, { keys: [] },
      { scopes: [{ resourceKey: 'orders', runtimeTenantId: 'west' }] }]) {
      await expect(dispatchInstanceCount({ ...reader, ...change }, poll)).rejects.toMatchObject({ statusCode: 404 })
    }
    await expect(dispatchInstanceCount(reader, { ...poll, filters: { completed: false } })).rejects.toMatchObject({ statusCode: 404 })
    await expect(dispatchInstanceCount(reader, { ...poll, engineId: 'two' })).rejects.toMatchObject({ statusCode: 404 })
    expect(measure).toHaveBeenCalledTimes(2)
    expect([...records.values()].map(row => row.payload).join('')).not.toMatch(/orders|10000000|east/)
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 121_000)
    await expect(dispatchInstanceCount(reader, poll)).rejects.toMatchObject({ statusCode: 404 })
  })

  it('recovers abandoned leases without letting a late owner remove or overwrite its successor', async () => {
    const old = hold()
    const next = hold()
    const first = await dispatchInstanceCount(reader, request)
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 61_000)
    const second = await dispatchInstanceCount(reader, request)
    expect(second).not.toEqual(first)
    old()
    await tick()
    expect(await dispatchInstanceCount(reader, request)).toEqual(second)
    next()
    await tick()
    if (second.kind !== 'pending' || first.kind !== 'pending') throw new Error('missing job')
    await expect(dispatchInstanceCount(reader, { ...request, jobId: first.jobId })).rejects.toMatchObject({ statusCode: 404 })
    expect(await dispatchInstanceCount(reader, { ...request, jobId: second.jobId })).toEqual(result)
  })

  it('preserves upstream denials and releases the engine on failure', async () => {
    measure.mockRejectedValueOnce(new AppError('ENGINE_OPERATION_REJECTED', 'private', 502, { engineStatus: 403 }))
    const job = await dispatchInstanceCount(reader, request)
    if (job.kind !== 'pending') throw new Error('missing job')
    await tick()
    await expect(dispatchInstanceCount(reader, { ...request, jobId: job.jobId })).rejects.toMatchObject({
      code: 'ENGINE_OPERATION_REJECTED', details: { engineStatus: 403 },
    })
    expect(await dispatchInstanceCount(reader, { ...request, background: false })).toEqual(result)
  })

  it.each([{ code: '23505' }, { code: 'ER_DUP_ENTRY' }, { code: 'ORA-00001' }, { number: 2627 }, { code: 6 }])(
    'lets a losing caller retry if the winning lease already closed (%j)', async driverError => {
      vi.spyOn(repo, 'insert').mockRejectedValueOnce({ driverError })
      expect(await dispatchInstanceCount(reader, request)).toEqual({ kind: 'waiting' })
      expect(measure).not.toHaveBeenCalled()
    })

  it('does not count without a working shared lease store', async () => {
    vi.spyOn(repo, 'insert').mockRejectedValueOnce(new Error('database offline'))
    await expect(dispatchInstanceCount(reader, request)).rejects.toThrow('database offline')
    expect(measure).not.toHaveBeenCalled()
  })
})
