import { z } from 'zod'
import { JobIdentifier as id } from './job-management.js'
import { OperationReceipt, OperationReview } from './history-cleanup.js'

export const operations = {
  suspend: ['Suspend process instances', '/process-instance/suspended-async', 'Running processes'],
  activate: ['Activate process instances', '/process-instance/suspended-async', 'Suspended processes'],
  jobs: ['Set job retries', '/process-instance/job-retries', 'Running processes'],
  external: ['Set external task retries', '/external-task/retries-async', 'Running processes'],
  variables: ['Set variables', '/process-instance/variables-async', 'Running processes'],
  message: ['Correlate message', '/process-instance/message-async', 'Running processes'],
  cancelInstances: ['Delete running process instances', '/process-instance/delete', 'Running processes'],
  deleteProcesses: ['Delete finished process instances', '/history/process-instance/delete', 'Finished processes'],
  deleteDecisions: ['Delete decision instances', '/history/decision-instance/delete', 'Decision history'],
  processRemoval: ['Set process removal time', '/history/process-instance/set-removal-time', 'Finished processes'],
  decisionRemoval: ['Set decision removal time', '/history/decision-instance/set-removal-time', 'Decision history'],
  batchRemoval: ['Set batch removal time', '/history/batch/set-removal-time', 'Batch history'],
} as const
export type Operation = keyof typeof operations
export const operationKeys = Object.keys(operations) as [Operation, ...Operation[]]
export const selectionLimit = 500
const ids = z.array(id).max(selectionLimit)
const count = z.number().int().nonnegative()
const retries = z.number().int().positive().max(2147483647)
const text = z.string().trim().min(1).max(255)
const values = z.array(text).min(1).max(100)
export const BatchFilters = z.object({
  ids: z.array(id).min(1).max(100).optional(), keys: values.optional(), business: values.optional(),
  variable: text.optional(), values: values.optional(),
}).strict()
export const BatchOptions = z.object({
  retries: retries.optional(), skipCustomListeners: z.boolean().optional(), messageName: text.optional(),
  variables: z.array(z.object({ name: text, value: z.union([z.string().max(4000), z.number().int().min(-2147483648).max(2147483647), z.boolean()]) }).strict()).min(1).max(30).optional(),
  mode: z.enum(['calculated','absolute','cleared']).optional(),
  date: z.string().datetime().optional(), hierarchical: z.boolean().optional(),
}).strict()
export type Options = z.infer<typeof BatchOptions>
export const BatchQuery = z.object({
  engineId: id, view: z.enum(['active','history','tracking','failures','trace','receipt']),
  batchId: id.optional(), jobId: id.optional(),
  offset: z.coerce.number().int().nonnegative().max(10000000).default(0),
  limit: z.coerce.number().int().positive().max(100).default(50),
}).strict()
const selection = {
  engineId: id, operation: z.enum(operationKeys), options: BatchOptions,
  filters: BatchFilters, selected: ids.optional(), all: z.boolean().optional(),
}
export const BatchPreview = z.object(selection).strict()
export const CreateBatch = OperationReview.extend({ ...selection, acknowledge: z.boolean() }).strict()
export const BatchChange = OperationReview.extend({
  batchId: id, acknowledge: z.boolean(), jobIds: ids.optional(), retries: retries.optional(),
  suspended: z.boolean().optional(), all: z.boolean().optional(), expectedFailures: count.positive().optional(),
}).strict()
export type Preview = z.infer<typeof BatchPreview>
export type Creation = z.infer<typeof CreateBatch>
export type Change = z.infer<typeof BatchChange>
export type InventoryQuery = z.infer<typeof BatchQuery>
export const Target = z.object({
  id, key: z.string(), name: z.string(), business: z.string().nullish(), time: z.string().nullish(),
  root: id.nullish(), tenant: z.string().nullish(), removal: z.string().nullish(), definition: z.string().nullish(),
})
export const Scope = z.object({
  rows: z.array(Target), related: ids, truncated: z.boolean(), revision: z.string(),
  warning: z.boolean(), request: z.string().optional(),
})
export type Selection = z.infer<typeof Scope>
export type TargetRow = z.infer<typeof Target>
export const ManagedBatch = z.object({
  id, trackingId: id.nullish(), type: z.string(), started: z.string().nullish(), ended: z.string().nullish(),
  execution: z.string().nullish(), user: z.string().nullish(), tenant: z.string().nullish(), removal: z.string().nullish(),
  total: count.nullish(), created: count.nullish(), remaining: count.nullish(), failed: count.nullish(),
  items: count.nullish(), perSeed: count.nullish(), skipped: count.optional(),
  seed: id.nullish(), monitor: id.nullish(), executionDefinition: id.nullish(),
  state: z.string(), revision: z.string(), receipt: z.string().nullish(),
})
export const Failure = z.object({
  id, definition: id, phase: z.enum(['Seed','Execution','Monitor']), retries: count,
  error: z.string(), time: z.string().nullish(), eligible: z.boolean(),
})
export const BatchInventory = z.object({
  rows: z.array(ManagedBatch), failures: z.array(Failure), total: count, revision: z.string().optional(),
  trace: z.array(z.string()).nullish(), receipt: OperationReceipt.nullish(),
  historyAvailable: z.boolean().optional(), incomplete: z.boolean().optional(),
})
export const BatchOutcome = OperationReceipt.extend({ accepted: ids.optional(), rejected: ids.optional(), trackingFailed: z.boolean().optional() })
export type Inventory = z.infer<typeof BatchInventory>
export type BatchRow = z.infer<typeof ManagedBatch>
export type FailedJob = z.infer<typeof Failure>
export type Outcome = z.infer<typeof BatchOutcome>

export const creationRoutes: Record<Operation,string> = {
  suspend: 'suspend',
  activate: 'activate',
  jobs: 'retries',
  external: 'retries',
  variables: 'variables',
  message: 'message',
  cancelInstances: 'cancel-instances',
  deleteDecisions: 'delete-instances',
  deleteProcesses: 'delete-instances',
  processRemoval: 'removal-time',
  decisionRemoval: 'removal-time',
  batchRemoval: 'removal-time',
}
