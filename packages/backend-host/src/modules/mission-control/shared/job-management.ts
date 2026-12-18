import { Router, type Request } from 'express'
import { requireAuth } from '@enterpriseglue/shared/middleware/auth.js'
import { asyncHandler, Errors } from '@enterpriseglue/shared/middleware/errorHandler.js'
import { requireRuntimeCollectionAction, requireRuntimeDefinitionAction } from '@enterpriseglue/shared/middleware/requireAction.js'
import { validateBody, validateQuery } from '@enterpriseglue/shared/middleware/validate.js'
import { getDataSource } from '@enterpriseglue/shared/db/data-source.js'
import { Engine } from '@enterpriseglue/shared/infrastructure/persistence/entities/Engine.js'
import { JobIdentifier, JobWorkspaceQuery, RetryJob, SuspendJob, RunJob, ScheduleJob, SuspendDefinition, PrioritizeDefinition } from '@enterpriseglue/shared/schemas/mission-control/job-management.js'
import { inspectJobs, changeJob } from './job-management-service.js'

const r = Router()
async function connection(req: Request, id: string) {
  if ((req as Request & { engineId?: string }).engineId !== id) throw Errors.forbidden('Missing engine scope')
  const engine = await (await getDataSource()).getRepository(Engine).findOneBy({ id })
  if (!engine?.baseUrl || engine.lifecycleStatus === 'decommissioned') throw Errors.notFound('Engine')
  if (engine.tenancyMode === 'shared' && !req.authorizedRuntimeResourceScopes) throw Errors.forbidden('Missing tenant scope')
  return engine
}

r.get('/mission-control-api/job-management', requireAuth, validateQuery(JobWorkspaceQuery),
  requireRuntimeCollectionAction('engine.runtime.jobs.read', { resourceKind: 'process_definition' }),
  asyncHandler(async (req, res) => {
    res.set('Cache-Control', 'no-store')
    const query = JobWorkspaceQuery.parse(req.query)
    res.json(await inspectJobs(await connection(req, query.engineId), query, req.authorizedRuntimeResourceKeys, req.authorizedRuntimeResourceScopes))
  }),
)

const job = {
  resourceKind: 'process_definition', definitionPath: 'job', definitionReferenceField: 'processDefinitionId',
  definitionReferencePath: 'process-definition', engineIdFrom: 'body',
} as const
const definition = { ...job, definitionPath: 'job-definition' }
const checkId = asyncHandler(async (req, _res, next) => {
  if (!JobIdentifier.safeParse(req.params.id).success) throw Errors.validation('Invalid job identifier')
  next()
})

r.post('/mission-control-api/job-management/:id/retry', requireAuth, checkId, validateBody(RetryJob),
  requireRuntimeDefinitionAction('engine.runtime.jobs.retries.update', job),
  asyncHandler(async (req, res) => {
    res.set('Cache-Control', 'no-store')
    const change = RetryJob.parse(req.body)
    res.json(await changeJob(await connection(req, change.engineId), req.user!.userId, String(req.params.id),
      'retry', change, req.authorizedRuntimeResourceScopes))
  }),
)

r.post('/mission-control-api/job-management/:id/suspension', requireAuth, checkId, validateBody(SuspendJob),
  requireRuntimeDefinitionAction('engine.runtime.jobs.suspension.update', job),
  asyncHandler(async (req, res) => {
    res.set('Cache-Control', 'no-store')
    const change = SuspendJob.parse(req.body)
    res.json(await changeJob(await connection(req, change.engineId), req.user!.userId, String(req.params.id),
      'suspension', change, req.authorizedRuntimeResourceScopes))
  }),
)

r.post('/mission-control-api/job-management/:id/execute', requireAuth, checkId, validateBody(RunJob),
  requireRuntimeDefinitionAction('engine.runtime.jobs.execute', job),
  asyncHandler(async (req, res) => {
    res.set('Cache-Control', 'no-store')
    const change = RunJob.parse(req.body)
    res.json(await changeJob(await connection(req, change.engineId), req.user!.userId, String(req.params.id),
      'execute', change, req.authorizedRuntimeResourceScopes))
  }),
)

r.post('/mission-control-api/job-management/:id/due-date', requireAuth, checkId, validateBody(ScheduleJob),
  requireRuntimeDefinitionAction('engine.runtime.jobs.due-date.update', job),
  asyncHandler(async (req, res) => {
    res.set('Cache-Control', 'no-store')
    const change = ScheduleJob.parse(req.body)
    res.json(await changeJob(await connection(req, change.engineId), req.user!.userId, String(req.params.id),
      'due-date', change, req.authorizedRuntimeResourceScopes))
  }),
)

r.post('/mission-control-api/job-management/:id/definition-retry', requireAuth, checkId, validateBody(RetryJob),
  requireRuntimeDefinitionAction('engine.runtime.job-definitions.retries.update', definition),
  asyncHandler(async (req, res) => {
    res.set('Cache-Control', 'no-store')
    const change = RetryJob.parse(req.body)
    res.json(await changeJob(await connection(req, change.engineId), req.user!.userId, String(req.params.id),
      'definition-retry', change, req.authorizedRuntimeResourceScopes))
  }),
)

r.post('/mission-control-api/job-management/:id/definition-suspension', requireAuth, checkId, validateBody(SuspendDefinition),
  requireRuntimeDefinitionAction('engine.runtime.job-definitions.suspension.update', definition),
  asyncHandler(async (req, res) => {
    res.set('Cache-Control', 'no-store')
    const change = SuspendDefinition.parse(req.body)
    res.json(await changeJob(await connection(req, change.engineId), req.user!.userId, String(req.params.id),
      'definition-suspension', change, req.authorizedRuntimeResourceScopes))
  }),
)

r.post('/mission-control-api/job-management/:id/priority', requireAuth, checkId, validateBody(PrioritizeDefinition),
  requireRuntimeDefinitionAction('engine.runtime.job-definitions.priority.update', definition),
  asyncHandler(async (req, res) => {
    res.set('Cache-Control', 'no-store')
    const change = PrioritizeDefinition.parse(req.body)
    res.json(await changeJob(await connection(req, change.engineId), req.user!.userId, String(req.params.id),
      'priority', change, req.authorizedRuntimeResourceScopes))
  }),
)

export default r
