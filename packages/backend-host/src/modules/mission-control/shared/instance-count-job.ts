import { createHash, randomUUID } from 'node:crypto'
import { LessThan, Like, type Repository } from 'typeorm'
import { getDataSource } from '@enterpriseglue/shared/db/data-source.js'
import { Batch } from '@enterpriseglue/shared/infrastructure/persistence/entities/Batch.js'
import { AppError } from '@enterpriseglue/shared/middleware/errorHandler.js'
import { decrypt, encrypt } from '@enterpriseglue/shared/services/encryption.js'
import { createLogger } from '@enterpriseglue/shared/utils/structuredLogger.js'
import { InstanceCountResultSchema, type InstanceCountRequest, type InstanceCountResult } from '@enterpriseglue/shared/schemas/mission-control/process.js'
import { BACKGROUND_COUNT_MS, unavailable } from './instance-count.js'
import { countInstances } from './instance-browse.js'
import { partitions, type BrowseContext } from './instance-scope.js'
import { traceInstanceCount } from './instance-diagnostics.js'

const log = createLogger('mission-control')
const leaseMs = BACKGROUND_COUNT_MS + 15_000
const retentionMs = 120_000
const type = 'MC_INSTANCE_COUNT'
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const resultId = (id: string) => 'mccr' + id.replace(/-/g, '')
const missing = () => new AppError('count_missing', 'Count expired or unavailable. Calculate the total again.', 404)
type Claim = { binding: string, jobId: string }
type Outcome = { result: InstanceCountResult } | { denied: number }

// A fast owner can finish after a conflicting INSERT but before we read its
// lease. Only a duplicate key is a normal contention result in that case.
function duplicateLease(error: unknown) {
  type DriverError = { code?: string | number, number?: number, errorNum?: number }
  const failure = error as (DriverError & { driverError?: DriverError }) | null
  const cause = failure?.driverError ?? failure
  return ['23505', 'ER_DUP_ENTRY', 'ORA-00001', 'ALREADY_EXISTS', '6'].includes(String(cause?.code))
    || cause?.errorNum === 1 || cause?.number === 2627 || cause?.number === 2601
}

// Internal local batches have no native batch ID and no actionable status.
// Never persist filter text, engine credentials, grants or raw upstream errors.
function row(id: string, engineId: string, payload: object, createdAt: number) {
  return { id, engineId, type, status: 'INTERNAL', progress: 0, createdAt, updatedAt: createdAt,
    payload: encrypt(JSON.stringify(payload)) }
}

async function readResult(repo: Repository<Batch>, engineId: string, claim: Claim) {
  const record = await repo.findOneBy({ id: resultId(claim.jobId), engineId, type })
  if (!record || Number(record.createdAt) + retentionMs <= Date.now()) throw missing()
  const data = JSON.parse(decrypt(record.payload)) as Claim & Outcome
  if (data.binding !== claim.binding || data.jobId !== claim.jobId) throw missing()
  if ('denied' in data) {
    throw new AppError('ENGINE_OPERATION_REJECTED', 'The engine rejected the requested operation', 502, { engineStatus: data.denied })
  }
  return InstanceCountResultSchema.parse(data.result)
}

async function measure(ctx: BrowseContext, query: InstanceCountRequest): Promise<Outcome> {
  try {
    return { result: await countInstances(ctx, query) }
  } catch (error) {
    const status = error instanceof AppError && error.details?.engineStatus
    if (status === 401 || status === 403) return { denied: status }
    return { result: unavailable('engine') }
  }
}

export function dispatchInstanceCount(ctx: BrowseContext, query: InstanceCountRequest) {
  const phase = query.jobId ? 'poll' : query.background ? 'start' : 'sync'
  return traceInstanceCount(phase, () => dispatch(ctx, query))
}

// The primary key of the engine lease is the admission point on every replica.
// Never hold a transaction or connection open while the engine is counting.
// A waiting caller can try again with live authorization. There is no durable
// queue of abandoned work to drain after users leave the page.
async function dispatch(ctx: BrowseContext, query: InstanceCountRequest) {
  const { engineId, filters, background, jobId } = query
  const repo = (await getDataSource()).getRepository(Batch)
  const binding = hash(['instance-count-v1', ctx.userId, ctx.tenantId, engineId, filters, partitions(ctx, filters)])
  const lease = { id: 'mccl' + hash(engineId).slice(0, 32), engineId, type }
  const now = Date.now()
  const active = await repo.findOneBy(lease)
  const owner = active && Number(active.createdAt) + leaseMs > now
    ? JSON.parse(decrypt(active.payload)) as Claim : undefined
  if (jobId) {
    if (owner?.jobId === jobId && owner.binding === binding) return { kind: 'pending', jobId } as const
    // A status request must never start new work, even after expiry.
    return readResult(repo, engineId, { binding, jobId })
  }
  const busy = (holder?: Claim) => {
    if (!background) return unavailable('budget')
    if (holder?.binding === binding && holder.jobId) return { kind: 'pending', jobId: holder.jobId } as const
    return { kind: 'waiting' } as const
  }
  if (owner) return busy(owner)
  if (active) await repo.delete({ ...lease, createdAt: active.createdAt })
  const claim = { binding, jobId: background ? randomUUID() : '' }
  const createdAt = Date.now()
  try {
    await repo.insert(row(lease.id, engineId, claim, createdAt))
  } catch (error) {
    const winner = await repo.findOneBy(lease)
    if (winner) return busy(JSON.parse(decrypt(winner.payload)) as Claim)
    if (duplicateLease(error)) return busy()
    throw error
  }
  // The generation check prevents a late worker from releasing a successor.
  const release = () => repo.delete({ ...lease, createdAt })
  if (!background) {
    try { return await countInstances(ctx, query) }
    finally { await release() }
  }

  // Keep the initiating request's async tenant/audit context, but neither
  // its response-close signal nor the redaction closure over Express req.
  const worker: BrowseContext = {
    userId: ctx.userId, tenantId: ctx.tenantId, keys: ctx.keys, scopes: ctx.scopes,
    redact: async () => { throw new Error('Count jobs cannot read rows') },
  }
  void traceInstanceCount('worker', async () => {
    const outcome = await measure(worker, query)
    if (Date.now() >= createdAt + leaseMs) return { kind: 'expired' } as const
    await repo.insert(row(resultId(claim.jobId), engineId, { ...claim, ...outcome }, Date.now()))
    await repo.delete({ engineId, type, id: Like('mccr%'), createdAt: LessThan(Date.now() - retentionMs) })
    return 'denied' in outcome ? { kind: 'denied' } as const : outcome.result
  }).finally(release).catch(() => {
    log.warn('Could not persist or close a process instance count')
  })
  return { kind: 'pending', jobId: claim.jobId } as const
}
