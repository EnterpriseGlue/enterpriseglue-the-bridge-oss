import request from 'supertest'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createApp } from '../../../packages/backend-host/src/app.js'
import { Engine } from '@enterpriseglue/shared/infrastructure/persistence/entities/Engine.js'
import { getDataSource, closeDataSource } from '@enterpriseglue/shared/db/data-source.js'
import { seedUser, seedEngine, cleanupEngines, cleanupSeededData } from '../utils/seed.js'

import { creationRoutes, type Operation, type Options } from '@enterpriseglue/shared/schemas/mission-control/batch-management.js'
const disposable = process.env.EG_DISPOSABLE_OPERATIONS === 'true'
const ports = { camunda7: process.env.EG_CLEANUP_CAMUNDA_PORT, operaton: process.env.EG_CLEANUP_OPERATON_PORT }
const prefix = 'test_batches_' + Date.now()
const app = createApp({ includeRateLimiting: false, includeDocs: false })
// Keep the same loopback listener for the suite. Closing an ephemeral
// server per request can race the HTTP connection pool on rapid reads.
const server = createServer(app)
const ids: string[] = []
let admin: Awaited<ReturnType<typeof seedUser>>
let outsider: Awaited<ReturnType<typeof seedUser>>

describe.skipIf(process.env.EG_BATCH_MANUAL_EXECUTOR !== 'true' || !disposable || (!ports.camunda7 && !ports.operaton))('Batches with local REST engines and real EG authorization', () => {
  beforeAll(async () => {
    server.listen(0,'127.0.0.1')
    await once(server,'listening')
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
      server.close()
      vi.unstubAllEnvs()
      await closeDataSource()
    }
  })

  for (const type of ['camunda7', 'operaton'] as const) {
    it('verifies batch management on ' + type, async () => {
      const port = ports[type]
      if (!port || !/^\d{1,5}$/.test(port) || Number(port) > 65535) throw new Error('Provide both test engine ports')
      const base = 'http://127.0.0.1:' + port + '/engine-rest'
      const version = await fetch(base + '/version').then(response => response.json()) as { version: string }
      expect(version.version).toMatch(type === 'camunda7' ? /^7\./ : /^[12]\./)
      const { id } = await seedEngine(admin.id, base, prefix + type, type)
      ids.push(id)
      const url = '/t/default/mission-control-api/batch-management'
      const auth = 'Bearer '+admin.token
      const get = async (view:string, params:object={}) => {
        const r = await request(server).get(url).query({engineId:id,view,...params}).set('Authorization',auth)
        expect(r.status,view+' '+r.text.slice(0,290)).toBe(200)
        return r.body
      }
      const post = async (name:string, body:object, code=200) => {
        const r = await request(server).post(url+'/'+name).send({engineId:id,...body}).set('Authorization',auth)
        expect(r.status,name+' '+r.text.slice(0,300)).toBe(code)
        return r.body
      }
      await request(server).get(url).query({engineId:id,view:'active'}).expect(401)
      await request(server).get(url).query({engineId:id,view:'active'}).set('Authorization','Bearer '+outsider.token).expect(403)
      await get('active')
      const engines = (await getDataSource()).getRepository(Engine)
      try {
        await engines.update({id},{tenancyMode:'shared'})
        await request(server).get(url).query({engineId:id,view:'active'}).set('Authorization',auth).expect(403)
      } finally {
        await engines.update({id},{tenancyMode:'dedicated'})
      }
      const { provisionBatches } = await import('../utils/batches-fixture.js')
      const fx = await provisionBatches(base,type)
      const { api,start,key,finish } = fx
      const confirmation = {confirmed:true,reason:'Reconcile test invoice',acknowledge:true}
      const create = async (operation:Operation, target:string, options:Options={}) => {
        const choice = {operation,options,filters:{ids:[target]},selected:[target]}
        const scope = await post('preview',choice)
        expect(scope.rows.map((r:{id:string})=>r.id)).toEqual([target])
        expect(scope.request).toContain(target)
        const input = {...choice,...confirmation,revision:scope.revision}
        if (operation==='suspend') {
          await post('message',input,400)
          await post('suspend',{...input,revision:'0'.repeat(64)},409)
          await request(server).post(url+'/suspend').send({...input,engineId:id}).set('Authorization','Bearer '+outsider.token).expect(403)
        }
        const result = await post(creationRoutes[operation],input)
        expect(result.status,operation+' '+JSON.stringify(result)).toBe('accepted')
        expect(result.trackingFailed).toBe(false)
        if (operation==='suspend') {
          expect((await get('receipt')).receipt).toMatchObject({action:operation,id:result.id,target:scope.revision,resultId:result.resultId})
          await post('suspend',input,409)
        }
        return result.resultId as string
      }
      const row = async (batchId:string,view='active') => (await get(view,{batchId})).rows[0]
      const act = async (route:string,batchId:string,extra:object={},view='active') => {
        const data = await row(batchId,view)
        const r = await post(route,{batchId,...confirmation,revision:data.revision,...extra})
        expect(r.status,route).toBe('verified')
      }
      const a = await start(), untouched = await start()
      const suspend = await create('suspend',a)
      await act('suspension',suspend,{suspended:true})
      expect((await row(suspend)).state).toBe('Suspended')
      await act('suspension',suspend,{suspended:false})
      const running = await fx.seed(suspend)
      for (const j of await fx.jobs(running.batchJobDefinitionId)) await fx.execute(j.id)
      expect((await row(suspend)).state).toBe('Finishing')
      expect(await row(suspend,'history')).toBeUndefined()
      await finish(suspend)
      expect((await api('/process-instance/'+a)).suspended).toBe(true)
      await finish(await create('activate',a))
      expect((await api('/process-instance/'+a)).suspended).toBe(false)
      await finish(await create('variables',a,{variables:[{name:'region',value:'West'}]}))
      expect((await api('/process-instance/'+a+'/variables/region')).value).toBe('West')
      const lookup = await post('preview',{operation:'suspend',options:{},filters:{keys:[key],variable:'region',values:['West','East']},all:true})
      expect(lookup.rows.map((r:{id:string})=>r.id)).toEqual([a])
      const combined = await post('preview',{operation:'suspend',options:{},filters:{
        ids:[a,untouched],business:[key,'unrelated'],keys:[key,'unrelated'],variable:'region',values:['West','EMEA'],
      },all:true})
      expect(combined.rows.map((r:{id:string})=>r.id).sort()).toEqual([a,untouched].sort())
      const timer = await start('timer')
      await finish(await create('jobs',timer,{retries:7}))
      expect((await api('/job?processInstanceId='+timer))[0].retries).toBe(7)
      const ext = await start('ext')
      await finish(await create('external',ext,{retries:6}))
      expect((await api('/external-task?processInstanceId='+ext))[0].retries).toBe(6)
      await finish(await create('message',a,{messageName:key}))
      expect((await api('/history/process-instance/'+a)).endTime).toBeTruthy()
      // Selecting the child must expose the parent before either date can change.
      const root = await start('parent')
      const child = (await api('/process-instance?superProcessInstance='+root))[0].id
      await finish(await create('message',child,{messageName:key}))
      const family = {operation:'processRemoval',filters:{ids:[child]},selected:[child],options:{mode:'cleared',hierarchical:true}}
      const hierarchy = await post('preview',family)
      expect(hierarchy.related).toEqual([root])
      const input = {...family,revision:hierarchy.revision,...confirmation}
      await post('removal-time',{...input,acknowledge:false},409)
      await finish((await post('removal-time',input)).resultId)
      for (const affected of [root,child]) expect((await api('/history/process-instance/'+affected)).removalTime).toBeNull()
      expect((await api('/history/process-instance/'+a)).removalTime).toBeTruthy()
      const canceled = await start()
      await finish(await create('cancelInstances',canceled,{skipCustomListeners:true}))
      expect((await api('/history/process-instance/'+canceled)).endTime).toBeTruthy()
      await api('/decision-definition/key/'+key+'dmn/evaluate',{variables:{input:{value:'allowed',type:'String'}}})
      const decision = (await api('/history/decision-instance?decisionDefinitionKey='+key+'dmn'))[0].id
      for (const [operation,target,kind] of [
        ['processRemoval',a,'process-instance'],['decisionRemoval',decision,'decision-instance'],['batchRemoval',suspend,'batch'],
      ] as const) {
        const date = new Date(Date.now()+10*86400000).toISOString()
        for (const mode of ['absolute','cleared','calculated'] as const) {
          await finish(await create(operation,target,{mode,...(mode==='absolute'?{date}:{}),...(kind==='batch'?{}:{hierarchical:true})}))
          const time = (await api('/history/'+kind+'/'+target)).removalTime
          if (mode==='absolute') expect(Date.parse(time)).toBe(Date.parse(date))
          if (mode==='cleared') expect(time).toBeNull()
          if (mode==='calculated' && kind!=='batch') expect(time).toBeTruthy()
        }
      }
      await post('preview',{operation:'deleteProcesses',filters:{ids:[untouched]},selected:[untouched],options:{}},409)
      await finish(await create('deleteProcesses',a))
      await finish(await create('deleteDecisions',decision))
      expect((await fetch(base+'/history/process-instance/'+a)).status).toBe(404)
      expect((await fetch(base+'/history/decision-instance/'+decision)).status).toBe(404)
      expect((await api('/process-instance/'+untouched)).suspended).toBe(false)
      const paused = await create('suspend',untouched)
      await act('cancel',paused)
      expect((await row(paused,'history')).state).toBe('Canceled')
      const trackingId = (await row(paused,'history')).trackingId
      await act('delete-history',paused,{},'history')
      expect(await row(paused,'history')).toBeUndefined()
      await act('remove',trackingId,{},'tracking')
      expect(await row(trackingId,'tracking')).toBeUndefined()
      const first = await fx.blocked(8), other = await fx.blocked(1)
      const batchId = first.id
      const active = (await get('active')).rows.find((b:{id:string})=>b.id===batchId)
      expect(active).toMatchObject({state:'Blocked',failed:8,remaining:8})
      const failed = (offset=0) => get('failures',{batchId,offset,limit:5})
      expect((await failed()).total).toBe(8)
      const phaseBatch = await api('/batch/'+batchId)
      const [monitor] = await fx.jobs(phaseBatch.monitorJobDefinitionId)
      await api('/job/'+monitor.id+'/retries',{retries:0},'PUT')
      const monitorScope = await get('failures',{batchId})
      expect(monitorScope.failures).toContainEqual(expect.objectContaining({id:monitor.id,phase:'Monitor',eligible:false}))
      await post('skip',{...confirmation,batchId,revision:monitorScope.revision,jobIds:[monitor.id]},409)
      await api('/job/'+monitor.id+'/retries',{retries:1},'PUT')
      const page = await failed(5)
      expect(page.failures).toHaveLength(3)
      const recover = {...confirmation,batchId,revision:page.revision,retries:2}
      await post('retry',{...recover,jobIds:[other.work[0].id]},409)
      await post('skip',{...recover,jobIds:first.work.slice(0,2).map(j=>j.id)},409)
      const jobId = page.failures[0].id
      expect((await post('retry',{...recover,jobIds:[jobId]})).accepted).toEqual([jobId])
      await fx.execute(jobId)
      expect((await failed()).total).toBe(7)
      const skip = (await failed()).failures[0].id
      expect((await post('skip',{...confirmation,batchId,revision:(await failed()).revision,jobIds:[skip]})).accepted).toEqual([skip])
      expect((await failed()).total).toBe(6)
      const retry = await get('failures',{batchId})
      const remaining = retry.failures.map((j:{id:string})=>j.id)
      expect((await post('retry',{...recover,revision:retry.revision,all:true,jobIds:remaining})).accepted).toHaveLength(6)
      await finish(batchId)
      expect((await row(batchId,'history')).ended).toBeTruthy()
      expect(await row(batchId,'history')).toMatchObject({skipped:1,state:'With skips'})
      const {readBatchProgress}=await import('../../../packages/backend-host/src/modules/mission-control/batches/statistics.js')
      expect(await readBatchProgress(id,batchId)).toMatchObject({skippedJobs:1,completedJobs:7,remainingJobs:0})
      // Exercise the same exact-ID native retry path used by oversized failure sets.
      const count = process.env.EG_BATCH_LARGE_RECOVERY === 'true' ? 501 : 3
      const asyncTarget = await fx.blocked(count)
      const asyncScope = await get('failures',{batchId:asyncTarget.id})
      expect(asyncScope.total).toBe(count)
      if (count>500) {
        const last = await get('failures',{batchId:asyncTarget.id,offset:500,limit:100})
        expect(last.failures).toHaveLength(1)
        expect(last.revision).toBe(asyncScope.revision)
        expect(asyncTarget.work.map(j=>j.id)).toContain(last.failures[0].id)
        const query={operation:'suspend',filters:{keys:[key]},options:{}}
        expect((await post('preview',query)).truncated).toBe(true)
        await post('preview',{...query,all:true},400)
      }
      const asyncInput = {...confirmation,batchId:asyncTarget.id,revision:asyncScope.revision,retries:2,all:true}
      await post('retry',{...asyncInput,expectedFailures:count-1},409)
      const scheduled = await post('retry',{...asyncInput,expectedFailures:count})
      expect(scheduled.status).toBe('accepted')
      expect(scheduled.resultId).not.toBe(asyncTarget.id)
      await finish(scheduled.resultId)
      expect((await get('failures',{batchId:asyncTarget.id})).total).toBe(0)
      const restored = await fx.jobs((await api('/batch/'+asyncTarget.id)).batchJobDefinitionId)
      expect(restored).toHaveLength(count)
      expect(restored.every(j=>j.retries===2)).toBe(true)
      await finish(asyncTarget.id)
      expect((await row(asyncTarget.id,'history')).state).toBe('Completed')
      console.info('Verified native retry through completion',version.version,count,'execution jobs')
      expect((await get('failures',{batchId:other.id})).total).toBe(1)
    },process.env.EG_BATCH_LARGE_RECOVERY === 'true' ? 480000 : 180000)
  }
})
