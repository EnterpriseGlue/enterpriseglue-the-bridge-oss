import { BinaryPreviewSchema, JavaPreviewSchema } from './java-preview.js';
import { z } from 'zod';

// Process definition schemas (API-only, no DB persistence)
export const ProcessDefinitionSchema = z.object({
  id: z.string(),
  key: z.string(),
  // Operaton returns null for unnamed definitions. Normalize to the existing
  // optional wire field so clients can fall back to the process key.
  name: z.preprocess(value => value === null ? undefined : value, z.string().optional()),
  version: z.number(),
  // Camunda-compatible engines use null when no version tag was deployed.
  versionTag: z.string().nullable().optional(),
  suspended: z.boolean().optional(),
}).passthrough();

export const ProcessDefXmlSchema = z.object({
  id: z.string().optional(),
  bpmn20Xml: z.string(),
});

// Starting an instance returns an engine-native process-instance object. The
// local API guarantees its id while preserving engine-specific fields for
// compatibility with existing callers and adapters.
export const ProcessInstanceStartResponseSchema = z.object({
  id: z.string(),
}).passthrough();

export const ProcessInstanceStartRequestSchema = z.object({
  engineId: z.string().min(1).refine(value => value === value.trim()),
  businessKey: z.string().optional(),
  variables: z.preprocess((input, context) => {
    // Record parsers can omit this reserved own key before key refinements run.
    if (input && typeof input === 'object' && Object.prototype.hasOwnProperty.call(input, '__proto__')) {
      context.addIssue({ code: 'custom', message: 'Unsupported variable name' });
      return z.NEVER;
    }
    return input;
  }, z.record(z.string(), z.unknown())).optional(),
}).strict().superRefine((request, context) => {
  try {
    JSON.stringify(request, (_key, value) => {
      if (typeof value === 'number' && !Number.isFinite(value)) throw new Error('Nonfinite JSON');
      return value;
    });
  } catch { context.addIssue({ code: 'custom', message: 'Process start input must contain finite JSON values' }); }
});

export const ProcessInstanceStartByDefinitionResponseSchema = ProcessInstanceStartResponseSchema.extend({
  id: z.string().min(1).refine(value => value === value.trim()),
  definitionId: z.string().min(1),
});

// Process instance schemas (API-only, no DB persistence)
export const RuntimeRowActionDecisionSchema = z.object({
  allowed: z.boolean(),
  reason: z.string().optional(),
});

export const ProcessInstanceRuntimeActionDecisionsSchema = z.object({
  suspension: RuntimeRowActionDecisionSchema,
  retry: RuntimeRowActionDecisionSchema,
  terminate: RuntimeRowActionDecisionSchema,
  migration: RuntimeRowActionDecisionSchema.optional(),
  modify: RuntimeRowActionDecisionSchema.optional(),
  variablesUpdate: RuntimeRowActionDecisionSchema.optional(),
}).passthrough();

export const ProcessInstanceSchema = z.object({
  id: z.string(),
  processDefinitionKey: z.string().optional(),
  // Operaton and Camunda return JSON null when no business key was supplied.
  // Accept that engine-native value so completed-instance history remains the
  // source of truth for state, definition identity, BPMN, and variables.
  businessKey: z.string().nullable().optional(),
  version: z.number().optional(),
  superProcessInstanceId: z.string().nullable().optional(),
  rootProcessInstanceId: z.string().nullable().optional(),
  startTime: z.string().nullable().optional(),
  endTime: z.string().nullable().optional(),
  state: z.enum(['ACTIVE', 'SUSPENDED', 'COMPLETED', 'CANCELED', 'INCIDENT']).optional(),
  hasIncident: z.boolean().optional(),
  runtimeActionDecisions: ProcessInstanceRuntimeActionDecisionsSchema.optional(),
}).passthrough();

export const PROCESS_INSTANCE_PAGE_SIZE = 50;
export const ProcessInstancePageSchema = z.object({
  items: z.array(ProcessInstanceSchema),
  total: z.number().int().nonnegative(),
});
export type ProcessInstancePage = z.infer<typeof ProcessInstancePageSchema>;

