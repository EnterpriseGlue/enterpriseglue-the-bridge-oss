import { createHash } from 'node:crypto'
import { encrypt, decrypt } from '@enterpriseglue/shared/services/encryption.js'
import { AppError } from '@enterpriseglue/shared/middleware/errorHandler.js'
import { PROCESS_INSTANCE_PAGE_SIZE, type InstanceBrowsePage, type InstanceBrowseRequest, type ProcessInstance } from '@enterpriseglue/shared/schemas/mission-control/process.js'
import { compareInstanceIds, isHistoryReadForbidden } from './mission-control-service.js'
import { engineDate, hasRuntime, HISTORY, partitions, predicates, RequestBudget, RUNTIME, owns, type Partition, type BrowseContext } from './instance-scope.js'
import { endedAtNode, visibleMatch, visibleCandidates, type HistoryRow } from './instance-candidates.js'
import { traceInstancePage } from './instance-diagnostics.js'
export { countInstances } from './instance-count.js'

type Key = { t: number, id: string }
type Stream = {
  lo: number, hi: number, width: number, seek: boolean,
  anchor?: Key & { ties: number }, head?: Key, done?: boolean,
}
type Cursor = { binding: string, expires: number, streams: Stream[], liveOffset?: number, max: number, seen?: boolean }
const DAY = 86_400_000
const restart = () => new AppError('cursor_stale', 'Results changed. Refresh the list.', 409)
const narrow = () => new AppError('browse_budget', 'Narrow the process or date range.', 422)

function resume(token: string, binding: string): Cursor {
  let cursor: Cursor
  try {
    if (!token.startsWith('v2:')) throw new Error()
    cursor = JSON.parse(decrypt(token))
  } catch { throw new AppError('invalid_cursor', 'Invalid page cursor', 400) }
  if (cursor.binding !== binding || cursor.expires <= Date.now()) throw restart()
  return cursor
}

export function browseInstances(ctx: BrowseContext, request: InstanceBrowseRequest): Promise<InstanceBrowsePage> {
  return traceInstancePage(!!request.cursor, ctx.signal, () => readPage(ctx, request))
}

