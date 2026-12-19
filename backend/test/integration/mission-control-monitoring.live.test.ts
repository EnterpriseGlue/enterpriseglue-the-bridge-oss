import request from 'supertest'
import { getDataSource } from '@enterpriseglue/shared/db/data-source.js'
import { Engine } from '@enterpriseglue/shared/infrastructure/persistence/entities/Engine.js'
import { EngineHealth } from '@enterpriseglue/shared/infrastructure/persistence/entities/EngineHealth.js'
import { AuditLog } from '@enterpriseglue/shared/infrastructure/persistence/entities/AuditLog.js'
import { Notification } from '@enterpriseglue/shared/infrastructure/persistence/entities/Notification.js'
import { MonitoringResponse, intervalMs, dayMs } from '@enterpriseglue/shared/schemas/mission-control/monitoring.js'
import { monitorEngines } from '../../../packages/backend-host/src/poller/monitoring.js'
import { acknowledge, monitor } from '../../../packages/backend-host/src/modules/mission-control/monitoring/service.js'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { createApp } from '../../../packages/backend-host/src/app.js'
import { closeDataSource } from '@enterpriseglue/shared/db/data-source.js'
import { seedUser, seedEngine, cleanupEngines, cleanupSeededData } from '../utils/seed.js'

const disposable = process.env.EG_DISPOSABLE_OPERATIONS === 'true'
const ports = { camunda7: process.env.EG_CLEANUP_CAMUNDA_PORT, operaton: process.env.EG_CLEANUP_OPERATON_PORT }
const prefix = 'test_monitor_' + Date.now()
const app = createApp({ includeRateLimiting: false, includeDocs: false })
const ids: string[] = []
let admin: Awaited<ReturnType<typeof seedUser>>
let outsider: Awaited<ReturnType<typeof seedUser>>

