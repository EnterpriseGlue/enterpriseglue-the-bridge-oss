import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { config } from '@enterpriseglue/shared/config/index.js'
import { AppError } from '@enterpriseglue/shared/middleware/errorHandler.js'
import { BpmnEngineOperationError, camundaGet, camundaPost } from '@enterpriseglue/shared/services/bpmn-engine-client.js'
import { browseInstances, countInstances } from '@modules/mission-control/shared/instance-browse.js'
import { HISTORY, RUNTIME, RequestBudget } from '@modules/mission-control/shared/instance-scope.js'
import type { ProcessInstance } from '@enterpriseglue/shared/schemas/mission-control/process.js'

vi.mock('@enterpriseglue/shared/services/bpmn-engine-client.js', async importOriginal => ({
  ...await importOriginal<typeof import('@enterpriseglue/shared/services/bpmn-engine-client.js')>(),
  camundaGet: vi.fn(), camundaPost: vi.fn(),
}))
const get = vi.mocked(camundaGet)
const post = vi.mocked(camundaPost)
const ctx = { userId: 'reader', tenantId: 'tenant', keys: null, redact: async (rows: ProcessInstance[]) => rows }
const mixed = { engineId: 'one', filters: { active: true, withIncidents: true, completed: true } }
const definitionId = 'orders:1:def'
const incident = { id: 'pi2', definitionId, suspended: true, tenantId: 'east' }
const history = ['pi1', 'pi2'].map(id => ({
  id, processDefinitionKey: 'orders', processDefinitionId: definitionId, tenantId: 'east',
  startTime: new Date(Date.now() - 10_000).toISOString(), endTime: null,
}))

