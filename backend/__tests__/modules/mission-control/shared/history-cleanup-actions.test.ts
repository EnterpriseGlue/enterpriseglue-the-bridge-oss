import { describe, expect, it, vi } from 'vitest'
import { EngineRolePermissions } from '@enterpriseglue/shared/services/platform-admin/permissions.js'
import { UpdateRetention, RunCleanup } from '@enterpriseglue/shared/schemas/mission-control/history-cleanup.js'
import { sanitizedTrace } from '@modules/mission-control/shared/history-cleanup-actions.js'
import { lastReceipt, submitOnce } from '@modules/mission-control/shared/operation-receipts.js'
import { getDataSource } from '@enterpriseglue/shared/db/data-source.js'
import type { Engine } from '@enterpriseglue/shared/infrastructure/persistence/entities/Engine.js'

vi.mock('@enterpriseglue/shared/db/data-source.js', () => ({ getDataSource: vi.fn() }))

describe('History cleanup safeguards', () => {
  const engine = { id: 'one', tenantId: 'tenant' } as Engine
  it('keeps new writes separate from ordinary job and operator permissions', () => {
    for (const action of ['run', 'retry', 'retention']) {
      const key = 'engine:history:' + action
      for (const role of ['owner', 'delegate']) expect(EngineRolePermissions[role]).toContain(key)
      for (const role of ['operator', 'deployer']) expect(EngineRolePermissions[role]).not.toContain(key)
    }
  })
  it('requires review and rejects arbitrary paths, unsafe days and engine query overrides', () => {
    const review = { engineId: 'one', revision: 'a'.repeat(64), reason: 'Audit', confirmed: true }
    const input = { ...review, category: 'process', definitionId: 'invoice:2', version: 2, previous: 60, acknowledgeRisk: true }
    for (const days of [null, 0, 100]) expect(UpdateRetention.safeParse({ ...input, days }).success).toBe(true)
    for (const days of [-1, 1.5, '2', 2147483648]) expect(UpdateRetention.safeParse({ ...input, days }).success).toBe(false)
    for (const definitionId of ['..', '../job', 'a?b']) expect(UpdateRetention.safeParse({ ...input, definitionId, days: 5 }).success).toBe(false)
    expect(RunCleanup.safeParse(review).success).toBe(false)
    expect(RunCleanup.safeParse({ ...review, permanentDeletion: true, processDefinitionKey: 'secret' }).success).toBe(false)
  })
  it('allows only engine frame names through the diagnostics boundary', () => {
    expect(sanitizedTrace('SQL database failure\n at org.camunda.bpm.engine.Run.go(Private.java:42)\n at customer.secret(x)'))
      .toEqual(['Exception details redacted', 'org.camunda.bpm.engine.Run.go'])
  })
  it('serializes competing submissions and blocks replay after uncertain delivery', async () => {
    const records = new Map<string, { id: string; details: string }>()
    const repository = {
      insert: async (record: { id: string; details: string }) => {
        if (records.has(record.id)) throw new Error('conflicting request')
        records.set(record.id, record)
      },
      findOne: async () => [...records.values()][0],
      findOneBy: async ({ id }: { id: string }) => records.get(id),
    }
    vi.mocked(getDataSource).mockResolvedValue({ getRepository: () => repository } as any)
    const send = vi.fn().mockRejectedValue(new Error('timeout password=secret'))
    const run = () => submitOnce(engine, 'cleanup', 'owner', null, 'run', engine.id, 'reason token=secret', {}, send)
    const outcomes = await Promise.allSettled([run(), run()])
    expect(outcomes.filter(item => item.status === 'rejected')).toHaveLength(1)
    const receipt = await lastReceipt(engine, 'cleanup')
    expect(receipt?.status).toBe('unknown')
    await expect(submitOnce(engine, 'cleanup', 'owner', receipt, 'run', engine.id, 'again', {}, send)).rejects.toThrow('Resolve')
    expect(send).toHaveBeenCalledTimes(1)
    expect(JSON.stringify([...records.values()])).not.toContain('secret')
  })
})
