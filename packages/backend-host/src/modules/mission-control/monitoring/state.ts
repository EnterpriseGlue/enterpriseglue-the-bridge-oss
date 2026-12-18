import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import {
  consecutive, dayMs, intervalMs, sampleDay, staleMs, MonitoringAlert, DailySample, MonitoringSummary,
  type Alert, type Daily, type SignalId, type Summary,
} from '@enterpriseglue/shared/schemas/mission-control/monitoring.js'

const Candidate = z.object({
  kind: z.enum(['lock', 'orphan']), target: z.string(), fingerprint: z.string(),
  since: z.number(), seen: z.number(),
})
export type Candidate = z.infer<typeof Candidate>
export type State = { summary: Summary; daily: Daily[]; alerts: Alert[]; candidates: Candidate[] }
export const RecordData = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('summary'), value: MonitoringSummary }),
  z.object({ kind: z.literal('day'), value: DailySample }),
  z.object({ kind: z.literal('alert'), value: MonitoringAlert }),
  z.object({ kind: z.literal('candidate'), value: Candidate }),
])
export type Evidence = {
  failed: {id: string; retries: number; suspended: boolean; dueDate: string | null}[] | null
  batches: {id: string; failedJobs: number}[] | null
  retries: string[] | null
  locks: {id: string; fingerprint: string}[] | null
  orphans: {id: string; fingerprint: string}[] | null
  incidents: number | null
  window: Summary['window']
  removals: Summary['removals']
  sample?: Daily
}

const missing = { current: false, partial: false, success: null }
export function initial(): State {
  return { summary: { checked: 0, coverage: { cleanup: missing, history: missing, jobs: missing, batches: missing },
    incidents: null, window: null, removals: null, unknown: [] }, alerts: [], daily: [], candidates: [] }
}

export function evaluate(previous: State, evidence: Evidence, now: number): State {
  const { failed, batches, retries, locks, orphans, sample, incidents, window, removals } = evidence
  const before = previous.summary
  const continuous = now - before.checked < staleMs
  const daily = previous.daily.filter(d => sampleDay(now) - sampleDay(d.at) < 30 && (!sample || sampleDay(d.at) !== sampleDay(now)))
  if (sample) daily.push(sample)
  const source = (key: keyof Summary['coverage'], current: boolean, partial = false) =>
    ({ current, partial, success: current ? now : before.coverage[key].success })
  const coverage = {
    cleanup: source('cleanup', !!failed, !!failed && (!removals || Object.values(removals).includes(null))),
    history: sample ? source('history', [sample.process,sample.batch,sample.decision].some(n => n !== null),
      [sample.process,sample.batch,sample.decision].includes(null)) : before.coverage.history,
    jobs: source('jobs', !!retries, !locks || !orphans || incidents == null),
    batches: source('batches', !!batches),
  }
  const candidates: Candidate[] = []
  const unknown: SignalId[] = []
  const alerts: Alert[] = previous.alerts.filter(a => a.recovered && now - a.recovered < 30 * dayMs)
  const open = previous.alerts.filter(a => !a.recovered)
  function reconcile(rule: SignalId, findings: Map<string, number> | null, dailyRule = false, pending?: Set<string>) {
    const existing = open.filter(a => a.rule === rule)
    if (!findings) unknown.push(rule)
    if (dailyRule && !sample) {
      alerts.push(...existing)
      return
    }
    for (const alert of existing) {
      // A suspect target is still present while its consecutive checks rebuild
      // after a gap. Only an actual absence can count towards recovery.
      if (!findings || pending?.has(alert.target)) {
        alerts.push({...alert, clearChecks: 0})
        continue
      }
      const value = findings.get(alert.target)
      findings.delete(alert.target)
      const adjacent = dailyRule ? sampleDay(now)-sampleDay(alert.last)===1 : continuous
      const clearChecks = value != null ? 0 : 1 + (adjacent ? alert.clearChecks : 0)
      const remind = !alert.acknowledgment && !clearChecks && now - alert.notified >= 6 * intervalMs
      alerts.push({ ...alert, value: value ?? alert.value, last: now, clearChecks,
        observations: alert.observations + 1,
        ...(remind && { notified: now, notifications: alert.notifications + 1 }),
        ...(clearChecks >= 2 && { recovered: now }) })
    }
    findings?.forEach((value, target) => alerts.push({
      id: randomUUID(), rule, target, value, first: now, last: now, clearChecks: 0,
      observations: 1, notifications: 1, notified: now,
    }))
  }
  reconcile('cleanup', failed && new Map(failed.filter(j => !j.retries).map(j => [j.id, 0])))
  reconcile('overdue', failed && new Map(failed.flatMap(j => {
    const due = j.dueDate ? Date.parse(j.dueDate) : NaN
    return window?.enabled && !j.suspended && j.retries > 0 && now - due > 900_000 ? [[j.id, due] as const] : []
  })))
  reconcile('batch', batches && new Map(batches.filter(b => b.failedJobs > 0).map(b => [b.id, b.failedJobs])))
  reconcile('retry', retries && new Map(retries.map(id => [id, 0])))
  for (const [kind, rows] of [['lock', locks], ['orphan', orphans]] as const) {
    const found = new Map<string, number>()
    const pending = new Set<string>()
    for (const {id, fingerprint} of rows ?? []) {
      const prior = continuous && previous.candidates.find(c => c.kind === kind && c.target === id && c.fingerprint === fingerprint)
      const since = prior ? prior.since : now
      const seen = prior ? prior.seen + 1 : 1
      candidates.push({ kind, target: id, fingerprint, since, seen })
      if (kind === 'lock' ? now - since >= 1_800_000 : seen >= 3) found.set(id, kind === 'lock' ? Math.floor((now - since)/60_000) : seen)
      else pending.add(id)
    }
    reconcile(kind, rows && found, false, pending)
  }
  const counts = consecutive(daily, 'process', now, 7)
  const first = counts[0]
  const growth = counts.length === 7 && first > 0 ? (counts[6] - first) / first : null
  reconcile('backlog', growth === null ? null : new Map(growth >= 0.15 ? [['Processes', Math.round(growth * 1000)]] : []), true)
  return { daily, alerts, candidates, summary: { checked: now, coverage, unknown, incidents, window, removals } }
}
