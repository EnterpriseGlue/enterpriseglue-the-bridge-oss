import { z } from 'zod'
import { JobIdentifier } from '@enterpriseglue/shared/schemas/mission-control/job-management.js'
import { digest } from '../shared/operation-receipts.js'

type Job = { id: string; lockOwner?: string | null; lockExpirationTime?: string | null }
type Lock = { id: string; fingerprint: string }
const snapshot = z.object({
  version: z.literal(1),
  jobs: z.array(z.discriminatedUnion('locked', [
    z.object({ id: JobIdentifier, locked: z.literal(false) }).strict(),
    z.object({
      id: JobIdentifier, locked: z.literal(true), token: z.string().regex(/^[a-f0-9]{64}$/),
      expiresAt: z.number().int().positive().safe(),
    }).strict(),
  ])).max(500),
}).strict()

// Some connectors already supply native locks. Missing fields cannot be
// interpreted as null and a partial response cannot establish recovery.
function nativeLocks(jobs: Job[], now: number): Lock[] | null {
  if (!jobs.length) return null
  const locks: Lock[] = []
  for (const {id, lockOwner, lockExpirationTime} of jobs) {
    if (lockOwner === null && lockExpirationTime === null) continue
    if (!lockOwner?.trim() || !lockExpirationTime) return null
    const end = Date.parse(lockExpirationTime)
    if (!Number.isFinite(end)) return null
    if (end > now) locks.push({id, fingerprint: digest([id, lockOwner, end])})
  }
  return locks
}

export async function observeLocks(jobs: Job[], now: number, read: () => Promise<unknown>): Promise<Lock[] | null> {
  const native = nativeLocks(jobs, now)
  if (native) return native
  const {jobs: observed} = snapshot.parse(await read())
  const expected = new Set(jobs.map(j => j.id))
  const locks: Lock[] = []
  for (const job of observed) {
    if (!expected.delete(job.id)) return null
    if (job.locked && job.expiresAt > now) {
      locks.push({id: job.id, fingerprint: digest([job.id, job.token, job.expiresAt])})
    }
  }
  // Job turnover or different visibility between the two reads is unknown.
  return expected.size === 0 ? locks : null
}
