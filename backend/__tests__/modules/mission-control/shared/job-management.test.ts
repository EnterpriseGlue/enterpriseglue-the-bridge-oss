import { describe, expect, it, vi } from 'vitest'
import type { submitOnce } from '../../../../../packages/backend-host/src/modules/mission-control/shared/operation-receipts.js'
import { JobIdentifier, JobWorkspaceQuery, PrioritizeDefinition, RetryJob, ScheduleJob } from '@enterpriseglue/shared/schemas/mission-control/job-management.js'
import { camundaGetWithConnection, camundaSendForConnection } from '@enterpriseglue/shared/services/bpmn-engine-client.js'
import type { Engine } from '@enterpriseglue/shared/infrastructure/persistence/entities/Engine.js'
import { changeJob, inspectJobs, partitions } from '../../../../../packages/backend-host/src/modules/mission-control/shared/job-management-service.js'

vi.mock('@enterpriseglue/shared/services/bpmn-engine-client.js', () => ({
  camundaGetWithConnection: vi.fn(), camundaSendForConnection: vi.fn(),
}))
vi.mock('../../../../../packages/backend-host/src/modules/mission-control/shared/operation-receipts.js', () => ({
  digest: (v: unknown) => JSON.stringify(v), lastReceipt: async () => null,
  submitOnce: vi.fn((...args: Parameters<typeof submitOnce>) => args[8]()),
}))
const get = vi.mocked(camundaGetWithConnection)
const engine = { id: 'one', tenantId: 'owner' } as Engine
const scopes = [{ resourceKey: 'order', runtimeTenantId: 'region' }]
const row = { id: 'job', processDefinitionKey: 'order', processDefinitionId: 'order:3', tenantId: 'region', retries: 0 }
const query = JobWorkspaceQuery.parse({ engineId: 'one', view: 'jobs' })
const input = { engineId: 'one', confirmed: true, reason: 'Reviewed', revision: 'a'.repeat(64) } as const

