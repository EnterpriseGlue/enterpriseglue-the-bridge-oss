import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { config } from '@enterpriseglue/shared/config/index.js'
import * as logging from '@enterpriseglue/shared/config/logging.js'
import { getDataSource } from '@enterpriseglue/shared/db/data-source.js'
import { AppError } from '@enterpriseglue/shared/middleware/errorHandler.js'
import type { ProcessInstance } from '@enterpriseglue/shared/schemas/mission-control/process.js'
import { BpmnEngineOperationError, camundaGet, camundaPost } from '@enterpriseglue/shared/services/bpmn-engine-client.js'
import { runWithLogContext } from '@enterpriseglue/shared/utils/structuredLogger.js'
import { browseInstances } from '@modules/mission-control/shared/instance-browse.js'
import { dispatchInstanceCount } from '@modules/mission-control/shared/instance-count-job.js'
import { HISTORY, RUNTIME, RequestBudget } from '@modules/mission-control/shared/instance-scope.js'

vi.mock('@enterpriseglue/shared/db/data-source.js', () => ({ getDataSource: vi.fn() }))
vi.mock('@enterpriseglue/shared/services/bpmn-engine-client.js', async original => ({
  ...await original<typeof import('@enterpriseglue/shared/services/bpmn-engine-client.js')>(),
  camundaGet: vi.fn(), camundaPost: vi.fn(),
}))

const engineId = 'private-engine'
const ctx = { userId: 'private-reader', tenantId: 'private-tenant', keys: null, redact: async (rows: ProcessInstance[]) => rows }
const get = vi.mocked(camundaGet)
const post = vi.mocked(camundaPost)
const lines: string[] = []
const json = () => lines.map(line => JSON.parse(line))
const tick = () => new Promise(resolve => setImmediate(resolve))

function configure(format = 'json', level = 'debug') {
  vi.spyOn(logging, 'getLoggingConfig').mockReturnValue(logging.readLoggingConfig({
    EG_LOG_FORMAT: format, EG_LOG_LEVEL: 'warn', EG_LOGGER_LEVELS: 'mission-control:' + level,
  }))
}

