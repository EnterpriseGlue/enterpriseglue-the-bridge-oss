import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { subscribeToDraftEvents } from '@src/features/starbase/utils/draftEvents'

class Stream extends EventTarget {
  static current: Stream
  onopen?: () => void
  onerror?: () => void
  close = vi.fn()

  constructor() {
    super()
    Stream.current = this
  }
}

describe('Starbase draft events', () => {
  const refresh = vi.fn(async (_signal: AbortSignal) => {})
  const revoked = vi.fn()
  let unsubscribe: () => void

  beforeEach(() => {
    vi.useFakeTimers()
    vi.stubGlobal('EventSource', Stream)
  })

  afterEach(() => {
    unsubscribe()
    vi.unstubAllGlobals()
    vi.clearAllMocks()
    vi.useRealTimers()
  })

  it('polls every ten seconds without EventSource and retries failed reads', async () => {
    vi.stubGlobal('EventSource', undefined)
    refresh.mockRejectedValueOnce(new Error('offline'))
    unsubscribe = subscribeToDraftEvents('/events', revoked, refresh)
    await vi.advanceTimersByTimeAsync(9_999)
    expect(refresh).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(refresh).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(refresh).toHaveBeenCalledTimes(2)
    unsubscribe()
    expect(refresh.mock.calls[1][0].aborted).toBe(true)
    await vi.advanceTimersByTimeAsync(20_000)
    expect(refresh).toHaveBeenCalledTimes(2)
  })

  it('covers a hanging connection and does not reset the timer on repeated errors', async () => {
    unsubscribe = subscribeToDraftEvents('/events', revoked, refresh)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(refresh).toHaveBeenCalledTimes(1)
    for (let i = 0; i < 5; i++) {
      Stream.current.onerror!()
      await vi.advanceTimersByTimeAsync(2_000)
    }
    expect(refresh).toHaveBeenCalledTimes(2)
  })

  it('uses only events on a healthy stream and catches up once on reconnection', async () => {
    unsubscribe = subscribeToDraftEvents('/events', revoked, refresh)
    const stream = Stream.current
    stream.onopen!()
    await vi.advanceTimersByTimeAsync(30_000)
    expect(refresh).not.toHaveBeenCalled()
    stream.dispatchEvent(new MessageEvent('file-updated'))
    expect(refresh).toHaveBeenCalledTimes(1)
    stream.onerror!()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(refresh).toHaveBeenCalledTimes(2)
    stream.onopen!()
    await vi.advanceTimersByTimeAsync(30_000)
    expect(refresh).toHaveBeenCalledTimes(3)
    unsubscribe()
    expect(stream.close).toHaveBeenCalled()
  })

  it('never polls for the owner and still forwards lock revocation', async () => {
    unsubscribe = subscribeToDraftEvents('/events', revoked)
    Stream.current.dispatchEvent(new MessageEvent('lock-revoked'))
    expect(revoked).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('skips overlapping polls and coalesces saves while a read is in flight', async () => {
    let finishRead!: () => void
    refresh.mockReturnValueOnce(new Promise<void>(resolve => { finishRead = resolve }))
    unsubscribe = subscribeToDraftEvents('/events', revoked, refresh)
    await vi.advanceTimersByTimeAsync(30_000)
    Stream.current.dispatchEvent(new MessageEvent('file-updated'))
    Stream.current.dispatchEvent(new MessageEvent('file-updated'))
    expect(refresh).toHaveBeenCalledTimes(1)
    finishRead()
    await vi.advanceTimersByTimeAsync(0)
    expect(refresh).toHaveBeenCalledTimes(2)
  })
})
