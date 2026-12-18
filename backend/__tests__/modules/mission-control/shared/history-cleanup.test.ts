import express from 'express'
import request from 'supertest'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import router from '@modules/mission-control/shared/history-cleanup.js'
import { errorHandler } from '@enterpriseglue/shared/middleware/errorHandler.js'
import { getDataSource } from '@enterpriseglue/shared/db/data-source.js'
import { BpmnEngineOperationError, camundaGetWithConnection } from '@enterpriseglue/shared/services/bpmn-engine-client.js'
import { permissionService } from '@enterpriseglue/shared/services/platform-admin/permissions.js'
import { policyService } from '@enterpriseglue/shared/services/platform-admin/PolicyService.js'

vi.mock('@enterpriseglue/shared/middleware/auth.js', () => ({
  requireAuth: (req: any, _res: unknown, next: () => void) => {
    req.user = { userId: 'operator' }
    req.tenant = { tenantId: 'tenant-default' }
    next()
  },
}))
vi.mock('@enterpriseglue/shared/db/data-source.js', () => ({ getDataSource: vi.fn() }))
vi.mock('@enterpriseglue/shared/services/platform-admin/permissions.js', async importOriginal => ({
  ...await importOriginal<typeof import('@enterpriseglue/shared/services/platform-admin/permissions.js')>(),
  permissionService: { hasPermission: vi.fn() },
}))
vi.mock('@enterpriseglue/shared/services/bpmn-engine-client.js', async importOriginal => ({
  ...await importOriginal<typeof import('@enterpriseglue/shared/services/bpmn-engine-client.js')>(),
  camundaGetWithConnection: vi.fn(),
}))

const app = express().use(router).use(errorHandler)
const url = '/mission-control-api/history-cleanup'
const engine = {
  id: 'one', baseUrl: 'https://private.example/engine-rest', tenantId: 'tenant-default',
  type: 'camunda7', tenancyMode: 'dedicated', runtimeAccessScope: 'engine_wide', tenantResolutionStatus: 'ready',
}
const config = { enabled: true, batchWindowStartTime: '2026-12-17T22:00:00.000+0100', batchWindowEndTime: null }
const job = { id: 'job', retries: 0, suspended: false, dueDate: null, exceptionMessage: 'sensitive exception' }
const process = { processDefinitionKey: 'invoice', processDefinitionVersion: 5, historyTimeToLive: null,
  cleanableProcessInstanceCount: 1, finishedProcessInstanceCount: 4 }
const read = vi.mocked(camundaGetWithConnection)
const load = vi.fn()
const get = (options = {}) => request(app).get(url).query({ engineId: 'one', ...options })