describe('instance diagnostics', () => {
  const originalMethod = config.mcRuntimeQueryMethod
  beforeEach(() => {
    lines.length = 0
    for (const method of ['debug', 'log', 'info', 'warn', 'error'] as const) {
      vi.spyOn(console, method).mockImplementation((...args) => { lines.push(args.join(' ')) })
    }
    config.mcRuntimeQueryMethod = 'GET'
    configure()
    get.mockReset()
    post.mockReset()
    const rows = new Map<string, { id: string }>()
    vi.mocked(getDataSource).mockResolvedValue({ getRepository: () => ({
      findOneBy: async ({ id }: { id: string }) => rows.get(id),
      insert: async (row: { id: string }) => rows.set(row.id, row),
      delete: async ({ id }: { id: string }) => rows.delete(id),
    }) } as any)
  })
  afterEach(() => {
    config.mcRuntimeQueryMethod = originalMethod
    vi.restoreAllMocks()
    expect(lines.join('\n')).not.toMatch(/private-|firstResult|maxResults|Authorization|Bearer |password|https?:|9876543210|v2:/)
  })

  it('correlates timed reads and page decisions without recording rows, filters or cursors', async () => {
    const now = Date.now() - 10_000
    post.mockImplementation(async () => [1, 2].map(n => ({
      id: 'private-instance-' + n, businessKey: 'private-business', processDefinitionKey: 'private-orders',
      processDefinitionId: 'private-orders:1:private-def', state: 'COMPLETED', tenantId: 'private-tenant',
      startTime: new Date(now - n).toISOString(), endTime: new Date(now).toISOString(),
    })))
    const query = { engineId, filters: {
      completed: true, search: 'private-business', startedAfter: new Date(now - 1000).toISOString(),
    }, limit: 1 }
    await runWithLogContext({ requestId: 'test-request' }, async () => {
      const first = await browseInstances(ctx, query)
      expect(first.nextCursor).toBeTruthy()
      await browseInstances(ctx, { ...query, cursor: first.nextCursor })
      await expect(browseInstances(ctx, { ...query, cursor: 'private-cursor' })).rejects.toMatchObject({ code: 'invalid_cursor' })
    })
    expect(json().filter(r => r.page).map(r => r.page)).toEqual([
      { position: 'first', continuation: 'more', live_only: false },
      { position: 'next', continuation: 'end', live_only: false },
      { position: 'next' },
    ])
    expect(json().pop().event.code).toBe('invalid_cursor')
    expect(json()[0].engine).toEqual({ method: 'POST', endpoint: HISTORY })
    for (const entry of json()) {
      expect(entry).toMatchObject({ log: { level: 'debug', logger: 'mission-control' }, request: { id: 'test-request' } })
      expect(Number.isSafeInteger(entry.event.duration)).toBe(true)
      expect(entry.event.duration).toBeGreaterThanOrEqual(0)
    }
  })

  it('traces admission, waiting, running and retrieval without the ticket, binding or total', async () => {
    const query = { engineId, background: true, filters: { active: true, suspended: true, withIncidents: true } }
    let finish!: () => void
    get.mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve({ count: 9876543210 }) }))
    const job = await runWithLogContext({ requestId: 'test-start' }, () => dispatchInstanceCount(ctx, query))
    if (job.kind !== 'pending') throw new Error('expected a pending job')
    const poll = { ...query, jobId: job.jobId }
    await dispatchInstanceCount({ ...ctx, userId: 'private-other' }, query)
    await dispatchInstanceCount(ctx, poll)
    finish()
    await tick()
    expect(await dispatchInstanceCount(ctx, poll)).toMatchObject({ count: 9876543210 })
    await expect(dispatchInstanceCount({ ...ctx, userId: 'private-other' }, poll)).rejects.toMatchObject({ statusCode: 404 })
    expect(lines.join('')).not.toContain(job.jobId)
    expect(json().filter(r => r.count).map(r => r.count)).toEqual([
      { phase: 'start', state: 'pending' }, { phase: 'start', state: 'waiting' },
      { phase: 'poll', state: 'pending' }, { phase: 'worker', state: 'exact' },
      { phase: 'poll', state: 'exact' }, { phase: 'poll', state: 'failed' },
    ])
    expect(json().find(r => r.count?.phase === 'worker').request.id).toBe('test-start')
    expect(json().find(r => r.engine).engine).toEqual({ method: 'GET', endpoint: '/process-instance/count' })
    expect(json().pop().event.code).toBe('count_missing')
  })

  it('distinguishes deadline expiry, caller cancellation and exhausted reads', async () => {
    const reason = new Error('private-error')
    vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(AbortSignal.abort(reason))
    const result = await dispatchInstanceCount(ctx, { engineId, filters: { completed: true, canceled: true } })
    expect(result).toMatchObject({ kind: 'unavailable', reason: 'timeout' })
    await expect(new RequestBudget(engineId, 3000, AbortSignal.abort(reason)).get('/incident', {})).rejects.toBe(reason)
    get.mockResolvedValue([])
    const budget = new RequestBudget(engineId, 3000)
    for (let i = 0; i < 8; i++) await budget.get('/incident', {})
    await expect(budget.get('/incident', {})).rejects.toMatchObject({ code: 'browse_budget' })
    expect(json().filter(r => r.event.code).map(r => [r.event.action, r.event.code])).toEqual([
      ['process_instance_read', 'timeout'], ['process_instance_count', 'timeout'],
      ['process_instance_read', 'canceled'], ['process_instance_read', 'browse_budget'],
    ])
    expect(json().every(r => r.log.level === 'debug')).toBe(true)
  })

  it('explains why a page failed without logging an abort reason as an engine error', async () => {
    const reason = new Error('private-cancellation')
    const query = { engineId, filters: { completed: true } }
    vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(AbortSignal.abort(reason))
    await expect(browseInstances(ctx, query)).rejects.toMatchObject({ statusCode: 504 })
    await expect(browseInstances({ ...ctx, signal: AbortSignal.abort(reason) }, query)).rejects.toBe(reason)
    expect(json().map(r => r.event.code)).toEqual(['timeout', 'browse_timeout', 'canceled', 'canceled'])
    expect(json().every(r => r.log.level === 'debug')).toBe(true)
    expect(post).not.toHaveBeenCalled()
  })

  it.each(['pretty', 'json'])('drops dynamic paths, arbitrary error codes, details and bodies in %s logs', async format => {
    configure(format)
    const budget = new RequestBudget(engineId, 3000)
    get.mockResolvedValueOnce({ secret: 'private-response' })
    await budget.get('/incident/private-instance?password=private-data', { Authorization: 'Bearer private-token' })
    const failure = new AppError('private-code', 'private-message', 502, { engineStatus: 123456, body: 'private-body' })
    get.mockRejectedValueOnce(failure)
    await expect(budget.rows(RUNTIME, { processInstanceIds: ['private-instance'] }, 1)).rejects.toBe(failure)
    expect(lines).toHaveLength(2)
    expect(lines[0]).toContain('"endpoint":"other"')
    expect(lines[1]).toContain('"code":"unexpected"')
    expect(lines[1]).not.toContain('123456')
  })

  it('warns when automatic fallback succeeds without logging headers, IDs or filter values', async () => {
    configure('json', 'info')
    config.mcRuntimeQueryMethod = 'AUTO'
    const budget = new RequestBudget(engineId, 3000, undefined, ctx.tenantId)
    post.mockRejectedValueOnce(new BpmnEngineOperationError({
      method: 'POST', path: RUNTIME + '?private-query', status: 405, allow: 'GET, private-header',
    }))
    get.mockResolvedValue([])
    await budget.rows(RUNTIME, { processInstanceIds: ['private-instance'] }, 1)
    await budget.rows(RUNTIME, {}, 1)
    expect(json()).toMatchObject([
      { log: { level: 'warn' }, engine: { method: 'POST', endpoint: RUNTIME, status: 405 } },
      { log: { level: 'warn' }, engine: { method: 'GET', endpoint: RUNTIME, fallback_from: 'POST' },
        event: { action: 'process_instance_read', outcome: 'success' } },
    ])
  })

  it('suppresses debugging at info while preserving upstream rejection warnings', async () => {
    configure('json', 'info')
    get.mockResolvedValueOnce([])
    const budget = new RequestBudget(engineId, 3000)
    await budget.get('/incident', {})
    const error = new BpmnEngineOperationError({ method: 'GET', path: '/process-instance?private-query', status: 403 })
    get.mockRejectedValueOnce(error)
    await expect(budget.rows(RUNTIME, {}, 5)).rejects.toBe(error)
    expect(json()).toHaveLength(1)
    expect(json()[0]).toMatchObject({
      log: { level: 'warn' }, engine: { method: 'GET', endpoint: RUNTIME, status: 403 },
      event: { action: 'process_instance_read', outcome: 'failure', code: 'ENGINE_OPERATION_REJECTED' },
    })
  })
})
