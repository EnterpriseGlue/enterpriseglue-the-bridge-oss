import { z } from 'zod'

export const JobIdentifier = z.string().trim().min(1).max(255).regex(/^(?!\.{1,2}$)[^/\\?#\u0000-\u001f]+$/)
const date = z.string().datetime({ offset: true })
export const JobWorkspaceQuery = z.object({
  engineId: JobIdentifier,
  view: z.enum(['jobs', 'definitions', 'history', 'processes', 'trace', 'historic-trace']),
  processDefinitionId: JobIdentifier.optional(), processDefinitionKey: JobIdentifier.optional(),
  jobId: JobIdentifier.optional(), logId: JobIdentifier.optional(),
  activityId: JobIdentifier.optional(), processInstanceId: JobIdentifier.optional(),
  group: z.enum(['all', 'failed', 'timers', 'suspended']).optional(),
  retries: z.enum(['remaining', 'exhausted']).optional(),
  from: date.optional(), to: date.optional(),
  firstResult: z.coerce.number().int().min(0).max(2147483647).default(0),
  maxResults: z.coerce.number().int().min(1).max(24).default(6),
}).strict()
export type WorkspaceQuery = z.infer<typeof JobWorkspaceQuery>

const row = z.object({
  id: JobIdentifier, processDefinitionId: z.string().nullable(), process: z.string(),
  instance: z.string().nullable(), def: z.string().nullable(), activity: z.string(), type: z.string(),
  config: z.string().nullable(), paused: z.boolean(), priority: z.number().nullable(),
  retries: z.number().nullable(), due: z.string().nullable(), created: z.string().nullable(),
  failure: z.boolean(), revision: z.string().optional(), blocked: z.boolean().optional(),
  existing: z.number().optional(), exhausted: z.number().optional(),
  futureOnlyPriority: z.boolean().optional(),
  event: z.enum(['Created','Failed','Succeeded','Deleted']).optional(),
  jobId: z.string().nullable().optional(),
})
export const JobWorkspace = z.object({
  rows: z.array(row), total: z.number().int().nonnegative(),
  counts: z.array(z.number().int().nonnegative()).optional(),
  trace: z.array(z.string()).nullable().optional(), incident: z.string().nullish(),
  partial: z.boolean().optional(),
})
export type JobWorkspaceData = z.infer<typeof JobWorkspace>
export type JobRow = z.infer<typeof row>

export const RunJob = z.object({
  engineId: JobIdentifier, reason: z.string().trim().min(1).max(300),
  confirmed: z.literal(true), revision: z.string().regex(/^[0-9a-f]{64}$/),
}).strict()
export const RetryJob = RunJob.extend({
  retries: z.number().int().positive().max(2147483647), dueDate: date.optional(),
})
export const SuspendJob = RunJob.extend({ suspended: z.boolean() })
export const SuspendDefinition = SuspendJob.extend({ includeJobs: z.boolean() })
export const ScheduleJob = z.union([
  RunJob.extend({ dueDate: date, cascade: z.boolean() }),
  RunJob.extend({ creationDateBased: z.boolean() }),
])
// Future-only overrides require the non-cascading engine endpoint. A reset
// always preserves current jobs and cannot request a cascade.
export const PrioritizeDefinition = z.union([
  RunJob.extend({ priority: z.number().int().safe(), includeJobs: z.boolean() }),
  RunJob.extend({ priority: z.null(), includeJobs: z.literal(false) }),
])
export type JobChange = z.infer<typeof RunJob | typeof RetryJob | typeof SuspendJob | typeof SuspendDefinition | typeof ScheduleJob | typeof PrioritizeDefinition>
