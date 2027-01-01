import { describe, expect, it, vi } from 'vitest'
import type { ProcessInstance, InstanceBrowseRequest } from '@enterpriseglue/shared/schemas/mission-control/process.js'
import { getActivityCountsByState } from '../../../packages/backend-host/src/modules/mission-control/shared/mission-control-service.js'
import { browseInstances, countInstances } from '../../../packages/backend-host/src/modules/mission-control/shared/instance-browse.js'

// Opt-in, read-only qualification on a disposable preloaded engine. Only the
// host connection lookup is replaced. HTTP, engine SQL and paging are real.
const fixture = vi.hoisted(() => ({ url: process.env.EG_HISTORY_SCALE_URL, requests: 0 }))
vi.mock('@enterpriseglue/shared/db/data-source.js', () => ({
  getDataSource: async () => ({ getRepository: () => ({ findOneBy: async ({ id }: { id: string }) => {
    if (id !== 'fixture' || !fixture.url || !/^http:\/\/127\.0\.0\.1:\d+\/engine-rest$/.test(fixture.url)) throw Error('Expected local fixture')
    fixture.requests++
    return { id, baseUrl: fixture.url, authType: 'none' }
  } }) }),
}))

const context = { userId: 'reader', tenantId: null, keys: null, redact: async (rows: ProcessInstance[]) => rows }
const base: InstanceBrowseRequest = { engineId: 'fixture', filters: { processDefinitionKey: 'ScaleOrders', completed: true } }
const size = Number(process.env.EG_HISTORY_SCALE_ROWS ?? 2_000_000)
const legacy = process.env.EG_HISTORY_SCALE_LEGACY === 'true'
const id = (n: number) => 'scale-' + String(n).padStart(9, '0')

async function measure<T>(name: string, operation: () => Promise<T>) {
  const started = performance.now()
  const before = fixture.requests
  const result = await operation()
  const calls = fixture.requests - before
  process.stdout.write(JSON.stringify({ name, size, legacy, calls, ms: Math.round(performance.now() - started) }) + '\n')
  expect(calls).toBeLessThanOrEqual(8)
  return result
}

