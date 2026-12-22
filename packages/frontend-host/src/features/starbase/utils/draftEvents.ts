const DRAFT_POLL_INTERVAL_MS = 10_000

/** Owners listen for revocation only. A read-only draft also follows saved changes. */
export function subscribeToDraftEvents(
  url: string,
  onRevoked: (event: MessageEvent) => void,
  refresh?: (signal: AbortSignal) => Promise<void>,
) {
  const controller = new AbortController()
  let stream: EventSource | undefined
  let timer: number | undefined
  let disconnected = false
  let refreshing = false
  let pendingEvent = false

  const reload = async (fromEvent: boolean) => {
    if (!refresh || controller.signal.aborted) return
    if (refreshing) {
      // Coalesce events during an import, but skip overlapping timer ticks.
      if (fromEvent) pendingEvent = true
      return
    }
    refreshing = true
    try {
      await refresh(controller.signal)
    } catch {
      // Keep the displayed draft and retry on the next tick or save event.
    } finally {
      refreshing = false
      if (pendingEvent) {
        pendingEvent = false
        void reload(true)
      }
    }
  }

  const startPolling = () => {
    if (!refresh || timer !== undefined || controller.signal.aborted) return
    timer = window.setInterval(() => {
      disconnected = true
      void reload(false)
    }, DRAFT_POLL_INTERVAL_MS)
  }
  const stopPolling = () => {
    window.clearInterval(timer)
    timer = undefined
  }

  // A buffering proxy may leave the stream connecting indefinitely.
  startPolling()
  try {
    stream = new EventSource(url, { withCredentials: true })
    stream.addEventListener('lock-revoked', onRevoked)
    if (refresh) {
      stream.addEventListener('file-updated', () => void reload(true))
      stream.onerror = () => {
        disconnected = true
        startPolling()
      }
      stream.onopen = () => {
        stopPolling()
        // The server does not replay events missed while reconnecting.
        if (disconnected) void reload(true)
        disconnected = false
      }
    }
  } catch {
    // EventSource is unavailable. The read-only timer remains active.
  }

  return () => {
    controller.abort()
    stopPolling()
    stream?.close()
  }
}
