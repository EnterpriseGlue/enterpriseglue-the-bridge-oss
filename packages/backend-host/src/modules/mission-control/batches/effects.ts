import { In } from 'typeorm'
import { getDataSource } from '@enterpriseglue/shared/db/data-source.js'
import { Engine } from '@enterpriseglue/shared/infrastructure/persistence/entities/Engine.js'
import { AuditLog } from '@enterpriseglue/shared/infrastructure/persistence/entities/AuditLog.js'
import type { BatchRow } from '@enterpriseglue/shared/schemas/mission-control/batch-management.js'
import { digest } from '../shared/operation-receipts.js'

// Keep irreversible effects independent of the removable tracking record.
// Native historic batches expose an end time even for canceled work.
function ref(engine: Engine, batchId: string) {
  return digest([engine.tenantId,engine.id,batchId])
}
export async function recordEffect(engine:Engine, userId:string, batchId:string, action:'cancel'|'skip', jobId?:string) {
  const resourceId = ref(engine,batchId)
  await (await getDataSource()).getRepository(AuditLog).insert({
    id:digest([resourceId,action,jobId]), tenantId:engine.tenantId!, userId, resourceType:'engine_batch',
    resourceId, action:'mission-control.batch-management.'+action, createdAt:Date.now(),
    details:JSON.stringify({engineId:engine.id,batchId,jobId}),
  })
}
export async function effects(engine:Engine, rows:BatchRow[]) {
  if (!rows.length) return
  const logs = await (await getDataSource()).getRepository(AuditLog).find({
    select:{ resourceId:true,action:true },
    where:{ tenantId:engine.tenantId!,resourceType:'engine_batch',resourceId:In(rows.map(r=>ref(engine,r.id))) },
  })
  for (const row of rows) {
    const key = ref(engine,row.id)
    const events = logs.filter(l=>l.resourceId===key)
    row.skipped = events.filter(l=>l.action.endsWith('.skip')).length
    if (events.some(l=>l.action.endsWith('.cancel'))) row.state='Canceled'
    else if (row.ended && row.skipped) row.state='With skips'
  }
}

export async function verifiedSkips(engineId:string, batchId:string) {
  const db = await getDataSource()
  const engine = await db.getRepository(Engine).findOneBy({id:engineId})
  if (!engine?.tenantId) return 0
  return db.getRepository(AuditLog).countBy({
    tenantId:engine.tenantId, resourceId:ref(engine,batchId), resourceType:'engine_batch',
    action:'mission-control.batch-management.skip',
  })
}