async function readPage(ctx: BrowseContext, request: InstanceBrowseRequest): Promise<InstanceBrowsePage> {
  const { engineId, filters: f, limit = PROCESS_INSTANCE_PAGE_SIZE, sortOrder = 'desc' } = request
  const field = request.sortBy ?? (f.finishedAfter || f.finishedBefore ? 'endTime' : 'startTime')
  const after = field === 'startTime' ? 'startedAfter' : 'finishedAfter'
  const before = field === 'startTime' ? 'startedBefore' : 'finishedBefore'
  const ascending = sortOrder === 'asc'
  const parts = partitions(ctx, f)
  const items: ProcessInstance[] = []
  const end = (): InstanceBrowsePage => ({ items, continuation: 'end' })
  if (!parts.length) return end()
  const binding = createHash('sha256').update(JSON.stringify(['browse-v2', ctx.userId, ctx.tenantId, engineId,
    parts, f, field, sortOrder, limit])).digest('hex')
  const min = f[after] ? Date.parse(f[after]) : -62135596800000
  const restored = request.cursor ? resume(request.cursor, binding) : undefined
  const max = restored?.max ?? (f[before] ? Date.parse(f[before]) : Date.now())
  if (max < min) return end()
  const state: Cursor = restored ?? {
    binding, max, expires: Date.now() + 900_000,
    streams: parts.map(() => ({
      width: DAY, seek: ascending && !f[after],
      lo: ascending ? min : Math.max(min, max - DAY + 1),
      hi: ascending && f[after] ? Math.min(max, min + DAY - 1) : max,
    })),
  }
  // Seek across gaps independently. A tenant with no older results is done
  // even when other tenants still have many pages of history.
  function advance(stream: Stream) {
    stream.anchor = undefined
    stream.head = undefined
    stream.done = ascending ? stream.hi >= max : stream.lo <= min
    if (stream.done) return
    if (ascending) { stream.lo = stream.hi + 1; stream.hi = max }
    else { stream.hi = stream.lo - 1; stream.lo = min }
    stream.width = Math.min(365 * DAY, stream.width * 4)
    stream.seek = true
  }
  const budget = new RequestBudget(engineId, 3000, ctx.signal, ctx.tenantId)
  if (state.liveOffset !== undefined) return liveOnly(ctx, request, parts, budget, state)
  const compare = (a: Key, b: Key) => (ascending ? a.t - b.t : b.t - a.t) || compareInstanceIds(a.id, b.id)
  const key = (row: HistoryRow, stream: Stream): Key => {
    const t = Date.parse(row[field] ?? '')
    if (!row.id || !Number.isFinite(t) || t < stream.lo || t > stream.hi) throw restart()
    return { t, id: row.id }
  }
  const more = (continuation: 'more' | 'unknown'): InstanceBrowsePage => {
    const nextCursor = encrypt(JSON.stringify(state))
    if (nextCursor.length > 16384) throw narrow()
    return { items, continuation, nextCursor }
  }

  // Group by exact grant sets. Learn each head before emitting a merged prefix.
  // Cursors carry only positions, never rows. Re-read and re-authorize on resume.
  let reads = 0
  const buffers = new Map<number, { rows: HistoryRow[], visible: Map<string, ProcessInstance>, full: boolean }>()
  for (;;) {
    const streams = state.streams
    if (streams.every(s => s.done)) {
      if (!state.seen && hasRuntime(f) && parts.length === 1 && !f.startedAfter && !f.startedBefore && !f.activityId) {
        return liveOnly(ctx, request, parts, budget, state)
      }
      return end()
    }
    let index = streams.findIndex(s => !s.done && !s.head)
    if (index < 0) {
      for (const [i, s] of streams.entries()) {
        if (s.head && (index < 0 || compare(s.head, streams[index]!.head!) < 0)) index = i
      }
    }
    const stream = streams[index]!
    const part = parts[index]!
    if (!buffers.has(index)) {
      if (reads >= 2 || budget.remaining < (hasRuntime(f) ? 3 : 1)) return more('unknown')
      const anchor = stream.anchor
      if (anchor && anchor.ties > 5000) throw narrow()
      const filter = predicates(f, part)
      if (stream.lo !== min || f[after] || (ascending && anchor)) filter[after] = engineDate(ascending && anchor ? anchor.t : stream.lo)
      filter[before] = engineDate(!ascending && anchor ? anchor.t : stream.hi)
      if (f.activityId && !hasRuntime(f)) filter.executedActivityIdIn = [f.activityId]
      // Once a sparse range ends, ask for a single older/newer anchor. This
      // also proves exhaustion without stepping through years of empty days.
      const probe = stream.seek
      const size = probe ? 1 : f.activityId ? Math.min(5, budget.remaining - (hasRuntime(f) ? 3 : 1) + (anchor ? 1 : 0)) : 100
      if (size < (anchor ? 2 : 1)) return more('unknown')
      filter.sorting = [{ sortBy: field, sortOrder }, { sortBy: 'instanceId', sortOrder: 'asc' }]
      let raw: HistoryRow[]
      try {
        raw = await budget.rows<HistoryRow>(HISTORY, filter, size, anchor ? anchor.ties - 1 : 0)
      } catch (error) {
        if (isHistoryReadForbidden(error) && hasRuntime(f) && !request.cursor && !items.length) {
          return liveOnly(ctx, request, parts, budget, state)
        }
        if (budget.signal.aborted && !ctx.signal?.aborted) {
          if (items.length) return more('unknown')
          throw new AppError('browse_timeout', 'The engine took too long. Try a narrower time range.', 504)
        }
        throw error
      }
      reads++
      if (raw.length) state.seen = true
      if (probe) {
        if (!raw.length) {
          stream.done = true
          continue
        }
        // The probe is itself a candidate. Consume it before yielding a
        // cursor so a quiet engine can still show its most recent instance.
        const { t } = key(raw[0]!, stream)
        if (ascending) { stream.lo = t; stream.hi = Math.min(max, t + stream.width - 1) }
        else { stream.hi = t; stream.lo = Math.max(min, t - stream.width + 1) }
        stream.seek = false
      }
      const full = raw.length === size
      if (anchor) {
        if (!raw.length || compare(key(raw.shift()!, stream), anchor) !== 0) throw restart()
      }
      if (stream.head && (!raw.length || compare(key(raw[0]!, stream), stream.head) !== 0)) throw restart()
      if (!raw.length) {
        advance(stream)
        continue
      }
      if (new Set(raw.map(h => h.id)).size !== raw.length) throw restart()
      stream.head = key(raw[0]!, stream)
      // Aim for several more batches in a dense interval. Keep the whole
      // fetched prefix. advance() will seek beyond the narrowed boundary.
      if (full && !probe && raw.length >= 50) {
        const last = key(raw[raw.length - 1]!, stream)
        const span = Math.abs(stream.head.t - last.t)
        stream.width = Math.min(stream.width, Math.max(1000, 8 * span))
        if (ascending) stream.hi = Math.min(stream.hi, last.t + stream.width)
        else stream.lo = Math.max(stream.lo, last.t - stream.width)
      }
      const visible = await visibleCandidates(ctx, budget, part, f, raw)
      buffers.set(index, { rows: raw, visible, full })
      continue
    }
    const { rows, visible, full } = buffers.get(index)!
    const current = rows[0]!
    const item = visible.get(current.id)
    if (item && f.activityId && item.endTime && !budget.remaining) return more('unknown')
    if (item && (!item.endTime || !f.activityId || await endedAtNode(budget, item, f.activityId))) {
      if (items.length === limit) return more('more')
      items.push(item)
    }
    const consumed = key(rows.shift()!, stream)
    stream.anchor = { ...consumed, ties: stream.anchor?.t === consumed.t ? stream.anchor.ties + 1 : 1 }
    stream.head = rows.length ? key(rows[0]!, stream) : undefined
    if (!rows.length) {
      buffers.delete(index)
      if (!full) advance(stream)
    }
  }
}

