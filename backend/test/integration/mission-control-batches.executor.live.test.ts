import request from 'supertest'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createApp } from '../../../packages/backend-host/src/app.js'
import { closeDataSource } from '@enterpriseglue/shared/db/data-source.js'
import { seedUser, seedEngine, cleanupEngines, cleanupSeededData } from '../utils/seed.js'

import { randomUUID } from 'node:crypto'
const disposable = process.env.EG_DISPOSABLE_OPERATIONS === 'true'
const ports = { camunda7: process.env.EG_CLEANUP_CAMUNDA_PORT, operaton: process.env.EG_CLEANUP_OPERATON_PORT }
const prefix = 'test_exec_' + Date.now()
const app = createApp({ includeRateLimiting: false, includeDocs: false })
// Keep the same loopback listener for the suite. Closing an ephemeral
// server per request can race the HTTP connection pool on rapid reads.
const server = createServer(app)
const ids: string[] = []
let admin: Awaited<ReturnType<typeof seedUser>>
let outsider: Awaited<ReturnType<typeof seedUser>>

describe.skipIf(process.env.EG_BATCH_AUTOMATIC_EXECUTOR !== 'true' || !disposable || (!ports.camunda7 && !ports.operaton))('Batches with local REST engines and real EG authorization', () => {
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

  const matrix = [
    {type:'camunda7', port:ports.camunda7, name:'Camunda 7', version:/^7\./},
    {type:'operaton', port:ports.operaton, name:'Operaton', version:/^[12]\./},
    ...(process.env.EG_BATCH_OPERATON_22_PORT ? [{
      type:'operaton' as const, port:process.env.EG_BATCH_OPERATON_22_PORT, name:'Operaton 2.2', version:/^2\.2\./,
    }] : []),
  ] as const

  for (const target of matrix) {
    it('recovers failed jobs automatically on ' + target.name, async () => {
      const {type,port}=target
      if (!port || !/^\d{1,5}$/.test(port) || Number(port) > 65535) throw new Error('Provide both test engine ports')
      const base = 'http://127.0.0.1:' + port + '/engine-rest'
      const version = await fetch(base + '/version').then(response => response.json()) as { version: string }
      expect(version.version).toMatch(target.version)
      console.info('Automatic batch execution',type,version.version)
      const { id } = await seedEngine(admin.id, base, prefix + port, type)
      ids.push(id)
      const {provisionBatches}=await import('../utils/batches-fixture.js')
      const fixture=await provisionBatches(base,type)
      const {api}=fixture
      const key='recovery'+randomUUID().replace(/-/g,'')
      const ns=type==='camunda7'?'http://camunda.org/schema/1.0/bpmn':'http://operaton.org/schema/1.0/bpmn'
      const form=new FormData()
      form.append('deployment-name',key)
      form.append('model',new Blob([`<definitions xmlns="http://www.omg.org/spec/BPMN/20100524/MODEL" xmlns:e="${ns}" targetNamespace="eg">
        <process id="${key}" isExecutable="true" e:historyTimeToLive="30">
          <startEvent id="start"/><sequenceFlow id="one" sourceRef="start" targetRef="wait"/>
          <userTask id="wait"><extensionElements><e:taskListener event="delete" expression="\${invoiceReleaseApproved}"/></extensionElements></userTask>
        </process></definitions>`]),key+'.bpmn')
      await api('/deployment/create',form)
      const instances:string[]=[]
      for (let i=0;i<7;i++)instances.push((await api('/process-definition/key/'+key+'/start',{})).id)
      const url='/t/default/mission-control-api/batch-management'
      const post=async(route:string,body:object)=>{
        const r=await request(server).post(url+'/'+route).set('Authorization','Bearer '+admin.token).send({engineId:id,...body})
        expect(r.status,r.text.slice(0,175)).toBe(200)
        return r.body
      }
      const choice={operation:'cancelInstances',filters:{keys:[key]},all:true,options:{skipCustomListeners:false}}
      const review=await post('preview',choice)
      expect(review.rows).toHaveLength(instances.length)
      const confirm={confirmed:true,reason:'Verify listener recovery',acknowledge:true}
      const submit=await post('cancel-instances',{...choice,...confirm,revision:review.revision})
      expect(submit.status).toBe('accepted')
      const batchId=submit.resultId
      const get=async(view:string,params:object={})=>{
        const r=await request(server).get(url).set('Authorization','Bearer '+admin.token).query({engineId:id,batchId,view,...params})
        expect(r.status,r.text.slice(0,190)).toBe(200)
        return r.body
      }
      await expect.poll(async()=> (await get('failures')).total,{timeout:90000,interval:1500}).toBe(7)
      const failed=await get('failures')
      const trace=await get('trace',{jobId:failed.failures[6].id})
      expect(trace.trace[0]).toBe('Exception details redacted')
      expect(JSON.stringify(trace)).not.toContain('invoiceReleaseApproved')
      for (const instance of instances) await api('/process-instance/'+instance+'/variables/invoiceReleaseApproved',{type:'Boolean',value:true},'PUT')
      async function verify(result:{accepted:string[]; rejected:string[]}) {
        expect(result.accepted.sort()).toEqual(failed.failures.map((j:{id:string})=>j.id).sort())
        expect(result.rejected).toEqual([])
        await expect.poll(async()=> (await get('history')).rows[0]?.ended,{timeout:90000,interval:1500}).toBeTruthy()
        expect((await get('active')).rows).toHaveLength(0)
        expect((await get('history')).rows[0]).toMatchObject({id:batchId,state:'Completed',skipped:0})
        for (const instance of instances)expect((await api('/history/process-instance/'+instance)).endTime).toBeTruthy()
        console.info('Verified seven listener failures, accepted IDs and end times',version.version)
      }
      if(process.env.EG_BATCH_EXECUTOR_BROWSER==='true'){
        const {exerciseBatches}=await import('../utils/batches-browser.js')
        await exerciseBatches(app,admin.token,id,base,type+'-'+version.version,fixture,'chromium',{batchId,verify})
      }else{
        await verify(await post('retry',{...confirm,batchId,jobIds:failed.failures.map((j:{id:string})=>j.id),all:true,retries:1,revision:failed.revision}))
      }
    },220000)
  }
})
