import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createApp } from '../../../packages/backend-host/src/app.js'
import { closeDataSource } from '@enterpriseglue/shared/db/data-source.js'
import { seedUser, seedEngine, cleanupEngines, cleanupSeededData } from '../utils/seed.js'

// Run read-only checks on pre-seeded engines or provision isolated disposable fixtures.
const disposable = process.env.EG_DISPOSABLE_OPERATIONS === 'true'
const extended = process.env.EG_EXPECT_PRIORITY_EXTENSION === 'true'
const ports = { camunda7: process.env.EG_CLEANUP_CAMUNDA_PORT, operaton: process.env.EG_CLEANUP_OPERATON_PORT }
const prefix = 'test_jobs_' + Date.now()
const app = createApp({ includeRateLimiting: false, includeDocs: false })
const ids: string[] = []
let admin: Awaited<ReturnType<typeof seedUser>>
let outsider: Awaited<ReturnType<typeof seedUser>>

describe.skipIf(!disposable || (!ports.camunda7 && !ports.operaton))('Jobs with local REST engines and real EG authorization', () => {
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
    it('verifies process jobs on ' + type, async () => {
      const port = ports[type]
      if (!port || !/^\d{1,5}$/.test(port) || Number(port) > 65535) throw new Error('Provide both test engine ports')
      const base = 'http://127.0.0.1:' + port + '/engine-rest'
      const version = await fetch(base + '/version').then(response => response.json()) as { version: string }
      expect(version.version).toMatch(type === 'camunda7' ? /^7\./ : /^[12]\./)
      const { id } = await seedEngine(admin.id, base, prefix + type, type)
      ids.push(id)
      const url = '/t/default/mission-control-api/job-management'
      const auth = 'Bearer ' + admin.token
      const get = async (filters: Record<string, unknown> = {}) => {
        const response = await request(app).get(url).query({ engineId: id, view: 'jobs', ...filters }).set('Authorization', auth)
        expect(response.status, response.text.slice(0, 320)).toBe(200)
        return response.body
      }
      await request(app).get(url).query({ engineId: id, view: 'jobs' }).expect(401)
      await request(app).get(url).query({ engineId: id, view: 'jobs' }).set('Authorization', 'Bearer ' + outsider.token).expect(403)
      const { provisionJobs } = await import('../utils/jobs-fixture.js')
      const fixture = await provisionJobs(base, type)
      const { timer, failed, key } = fixture
      const all = await get({ processDefinitionKey: key })
      expect(all.counts).toEqual([4, 2, 2, 0])
      expect((await get({ group: 'failed', processDefinitionKey: key, firstResult: 1, maxResults: 1 })).rows).toHaveLength(1)
      const page = await get({ processInstanceId: timer.processInstanceId, activityId: 'reminder',
        from: new Date().toISOString(), to: new Date(Date.now() + 10 * 86400000).toISOString() })
      expect(page.rows).toHaveLength(1)
      const job = page.rows[0]
      expect(job.id).toBe(timer.id)
      const change = { engineId: id, revision: job.revision, reason: 'Reviewed fixture', confirmed: true, suspended: true }
      await request(app).post(url + '/' + timer.id + '/suspension').send(change).set('Authorization', 'Bearer ' + outsider.token).expect(403)
      await request(app).post(url + '/' + timer.id + '/suspension').send({ ...change, revision: '0'.repeat(64) }).set('Authorization', auth).expect(409)
      const history = await get({ view: 'history', jobId: failed.id })
      const event = history.rows.find((row: {event: string}) => row.event === 'Failed')
      expect(event).toBeDefined()
      const current = await get({ view: 'trace', jobId: failed.id })
      expect(current.incident).toBeTruthy()
      expect(current.trace[0]).toBe('Exception details redacted')
      expect((await get({ view: 'historic-trace', logId: event.id })).trace[0]).toBe('Exception details redacted')
      const definitions = await get({ view: 'definitions', processDefinitionId: timer.processDefinitionId })
      expect(definitions.total).toBe(2)
      const target = definitions.rows.find((row: {id: string}) => row.id === failed.jobDefinitionId)
      const existingPriority = async () => (await fetch(base + '/job/' + failed.id).then(r => r.json())).priority
      const before = await existingPriority()
      expect(target.futureOnlyPriority).toBe(extended)
      const endpoint = url + '/' + target.id + '/priority'
      const override = {
        engineId: id, reason: 'Preserve existing jobs', confirmed: true, revision: target.revision,
        priority: 87, includeJobs: false,
      }
      await request(app).post(endpoint).send(override).set('Authorization', 'Bearer ' + outsider.token).expect(403)
      await request(app).post(endpoint).send({ ...override, revision: '0'.repeat(64) }).set('Authorization', auth).expect(409)
      await request(app).post(endpoint).send({ ...override, priority: null, includeJobs: true }).set('Authorization', auth).expect(400)
      if (!extended) {
        await request(app).post(endpoint).send(override).set('Authorization', auth).expect(409)
      } else {
        const path = '/enterpriseglue/job-priority/v1'
        const scoped = base + '/engine/default' + path
        expect(await (await fetch(scoped)).json()).toEqual({ futureOnlyPriority: 1 })
        const put = (where: string, value: unknown) => fetch(where + '/' + target.id, {
          method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value),
        })
        for (const bad of [null, 1.5, 9007199254740992, { priority: 87, includeJobs: true }]) {
          expect((await put(scoped, bad)).status).toBe(400)
        }
        expect((await put(scoped, -2)).status).toBe(204)
        const definition = base + '/job-definition/' + target.id
        expect((await (await fetch(definition)).json()).overridingJobPriority).toBe(-2)
        expect(await existingPriority()).toBe(before)
        const reset = await fetch(definition + '/jobPriority', {
          method: 'PUT', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ priority: null, includeJobs: false }),
        })
        expect(reset.status).toBe(204)
      }
      expect(await existingPriority()).toBe(before)
      expect(await existingPriority()).not.toBe(87)
      expect(definitions.rows.find((row: {id: string}) => row.id === failed.jobDefinitionId)).toMatchObject({ existing: 2, exhausted: 2 })
      expect((await get({ view: 'processes', processDefinitionKey: key })).total).toBe(1)
      const { exerciseJobs } = await import('../utils/jobs-browser.js')
      await exerciseJobs(app, admin.token, id, base, type, fixture, extended)
    }, 180000)
  }
})
