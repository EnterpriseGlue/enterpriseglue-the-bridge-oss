import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { expect } from 'vitest'

// Only run against disposable engines with the background executor disabled.
// Move real seed, execution and monitor jobs explicitly to make every race repeatable.
export async function provisionBatches(base: string, type: 'camunda7' | 'operaton') {
  if (process.env.EG_DISPOSABLE_OPERATIONS !== 'true' || !/^http:\/\/127\.0\.0\.1:\d+\/engine-rest$/.test(base)) {
    throw new Error('An isolated loopback engine is required')
  }
  const key = 'batch' + randomUUID().replace(/-/g,'')
  const ns = type === 'camunda7' ? 'http://camunda.org/schema/1.0/' : 'http://operaton.org/schema/1.0/'
  const decision = (await readFile(new URL('../../../test/e2e/operaton-container/fixtures/authorization-decision.dmn',import.meta.url),'utf8'))
    .replace('http://operaton.org/schema/1.0/',ns).replace('egdecision',key+'dmn')
  async function api(path: string, data?: FormData | object, method = data ? 'POST':'GET') {
    const res = await fetch(base+path,{method,...(data instanceof FormData ? {body:data} : data ?
      {headers:{'Content-Type':'application/json'},body:JSON.stringify(data)} : {})})
    const content = await res.text()
    expect(res.ok,path+' '+content.slice(0,300)).toBe(true)
    return content ? JSON.parse(content) : null
  }
  const form = new FormData()
  form.append('deployment-name',key)
  form.append('decision',new Blob([decision]),key+'.dmn')
  form.append('model',new Blob([`<definitions xmlns="http://www.omg.org/spec/BPMN/20100524/MODEL" xmlns:e="${ns}bpmn" targetNamespace="eg">
    <message id="notify" name="${key}"/>
    <process id="${key}" isExecutable="true" e:historyTimeToLive="30">
      <startEvent id="start"/><sequenceFlow id="one" sourceRef="start" targetRef="wait"/>
      <intermediateCatchEvent id="wait"><messageEventDefinition messageRef="notify"/></intermediateCatchEvent>
      <sequenceFlow id="two" sourceRef="wait" targetRef="end"/><endEvent id="end"/>
    </process>
    <process id="${key}parent" isExecutable="true" e:historyTimeToLive="30">
      <startEvent id="root"/><sequenceFlow id="childFlow" sourceRef="root" targetRef="child"/>
      <callActivity id="child" calledElement="${key}"/>
    </process>
    <process id="${key}ext" isExecutable="true" e:historyTimeToLive="30">
      <startEvent id="begin"/><sequenceFlow id="three" sourceRef="begin" targetRef="task"/>
      <serviceTask id="task" e:type="external" e:topic="${key}"/>
    </process>
    <process id="${key}timer" isExecutable="true" e:historyTimeToLive="30">
      <startEvent id="init"/><sequenceFlow id="four" sourceRef="init" targetRef="timer"/>
      <intermediateCatchEvent id="timer"><timerEventDefinition><timeDuration>P14D</timeDuration></timerEventDefinition></intermediateCatchEvent>
    </process>
  </definitions>`]),key+'.bpmn')
  await api('/deployment/create',form)
  const start = async (suffix='') => (await api('/process-definition/key/'+key+suffix+'/start',{
    businessKey:key+suffix,variables:{region:{value:'EMEA',type:'String'}},
  })).id as string
  const jobs = (def:string) => api('/job?jobDefinitionId='+def) as Promise<{id:string;retries:number}[]>
  const execute = (id:string) => api('/job/'+id+'/execute',{})
  async function inGroups<T,R>(items:T[],fn:(item:T)=>Promise<R>) {
    const output:R[]=[]
    for(let i=0;i<items.length;i+=8) output.push(...await Promise.all(items.slice(i,i+8).map(fn)))
    return output
  }
  async function seed(batchId:string) {
    const b = await api('/batch/'+batchId)
    for (let i=0; i<=b.totalJobs; i++) {
      const seeds=await jobs(b.seedJobDefinitionId)
      if (!seeds.length) break
      for (const j of seeds) await execute(j.id)
    }
    return b
  }
  async function finish(batchId:string) {
    const b = await seed(batchId)
    await inGroups(await jobs(b.batchJobDefinitionId),j=>execute(j.id))
    for (const j of await jobs(b.monitorJobDefinitionId)) await execute(j.id)
    expect((await api('/history/batch/'+batchId)).endTime).toBeTruthy()
  }
  async function blocked(n:number) {
    const processInstanceIds = await inGroups(Array.from({length:n}),()=>start())
    const b = await api('/process-instance/suspended-async',{processInstanceIds,suspended:true})
    await seed(b.id)
    const work = await jobs(b.batchJobDefinitionId)
    expect(work).toHaveLength(n)
    await inGroups(work,j=>api('/job/'+j.id+'/retries',{retries:0},'PUT'))
    return {id:b.id as string,work,processInstanceIds}
  }
  return { key,start,api,execute,seed,finish,blocked,jobs }
}