export const ProcessOverviewQuerySchema = z.object({
  engineId: z.string().min(1),
  days: z.enum(['7', '30', '90']),
}).strict();
export const ProcessOverviewSchema = z.object({
  startedAfter: z.string().datetime(),
  startedBefore: z.string().datetime(),
  starts: z.array(z.number().int().nonnegative()).min(6).max(9),
  active: z.number().int().nonnegative(),
  incidents: z.number().int().nonnegative(),
  suspended: z.number().int().nonnegative(),
  completed: z.number().int().nonnegative(),
  canceled: z.number().int().nonnegative(),
  measured: z.number().int().nonnegative().max(100),
  averageMs: z.number().nonnegative().nullable(),
});
export type ProcessOverview = z.infer<typeof ProcessOverviewSchema>;

export const IncidentGroupQuerySchema = z.object({
  startedAfter: z.string().datetime().optional(),
  startedBefore: z.string().datetime().optional(),
  engineId: z.string().min(1),
  process: z.string().max(255).optional(),
  version: z.coerce.number().int().positive().optional(),
  activity: z.string().max(255).optional(),
  minAgeMinutes: z.coerce.number().int().nonnegative().optional(),
  order: z.enum(['impact', 'oldest']).optional(),
  groupId: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  firstResult: z.coerce.number().int().nonnegative().optional(),
  maxResults: z.coerce.number().int().min(1).max(50).optional(),
}).strict();
export type IncidentGroupQuery = z.infer<typeof IncidentGroupQuerySchema>;

const IncidentGroupSchema = z.object({
  definitionId: z.string().min(1),
  id: z.string(),
  process: z.string(),
  version: z.number().int(),
  activity: z.string().optional(),
  oldest: z.number().optional(),
  affected: z.number().int().positive(),
});
export const IncidentGroupPageSchema = z.object({
  items: z.array(IncidentGroupSchema),
  total: z.number().int().nonnegative(),
  affected: z.number().int().nonnegative(),
  members: z.array(z.object({ id: z.string(), oldest: z.number().optional() })).optional(),
});
export type IncidentGroupPage = z.infer<typeof IncidentGroupPageSchema>;

// Detail reads are engine-native objects as well. Keep their adapter-specific
// fields while making the identifiers consumed by Instance Detail and its
// authorization decisions explicit at the shared route boundary.
export const ProcessInstanceDetailSchema = ProcessInstanceSchema.extend({
  processDefinitionId: z.string().optional(),
  definitionId: z.string().optional(),
  processDefinitionName: z.string().optional(),
  processDefinitionVersion: z.number().optional(),
}).passthrough();

export const ActivityCountByActivityIdSchema = z.record(z.string(), z.number().nonnegative());

const statusMode = z.literal('instance').optional().describe('Count each process instance once per activity, with incidents taking priority over active or suspended work.')

export const ActivityCountsByStateSchema = z.object({
  coverage: z.literal('unavailable').optional().describe('No counts are available within the diagram budget. Ignore all maps.'),
  active: ActivityCountByActivityIdSchema,
  incidents: ActivityCountByActivityIdSchema,
  suspended: ActivityCountByActivityIdSchema,
  canceled: ActivityCountByActivityIdSchema,
  completed: ActivityCountByActivityIdSchema,
  summary: z.object({
    active: z.number().int().nonnegative(),
    suspended: z.number().int().nonnegative(),
    incidents: z.number().int().nonnegative(),
    completed: z.number().int().nonnegative(),
    canceled: z.number().int().nonnegative(),
    openIncidents: z.number().int().nonnegative(),
    propagated: ActivityCountByActivityIdSchema,
    direct: ActivityCountByActivityIdSchema.optional(),
  }).optional(),
});

export const ActivityCountsByStateQueryParamsSchema = z.object({
  bounded: z.literal('true').optional().describe('Use a bounded instance summary. Large results return unavailable coverage.'),
  statusMode,
  engineId: z.string().optional(),
  startedAfter: z.iso.datetime({ offset: true }).describe('Inclusive lower bound on the process instance start time.').optional(),
  startedBefore: z.iso.datetime({ offset: true }).describe('Inclusive upper bound on the process instance start time.').optional(),
});

// Runtime variable values can carry engine-specific serialization metadata.
// Keep the common display and scope fields explicit without dropping adapter
// extensions after PII redaction.
export const ProcessInstanceVariableSchema = z.object({
  id: z.string().optional(),
  name: z.string().optional(),
  type: z.string(),
  value: z.unknown(),
  javaPreview: JavaPreviewSchema.optional(),
  binaryPreview: BinaryPreviewSchema.optional(),
  /** True when the caller may inspect metadata but lacks value disclosure. */
  valueRedacted: z.boolean().optional(),
  valueInfo: z.unknown().optional(),
  processInstanceId: z.string().nullable().optional(),
  executionId: z.string().nullable().optional(),
  activityInstanceId: z.string().nullable().optional(),
  taskId: z.string().nullable().optional(),
  createTime: z.string().nullable().optional(),
}).passthrough();

