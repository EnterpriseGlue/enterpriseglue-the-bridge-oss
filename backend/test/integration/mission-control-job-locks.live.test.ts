import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { getDataSource, closeDataSource } from '@enterpriseglue/shared/db/data-source.js'
import { Engine } from '@enterpriseglue/shared/infrastructure/persistence/entities/Engine.js'
import { EngineHealth } from '@enterpriseglue/shared/infrastructure/persistence/entities/EngineHealth.js'
import { Notification } from '@enterpriseglue/shared/infrastructure/persistence/entities/Notification.js'
import { AuditLog } from '@enterpriseglue/shared/infrastructure/persistence/entities/AuditLog.js'
import { secretResolver } from '@enterpriseglue/shared/services/platform-admin/SecretResolver.js'
import { intervalMs, MonitoringResponse } from '@enterpriseglue/shared/schemas/mission-control/monitoring.js'
import { createApp } from '../../../packages/backend-host/src/app.js'
import { monitor } from '../../../packages/backend-host/src/modules/mission-control/monitoring/service.js'
import { cleanupEngines, cleanupSeededData, seedEngine, seedUser } from '../utils/seed.js'
import { exerciseLock } from '../utils/monitoring-browser.js'

const enabled = process.env.EG_DISPOSABLE_OPERATIONS === 'true' && process.env.EG_TEST_JOB_LOCKS === 'true'
const ports = { camunda7: process.env.EG_CLEANUP_CAMUNDA_PORT, operaton: process.env.EG_CLEANUP_OPERATON_PORT }
const app = createApp({includeRateLimiting:false, includeDocs:false})
const prefix = 'test_locks_' + Date.now()
const path = '/enterpriseglue/job-locks/v1'
const basic = (name:string, pass:string) => 'Basic ' + Buffer.from(name+':'+pass).toString('base64')
const admin = basic('demo','demo')