// Engines can allow runtime reads but withhold history. ID order is the
// only stable portable order for this explicitly labeled fallback.
async function liveOnly(ctx: BrowseContext, request: InstanceBrowseRequest, parts: Partition[], budget: RequestBudget, state: Cursor): Promise<InstanceBrowsePage> {
  const f = request.filters
  if (parts.length !== 1 || f.startedAfter || f.startedBefore || f.activityId) throw narrow()
  const part = parts[0]!
  const offset = state.liveOffset ?? 0
  if (offset > 5000) throw narrow()
  const query = predicates(f, part, false)
  const max = request.limit ?? PROCESS_INSTANCE_PAGE_SIZE
  type Live = { id: string, definitionId: string, tenantId?: string, suspended: boolean, businessKey?: string }
  const raw = await budget.rows<Live>(RUNTIME, { ...query, sorting: [{ sortBy: 'instanceId', sortOrder: request.sortOrder ?? 'desc' }] }, max, offset)
  const incidents = raw.length ? await budget.rows<Live>(RUNTIME, { ...query, processInstanceIds: raw.map(r => r.id), withIncident: true }, max) : []
  const rows: ProcessInstance[] = []
  for (const r of raw) {
    const identity = /^(.+):([1-9][0-9]*):[^:]+$/.exec(r.definitionId)
    if (!identity) throw narrow()
    if (!owns(part, f, identity[1]!, r.definitionId, r.tenantId)) continue
    const hasIncident = incidents.some(i => i.id === r.id)
    if (!(hasIncident ? f.withIncidents : r.suspended ? f.suspended : f.active)) continue
    rows.push({ id: r.id, processDefinitionKey: identity[1], version: Number(identity[2]), businessKey: r.businessKey,
      tenantId: r.tenantId ?? null, state: r.suspended ? 'SUSPENDED' : 'ACTIVE', hasIncident, startTime: null })
  }
  const items = (await ctx.redact(rows)).filter(row => visibleMatch(f, row))
  return { items, coverage: 'liveOnly', continuation: raw.length < max ? 'end' : 'unknown',
    ...(raw.length === max && { nextCursor: encrypt(JSON.stringify({ ...state, liveOffset: offset + max })) }) }
}
