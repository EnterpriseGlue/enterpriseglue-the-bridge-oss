import { AppError } from '@enterpriseglue/shared/middleware/errorHandler.js'
import type { InstanceBrowsePage, InstanceCountResult } from '@enterpriseglue/shared/schemas/mission-control/process.js'
import { createLogger } from '@enterpriseglue/shared/utils/structuredLogger.js'

const logger = createLogger('mission-control')

// Only emit known labels. Never serialize the operation, error, request or result.
// In particular an engine path can carry identifiers and a query string.
const endpoints = new Set([
  '/process-instance', '/process-instance/count', '/history/process-instance',
  '/history/process-instance/count', '/history/activity-instance', '/incident',
])
const failureCodes = new Set([
  'ENGINE_OPERATION_REJECTED', 'ENGINE_TRANSPORT_UNAVAILABLE', 'ENGINE_RESPONSE_TOO_LARGE',
  'ENGINE_MALFORMED_RESPONSE', 'invalid_count', 'invalid_page', 'invalid_lineage',
  'browse_budget', 'browse_timeout', 'invalid_cursor', 'cursor_stale', 'count_missing',
])
const continuations = new Set(['more', 'end', 'unknown'])
const countStates = new Set(['waiting', 'pending', 'expired', 'denied', 'exact', 'observed', 'unavailable'])
const countReasons = new Set(['timeout', 'filter', 'inconsistent', 'budget', 'engine'])

function failureCode(error: unknown) {
  return error instanceof AppError && failureCodes.has(error.code) ? error.code : 'unexpected'
}

function event(action: string, start: bigint, code?: string) {
  return {
    action, duration: Number(process.hrtime.bigint() - start),
    outcome: code ? 'failure' : 'success', ...(code && { code }),
  } as const
}

export async function traceInstanceRead<T>(
  method: 'GET' | 'POST', path: string, signal: AbortSignal, caller: AbortSignal | undefined,
  read: () => Promise<T>,
  fallbackFrom?: 'GET' | 'POST',
): Promise<T> {
  const start = process.hrtime.bigint()
  const endpoint = endpoints.has(path) ? path : 'other'
  try {
    const value = await read()
    logger.event(fallbackFrom ? 'warn' : 'debug', fallbackFrom
      ? 'Process instance engine read succeeded with the fallback method'
      : 'Process instance engine read completed', {
      event: event('process_instance_read', start),
      engine: { method, endpoint, ...(fallbackFrom && { fallback_from: fallbackFrom }) },
    })
    return value
  } catch (error) {
    // Response closure also aborts sibling reads. It is not an engine outage.
    const code = signal.aborted ? (caller?.aborted ? 'canceled' : 'timeout') : failureCode(error)
    const warn = !signal.aborted && error instanceof AppError && error.statusCode === 502
    const status = code === 'ENGINE_OPERATION_REJECTED' && error instanceof AppError
      ? error.details?.engineStatus : undefined
    logger.event(warn ? 'warn' : 'debug', 'Process instance engine read failed', {
      event: event('process_instance_read', start, code),
      engine: { method, endpoint, ...(Number.isInteger(status) && status >= 100 && status <= 599 && { status }) },
    })
    throw error
  }
}

export async function traceInstancePage(next: boolean, caller: AbortSignal | undefined, read: () => Promise<InstanceBrowsePage>) {
  const start = process.hrtime.bigint()
  const position = next ? 'next' : 'first'
  try {
    const result = await read()
    const continuation = continuations.has(result.continuation) ? result.continuation : 'unknown'
    logger.event('debug', 'Process instance page completed', {
      event: event('process_instance_page', start),
      page: { position, continuation, live_only: result.coverage === 'liveOnly' },
    })
    return result
  } catch (error) {
    logger.event('debug', 'Process instance page failed', {
      event: event('process_instance_page', start, caller?.aborted ? 'canceled' : failureCode(error)), page: { position },
    })
    throw error
  }
}

type CountPhase = 'sync' | 'start' | 'poll' | 'worker'
type CountState = InstanceCountResult | { kind: 'waiting' | 'pending' | 'expired' | 'denied' }

export async function traceInstanceCount<T extends CountState>(phase: CountPhase, run: () => Promise<T>) {
  const start = process.hrtime.bigint()
  try {
    const result = await run()
    const state = countStates.has(result.kind) ? result.kind : 'unexpected'
    let code: string | undefined
    if (result.kind === 'unavailable') code = countReasons.has(result.reason) ? result.reason : 'unexpected'
    else if (state === 'expired' || state === 'denied' || state === 'unexpected') code = state
    logger.event('debug', 'Process instance count decision', {
      event: event('process_instance_count', start, code), count: { phase, state },
    })
    return result
  } catch (error) {
    logger.event('debug', 'Process instance count failed', {
      event: event('process_instance_count', start, failureCode(error)), count: { phase, state: 'failed' },
    })
    throw error
  }
}
