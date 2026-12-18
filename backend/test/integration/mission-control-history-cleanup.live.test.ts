import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createApp } from '../../../packages/backend-host/src/app.js'
import { closeDataSource } from '@enterpriseglue/shared/db/data-source.js'
import { seedUser, seedEngine, cleanupEngines, cleanupSeededData } from '../utils/seed.js'

// Run read-only checks on pre-seeded engines or provision isolated disposable fixtures.
const disposable = process.env.EG_DISPOSABLE_OPERATIONS === 'true'
const enforced = process.env.EG_CLEANUP_EXPECT_ENFORCEMENT === 'true'
const policy = !disposable ? 'read-only' : enforced ? 'mandatory retention' : 'clear retention'
const ports = { camunda7: process.env.EG_CLEANUP_CAMUNDA_PORT, operaton: process.env.EG_CLEANUP_OPERATON_PORT }
const prefix = 'test_cleanup_' + Date.now()
const app = createApp({ includeRateLimiting: false, includeDocs: false })
const ids: string[] = []
let admin: Awaited<ReturnType<typeof seedUser>>
let outsider: Awaited<ReturnType<typeof seedUser>>

describe.skipIf(!ports.camunda7 && !ports.operaton)('history cleanup with local REST engines and real EG authorization', () => {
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
    it('verifies authorized history cleanup on ' + type + ' with ' + policy, async () => {
      const port = ports[type]
      if (!port || !/^\d{1,5}$/.test(port) || Number(port) > 65535) throw new Error('Provide both test engine ports')
      const base = 'http://127.0.0.1:' + port + '/engine-rest'
      const version = await fetch(base + '/version').then(response => response.json()) as { version: string }
      expect(version.version).toMatch(type === 'camunda7' ? /^7\./ : /^[12]\./)
      const { id } = await seedEngine(admin.id, base, prefix + type, type)
      ids.push(id)
      const url = '/t/default/mission-control-api/history-cleanup'
      await request(app).get(url).query({ engineId: id }).expect(401)
      await request(app).get(url).query({ engineId: id }).set('Authorization', 'Bearer ' + outsider.token).expect(403)
      const full = await request(app).get(url).query({ engineId: id, inventory: 'full' })
        .set('Authorization', 'Bearer ' + admin.token).expect(200)
      expect(full.body.revision).toMatch(/^[a-f0-9]{64}$/)
      await request(app).post(url + '/run').send({ engineId: id, reason: 'Must not run', confirmed: true,
        permanentDeletion: true, revision: full.body.revision }).set('Authorization', 'Bearer ' + outsider.token).expect(403)
      if (disposable) {
        const stale = await request(app).post(url + '/run').send({ engineId: id, reason: 'Must not run',
          confirmed: true, permanentDeletion: true, revision: '0'.repeat(64) })
          .set('Authorization', 'Bearer ' + admin.token)
        expect(stale.status).toBe(409)
        const { exerciseCleanup } = await import('../utils/operations-browser.js')
        await exerciseCleanup(app, admin.token, id, base, type, enforced)
      }
      for (const category of ['process', 'decision', 'batch']) {
        const response = await request(app).get(category === 'batch' ? '/mission-control-api/history-cleanup' : url)
          .query({ engineId: id, category }).set('Authorization', 'Bearer ' + admin.token)
        expect(response.status, response.text.slice(0, 250)).toBe(200)
        expect(response.body.engineId).toBe(id)
        expect(response.body.window.enabled).toBeTypeOf('boolean')
        expect(response.body.jobs).toBeInstanceOf(Array)
        expect(response.body.report?.rows).toBeInstanceOf(Array)
        expect(response.body.report.rows.length).toBeGreaterThan(0)
        if (category === 'batch') {
          const raw = await fetch(base + '/history/batch/cleanable-batch-report').then(r => r.json())
          const finished = raw.find((item: any) => item.finishedBatchesCount > 0)
          expect(finished).toBeDefined()
          expect(response.body.report.rows).toContainEqual(expect.objectContaining({
            key: finished.batchType, finished: finished.finishedBatchesCount, cleanable: finished.cleanableBatchesCount,
          }))
        }
        expect(response.body.metrics).toMatchObject({
          processes: expect.any(Number), decisions: expect.any(Number), batches: expect.any(Number),
        })
      }
    }, disposable ? 210000 : 60000)
  }
})
