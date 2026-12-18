import { z } from 'zod'
import { OperationReview } from './history-cleanup.js'

export const MonitoringQuery = OperationReview.pick({ engineId: true }).strict()
export const AcknowledgeAlert = OperationReview.extend({
  alertId: z.string().uuid(),
  reason: z.string().trim().min(1).max(180).regex(/^[^\u0000-\u001f\u007f]+$/),
}).strict()
const count = z.number().int().nonnegative()
export const Signal = z.enum(['cleanup', 'overdue', 'backlog', 'retry', 'batch', 'lock', 'orphan'])
export type SignalId = z.infer<typeof Signal>
export const MonitoringAlert = z.object({
  id: z.string().uuid(),
  rule: Signal,
  target: z.string().min(1).max(255),
  first: count, last: count, observations: count, value: count,
  clearChecks: count, recovered: count.optional(),
  notified: count, notifications: count,
  acknowledgment: z.object({ at: count, user: z.string(), note: z.string() }).optional(),
})
export const Measures = z.object({ process: count.nullable(), decision: count.nullable(), batch: count.nullable() })
export const DailySample = Measures.extend({ at: count })
const source = z.object({ success: count.nullable(), current: z.boolean(), partial: z.boolean() })
export const Coverage = z.object({
  cleanup: source, history: source, jobs: source, batches: source,
})
export const MonitoringSummary = z.object({
  checked: count,
  coverage: Coverage,
  window: z.object({ enabled: z.boolean(), start: z.string().nullable(), end: z.string().nullable() }).nullable(),
  removals: Measures.nullable(),
  incidents: count.nullable(),
  unknown: z.array(Signal),
})
export const MonitoringResponse = MonitoringSummary.extend({
  engineId: z.string(), revision: z.string(), stale: z.boolean(),
  alerts: z.array(MonitoringAlert), daily: z.array(DailySample),
})
export type Alert = z.infer<typeof MonitoringAlert>
export type Daily = z.infer<typeof DailySample>
export type Summary = z.infer<typeof MonitoringSummary>
export type Monitoring = z.infer<typeof MonitoringResponse>
export type Acknowledgment = z.infer<typeof AcknowledgeAlert>

export const dayMs = 86_400_000
export const intervalMs = 300_000
export const staleMs = intervalMs * 2
export const sampleDay = (at: number) => Math.floor(at / dayMs)

export function consecutive(samples: Daily[], key: keyof z.infer<typeof Measures>, now: number, days: number) {
  const result: number[] = []
  for (const sample of samples.slice(-days).reverse()) {
    const n = sample[key]
    if (n === null || sampleDay(sample.at) !== sampleDay(now) - result.length) break
    result.unshift(n)
  }
  return result
}
