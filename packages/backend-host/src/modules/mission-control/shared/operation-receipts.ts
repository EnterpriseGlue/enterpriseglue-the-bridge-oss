import { createHash } from 'node:crypto'
import { getDataSource } from '@enterpriseglue/shared/db/data-source.js'
import { AuditLog } from '@enterpriseglue/shared/infrastructure/persistence/entities/AuditLog.js'
import type { Engine } from '@enterpriseglue/shared/infrastructure/persistence/entities/Engine.js'
import { Errors } from '@enterpriseglue/shared/middleware/errorHandler.js'
import { BpmnEngineOperationError } from '@enterpriseglue/shared/services/bpmn-engine-client.js'
import { OperationReceipt, type Receipt } from '@enterpriseglue/shared/schemas/mission-control/history-cleanup.js'

export function digest(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

function scope(engine: Engine, area: string) {
  if (!engine.tenantId) throw Errors.forbidden('An owning tenant is required')
  return { tenantId: engine.tenantId, resourceId: engine.id, resourceType: 'engine', action: 'mission-control.' + area + '.requested' }
}

// Keep the request and outcome append-only. A missing outcome after a crash is
// pending, never permission to send another request.
export async function lastReceipt(engine: Engine, area: string): Promise<Receipt | null> {
  const repository = (await getDataSource()).getRepository(AuditLog)
  const latest = await repository.findOne({ where: scope(engine, area), order: { createdAt: 'DESC' } })
  if (!latest) return null
  const outcome = await repository.findOneBy({ id: digest(['outcome', latest.id]), tenantId: engine.tenantId! })
  return OperationReceipt.parse(JSON.parse((outcome ?? latest).details!))
}

export async function submitOnce(
  engine: Engine, area: string, userId: string, previous: Receipt | null | undefined,
  action: string, target: string, reason: string, impact: object,
  send: () => Promise<{ status: Receipt['status']; resultId?: string }>,
): Promise<Receipt> {
  if (previous && ['pending', 'unknown'].includes(previous.status)) {
    throw Errors.conflict('Resolve the previous request before making another change')
  }
  const repository = (await getDataSource()).getRepository(AuditLog)
  const fields = { ...scope(engine, area), userId }
  // Two operators reviewing the same predecessor contend on the primary key,
  // even across replicas and even if their actions or request bodies differ.
  const id = digest([fields.tenantId, engine.id, area, previous?.id ?? null])
  const createdAt = Math.max(Date.now(), previous ? Date.parse(previous.submittedAt) + 1 : 0)
  const receipt: Receipt = { id, action, target, status: 'pending', submittedAt: new Date(createdAt).toISOString() }
  const sanitized = reason.replace(/(?:bearer\s+|(?:password|token|secret|key)\s*[:=]\s*)\S+/gi, '[redacted]')
  try {
    await repository.insert({ ...fields, createdAt, id, details: JSON.stringify({ ...receipt, reason: sanitized, impact }) })
  } catch (error) {
    if (await repository.findOneBy({ id, tenantId: fields.tenantId })) throw Errors.conflict('Already submitted. Refresh to see the outcome.')
    throw error
  }
  try {
    Object.assign(receipt, await send())
  } catch (error) {
    const status = error instanceof BpmnEngineOperationError ? error.details?.engineStatus : undefined
    receipt.status = [400, 401, 403, 404, 405, 409, 422].includes(Number(status)) ? 'failed' : 'unknown'
  }
  await repository.insert({ ...fields, id: digest(['outcome', id]), createdAt: Date.now(),
    action: 'mission-control.' + area + '.outcome', details: JSON.stringify(receipt) })
  return receipt
}
