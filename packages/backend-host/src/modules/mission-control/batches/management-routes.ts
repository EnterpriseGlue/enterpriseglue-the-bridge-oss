import { Router } from 'express'
import { requireAuth } from '@enterpriseglue/shared/middleware/auth.js'
import { asyncHandler, Errors } from '@enterpriseglue/shared/middleware/errorHandler.js'
import { requireAction } from '@enterpriseglue/shared/middleware/requireAction.js'
import { validateBody, validateQuery } from '@enterpriseglue/shared/middleware/validate.js'
import { piiRedactionService } from '@enterpriseglue/shared/services/pii/PiiRedactionService.js'
import { BatchQuery, BatchPreview, BatchChange, CreateBatch, creationRoutes } from '@enterpriseglue/shared/schemas/mission-control/batch-management.js'
import { checkedEngine } from '../shared/dedicated-engine.js'
import { create, preview } from './selection.js'
import { inspect, change } from './management.js'

const r = Router()
const body = { resourceResolver: 'engine.byId', resourceIdFrom: 'body' } as const
const reviewAccess = [
  requireAction('engine.instances.read',body),
  requireAction('engine.runtime.batches.manage',body),
]
const variableAccess = requireAction('engine.runtime.variables.value.read',body)
const filters = asyncHandler(async (req,res,next) => {
  if (req.body.filters?.variable || req.body.operation === 'variables') return variableAccess(req,res,next)
  next()
})

r.get('/mission-control-api/batch-management',requireAuth,validateQuery(BatchQuery),
  requireAction('engine.instances.read',{ resourceResolver:'engine.byId', resourceIdFrom:'query' }),
  requireAction('engine.runtime.batches.manage',{ resourceIdFrom:'query' }),
  asyncHandler(async (req,res) => {
    res.set('Cache-Control','no-store')
    const query = BatchQuery.parse(req.query)
    const result = await inspect(await checkedEngine(req,query.engineId),query)
    res.json(await piiRedactionService.redactPayload(req,result,'errors'))
  }))

r.post('/mission-control-api/batch-management/preview',requireAuth,validateBody(BatchPreview),
  requireAction('engine.instances.read',body),requireAction('engine.runtime.batches.manage',body),filters,
  asyncHandler(async (req,res) => {
    res.set('Cache-Control','no-store')
    const input = BatchPreview.parse(req.body)
    const result = await preview(await checkedEngine(req,input.engineId),input)
    res.json(await piiRedactionService.redactPayload(req,result,'errors'))
  }))

function creation(route: string) {
  return asyncHandler(async (req,res) => {
    res.set('Cache-Control','no-store')
    const input = CreateBatch.parse(req.body)
    if (creationRoutes[input.operation] !== route) throw Errors.validation('Operation does not match the reviewed action')
    res.json(await create(await checkedEngine(req,input.engineId),req.user!.userId,input))
  })
}
function update(action: string) {
  return asyncHandler(async (req,res) => {
    res.set('Cache-Control','no-store')
    const input = BatchChange.parse(req.body)
    res.json(await change(await checkedEngine(req,input.engineId),req.user!.userId,action,input))
  })
}
r.post('/mission-control-api/batch-management/suspend',requireAuth,validateBody(CreateBatch),...reviewAccess,
  requireAction('engine.runtime.batches.process-instances.suspend',body),filters,creation('suspend'))
r.post('/mission-control-api/batch-management/activate',requireAuth,validateBody(CreateBatch),...reviewAccess,
  requireAction('engine.runtime.batches.process-instances.activate',body),filters,creation('activate'))
r.post('/mission-control-api/batch-management/retries',requireAuth,validateBody(CreateBatch),...reviewAccess,
  requireAction('engine.runtime.batches.jobs.retry',body),filters,creation('retries'))
r.post('/mission-control-api/batch-management/variables',requireAuth,validateBody(CreateBatch),...reviewAccess,
  requireAction('engine.runtime.process-instances.variables.update',body),filters,creation('variables'))
r.post('/mission-control-api/batch-management/message',requireAuth,validateBody(CreateBatch),...reviewAccess,
  requireAction('engine.runtime.messages.correlate',body),filters,creation('message'))
r.post('/mission-control-api/batch-management/cancel-instances',requireAuth,validateBody(CreateBatch),...reviewAccess,
  requireAction('engine.runtime.batches.process-instances.delete',body),filters,creation('cancel-instances'))
r.post('/mission-control-api/batch-management/delete-instances',requireAuth,validateBody(CreateBatch),...reviewAccess,
  requireAction('engine.runtime.batches.history.delete',body),filters,creation('delete-instances'))
r.post('/mission-control-api/batch-management/removal-time',requireAuth,validateBody(CreateBatch),...reviewAccess,
  requireAction('engine.runtime.batches.removal-time',body),filters,creation('removal-time'))
r.post('/mission-control-api/batch-management/suspension',requireAuth,validateBody(BatchChange),...reviewAccess,
  requireAction('engine.runtime.batches.suspension.update',body),update('suspension'))
r.post('/mission-control-api/batch-management/retry',requireAuth,validateBody(BatchChange),...reviewAccess,
  requireAction('engine.runtime.batches.jobs.retry',body),update('retry'))
r.post('/mission-control-api/batch-management/skip',requireAuth,validateBody(BatchChange),...reviewAccess,
  requireAction('engine.runtime.batches.jobs.skip',body),update('skip'))
r.post('/mission-control-api/batch-management/cancel',requireAuth,validateBody(BatchChange),...reviewAccess,
  requireAction('engine.runtime.batches.cancel',body),update('cancel'))
r.post('/mission-control-api/batch-management/remove',requireAuth,validateBody(BatchChange),...reviewAccess,
  requireAction('engine.runtime.batches.record.delete',body),update('remove'))
r.post('/mission-control-api/batch-management/delete-history',requireAuth,validateBody(BatchChange),...reviewAccess,
  requireAction('engine.runtime.batches.history.delete',body),update('delete-history'))
export default r
