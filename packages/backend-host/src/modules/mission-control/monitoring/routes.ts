import { Router } from 'express'
import { requireAuth } from '@enterpriseglue/shared/middleware/auth.js'
import { asyncHandler } from '@enterpriseglue/shared/middleware/errorHandler.js'
import { requireAction } from '@enterpriseglue/shared/middleware/requireAction.js'
import { validateBody, validateQuery } from '@enterpriseglue/shared/middleware/validate.js'
import { MonitoringQuery, AcknowledgeAlert } from '@enterpriseglue/shared/schemas/mission-control/monitoring.js'
import { checkedEngine } from '../shared/dedicated-engine.js'
import { monitor, acknowledge } from './service.js'

const r = Router()
r.get('/mission-control-api/monitoring', requireAuth, validateQuery(MonitoringQuery),
  requireAction('engine.instances.read', { resourceResolver:'engine.byId', resourceIdFrom:'query' }),
  requireAction('engine.runtime.monitoring.read', { resourceIdFrom:'query' }),
  asyncHandler(async (req,res) => {
    res.set('Cache-Control','no-store')
    const {engineId} = MonitoringQuery.parse(req.query)
    res.json(await monitor(await checkedEngine(req,engineId)))
  }))

r.post('/mission-control-api/monitoring/acknowledge', requireAuth, validateBody(AcknowledgeAlert),
  requireAction('engine.instances.read', { resourceResolver:'engine.byId', resourceIdFrom:'body' }),
  requireAction('engine.runtime.monitoring.read', { resourceIdFrom:'body' }),
  requireAction('engine.runtime.monitoring.acknowledge', { resourceIdFrom:'body' }),
  asyncHandler(async (req,res) => {
    res.set('Cache-Control','no-store')
    const input = AcknowledgeAlert.parse(req.body)
    res.json(await acknowledge(await checkedEngine(req,input.engineId),input,req.user!.userId))
  }))

export default r