// These two Run instances must be disposable, authenticated and have active
// executors with a long lock interval. The service task completes on its own.
describe.skipIf(!enabled)('Real executor job locks', () => {
  beforeAll(() => {
    vi.stubEnv('EG_ENFORCE_ENGINE_ENDPOINT_POLICY','true')
    vi.stubEnv('EG_ALLOW_INSECURE_ENGINE_HTTP','true')
    vi.stubEnv('EG_ENGINE_ALLOW_PRIVATE_HOSTS','true')
    vi.stubEnv('EG_ENGINE_ALLOWED_HOSTS','127.0.0.1')
  })
  afterAll(async () => {
    vi.unstubAllEnvs()
    await closeDataSource()
  })

  for (const type of ['camunda7','operaton'] as const) {
    it('detects, investigates and clears the same real lock on '+type, async () => {
      const port = ports[type]
      if (!port || !/^[1-9]\d{0,4}$/.test(port) || Number(port)>65535) throw new Error('Provide both disposable ports')
      const base = 'http://127.0.0.1:'+port+'/engine-rest'
      const vendor = type==='camunda7'?'camunda':'operaton'
      const native = async (route:string, data?:object, expected=200, authorization=admin) => {
        const headers = new Headers()
        if (authorization) headers.set('authorization',authorization)
        const body = data instanceof FormData ? data : data ? JSON.stringify(data) : undefined
        if (typeof body==='string') headers.set('content-type','application/json')
        const r = await fetch(base+route,{headers,body,method:body?'POST':'GET',redirect:'error'})
        expect(r.status,route).toBe(expected)
        if (r.status!==200) { await r.body?.cancel(); return }
        if (route.endsWith(path)) expect(r.headers.get('cache-control')).toContain('no-store')
        return r.json()
      }
      expect((await native('/version')).version).toBe(type==='camunda7'?'7.24.0':'2.2.0')
      for (const mount of [path,'/engine/default'+path]) {
        await native(mount,undefined,401,'')
        expect((await native(mount)).version).toBe(1)
      }
      await native('/engine/missing'+path,undefined,404)
      const key = 'lock'+randomUUID().replace(/-/g,'')
      const reader = 'read'+key
      const password = randomUUID()
      await native('/user/create',{profile:{id:reader,firstName:'Scoped',lastName:'Reader'},credentials:{password}},204)
      const form = new FormData()
      form.append('deployment-name',key)
      form.append('model', new Blob([`<definitions xmlns="http://www.omg.org/spec/BPMN/20100524/MODEL"
        xmlns:e="http://${vendor}.org/schema/1.0/bpmn" targetNamespace="eg">
        <process id="${key}" isExecutable="true" e:historyTimeToLive="1">
          <startEvent id="start"/><sequenceFlow id="first" sourceRef="start" targetRef="hold"/>
          <scriptTask id="hold" name="Hold executor lease" e:asyncBefore="true" scriptFormat="groovy">
            <script>Thread.sleep(90000L)</script>
          </scriptTask>
          <sequenceFlow id="last" sourceRef="hold" targetRef="end"/><endEvent id="end"/>
        </process>
      </definitions>`]),key+'.bpmn')
      await native('/deployment/create',form)
      const db = await getDataSource()
      const user = await seedUser(prefix+type,{platformRole:'admin'})
      const {id} = await seedEngine(user.id,base,vendor==='camunda'?'Invoices · Camunda 7':'Claims · Operaton 2.2',type)
      const engines = db.getRepository(Engine)
      try {
        await engines.update({id},{authType:'basic',username:'demo',passwordEnc:secretResolver.normalizeForStorage('demo')})
        const engine = await engines.findOneByOrFail({id})
        const instance = await native('/process-definition/key/'+key+'/start',{})
        const jobs = () => native('/job?processInstanceId='+instance.id)
        const [job] = await jobs()
        expect(job.lockOwner).toBeUndefined()
        expect(job.lockExpirationTime).toBeUndefined()
        const lease = async () => (await native(path)).jobs.find((j:{id:string})=>j.id===job.id)
        await vi.waitFor(async()=>expect((await lease())?.locked).toBe(true),{timeout:30000,interval:300})
        const active = await lease()
        expect(Object.keys(active).sort()).toEqual(['expiresAt','id','locked','token'])
        expect(active.token).toMatch(/^[a-f0-9]{64}$/)
        expect(active.expiresAt-Date.now()).toBeGreaterThan(30*60*1000)
        for (const mount of [path,'/engine/default'+path]) {
          const scoped = await native(mount,undefined,200,basic(reader,password))
          expect(scoped.jobs).toEqual([])
          expect((await native(mount)).jobs).toContainEqual(active)
        }
        // Use real repeated queries and a controlled observation clock. Only
        // elapsed monitoring time is compressed. The executor owns the lock.
        const end = Date.now()
        for (let n=6;n>=0;n--) {
          const result = await monitor(engine,end-n*intervalMs)
          expect(result.unknown).not.toContain('lock')
          const alerts = result.alerts.filter(a=>a.rule==='lock' && a.target===job.id)
          expect(alerts).toHaveLength(n===0?1:0)
        }
        const auth = 'Bearer '+user.token
        const read = async () => {
          const r = await request(app).get('/t/default/mission-control-api/monitoring')
            .query({engineId:id}).set('Authorization',auth).expect(200)
          expect(r.text).not.toContain(active.token)
          return MonitoringResponse.parse(r.body)
        }
        const observed = await read()
        const alert = observed.alerts.find(a=>a.rule==='lock' && a.target===job.id)!
        expect(alert).toMatchObject({value:30,notifications:1})
        expect(observed.coverage.jobs.partial).toBe(false)
        expect(await db.getRepository(Notification).countBy({userId:user.id,title:'Mission Control needs review'})).toBe(1)
        expect(JSON.stringify(await db.getRepository(EngineHealth).findBy({engineId:id}))).not.toContain(active.token)
        if (process.env.EG_MONITOR_BROWSER==='true') {
          for (const browser of ['chromium','firefox','webkit'] as const) {
            await exerciseLock(app,user.token,id,type,browser,job.id)
          }
        }
        await request(app).post('/mission-control-api/monitoring/acknowledge').set('Authorization',auth)
          .send({engineId:id,alertId:alert.id,revision:observed.revision,confirmed:true,reason:'Reviewing executor duration'}).expect(200)
        expect(await lease()).toEqual(active)
        expect((await read()).alerts.find(a=>a.id===alert.id)?.acknowledgment?.user).toBe(user.id)
        for (let i=0;i<120 && (await jobs()).length;i++) await delay(1000)
        expect(await jobs()).toEqual([])
        expect((await native('/history/process-instance/'+instance.id)).state).toBe('COMPLETED')
        expect(await lease()).toBeUndefined()
        const check = async (n:number) => (await monitor(engine,end+n*intervalMs)).alerts.find(a=>a.id===alert.id)
        expect(await check(1)).toMatchObject({clearChecks:1})
        expect((await check(2))?.recovered).toBe(end+2*intervalMs)
        const audits = await db.getRepository(AuditLog).findBy({resourceId:id})
        const actions = audits.filter(a=>a.details?.includes(alert.id)).map(a=>a.action)
        expect(actions).toEqual(expect.arrayContaining(['mission-control.monitoring.opened',
          'mission-control.monitoring.acknowledged','mission-control.monitoring.recovered']))
        expect(JSON.stringify(audits)).not.toContain(active.token)
      } finally {
        await db.getRepository(EngineHealth).delete({engineId:id})
        await db.getRepository(Notification).delete({userId:user.id})
        await cleanupEngines([id])
        await cleanupSeededData(prefix+type,[],[user.id])
      }
    },210000)
  }
})
