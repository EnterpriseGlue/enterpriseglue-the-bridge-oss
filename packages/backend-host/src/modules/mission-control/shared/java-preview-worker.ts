import { parentPort, workerData } from 'node:worker_threads'
import { isClock } from '@enterpriseglue/shared/services/pii/projected-text.js'
import { javaObjectView } from './java-object-view.js'

// Only authorized streams are sent to this worker. A message contains no
// request, credentials, permissions or engine connection. Rebuild the clock
// provenance separately because structured clone does not copy WeakMaps.
const read = javaObjectView()
const projected = (workerData as string[]).map(value => {
  const row = read({ type: 'Object', valueInfo: { serializationDataFormat: 'application/x-java-serialized-object' }, value })
  const clocks: [object, string, string][] = []
  function collect(input: unknown) {
    if (!input || typeof input !== 'object') return
    for (const [key, child] of Object.entries(input)) {
      if (typeof child === 'string') {
        if (isClock(input, key, child)) clocks.push([input, key, child])
      } else collect(child)
    }
  }
  collect(row)
  return { row, clocks }
})
parentPort!.postMessage(projected)
