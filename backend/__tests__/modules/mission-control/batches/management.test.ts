import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Engine } from '@enterpriseglue/shared/infrastructure/persistence/entities/Engine.js'
import { preview } from '@modules/mission-control/batches/selection.js'
import { inspect, change } from '@modules/mission-control/batches/management.js'
import { checkedEngine } from '@modules/mission-control/shared/dedicated-engine.js'
import type { Request } from 'express'

const { read, send, repo } = vi.hoisted(()=>({
  read:vi.fn(), send:vi.fn(), repo:{ findBy:vi.fn(),find:vi.fn(), findOne:vi.fn(), findOneBy:vi.fn(), insert:vi.fn(), update:vi.fn() },
}))
vi.mock('@enterpriseglue/shared/services/bpmn-engine-client.js',()=>({
  camundaGetWithConnection:read,camundaSendForConnection:send,camundaPostWithConnection:send,
}))
vi.mock('@enterpriseglue/shared/db/data-source.js',()=>({getDataSource:async()=>({getRepository:()=>repo})}))
const engine = {id:'engine',tenantId:'tenant',tenancyMode:'dedicated',tenantResolutionStatus:'ready',
  runtimeAccessScope:'engine_wide',baseUrl:'http://localhost',type:'camunda7'} as Engine
const batch = {id:'batch',type:'deletion',totalJobs:2,jobsCreated:2,batchJobsPerSeed:10,invocationsPerBatchJob:1,
  suspended:false,batchJobDefinitionId:'work',monitorJobDefinitionId:'monitor',seedJobDefinitionId:'seed'}
const jobs = ['a','b'].map(id=>({id,batchId:'batch',jobDefinitionId:'work',retries:0,suspended:false}))
const inspectFailures = () => inspect(engine,{view:'failures',batchId:'batch',offset:0,limit:5,engineId:'engine'})
const input = {batchId:'batch',engineId:'engine',reason:'Verify recovery',confirmed:true,acknowledge:true} as const

describe('reviewed recovery',()=>{
  beforeEach(()=>{
    vi.resetAllMocks()
    repo.find.mockResolvedValue([])
    repo.findOne.mockResolvedValue(null)
    read.mockImplementation(async (_engine,path,query)=>{
      if(path==='/batch/batch')return batch
      if(path==='/job')return jobs.filter(j=>j.jobDefinitionId===query.jobDefinitionId)
      if(path==='/job/a')return jobs[0]
      if(path==='/job/b')return {...jobs[1],retries:1}
      throw Error('Unexpected engine request')
    })
  })
  it('pages through non-matching native records before applying the review limit',async()=>{
    const candidate = {definitionKey:'invoices',suspended:false}
    send.mockResolvedValueOnce(Array.from({length:501},(_,i)=>({...candidate,id:'other-'+i,businessKey:'other'})))
      .mockResolvedValueOnce([{...candidate,id:'target',businessKey:'blue'}])
    const result=await preview(engine,{engineId:'engine',operation:'suspend',options:{},all:true,
      filters:{business:['blue','green'],keys:['invoices']}})
    expect(result.truncated).toBe(false)
    expect(result.rows.map(r=>r.id)).toEqual(['target'])
    expect(send.mock.calls[1][1]).toContain('firstResult=501')
  })
  it('matches statistics by identity and leaves missing counters unknown',async()=>{
    const second={...batch,id:'second',batchJobDefinitionId:'second-work'}
    repo.findBy.mockResolvedValue([])
    read.mockImplementation(async (_engine,path)=>({
      '/batch':[batch,second],'/batch/count':{count:2},
      '/batch/statistics':[{...second,remainingJobs:1,failedJobs:1},{...batch,id:'unrelated',remainingJobs:0,failedJobs:0}],
    } as Record<string,unknown>)[path])
    const data=await inspect(engine,{engineId:'engine',view:'active',offset:0,limit:100})
    expect(data.rows[0].remaining).toBeUndefined()
    expect(data.rows[1]).toMatchObject({id:'second',state:'Blocked',failed:1})
    expect(read).toHaveBeenCalledTimes(3)
  })
  it('refuses an implicit retry, changed population or mixed subset before queuing a second batch',async()=>{
    const {revision}=await inspectFailures()
    const reviewed={...input,revision:revision!,retries:2,all:true}
    for (const extra of [{},{expectedFailures:1},{expectedFailures:2,jobIds:['a']},{expectedFailures:2,all:false}]) {
      await expect(change(engine,'user','retry',{...reviewed,...extra})).rejects.toMatchObject({statusCode:409})
    }
    expect(send).not.toHaveBeenCalled()
    send.mockResolvedValueOnce({id:'native-retry'})
    const receipt=await change(engine,'user','retry',{...reviewed,expectedFailures:2})
    expect(receipt).toMatchObject({status:'accepted',resultId:'native-retry'})
    expect(send).toHaveBeenCalledExactlyOnceWith(engine,'POST','/job/retries',{jobIds:['a','b'],retries:2})
  })
  it('shows allowed frames beyond the summary without leaking exception input',async()=>{
    const stack = ['private-failure',...Array.from({length:14},(_,i)=>' at org.operaton.bpm.engine.Execution.run'+i+'(private.java:52)'),' at private.Customer.work(secret)']
    read.mockImplementation(async (_engine,path,query)=>path==='/batch/batch'?batch:path.endsWith('stacktrace')?stack.join('\n'):query.jobDefinitionId==='work'?jobs:[])
    const result=await inspect(engine,{engineId:'engine',view:'trace',offset:0,limit:100,batchId:'batch',jobId:'b'})
    expect(result.trace).toContain('org.operaton.bpm.engine.Execution.run13')
    expect(JSON.stringify(result.trace)).not.toContain('private')
  })
  it('reports partial acceptance when the second job recovers between review and execution',async()=>{
    const {revision} = await inspectFailures()
    const result = await change(engine,'user','retry',{...input,revision:revision!,jobIds:['a','b'],all:true,retries:3})
    expect(result).toMatchObject({status:'accepted',accepted:['a'],rejected:['b']})
    expect(send).toHaveBeenCalledExactlyOnceWith(engine,'PUT','/job/a/retries',{retries:3})
    expect(JSON.parse(repo.insert.mock.calls[1][0].details)).toMatchObject({accepted:['a'],rejected:['b']})
  })
  it('refuses an incomplete retry-all selection and protects the seed',async()=>{
    const {revision} = await inspectFailures()
    await expect(change(engine,'user','retry',{...input,revision:revision!,jobIds:['a'],all:true,retries:3})).rejects.toMatchObject({statusCode:409})
    const seed = {...jobs[0],jobDefinitionId:'seed'}
    read.mockImplementation(async (_engine,path,query)=>path==='/batch/batch'?batch:query.jobDefinitionId==='seed'?[seed]:[])
    const result = await inspectFailures()
    expect(result.failures[0]).toMatchObject({phase:'Seed',eligible:false})
    await expect(change(engine,'user','skip',{...input,revision:result.revision!,jobIds:['a']})).rejects.toMatchObject({statusCode:409})
    expect(send).not.toHaveBeenCalled()
  })
  it('rejects a different owning tenant before reading native work',async()=>{
    repo.findOneBy.mockResolvedValue(engine)
    const req = {tenant:{tenantId:'other'},authzResource:{id:'engine'}} as unknown as Request
    await expect(checkedEngine(req,'engine')).rejects.toMatchObject({statusCode:403})
    expect(read).not.toHaveBeenCalled()
  })
})