describe('deployment runtime reads for instance browsing', () => {
  const originalMethod = config.mcRuntimeQueryMethod
  beforeEach(() => {
    config.mcRuntimeQueryMethod = 'GET'
    get.mockReset()
    post.mockReset()
  })
  afterEach(() => {
    config.mcRuntimeQueryMethod = originalMethod
    vi.restoreAllMocks()
  })

  it.each(['GET', 'POST'] as const)('uses %s for pages and background totals on newly registered engines', async method => {
    config.mcRuntimeQueryMethod = method
    const client = method === 'GET' ? get : post
    for (const engineId of ['existing', randomUUID(), randomUUID()]) {
      client.mockClear().mockResolvedValueOnce([]).mockResolvedValueOnce({ count: 0 })
      await new RequestBudget(engineId, 3000).rows(RUNTIME, {}, 1)
      const filters = { active: true, suspended: true, withIncidents: true }
      expect(await countInstances(ctx, { engineId, filters, background: true })).toMatchObject({ count: 0 })
      expect(client.mock.calls.map(([id, path]) => [id, path.split('?')[0]])).toEqual([
        [engineId, RUNTIME], [engineId, RUNTIME + '/count'],
      ])
    }
    expect(method === 'GET' ? post : get).not.toHaveBeenCalled()
  })

  it('learns GET only for the affected tenant, engine and endpoint and rechecks POST after five minutes', async () => {
    config.mcRuntimeQueryMethod = 'AUTO'
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const now = vi.spyOn(Date, 'now').mockReturnValue(1000)
    const id = randomUUID()
    const budget = new RequestBudget(id, 3000, undefined, 'alpha')
    post.mockRejectedValueOnce(new BpmnEngineOperationError({ method: 'POST', path: RUNTIME, status: 405, allow: 'HEAD, GET' }))
      .mockResolvedValueOnce({ count: 6 }).mockResolvedValue([])
    get.mockResolvedValue([])
    const query = { tenantIdIn: ['east', 'west'], processInstanceIds: ['first', 'second'], withIncident: true }
    await budget.rows(RUNTIME, query, 2, 4)
    expect(budget.remaining).toBe(6)
    expect(post).toHaveBeenCalledWith(id, RUNTIME + '?firstResult=4&maxResults=2', query, budget.signal)
    expect(get).toHaveBeenCalledWith(id, RUNTIME, {
      tenantIdIn: 'east,west', processInstanceIds: 'first,second', withIncident: 'true', firstResult: '4', maxResults: '2',
    }, budget.signal)
    await new RequestBudget(id, 3000, undefined, 'alpha').rows(RUNTIME, {}, 1)
    expect(get).toHaveBeenCalledTimes(2)
    expect(await budget.count(RUNTIME, {})).toBe(6)
    await new RequestBudget(id, 3000, undefined, 'beta').rows(RUNTIME, {}, 1)
    await new RequestBudget(randomUUID(), 3000, undefined, 'alpha').rows(RUNTIME, {}, 1)
    now.mockReturnValue(301001)
    await new RequestBudget(id, 3000, undefined, 'alpha').rows(RUNTIME, {}, 1)
    expect(post).toHaveBeenCalledTimes(5)
    expect(get).toHaveBeenCalledTimes(2)
  })

  it('reuses the background count deadline and switches back if GET support changes', async () => {
    config.mcRuntimeQueryMethod = 'AUTO'
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const engineId = randomUUID()
    const request = { engineId, filters: { active: true, suspended: true, withIncidents: true }, background: true }
    const path = RUNTIME + '/count'
    post.mockRejectedValueOnce(new BpmnEngineOperationError({ method: 'POST', path, status: 501 }))
      .mockResolvedValue({ count: 9 })
    get.mockResolvedValueOnce({ count: 7 })
      .mockRejectedValueOnce(new BpmnEngineOperationError({ method: 'GET', path, status: 405, allow: 'POST' }))
    expect(await countInstances(ctx, request)).toMatchObject({ kind: 'exact', count: 7 })
    expect(get.mock.calls[0]).toEqual([engineId, path, {}, post.mock.calls[0]![3], 45000])
    expect(await countInstances(ctx, request)).toMatchObject({ kind: 'exact', count: 9 })
    expect(await countInstances(ctx, request)).toMatchObject({ kind: 'exact', count: 9 })
    expect(post).toHaveBeenCalledTimes(3)
    expect(get).toHaveBeenCalledTimes(2)
  })

  it.each([400, 401, 403, 404, 408, 429, 500, 502, 503, 504])('does not switch methods on upstream %i', async status => {
    config.mcRuntimeQueryMethod = 'AUTO'
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const error = new BpmnEngineOperationError({ method: 'POST', path: RUNTIME, status })
    post.mockRejectedValue(error)
    await expect(new RequestBudget(randomUUID(), 3000).rows(RUNTIME, {}, 1)).rejects.toBe(error)
    expect(get).not.toHaveBeenCalled()
    expect(post).toHaveBeenCalledTimes(1)
  })

  it('honors Allow, fixed methods, read limits and history sorting without a method retry', async () => {
    config.mcRuntimeQueryMethod = 'AUTO'
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const budget = new RequestBudget(randomUUID(), 3000)
    const reject = new BpmnEngineOperationError({ method: 'POST', path: RUNTIME, status: 405 })
    post.mockRejectedValueOnce(new BpmnEngineOperationError({ method: 'POST', path: RUNTIME, status: 405, allow: 'HEAD' }))
      .mockRejectedValue(reject)
    await expect(budget.rows(RUNTIME, {}, 1)).rejects.toMatchObject({ code: 'ENGINE_OPERATION_REJECTED' })
    await expect(budget.rows(HISTORY, {}, 1)).rejects.toBe(reject)
    await expect(budget.count(HISTORY, {})).rejects.toBe(reject)
    config.mcRuntimeQueryMethod = 'POST'
    while (budget.remaining > 1) await expect(budget.rows(RUNTIME, {}, 1)).rejects.toBe(reject)
    config.mcRuntimeQueryMethod = 'AUTO'
    await expect(budget.rows(RUNTIME, {}, 1)).rejects.toBe(reject)
    expect(post).toHaveBeenCalledTimes(8)
    expect(get).not.toHaveBeenCalled()
  })

  it('stops on cancellation between attempts and on transport errors', async () => {
    config.mcRuntimeQueryMethod = 'AUTO'
    const controller = new AbortController()
    const error = new BpmnEngineOperationError({ method: 'POST', path: RUNTIME, status: 405 })
    post.mockImplementationOnce(async () => { controller.abort(); throw error })
      .mockRejectedValueOnce(new Error('transport'))
    await expect(new RequestBudget(randomUUID(), 3000, controller.signal).rows(RUNTIME, {}, 1)).rejects.toBe(error)
    await expect(new RequestBudget(randomUUID(), 3000).rows(RUNTIME, {}, 1)).rejects.toThrow('transport')
    expect(get).not.toHaveBeenCalled()
  })

  it('never retries twice or remembers failed or unsafe fallback reads', async () => {
    config.mcRuntimeQueryMethod = 'AUTO'
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const budget = new RequestBudget(randomUUID(), 3000)
    post.mockRejectedValue(new BpmnEngineOperationError({ method: 'POST', path: RUNTIME, status: 405 }))
    get.mockRejectedValueOnce(new BpmnEngineOperationError({ method: 'GET', path: RUNTIME, status: 405 }))
      .mockResolvedValueOnce({ invalid: true })
    await expect(budget.rows(RUNTIME, {}, 1)).rejects.toMatchObject({ code: 'ENGINE_OPERATION_REJECTED' })
    await expect(budget.rows(RUNTIME, {}, 1)).rejects.toMatchObject({ code: 'invalid_page' })
    await expect(budget.rows(RUNTIME, { tenantIdIn: ['a,b'] }, 1)).rejects.toMatchObject({ statusCode: 422 })
    expect(post).toHaveBeenCalledTimes(3)
    expect(get).toHaveBeenCalledTimes(2)
  })

  it('preserves ordered history, exact grants and incident membership with a shared budget', async () => {
    const scopes = ['orders', 'invoices'].flatMap(resourceKey =>
      ['east', 'west'].map(runtimeTenantId => ({ resourceKey, runtimeTenantId })))
    post.mockResolvedValueOnce(history).mockResolvedValueOnce([])
    get.mockResolvedValueOnce([{ ...incident, id: 'pi1', suspended: false }, incident]).mockResolvedValueOnce([incident])
    const page = await browseInstances({ ...ctx, scopes }, mixed)
    expect(page.items).toMatchObject([
      { id: 'pi1', state: 'ACTIVE', hasIncident: false },
      { id: 'pi2', state: 'SUSPENDED', hasIncident: true },
    ])
    expect(post.mock.calls.every(([, path]) => path.startsWith(HISTORY + '?'))).toBe(true)
    expect(post.mock.calls[0]![2].sorting).toEqual([
      { sortBy: 'startTime', sortOrder: 'desc' }, { sortBy: 'instanceId', sortOrder: 'asc' },
    ])
    const params = { processDefinitionKeyIn: 'invoices,orders', tenantIdIn: 'east,west',
      processInstanceIds: 'pi1,pi2', firstResult: '0', maxResults: '2' }
    const signal = post.mock.calls[0]![3]
    expect(get.mock.calls).toEqual([
      ['one', RUNTIME, params, signal],
      ['one', RUNTIME, { ...params, withIncident: 'true' }, signal],
    ])
  })

  it('keeps tenantless grants separate and counts mixed statuses with engine-specific parent fields', async () => {
    get.mockResolvedValueOnce({ count: 10 }).mockResolvedValueOnce({ count: 2 })
    post.mockResolvedValue({ count: 23 })
    const reader = { ...ctx, scopes: [{ resourceKey: 'orders', runtimeTenantId: '' }] }
    const result = await countInstances(reader, { ...mixed, filters: { ...mixed.filters, superProcessInstanceId: 'parent' } })
    expect(result).toMatchObject({ kind: 'observed', count: 35 })
    const params = { processDefinitionKeyIn: 'orders', withoutTenantId: 'true', superProcessInstance: 'parent' }
    expect(get.mock.calls.map(([, path, query]) => [path, query])).toEqual([
      ['/process-instance/count', { ...params, active: 'true' }],
      ['/process-instance/count', { ...params, suspended: 'true', withIncident: 'true' }],
    ])
    expect(post.mock.calls).toHaveLength(2)
    for (const [, path, query] of post.mock.calls) {
      expect(path).toBe('/history/process-instance/count')
      expect(query).toMatchObject({ superProcessInstanceId: 'parent', withoutTenantId: true, processDefinitionKeyIn: ['orders'] })
    }
  })

  it('bounds ten readers per engine without queuing or sharing totals across grants', async () => {
    const request = { engineId: 'one', filters: { completed: true, canceled: true } }
    let finish!: (value: { count: number }) => void
    post.mockImplementationOnce(() => new Promise(resolve => { finish = resolve })).mockResolvedValue({ count: 3 })
    const pending = countInstances(ctx, request)
    const other = { ...ctx, keys: ['orders'], tenantId: 'other' }
    const declined = await Promise.all(Array.from({ length: 9 }, (_, i) =>
      countInstances({ ...other, userId: 'other-' + i }, request)))
    for (const result of declined) {
      expect(result).toMatchObject({ kind: 'unavailable', reason: 'budget' })
      expect(result).not.toHaveProperty('count')
    }
    expect(await countInstances({ ...other, keys: [] }, request)).toMatchObject({ kind: 'exact', count: 0 })
    expect(post).toHaveBeenCalledTimes(1)
    expect(await countInstances(other, { ...request, engineId: 'two' })).toMatchObject({ count: 3 })
    finish({ count: 100 })
    expect(await pending).toMatchObject({ count: 100 })
    expect(await countInstances(other, request)).toMatchObject({ count: 3 })
    expect(post).toHaveBeenCalledTimes(3)
    expect(post.mock.calls[2]![2]).toMatchObject({ processDefinitionKeyIn: ['orders'] })
  })

  it('retains the slot through a sibling error and releases it after rejection and cancellation', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const request = { engineId: 'one', filters: { completed: true } }
    const denied = new BpmnEngineOperationError({ method: 'POST', path: HISTORY, status: 403 })
    let reject!: (reason: Error) => void
    post.mockRejectedValueOnce(new Error('unavailable'))
      .mockImplementationOnce(() => new Promise((_, fail) => { reject = fail }))
      .mockResolvedValue({ count: 7 })
    const pending = countInstances(ctx, request)
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(await countInstances(ctx, request)).toMatchObject({ reason: 'budget' })
    reject(denied)
    await expect(pending).rejects.toBe(denied)
    expect(await countInstances({ ...ctx, signal: AbortSignal.abort() }, request)).toMatchObject({ reason: 'timeout' })
    expect(await countInstances(ctx, request)).toMatchObject({ count: 7 })
  })

  it('retains a single runtime sort when history is empty', async () => {
    post.mockResolvedValue([])
    get.mockResolvedValueOnce([{ ...incident, tenantId: null, suspended: false }]).mockResolvedValueOnce([])
    const result = await browseInstances(ctx, { ...mixed, limit: 5 })
    expect(result).toMatchObject({ coverage: 'liveOnly', items: [{ id: 'pi2' }] })
    expect(get.mock.calls[0]![2]).toEqual({ firstResult: '0', maxResults: '5', sortBy: 'instanceId', sortOrder: 'desc' })
  })

  it('keeps the default POST parent filter and does not mistake an invalid count for zero', async () => {
    config.mcRuntimeQueryMethod = 'POST'
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    post.mockResolvedValue({ count: -1 })
    const filters = { active: true, suspended: true, withIncidents: true, superProcessInstanceId: 'parent' }
    expect(await countInstances(ctx, { engineId: 'one', filters })).toMatchObject({ kind: 'unavailable', reason: 'engine' })
    expect(post.mock.calls[0]![2]).toEqual({ superProcessInstance: 'parent' })
    expect(get).not.toHaveBeenCalled()
    expect(warn.mock.calls.flat().join(' ')).toContain('invalid_count')
  })

  it.each([401, 403])('keeps the configured method when the engine returns %i', async status => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const engine = 'one'
    for (const method of ['POST', 'GET'] as const) {
      config.mcRuntimeQueryMethod = method
      const error = new BpmnEngineOperationError({ method, path: RUNTIME, status })
      const client = method === 'POST' ? post : get
      client.mockRejectedValue(error)
      const budget = new RequestBudget(engine, 3000)
      await expect(budget.rows(RUNTIME, { processInstanceIds: ['private-id'] }, 1)).rejects.toBe(error)
      expect(budget.remaining).toBe(7)
      await expect(countInstances(ctx, { engineId: engine, filters: { active: true, suspended: true, withIncidents: true } }))
        .rejects.toBe(error)
    }
    expect(post).toHaveBeenCalledTimes(2)
    expect(get).toHaveBeenCalledTimes(2)
    const logged = warn.mock.calls.flat().join(' ')
    expect(logged).toContain('ENGINE_OPERATION_REJECTED')
    expect(logged).toContain(String(status))
    expect(logged).toContain('/process-instance/count')
    expect(logged).not.toContain('private-id')
  })

  it('refuses ambiguous grants, unsupported filters and overlong URLs before contacting the engine', async () => {
    const budget = new RequestBudget('one', 3000)
    for (const body of [{ tenantIdIn: ['a,b'] }, { processDefinitionKeyIn: [] }, { activityIdIn: [' '] },
      { futureFilter: 'x' }, { processInstanceIds: ['é'.repeat(1100)] },
      { sorting: [{ sortBy: 'instanceId', sortOrder: 'asc' }, { sortBy: 'startTime', sortOrder: 'desc' }] }]) {
      await expect(budget.rows(RUNTIME, body, 1)).rejects.toMatchObject({ statusCode: 422 })
    }
    expect(get).not.toHaveBeenCalled()
    expect(post).not.toHaveBeenCalled()
  })

  it('enforces response, cancellation and call limits on GET', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const controller = new AbortController()
    const budget = new RequestBudget('one', 3000, controller.signal)
    get.mockResolvedValueOnce([incident, incident]).mockResolvedValue([])
    await expect(budget.rows(RUNTIME, {}, 1)).rejects.toMatchObject({ code: 'invalid_page' })
    for (let i = 1; i < 8; i++) await budget.rows(RUNTIME, {}, 1)
    await expect(budget.rows(RUNTIME, {}, 1)).rejects.toBeInstanceOf(AppError)
    controller.abort()
    await expect(new RequestBudget('one', 3000, controller.signal).rows(RUNTIME, {}, 1)).rejects.toMatchObject({ name: 'AbortError' })
    expect(get).toHaveBeenCalledTimes(8)
  })
})