export const VariablesSchema = z.record(z.string(), ProcessInstanceVariableSchema);

// EnterpriseGlue uses engineId only to resolve authorization and the target
// engine. Keep values adapter-compatible: some engines accept the direct
// variable map while established callers provide an enclosing `variables`
// object with additional serialization metadata.
export const ProcessInstanceVariablesModifyRequestSchema = z.object({
  engineId: z.string().optional(),
  modifications: z.record(z.string(), z.unknown()),
});

export const ProcessInstanceRetryRequestSchema = z.object({
  engineId: z.string().optional(),
  jobIds: z.array(z.string()).optional(),
  externalTaskIds: z.array(z.string()).optional(),
  dueDate: z.string().optional(),
  retries: z.number().int().min(0).optional(),
});

// Historic activity-instance rows power the Instance Detail execution trail.
// Keep the fields rendered by that UI explicit while retaining engine-specific
// diagnostics and adapter extensions for compatibility.
export const ActivityInstanceSchema = z.object({
  id: z.string(),
  activityId: z.string().optional(),
  activityName: z.string().nullable().optional(),
  startTime: z.string().nullable().optional(),
  endTime: z.string().nullable().optional(),
  activityType: z.string().nullable().optional(),
  activityInstanceId: z.string().nullable().optional(),
  parentActivityInstanceId: z.string().nullable().optional(),
  executionId: z.string().nullable().optional(),
  calledProcessInstanceId: z.string().nullable().optional(),
  taskId: z.string().nullable().optional(),
  durationInMillis: z.number().nullable().optional(),
  canceled: z.boolean().optional(),
  completeScope: z.boolean().optional(),
}).passthrough();

export const ActivityInstanceListSchema = z.array(ActivityInstanceSchema);

export interface RuntimeActivityInstanceTree {
  id?: string | null;
  activityId?: string | null;
  activityName?: string | null;
  activityType?: string | null;
  parentActivityInstanceId?: string | null;
  childActivityInstances?: RuntimeActivityInstanceTree[] | null;
  childTransitionInstances?: RuntimeActivityInstanceTree[] | null;
  executionIds?: string[] | null;
  [key: string]: unknown;
}

/** Engine-native recursive activity tree used by Instance Detail. */
export const RuntimeActivityInstanceTreeSchema: z.ZodType<RuntimeActivityInstanceTree> = z.lazy(() => z.object({
  id: z.string().nullable().optional(),
  activityId: z.string().nullable().optional(),
  activityName: z.string().nullable().optional(),
  activityType: z.string().nullable().optional(),
  parentActivityInstanceId: z.string().nullable().optional(),
  childActivityInstances: z.array(RuntimeActivityInstanceTreeSchema).nullable().optional(),
  childTransitionInstances: z.array(RuntimeActivityInstanceTreeSchema).nullable().optional(),
  executionIds: z.array(z.string()).nullable().optional(),
}).passthrough());

// Incidents are engine-native runtime rows. The common fields power the
// instance-detail UI, while passthrough retains adapter-specific diagnostics.
export const ProcessInstanceIncidentSchema = z.object({
  id: z.string(),
  incidentType: z.string().nullable().optional(),
  type: z.string().nullable().optional(),
  activityId: z.string().nullable().optional(),
  configuration: z.string().nullable().optional(),
  jobId: z.string().nullable().optional(),
  incidentMessage: z.string().nullable().optional(),
  incidentTimestamp: z.string().nullable().optional(),
}).passthrough();

export const ProcessInstanceIncidentListSchema = z.array(ProcessInstanceIncidentSchema);

// The instance-detail job list is a narrow display view of engine-native jobs.
// Preserve diagnostic extensions and the legacy `duedate` spelling returned by
// some adapters.
export const ProcessInstanceJobSchema = z.object({
  id: z.string(),
  dueDate: z.string().nullable().optional(),
  duedate: z.string().nullable().optional(),
  retries: z.number().nullable().optional(),
  exceptionMessage: z.string().nullable().optional(),
}).passthrough();

