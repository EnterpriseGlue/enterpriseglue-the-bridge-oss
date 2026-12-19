import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createApp } from '../../../packages/backend-host/src/app.js'
import { closeDataSource } from '@enterpriseglue/shared/db/data-source.js'
import { seedUser, seedEngine, cleanupEngines, cleanupSeededData } from '../utils/seed.js'

const disposable = process.env.EG_DISPOSABLE_OPERATIONS === 'true'
const ports = { camunda7: process.env.EG_CLEANUP_CAMUNDA_PORT, operaton: process.env.EG_CLEANUP_OPERATON_PORT }
const prefix = 'test_batchui_' + Date.now()
const app = createApp({ includeRateLimiting: false, includeDocs: false })
const ids: string[] = []
let admin: Awaited<ReturnType<typeof seedUser>>
let outsider: Awaited<ReturnType<typeof seedUser>>

describe.skipIf(process.env.EG_BATCH_MANUAL_EXECUTOR !== 'true' || !disposable || (!ports.camunda7 && !ports.operaton))('Batches with local REST engines and real EG authorization', () => {
  beforeAll(async () => {
    vi.stubEnv('EG_ENFORCE_ENGINE_ENDPOINT_POLICY', 'true')
    vi.stubEnv('EG_ALLOW_INSECURE_ENGINE_HTTP', 'true')
    vi.stubEnv('EG_ENGINE_ALLOW_PRIVATE_HOSTS', 'true')
    vi.stubEnv('EG_ENGINE_ALLOWED_HOSTS', '127.0.0.1')
    admin = await seedUser(prefix, { platformRole: 'admin' })
    outsider = await seedUser(prefix + '_other')
  }, 30000)

  afterAll(async () => {
    try {
      await cleanupEngines(ids)
      for (const user of [admin, outsider]) if (user) await cleanupSeededData(prefix + user.id, [], [user.id])
    } finally {
      vi.unstubAllEnvs()
      await closeDataSource()
    }
  })

  for (const type of ['camunda7', 'operaton'] as const) {
    it('verifies batch management on ' + type, async () => {
      const port = ports[type]
      if (!port || !/^\d{1,5}$/.test(port) || Number(port) > 65535) throw new Error('Provide both test engine ports')
      const base = 'http://127.0.0.1:' + port + '/engine-rest'
      const { id } = await seedEngine(admin.id, base, prefix + type, type)
      ids.push(id)
      const {provisionBatches} = await import('../utils/batches-fixture.js')
      const {exerciseBatches} = await import('../utils/batches-browser.js')
      const browsers = ['chromium','firefox','webkit'] as const
      if (process.env.EG_BATCH_BROWSER && !browsers.some(b => b === process.env.EG_BATCH_BROWSER)) {
        throw new Error('Unknown batch test browser')
      }
      for (const browser of browsers) {
        if(process.env.EG_BATCH_BROWSER && process.env.EG_BATCH_BROWSER!==browser)continue
        await exerciseBatches(app,admin.token,id,base,type,await provisionBatches(base,type),browser)
      }
    },360000)
  }
})