describe('Job review scope', () => {
  it('keeps tenantless and named engine tenants in separate bounded requests', () => {
    expect(partitions(query, ['order'], [...scopes, ...scopes, {resourceKey:'order',runtimeTenantId:''}])).toEqual([
      {processDefinitionKey:'order',tenantIdIn:'region'}, {processDefinitionKey:'order',withoutTenantId:true},
    ])
    expect(() => partitions(query, ['order'])).toThrow()
    expect(() => partitions(query, ['order'], [{ resourceKey:'order', runtimeTenantId:'region,other' }])).toThrow()
    expect(() => partitions(query, ['order'], Array.from({length:13}, (_,n) => ({resourceKey:'order',runtimeTenantId:String(n)})))).toThrow()
  })

  it('never sends engine-wide queries when the filtered key is outside scope', async () => {
    get.mockClear()
    const result = await inspectJobs(engine, { ...query, processDefinitionKey:'other' }, ['order'], scopes)
    expect(result.total).toBe(0)
    expect(get).not.toHaveBeenCalled()
  })

  it('enforces returned key and native tenant even if the upstream ignores filters', async () => {
    get.mockImplementation(async (_, path) => path.endsWith('/count') ? { count: 1 } : [{ ...row, tenantId:'other' }])
    await expect(inspectJobs(engine, query, ['order'], scopes)).rejects.toThrow('verify')
    await expect(inspectJobs(engine, { ...query, view:'trace', jobId:'job' }, ['order'], scopes)).rejects.toThrow()
    expect(get.mock.calls.some(([, path]) => path.includes('stacktrace'))).toBe(false)
  })

  it('rejects oversize result sets before enrichment and strips raw engine exceptions', async () => {
    get.mockImplementation(async (_, path) => path.endsWith('/count') ? { count: 1 } : [row,row])
    await expect(inspectJobs(engine, { ...query, maxResults:1 })).rejects.toThrow()
    get.mockImplementation(async (_, path) => path.endsWith('/count') ? { count: 1 } :
      path === '/job' ? [{...row,exceptionMessage:'secret'}] : { id:'order:3',key:'order',version:3,tenantId:'region' })
    const result = await inspectJobs(engine, query)
    expect(result.rows[0]).toMatchObject({failure:true,process:'order v3 · region'})
    expect(result.rows[0]).not.toHaveProperty('exceptionMessage')
  })

  it('rejects maintenance, batch, cross-tenant and stale changes before submission', async () => {
    for (const target of [{ ...row, processDefinitionId:null },{ ...row, batchId:'batch' },{ ...row, tenantId:'other' },row]) {
      get.mockResolvedValue(target)
      await expect(changeJob(engine, 'operator', 'job', 'execute', input, scopes)).rejects.toThrow()
    }
    expect(camundaSendForConnection).not.toHaveBeenCalled()
  })

  it('requires explicit safe edits, preserves absent dates and forbids cascading resets', () => {
    expect(RetryJob.parse({...input, retries:1})).not.toHaveProperty('dueDate')
    for (const retries of [0, -1, 0.1, 2147483648]) expect(RetryJob.safeParse({...input,retries}).success).toBe(false)
    expect(ScheduleJob.safeParse({...input, creationDateBased:false}).success).toBe(true)
    expect(ScheduleJob.safeParse({...input, dueDate:'tomorrow',cascade:false}).success).toBe(false)
    expect(ScheduleJob.safeParse({...input, reason:' ', creationDateBased:true}).success).toBe(false)
    expect(PrioritizeDefinition.safeParse({...input,priority:null,includeJobs:true}).success).toBe(false)
    expect(PrioritizeDefinition.safeParse({...input,priority:0,includeJobs:true}).success).toBe(true)
    expect(PrioritizeDefinition.safeParse({...input,priority:87,includeJobs:false}).success).toBe(true)
    expect(PrioritizeDefinition.safeParse({...input,priority:0}).success).toBe(false)
    expect(PrioritizeDefinition.safeParse({...input,priority:0,includeJobs:'false'}).success).toBe(false)
    for (const priority of [0.1, Number.MAX_SAFE_INTEGER + 1, '10']) {
      expect(PrioritizeDefinition.safeParse({ ...input, priority, includeJobs: false }).success).toBe(false)
    }
    expect(PrioritizeDefinition.safeParse({...input,priority:null,includeJobs:false}).success).toBe(true)
    expect(JobWorkspaceQuery.safeParse({...query,maxResults:25}).success).toBe(false)
    for (const id of ['..','.', 'a/b','a?b','a#b']) expect(JobIdentifier.safeParse(id).success).toBe(false)
  })

  it('rechecks future-only support after review and never falls back to the stock priority endpoint', async () => {
    const capability = '/enterpriseglue/job-priority/v1'
    const send = vi.mocked(camundaSendForConnection)
    send.mockReset()
    let available: unknown = { futureOnlyPriority: 1 }
    get.mockImplementation(async (_, path) => {
      if (path === capability) {
        if (available instanceof Error) throw available
        return available
      }
      if (path.endsWith('/count')) return { count: 1 }
      if (path === '/job-definition') return [row]
      if (path === '/job-definition/job') return row
      if (path === '/process-definition/order%3A3') return { id: 'order:3', tenantId: 'region', key: 'order' }
      throw new Error('Unexpected request ' + path)
    })
    const { rows } = await inspectJobs(engine, { ...query, view: 'definitions', processDefinitionId: 'order:3' }, ['order'], scopes)
    expect(rows[0].futureOnlyPriority).toBe(true)
    const apply = () => changeJob(engine, 'operator', 'job', 'priority',
      { ...input, revision: rows[0].revision!, priority: 0, includeJobs: false }, scopes)
    for (available of [new Error('unavailable'), {}, { futureOnlyPriority: true }, { futureOnlyPriority: 2 }]) {
      await expect(apply()).rejects.toThrow('Future-only priority is unavailable')
    }
    expect(send).not.toHaveBeenCalled()
    available = { futureOnlyPriority: 1 }
    send.mockRejectedValueOnce(new Error('missing on second node'))
    await expect(apply()).rejects.toThrow('missing on second node')
    expect(send).toHaveBeenCalledExactlyOnceWith(engine, 'PUT', capability + '/job', 0)
  })
})
