import type { Alert, Monitoring, SignalId } from '@enterpriseglue/shared/schemas/mission-control/monitoring.js'

export const date = (ms: number) => new Date(ms).toISOString().slice(0,10)
export const utc = (ms: number | null) => ms ? new Date(ms).toISOString().slice(0,16).replace('T',' ')+' UTC' : 'Unavailable'
export const fmt = (value: number | null | undefined) => value == null ? 'Unavailable' : value.toLocaleString()
export const states = ['Needs review', 'Acknowledged', 'Recovered']
export const status = (a: Alert) => a.recovered ? 2 : a.acknowledgment ? 1 : 0
export const critical = (a: Alert) => ['cleanup','batch','retry'].includes(a.rule)
export const confidence = (a: Alert, data: Monitoring) => data.stale || data.unknown.includes(a.rule) ? 'Unknown' :
  a.rule === 'lock' ? 'Medium' : a.rule === 'orphan' ? 'Low' : 'High'

export const rules: Record<SignalId, { title: string; source: 'Jobs'|'History cleanup'|'Batches'; condition: string; advice: string }> = {
  cleanup: {
    title: 'History cleanup failed', source: 'History cleanup',
    condition: 'A cleanup worker has no retries left.',
    advice: 'Read the worker log and check database availability before reviewing a retry. Other workers may still be running.',
  },
  overdue: {
    title: 'Cleanup overdue', source: 'History cleanup',
    condition: 'An enabled, unsuspended cleanup worker is more than 15 minutes past due.',
    advice: 'Check the cleanup window and executor queue. A due date alone cannot confirm a missed execution.',
  },
  batch: {
    title: 'Batch retries exhausted', source: 'Batches',
    condition: 'The batch statistics report one or more failed jobs.',
    advice: 'Review the failed jobs together. Check their phases and resolve the underlying failure before considering a retry.',
  },
  retry: {
    title: 'Job retries exhausted', source: 'Jobs',
    condition: 'A process job has no retries left.',
    advice: 'Review the job log and incident before considering a retry. Check whether the activity could repeat external work.',
  },
  backlog: {
    title: 'Cleanup backlog growing', source: 'History cleanup',
    condition: 'Eligible process instances grew by at least 15% across seven consecutive daily counts.',
    advice: 'Compare eligibility by definition with the last cleanup window. Check changes in retention and process volume.',
  },
  lock: {
    title: 'Long-running job lock', source: 'Jobs',
    condition: 'The same job lock was observed for at least 30 minutes.',
    advice: 'Check expected activity duration and executor health. A long-running task can legitimately hold a lock.',
  },
  orphan: {
    title: 'Possible orphaned job', source: 'Jobs',
    condition: 'Three consecutive reads did not find the referenced execution.',
    advice: 'Verify execution visibility and the job type with the engine owner. Keep the job intact while investigating.',
  },
}

export function evidence(a: Alert) {
  if (a.recovered) return 'Two clear checks confirmed recovery'
  if (a.clearChecks) return 'One clear check · awaiting another'
  switch (a.rule) {
    case 'batch': return fmt(a.value) + (a.value === 1 ? ' failed job' : ' failed jobs')
    case 'backlog': return 'Eligible instances up '+a.value/10+'% in 7 days'
    case 'overdue': return 'Worker due '+utc(a.value)
    case 'lock': return 'Same lock observed for '+a.value+' min'
    case 'orphan': return 'Execution missing in '+a.value+' checks'
    default: return 'No retries left'
  }
}

export function destination(engineId: string, alert: Alert) {
  const p = new URLSearchParams({engineId})
  const source = rules[alert.rule].source
  if (alert.rule !== 'backlog') p.set(source === 'Batches' ? 'batchId' : 'jobId', alert.target)
  return '/mission-control/'+source.toLowerCase().replace(' ','-')+'?'+p
}