describe.skipIf(process.env.EG_BATCH_MANUAL_EXECUTOR !== 'true' || !disposable || (!ports.camunda7 && !ports.operaton))('Monitoring with local REST engines and real EG authorization', () => {
  beforeAll(async () => {
    vi.stubEnv('EG_ENFORCE_ENGINE_ENDPOINT_POLICY', 'true')
    vi.stubEnv('EG_ALLOW_INSECURE_ENGINE_HTTP', 'true')
    vi.stubEnv('EG_ENGINE_ALLOW_PRIVATE_HOSTS', 'true')
    vi.stubEnv('EG_ENGINE_ALLOWED_HOSTS', '127.0.0.1')
    // The worker enumerates every eligible engine. Require an empty disposable database.
    const db = await getDataSource()
    expect(await db.getRepository(Engine).count()).toBe(0)
    admin = await seedUser(prefix, { platformRole: 'admin' })
    outsider = await seedUser(prefix + '_other')
  }, 30000)

  afterEach(async () => {
    const db = await getDataSource()
    for (const id of ids.splice(0)) {
      await db.getRepository(EngineHealth).delete({engineId:id})
      await cleanupEngines([id])
      expect(await db.getRepository(Engine).existsBy({id})).toBe(false)
    }
    await db.getRepository(Notification).delete({userId:admin.id,title:'Mission Control needs review'})
  })

  afterAll(async () => {
    try {
      for (const user of [admin, outsider]) if (user) await cleanupSeededData(prefix + user.id, [], [user.id])
    } finally {
      vi.unstubAllEnvs()
      await closeDataSource()
    }
  })

  for (const type of ['camunda7', 'operaton'] as const) {
    it('verifies alerts and recovery on ' + type, async () => {
      const port = ports[type]
      if (!port || !/^\d{1,5}$/.test(port) || Number(port) > 65535) throw new Error('Provide both test engine ports')
      const base = 'http://127.0.0.1:' + port + '/engine-rest'
      const { id } = await seedEngine(admin.id, base, prefix + type, type)
      ids.push(id)
      const {provisionBatches} = await import('../utils/batches-fixture.js')

      const fixture = await provisionBatches(base,type)
      const {api} = fixture
      expect((await api('/version')).version).toBe(type === 'camunda7' ? '7.24.0' : '2.2.0')
      const blocked = await fixture.blocked(7)
      const cleanup = await api('/history/cleanup?immediatelyDue=true',{})
      await api('/job/'+cleanup.id+'/retries',{retries:0},'PUT')
      const instance = await fixture.start('timer')
      const [job] = await api('/job?processInstanceId='+instance)
      await api('/job/'+job.id+'/retries',{retries:0},'PUT')
      const url='/mission-control-api/monitoring'
      const auth='Bearer '+admin.token
      const scope={engineId:id}
      const db=await getDataSource()
      const engines=db.getRepository(Engine)
      const get=async () => {
        const response=await request(app).get(url).query(scope).set('Authorization',auth)
        expect(response.status,response.text.slice(0,256)).toBe(200)
        expect(response.headers['cache-control']).toBe('no-store')
        return MonitoringResponse.parse(response.body)
      }
      await request(app).get(url).query(scope).expect(401)
      await request(app).get(url).query(scope).set('Authorization','Bearer '+outsider.token).expect(403)
      await engines.update({id},{runtimeAccessScope:'resource_aware'})
      await request(app).get(url).query(scope).set('Authorization',auth).expect(403)
      await engines.update({id},{runtimeAccessScope:'engine_wide'})
      const engine=await engines.findOneByOrFail({id})
      const notices=db.getRepository(Notification)
      await monitorEngines()
      const tenant=engine.tenantId!
      expect(await notices.countBy({userId:admin.id,tenantId:tenant,title:'Mission Control needs review'})).toBe(1)
      await monitorEngines()
      const first=await get()
      const scoped=await request(app).get('/t/default'+url).query(scope).set('Authorization',auth).expect(200)
      expect(scoped.body.revision).toBe(first.revision)
      expect(first.alerts.find(a=>a.target===cleanup.id)).toMatchObject({rule:'cleanup'})
      const health=await request(app).get('/engines-api/engines/'+id+'/health').set('Authorization',auth).expect(200)
      expect(health.body.status).toBe('connected')
      expect(JSON.stringify(health.body)).not.toContain('monitoring-v1')
      console.log(type,'observations',first.coverage,'unsupported or insufficient',first.unknown)
      expect(first.daily).toHaveLength(1)
      expect(first.daily[0].batch).not.toBeNull()
      expect(first.unknown).toContain('lock')
      expect(first.unknown).not.toContain('orphan')
      expect(first.alerts.some(a=>a.rule==='orphan')).toBe(false)
      expect(first.coverage.cleanup.current).toBe(true)
      expect(first.coverage.batches.current).toBe(true)
      expect(first.coverage.jobs.current).toBe(true)
      const batch=first.alerts.find(a=>a.target===blocked.id)
      expect(batch).toMatchObject({rule:'batch',value:7,notifications:1})
      const timer=first.alerts.find(a=>a.target===job.id)
      expect(timer).toMatchObject({rule:'retry'})
      expect((await get()).revision).toBe(first.revision)
      expect(await notices.countBy({userId:admin.id,tenantId:tenant,title:'Mission Control needs review'})).toBe(1)
      const post=(data:object,token=auth)=>request(app).post(url+'/acknowledge').send(data).set('Authorization',token)
      const ack={engineId:id,alertId:timer!.id,revision:first.revision,reason:'Review worker token=private-value',confirmed:true as const}
      await post(ack,'Bearer '+outsider.token).expect(403)
      await expect(acknowledge(engine,ack,admin.id,first.checked+2*intervalMs)).rejects.toMatchObject({statusCode:409})
      await expect(acknowledge({...engine,tenantId:'other-tenant'} as Engine,ack,admin.id,first.checked)).rejects.toMatchObject({statusCode:409})
      await engines.update({id},{runtimeAccessScope:'resource_aware'})
      await post(ack).expect(403)
      await engines.update({id},{runtimeAccessScope:'engine_wide'})
      expect((await get()).revision).toBe(first.revision)
      await post({...ack,confirmed:false}).expect(400)
      await post({...ack,revision:'0'.repeat(64)}).expect(409)
      const results=await Promise.all([post(ack),post(ack)])
      expect(results.map(r=>r.status).sort()).toEqual([200,409])
      const saved=await get()
      expect(saved.alerts.find(a=>a.id===timer!.id)?.acknowledgment?.note).toBe('Review worker [redacted]')
      expect(JSON.stringify(saved)).not.toContain('private-value')
      const audit=await db.getRepository(AuditLog).findBy({resourceId:id,action:'mission-control.monitoring.acknowledged'})
      expect(audit).toHaveLength(1)
      expect(audit[0].userId).toBe(admin.id)
      expect(audit[0].details).not.toContain('private-value')
      if(process.env.EG_MONITOR_BROWSER==='true'){
        // Exercise chart projection with real reports sampled on a controlled clock.
        const trend = await seedEngine(admin.id,base,prefix+'trend'+type,type)
        ids.push(trend.id)
        const trendEngine=await engines.findOneByOrFail({id:trend.id})
        for(let d=6;d>=0;d--)await monitor(trendEngine,first.checked-d*dayMs)
        const response=await request(app).get(url).query({engineId:trend.id}).set('Authorization',auth).expect(200)
        expect(response.body.daily).toHaveLength(7)
        expect(response.body.alerts.some((a:{id:string})=>a.id===timer!.id)).toBe(false)
        await post({...ack,engineId:trend.id,revision:response.body.revision}).expect(409)
        const {exerciseMonitoring}=await import('../utils/monitoring-browser.js')
        for(const browser of ['chromium','firefox','webkit'] as const) {
          await exerciseMonitoring(app,admin.token,id,type,browser,blocked.id,job.id,cleanup.id,trend.id)
        }
      }
      await api('/job/'+job.id+'/retries',{retries:1},'PUT')
      const check=async (n:number)=>(await monitor(engine,first.checked+n*intervalMs)).alerts.find(a=>a.id===timer!.id)
      expect(await check(1)).toMatchObject({clearChecks:1})
      expect((await check(2))?.recovered).toBe(first.checked+2*intervalMs)
      await api('/job/'+job.id+'/retries',{retries:0},'PUT')
      const recurrence=await monitor(engine,first.checked+3*intervalMs)
      expect(recurrence.alerts.find(a=>a.target===job.id&&!a.recovered)?.id).not.toBe(timer!.id)
      expect(recurrence.alerts.filter(a=>a.target===job.id)).toHaveLength(2)
      const recovered=await db.getRepository(AuditLog).findBy({resourceId:id, action:'mission-control.monitoring.recovered'})
      expect(recovered.some(r=>JSON.parse(r.details!).alertId===timer!.id)).toBe(true)
      const beforeReminder=await notices.countBy({userId:admin.id,tenantId:tenant,title:'Mission Control needs review'})
      await monitor(engine,first.checked+9*intervalMs)
      expect(await notices.countBy({userId:admin.id,tenantId:tenant,title:'Mission Control needs review'})).toBe(beforeReminder+1)
    },360000)
  }
})