export const ProcessInstanceJobListSchema = z.array(ProcessInstanceJobSchema);

// Failed external tasks are rendered in the instance-detail retry flow. Keep
// the fields it reads explicit and retain adapter-specific failure metadata.
export const ProcessInstanceExternalTaskSchema = z.object({
  id: z.string(),
  activityId: z.string().nullable().optional(),
  retries: z.number().nullable().optional(),
  errorMessage: z.string().nullable().optional(),
  errorDetails: z.string().nullable().optional(),
}).passthrough();

export const ProcessInstanceExternalTaskListSchema = z.array(ProcessInstanceExternalTaskSchema);

// Request schemas
export const PreviewCountRequest = z.object({
  engineId: z.string().optional(),
  processDefinitionKey: z.string().optional(),
  processDefinitionId: z.string().optional(),
  active: z.boolean().optional(),
  suspended: z.boolean().optional(),
  withIncident: z.boolean().optional(),
  withIncidents: z.boolean().optional(),
  variables: z.array(z.object({
    name: z.string(),
    operator: z.string(),
    value: z.any(),
  })).optional(),
}).passthrough();

// The engine-compatible request remains intentionally permissive at the route
// boundary, while every preview response has this stable public shape.
export const PreviewCountResponseSchema = z.object({
  count: z.number().int().nonnegative(),
}).strict();

// Runtime process-instance collection filters use their query-string wire
// representation so the shared route validation does not alter the
// Camunda-compatible adapter request. Unknown adapter filters remain intact.
export const ProcessInstanceCollectionQueryParamsSchema = z.object({
  statusMode,
  engineId: z.string().optional(),
  processDefinitionKey: z.string().optional(),
  processDefinitionId: z.string().optional(),
  superProcessInstanceId: z.string().optional(),
  activityId: z.string().optional(),
  startedAfter: z.string().optional(),
  startedBefore: z.string().optional(),
  active: z.enum(['true', 'false', '1', '0']).optional(),
  suspended: z.enum(['true', 'false', '1', '0']).optional(),
  withIncidents: z.enum(['true', 'false', '1', '0']).optional(),
  completed: z.enum(['true', 'false', '1', '0']).optional(),
  canceled: z.enum(['true', 'false', '1', '0']).optional(),
  includeActionDecisions: z.enum(['true']).optional(),
  includeTotal: z.enum(['true']).optional(),
  search: z.string().max(512).optional(),
  sortOrder: z.enum(['asc', 'desc']).optional(),
  firstResult: z.coerce.number().int().nonnegative().optional(),
  maxResults: z.coerce.number().int().positive().optional(),
}).passthrough();

// Types
export type ProcessDefinition = z.infer<typeof ProcessDefinitionSchema>;
export type ProcessDefXml = z.infer<typeof ProcessDefXmlSchema>;
export type ProcessInstanceStartResponse = z.infer<typeof ProcessInstanceStartResponseSchema>;
export type ProcessInstanceStartRequest = z.infer<typeof ProcessInstanceStartRequestSchema>;
export type ProcessInstanceStartByDefinitionResponse = z.infer<typeof ProcessInstanceStartByDefinitionResponseSchema>;
export type ProcessInstance = z.infer<typeof ProcessInstanceSchema>;
export type ProcessInstanceDetail = z.infer<typeof ProcessInstanceDetailSchema>;
export type ActivityCountByActivityId = z.infer<typeof ActivityCountByActivityIdSchema>;
export type ActivityCountsByState = z.infer<typeof ActivityCountsByStateSchema>;
export type ActivityCountsByStateQueryParams = z.infer<typeof ActivityCountsByStateQueryParamsSchema>;
export type PreviewCountRequest = z.infer<typeof PreviewCountRequest>;
export type PreviewCountResponse = z.infer<typeof PreviewCountResponseSchema>;
export type ProcessInstanceCollectionQueryParams = z.infer<typeof ProcessInstanceCollectionQueryParamsSchema>;
export type ProcessInstanceVariable = z.infer<typeof ProcessInstanceVariableSchema>;
export type Variables = z.infer<typeof VariablesSchema>;
export type ProcessInstanceVariablesModifyRequest = z.infer<typeof ProcessInstanceVariablesModifyRequestSchema>;
export type ProcessInstanceRetryRequest = z.infer<typeof ProcessInstanceRetryRequestSchema>;
export type ActivityInstance = z.infer<typeof ActivityInstanceSchema>;
export type ActivityInstanceList = z.infer<typeof ActivityInstanceListSchema>;
export type ProcessInstanceIncident = z.infer<typeof ProcessInstanceIncidentSchema>;
export type ProcessInstanceIncidentList = z.infer<typeof ProcessInstanceIncidentListSchema>;
export type ProcessInstanceJob = z.infer<typeof ProcessInstanceJobSchema>;
export type ProcessInstanceJobList = z.infer<typeof ProcessInstanceJobListSchema>;
export type ProcessInstanceExternalTask = z.infer<typeof ProcessInstanceExternalTaskSchema>;
export type ProcessInstanceExternalTaskList = z.infer<typeof ProcessInstanceExternalTaskListSchema>;

