import { Worker } from 'node:worker_threads'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { recordClock, recordJavaClass } from '@enterpriseglue/shared/services/pii/projected-text.js'
import type { JavaPreview } from '@enterpriseglue/shared/schemas/mission-control/java-preview.js'

type Projection = {
  row: { value: unknown; javaPreview: JavaPreview }
  clocks: [object, string, string][]
}
type Outcome = Projection[] | 'busy' | 'timeout' | 'unavailable'
const pending: (() => void)[] = []
let active = 0

// One short-lived worker per authorized batch. A stuck decoder is terminated
// before its slot is reused. Do not retain streams or request data between jobs.
export function decodeJavaBatch(values: string[], timeout = 2000): Promise<Outcome> {
  if (active >= 4 && pending.length >= 12) return Promise.resolve('busy')
  return new Promise(resolve => {
    const deadline = Date.now() + timeout
    const start = () => {
      if (deadline <= Date.now()) {
        resolve('timeout')
        pending.shift()?.()
        return
      }
      active++
      let worker: Worker
      let timer: ReturnType<typeof setTimeout>
      let finished = false
      const release = () => { active--; pending.shift()?.() }
      const finish = (result: Outcome) => {
        if (finished) return
        finished = true
        clearTimeout(timer)
        if (worker) void worker.terminate().then(release, release)
        else release()
        resolve(result)
      }
      try {
        const source = import.meta.url.endsWith('.ts')
        const url = new URL(source ? './java-preview-worker.ts' : './java-preview-worker.js', import.meta.url)
        // The source checkout runs under tsx. Published packages run compiled JS.
        const execArgv: string[] = []
        if (source) {
          const loader = createRequire(process.cwd() + '/package.json').resolve('tsx/esm/api')
          const bootstrap = `import { register } from ${JSON.stringify(pathToFileURL(loader).href)}; register()`
          execArgv.push('--import', 'data:text/javascript,' + encodeURIComponent(bootstrap))
        }
        worker = new Worker(url, { workerData: values, execArgv, env: {},
          resourceLimits: { maxOldGenerationSizeMb: 64, maxYoungGenerationSizeMb: 8, stackSizeMb: 2 } })
        timer = setTimeout(() => finish('timeout'), Math.max(1, deadline - Date.now()))
        worker.once('error', () => finish('unavailable'))
        worker.once('exit', () => finish('unavailable'))
        worker.once('message', (result: Projection[]) => {
          if (finished) return
          for (const { row, clocks } of result) {
            if (row.javaPreview.status === 'available') recordJavaClass(row.javaPreview)
            for (const [owner, key, text] of clocks) recordClock(owner, key, text)
          }
          finish(result)
        })
      } catch { finish('unavailable') }
    }
    if (active < 4) start()
    else pending.push(start)
  })
}
