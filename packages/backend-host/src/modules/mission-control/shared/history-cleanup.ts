import { Router } from 'express'
import { requireAuth } from '@enterpriseglue/shared/middleware/auth.js'
import { asyncHandler } from '@enterpriseglue/shared/middleware/errorHandler.js'
import { requireAction } from '@enterpriseglue/shared/middleware/requireAction.js'
import { validateBody, validateQuery } from '@enterpriseglue/shared/middleware/validate.js'
import { HistoryCleanupQuery, RunCleanup, RetryCleanup, UpdateRetention, CleanupFailureQuery } from '@enterpriseglue/shared/schemas/mission-control/history-cleanup.js'
import { overview, submitCleanup, diagnoseCleanup } from './history-cleanup-actions.js'

const r = Router()
const requireInstanceView = requireAction('engine.instances.read', { resourceResolver: 'engine.byId', resourceIdFrom: 'query' })


const writeChecks = [
  requireAction('engine.instances.read', { resourceResolver: 'engine.byId', resourceIdFrom: 'body' }),
  requireAction('engine.runtime.history-cleanup.read', { resourceResolver: 'engine.byId', resourceIdFrom: 'body' }),
]

export { checkedEngine } from './dedicated-engine.js'
import { checkedEngine } from './dedicated-engine.js'

r.get('/mission-control-api/history-cleanup',
  requireAuth,
  validateQuery(HistoryCleanupQuery),
  requireInstanceView,
  requireAction('engine.runtime.history-cleanup.read', { resourceIdFrom: 'query' }),
  asyncHandler(async (req, res) => {
    res.set('Cache-Control', 'no-store')
    const query = HistoryCleanupQuery.parse(req.query)
    res.json(await overview(await checkedEngine(req, query.engineId), query))
  }),
)

r.post('/mission-control-api/history-cleanup/run', requireAuth, validateBody(RunCleanup),
  ...writeChecks,
  requireAction('engine.runtime.history-cleanup.run', { resourceIdFrom: 'body' }),
  asyncHandler(async (req, res) => {
    res.set('Cache-Control', 'no-store')
    const input = RunCleanup.parse(req.body)
    const engine = await checkedEngine(req, input.engineId)
    res.json(await submitCleanup(engine, req.user!.userId, 'run', input))
  }),
)

r.post('/mission-control-api/history-cleanup/retry', requireAuth, validateBody(RetryCleanup),
  ...writeChecks,
  requireAction('engine.runtime.history-cleanup.retry', { resourceIdFrom: 'body' }),
  asyncHandler(async (req, res) => {
    res.set('Cache-Control', 'no-store')
    const input = RetryCleanup.parse(req.body)
    const engine = await checkedEngine(req, input.engineId)
    res.json(await submitCleanup(engine, req.user!.userId, 'retry', input))
  }),
)

r.post('/mission-control-api/history-cleanup/retention', requireAuth, validateBody(UpdateRetention),
  ...writeChecks,
  requireAction('engine.runtime.history-cleanup.retention', { resourceIdFrom: 'body' }),
  asyncHandler(async (req, res) => {
    res.set('Cache-Control', 'no-store')
    const input = UpdateRetention.parse(req.body)
    const engine = await checkedEngine(req, input.engineId)
    res.json(await submitCleanup(engine, req.user!.userId, 'retention', input))
  }),
)

r.get('/mission-control-api/history-cleanup/failure', requireAuth, validateQuery(CleanupFailureQuery),
  requireInstanceView,
  requireAction('engine.runtime.history-cleanup.failure', { resourceIdFrom: 'query' }),
  asyncHandler(async (req, res) => {
    res.set('Cache-Control', 'no-store')
    const input = CleanupFailureQuery.parse(req.query)
    const engine = await checkedEngine(req, input.engineId)
    res.json(await diagnoseCleanup(engine, input.jobId))
  }),
)

export default r