// Both reads use exactly the same scope. Engine tenant predicates are server-owned.
const browseDate = z.iso.datetime({ offset: true }).optional()
export const InstanceFiltersSchema = z.object({
  processDefinitionKey: z.string().min(1).optional(),
  processDefinitionId: z.string().min(1).optional(),
  superProcessInstanceId: z.string().min(1).optional(),
  activityId: z.string().min(1).optional(),
  active: z.boolean().optional(), suspended: z.boolean().optional(),
  withIncidents: z.boolean().optional(), completed: z.boolean().optional(), canceled: z.boolean().optional(),
  startedAfter: browseDate, startedBefore: browseDate, finishedAfter: browseDate, finishedBefore: browseDate,
  search: z.string().trim().max(512).optional(),
}).strict().refine(f => !(f.processDefinitionId && f.processDefinitionKey), 'Choose either a definition or a key')
  .refine(f => !(f.finishedAfter || f.finishedBefore) || !(f.active || f.suspended || f.withIncidents), 'Finish dates require history only')
  .refine(f => (!f.startedBefore || !f.startedAfter || Date.parse(f.startedBefore) >= Date.parse(f.startedAfter)) &&
    (!f.finishedBefore || !f.finishedAfter || Date.parse(f.finishedBefore) >= Date.parse(f.finishedAfter)), 'Invalid date range')
const InstanceScopeSchema = z.object({
  engineId: z.string().min(1), filters: InstanceFiltersSchema,
}).strict()
export const InstanceCountRequestSchema = InstanceScopeSchema.extend({
  background: z.boolean().optional(), jobId: z.uuid().optional(),
}).refine(q => !q.jobId || q.background === true, 'Status requests require background mode')
export const InstanceCountPendingSchema = z.union([
  z.object({ kind: z.literal('pending'), jobId: z.uuid() }),
  z.object({ kind: z.literal('waiting') }),
])
export const InstanceBrowseRequestSchema = InstanceScopeSchema.extend({
  sortBy: z.enum(['startTime','endTime']).optional(),
  sortOrder: z.enum(['asc','desc']).optional(),
  cursor: z.string().min(1).max(16384).optional(),
  limit: z.number().int().min(1).max(PROCESS_INSTANCE_PAGE_SIZE).optional(),
  includeActionDecisions: z.boolean().optional(),
}).refine(q => q.sortBy !== 'endTime' || !(q.filters.active || q.filters.suspended || q.filters.withIncidents), 'Finish order requires history only')
export const InstanceBrowsePageSchema = z.object({
  items: z.array(ProcessInstanceSchema).max(PROCESS_INSTANCE_PAGE_SIZE),
  continuation: z.enum(['more','unknown','end']),
  nextCursor: z.string().optional(),
  coverage: z.literal('liveOnly').optional(),
}).refine(page => (page.continuation === 'end') === !page.nextCursor, 'Invalid page continuation')
export const InstanceCountResultSchema = z.union([
  z.object({ kind: z.enum(['exact','observed']), count: z.number().int().nonnegative(), countedAt: z.iso.datetime() }),
  z.object({ kind: z.literal('unavailable'), reason: z.enum(['timeout','filter','inconsistent','budget','engine']), countedAt: z.iso.datetime() }),
])
export type InstanceFilters = z.infer<typeof InstanceFiltersSchema>
export type InstanceBrowseRequest = z.infer<typeof InstanceBrowseRequestSchema>
export type InstanceBrowsePage = z.infer<typeof InstanceBrowsePageSchema>
export type InstanceCountRequest = z.infer<typeof InstanceCountRequestSchema>
export type InstanceCountResult = z.infer<typeof InstanceCountResultSchema>