describe('history cleanup inspection', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    load.mockResolvedValue(engine)
    vi.mocked(getDataSource).mockResolvedValue({ getRepository: () => ({ findOne: load, findOneBy: load }) } as any)
    vi.mocked(permissionService.hasPermission).mockResolvedValue(true)
    read.mockReset().mockImplementation(async (_engine, path) => {
      if (path.endsWith('/configuration')) return config
      if (path.endsWith('/jobs')) return [job]
      if (path.endsWith('/sum')) return { result: 0 }
      return [process]
    })
  })

  it('uses the same checked connection and redacts errors, credentials and other engine fields', async () => {
    const response = await get().expect(200).expect('Cache-Control', 'no-store')
    expect(response.body.jobs).toEqual([{ id: 'job', retries: 0, dueDate: null, suspended: false, hasException: true }])
    expect(response.body.report.rows[0]).toMatchObject({ key: 'invoice', ttlDays: null, cleanable: 1, finished: 4 })
    expect(response.body.metrics).toMatchObject({ processes: 0, decisions: 0, batches: 0 })
    expect(response.text).not.toMatch(/sensitive|private.example/)
    expect(read).toHaveBeenCalledTimes(6)
    expect(read.mock.calls.every(([connection]) => connection === engine)).toBe(true)
  })

  it('accepts an unscheduled Operaton engine and pages decision reports', async () => {
    load.mockResolvedValue({ ...engine, type: 'operaton' })
    const row = { decisionDefinitionKey: 'score', decisionDefinitionVersion: 1, historyTimeToLive: 7,
      finishedDecisionInstanceCount: 8, cleanableDecisionInstanceCount: 3 }
    read.mockResolvedValueOnce({ ...config, batchWindowStartTime: null })
      .mockRejectedValueOnce(new BpmnEngineOperationError({ method: 'GET', path: '/history/cleanup/jobs', status: 404 }))
      .mockResolvedValueOnce(Array(21).fill(row))
    const { body } = await get({ category: 'decision', page: 2, period: 'week' }).expect(200)
    expect(body.jobs).toEqual([])
    expect(body.report.rows).toHaveLength(20)
    expect(body.report.rows[0]).toMatchObject({ key: 'score', cleanable: 3, ttlDays: 7 })
    expect(body.report.hasNext).toBe(true)
    expect(read).toHaveBeenCalledWith(expect.anything(), '/history/decision-definition/cleanable-decision-instance-report',
      expect.objectContaining({ firstResult: 20, maxResults: 21 }))
    expect(new Date(body.metrics.start).getUTCDay()).toBe(1)
  })

  it('maps batches and leaves missing jobs and metrics unavailable', async () => {
    read.mockResolvedValueOnce({ ...config, enabled: false }).mockRejectedValueOnce(new Error('private'))
      .mockResolvedValueOnce([{ batchType: 'migration', historyTimeToLive: 10, finishedBatchesCount: 86, cleanableBatchesCount: 12 }])
      .mockResolvedValueOnce({ result: -1 })
    const { body } = await get({ category: 'batch', period: 'month' }).expect(200)
    expect(body.report.rows[0]).toMatchObject({ key: 'migration', version: null, cleanable: 12 })
    expect(body.window.enabled).toBe(false)
    expect(body.jobs).toBeNull()
    expect(body.metrics.processes).toBeNull()
    expect(new Date(body.metrics.start).getUTCDate()).toBe(1)
  })

  it('does not present malformed configuration or a failed report as zero', async () => {
    read.mockResolvedValueOnce({})
    await get().expect(502)
    expect(read).toHaveBeenCalledTimes(1)
    read.mockResolvedValueOnce(config).mockResolvedValueOnce([]).mockResolvedValueOnce([{}])
    expect((await get().expect(200)).body.report).toBeNull()
  })

  it.each([{ tenancyMode: 'shared', tenantId: null }, { tenantId: 'other' }, { tenantId: null },
    { runtimeAccessScope: 'resource_aware' }, { tenantResolutionStatus: 'incomplete' }])('denies scope %j', async patch => {
    load.mockResolvedValue({ ...engine, ...patch })
    await get().expect(403)
    expect(read).not.toHaveBeenCalled()
  })

  it('rechecks both engine rights, policies and selected engine on every request', async () => {
    await get().expect(200)
    read.mockClear()
    for (const revoked of ['engine:instance:view', 'engine:edit']) {
      vi.mocked(permissionService.hasPermission).mockImplementation(async permission => permission !== revoked)
      await get().expect(403)
    }
    vi.mocked(permissionService.hasPermission).mockImplementation(async (_, context) => context.resourceId === 'one')
    await get({ engineId: 'sibling' }).expect(403)
    vi.mocked(policyService.evaluateGate).mockResolvedValueOnce({ decision: 'deny', reason: 'denied' } as any)
    await get().expect(403)
    expect(read).not.toHaveBeenCalled()
  })

  it('rejects unsupported engines, arbitrary filters and unbounded queries before contacting an engine', async () => {
    load.mockResolvedValue({ ...engine, type: 'ion' })
    await get().expect(400)
    await request(app).get(url).expect(400)
    for (const query of [{ page: 0 }, { page: 10001 }, { category: 'jobs' }, { tenantId: 'other' }, { period: 'year' }]) {
      await get(query).expect(400)
    }
    expect(read).not.toHaveBeenCalled()
  })
})
