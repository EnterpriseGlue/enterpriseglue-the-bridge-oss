// Only for isolated, locally bound, disposable Operaton fixtures.
const root = process.env.EG_HISTORY_SCALE_URL
if (!root || !/^http:\/\/127\.0\.0\.1:\d+\/engine-rest$/.test(root)) throw Error('Expected local fixture')
const key='egpage'+Date.now()
const api=async(path,data,method=data?'POST':'GET')=>{
 const res=await fetch(root+path,{method,signal:AbortSignal.timeout(20000),...(data instanceof FormData?{body:data}:data?{headers:{'Content-Type':'application/json'},body:JSON.stringify(data)}:{})})
 const text=await res.text()
 if(!res.ok)throw Error(path+' '+res.status+' '+text.slice(0,250))
 return text?JSON.parse(text):undefined
}
const model=`<definitions xmlns="http://www.omg.org/spec/BPMN/20100524/MODEL" xmlns:e="http://operaton.org/schema/1.0/bpmn" targetNamespace="eg">
 <process id="${key}" isExecutable="true" e:historyTimeToLive="1"><startEvent id="start"/><sequenceFlow id="one" sourceRef="start" targetRef="wait"/><userTask id="wait"/><sequenceFlow id="two" sourceRef="wait" targetRef="end"/><endEvent id="end"/></process>
</definitions>`
const form=new FormData()
form.set('deployment-name',key);form.set('file',new Blob([model],{type:'application/xml'}),'paging.bpmn')
await api('/deployment/create',form)
const start=async()=>(await api('/process-definition/key/'+key+'/start',{})).id
const incident=async(id,suspended)=>{
 await api('/execution/'+id+'/create-incident',{incidentType:'pagingTest',message:'Paging test'})
 if(suspended)await api('/process-instance/'+id+'/suspended',{suspended:true},'PUT')
}
const first=await start()
await incident(first,true)
console.log('Precheck',await api('/process-instance/count?processDefinitionKey='+key+'&suspended=true&withIncident=true'))
await Promise.all(Array.from({ length: 3 }, start))
await incident(await start(), false)
await api('/process-instance/' + await start() + '/suspended', { suspended: true }, 'PUT')
await incident(await start(), true)
