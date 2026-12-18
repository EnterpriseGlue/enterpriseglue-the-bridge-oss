import { z } from 'zod';

export const cleanupPageSize = 20;
export const HistoryCleanupQuery = z.object({
  engineId: z.string().trim().min(1).max(255),
  inventory: z.literal('full').optional(),
  category: z.enum(['process', 'decision', 'batch']).default('process'),
  period: z.enum(['day', 'week', 'month']).default('day'),
  page: z.coerce.number().int().min(1).max(10000).default(1),
}).strict();

const count = z.number().int().nonnegative();
const timestamp = z.string().datetime({ offset: true });
export const HistoryRow = z.object({
  definitionId: z.string().nullish(),
  key: z.string(),
  name: z.string().nullable(),
  version: count.nullable(),
  tenantId: z.string().nullable(),
  ttlDays: count.nullable(),
  finished: count,
  cleanable: count,
})
const identifier = z.string().min(1).max(255).regex(/^[^/?#\\\u0000-\u001f]+$/).refine(v => v !== '.' && v !== '..')
export const OperationReview = z.object({
  engineId: identifier,
  revision: z.string().regex(/^[a-f0-9]{64}$/),
  reason: z.string().trim().min(1).max(300).regex(/^[^\r\n\u0000-\u001f]+$/),
  confirmed: z.literal(true),
}).strict()
export const RunCleanup = OperationReview.extend({ permanentDeletion: z.literal(true) })
export const RetryCleanup = OperationReview.extend({ jobId: identifier })
export const UpdateRetention = OperationReview.extend({
  category: z.enum(['process', 'decision']),
  definitionId: identifier,
  version: count.positive(),
  previous: count.nullable(),
  days: count.max(2147483647).nullable(),
  acknowledgeRisk: z.boolean(),
})
export const OperationReceipt = z.object({
  id: z.string(), action: z.string(), target: z.string(),
  status: z.enum(['pending', 'accepted', 'verified', 'failed', 'unknown']),
  submittedAt: timestamp, resultId: z.string().optional(),
})
export const CleanupFailureQuery = z.object({ engineId: identifier, jobId: identifier }).strict()
export const CleanupFailure = z.object({
  jobId: z.string(), incidentAt: timestamp.nullable(), trace: z.array(z.string()).nullable(),
})
export type Receipt = z.infer<typeof OperationReceipt>
export type CleanupRow = z.infer<typeof HistoryRow>
export type CleanupCategory = CleanupQuery['category']

export const HistoryCleanupResponse = z.object({
  revision: z.string().optional(),
  receipt: OperationReceipt.nullish(),
  inventory: z.object({
    process: z.array(HistoryRow).nullable(),
    decision: z.array(HistoryRow).nullable(),
    batch: z.array(HistoryRow).nullable(),
  }).optional(),
  engineId: z.string(),
  observedAt: timestamp,
  window: z.object({
    enabled: z.boolean(),
    start: timestamp.nullable(),
    end: timestamp.nullable(),
  }),
  jobs: z.array(z.object({
    id: z.string(),
    dueDate: timestamp.nullable(),
    retries: count,
    suspended: z.boolean(),
    hasException: z.boolean(),
  })).nullable(),
  report: z.object({
    rows: z.array(HistoryRow).max(cleanupPageSize),
    hasNext: z.boolean(),
  }).nullable(),
  metrics: z.object({
    start: timestamp,
    processes: count.nullable(),
    decisions: count.nullable(),
    batches: count.nullable(),
  }),
});

export type CleanupQuery = z.infer<typeof HistoryCleanupQuery>;
export type CleanupOverview = z.infer<typeof HistoryCleanupResponse>;