describe.skipIf(!fixture.url)('large process history through Operaton REST', () => {
  it('counts independently, walks through timestamp ties and visits a distant window', async () => {
    expect(size).toBeGreaterThanOrEqual(1_000_000)
    const started = performance.now()
    const [page, total] = await Promise.all([
      measure('first-and-count', () => browseInstances(context, { ...base, filters: { completed: true } })),
      countInstances(context, { ...base, filters: { completed: true } }),
    ])
    process.stdout.write(JSON.stringify({ name: 'scope-total', ...total, ms: Math.round(performance.now() - started) }) + '\n')
    if (total.kind === 'unavailable') {
      expect(legacy ? ['inconsistent', 'timeout'] : ['timeout']).toContain(total.reason)
    } else {
      expect(legacy).toBe(false)
      expect(total.count).toBe(size)
    }
    const second = await measure('next', () => browseInstances(context, { ...base, filters: { completed: true }, cursor: page.nextCursor }))
    expect(page.items).toHaveLength(50)
    expect(second.items).toHaveLength(50)
    expect(page.items[0]?.businessKey).toBe('scale-real')
    expect([...page.items, ...second.items].slice(1).map(r => r.id)).toEqual(Array.from({ length: 99 }, (_, i) => id(i + (legacy ? 2 : 1))))
    const start = Date.parse(page.items[0]!.startTime!)
    const n = Math.floor(size / 8)
    const upper = new Date(start - n * 30000).toISOString()
    const filters = { ...base.filters, startedBefore: upper, startedAfter: new Date(Date.parse(upper) - 12 * 30000).toISOString() }
    const distant = await measure('distant', () => browseInstances(context, { ...base, filters }))
    expect(distant.items[0]?.id).toBe(id(n * 4 - 3))
    expect(await measure('filtered-count', () => countInstances(context, { engineId: 'fixture', filters }))).toMatchObject({ count: 52 })
    const finished = await measure('finished-date', () => browseInstances(context, { ...base, filters: { ...base.filters, finishedBefore: upper } }))
    expect(finished.items[0]?.id).toBe(id(n * 4 + 1))
    const mixed = await measure('mixed', () => browseInstances(context, { engineId: 'fixture', filters: { active: true, withIncidents: true, completed: true } }))
    expect(mixed.items).toHaveLength(50)
    expect(mixed.items.some(r => r.state === 'COMPLETED')).toBe(true)
    if (legacy) {
      expect(mixed.items.some(r => r.id === id(1))).toBe(false)
      const liveKey = mixed.items.find(r => r.state === 'SUSPENDED' && r.hasIncident)?.processDefinitionKey
      expect(liveKey).toBeTruthy()
      const liveRows = mixed.items.filter(r => r.processDefinitionKey === liveKey)
      expect(liveRows).toHaveLength(6)
      expect(liveRows.filter(r => r.state === 'SUSPENDED' && r.hasIncident)).toHaveLength(2)
      expect(liveRows.filter(r => r.state === 'ACTIVE' && r.hasIncident)).toHaveLength(1)
      const liveCount = await measure('incident-overlap-count', () => countInstances(context, {
        engineId: 'fixture', filters: { processDefinitionKey: liveKey, active: true, withIncidents: true, completed: true },
      }))
      expect(liveCount).toMatchObject({ kind: 'observed', count: 6 })
    }
  }, 60_000)
  it('counts all finished rows across the full definition filter', async () => {
    const result = await measure('all-finished', () => countInstances(context, { ...base, filters: { ...base.filters, canceled: true } }))
    expect(result).toMatchObject({ kind: 'exact', count: size })
  }, 60_000)

  it('suppresses over-budget diagram aggregates after a single bounded read', async () => {
    const response = await fetch(fixture.url + '/process-definition?key=ScaleOrders&latestVersion=true')
    expect(response.ok).toBe(true)
    const [definition] = await response.json() as {id: string}[]
    const before = fixture.requests
    const counts = await measure('diagram', () => getActivityCountsByState('fixture', definition!.id,
      { statusMode: 'instance', bounded: 'true' }))
    expect(counts).toMatchObject({ coverage: 'unavailable' })
    expect(counts).not.toHaveProperty('summary')
    expect(fixture.requests - before).toBe(1)
  }, 10_000)

  it.runIf(process.env.EG_HISTORY_SCALE_LOAD === 'true')('serves ten concurrent readers without scanning or dropping matches', async () => {
    for (const [scenario, filters] of [
      ['completed', { completed: true }],
      ['mixed', { active: true, withIncidents: true, completed: true }],
    ] as const) {
      const expected = (await browseInstances(context, { ...base, filters })).items.map(r => r.id)
      expect(expected).toHaveLength(50)
      const times: number[] = []
      const before = fixture.requests
      const results = await Promise.allSettled(Array.from({ length: 10 }, async (_, reader) => {
        for (let i = 0; i < 10; i++) {
          const start = performance.now()
          const page = await browseInstances({ ...context, userId: 'reader-' + reader }, { ...base, filters })
          times.push(performance.now() - start)
          expect(page.items.map(r => r.id)).toEqual(expected)
          expect(page.continuation).toBe('more')
        }
      }))
      times.sort((a, b) => a - b)
      const calls = fixture.requests - before
      const failures = results.filter(r => r.status === 'rejected')
      process.stdout.write(JSON.stringify({ name: 'burst-' + scenario, size, calls, samples: times.length,
        p50: Math.round(times[49]!), p95: Math.round(times[94]!), max: Math.round(times[times.length - 1]!), failedReaders: failures.length }) + '\n')
      expect(failures).toEqual([])
      expect(times.length).toBe(100)
      expect(calls).toBeLessThanOrEqual(300)
    }
  }, 120_000)

  it.runIf(process.env.EG_HISTORY_SCALE_LOAD === 'true')('keeps paging independent when ten readers request the same total', async () => {
    const readers = Array.from({ length: 10 }, (_, i) => ({ ...context, userId: 'reader-' + i }))
    const filters = { active: true, withIncidents: true, completed: true }
    const request = { ...base, filters }
    const before = fixture.requests
    const first = await Promise.all(readers.map(reader => browseInstances(reader, request)))
    for (const page of first) {
      expect(page.items).toHaveLength(50)
      expect(page.nextCursor).toBeTruthy()
    }
    const initialCalls = fixture.requests - before
    const started = performance.now()
    const totals = readers.map(reader => countInstances(reader, request))
    // The engine is still counting for the admitted reader. Rejected requests
    // must finish immediately without contacting it or waiting for the result.
    const declined = await Promise.all(totals.slice(1))
    for (const total of declined) {
      expect(total).toMatchObject({ kind: 'unavailable', reason: 'budget' })
      expect(total).not.toHaveProperty('count')
    }
    const declinedMs = Math.round(performance.now() - started)
    const times: number[] = []
    const second = await Promise.all(readers.map(async (reader, i) => {
      const start = performance.now()
      const page = await browseInstances(reader, { ...request, cursor: first[i]!.nextCursor })
      times.push(performance.now() - start)
      expect(page.items).toHaveLength(50)
      const ids = [...first[i]!.items, ...page.items].map(r => r.id)
      expect(new Set(ids).size).toBe(100)
      return ids
    }))
    for (const ids of second) expect(ids).toEqual(second[0])
    const total = await totals[0]!
    if (total.kind === 'unavailable') {
      expect(legacy ? ['inconsistent', 'timeout'] : ['timeout']).toContain(total.reason)
    } else {
      expect(legacy).toBe(false)
      expect(total.count).toBe(size)
    }
    times.sort((a, b) => a - b)
    process.stdout.write(JSON.stringify({ name: 'manual-total-burst', size, initialCalls, calls: fixture.requests - before,
      readers: times.length, declined: declined.length, declinedMs, total, p50: Math.round(times[4]!), max: Math.round(times[9]!) }) + '\n')
    // A previous timeout or unsupported historic state must not strand the slot.
    const retry = await countInstances(readers[1]!, { ...base, filters: { processDefinitionKey: 'ScaleOrders', active: true, suspended: true, withIncidents: true } })
    expect(retry).toMatchObject({ kind: 'exact', count: 0 })
  }, 30_000)
})
