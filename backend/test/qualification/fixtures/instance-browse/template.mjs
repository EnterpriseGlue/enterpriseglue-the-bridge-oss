// Only for isolated, locally bound, disposable Operaton fixtures.
const root = process.env.EG_HISTORY_SCALE_URL
if (!root || !/^http:\/\/127\.0\.0\.1:\d+\/engine-rest$/.test(root)) throw Error('Expected local fixture')
const key='ScaleOrders'
const form=new FormData()
form.set('deployment-name',key);form.set('file',new Blob([`<definitions xmlns="http://www.omg.org/spec/BPMN/20100524/MODEL" xmlns:e="http://operaton.org/schema/1.0/bpmn" targetNamespace="eg">
 <process id="${key}" isExecutable="true" e:historyTimeToLive="30"><startEvent id="start"/><sequenceFlow id="one" sourceRef="start" targetRef="end"/><endEvent id="end"/></process>
</definitions>`],{type:'application/xml'}),'scale-orders.bpmn')
const deploy=await fetch(root+'/deployment/create',{method:'POST',body:form})
if(!deploy.ok) throw Error(await deploy.text())
const def=Object.values((await deploy.json()).deployedProcessDefinitions)[0]
const start=await fetch(root+'/process-definition/key/'+key+'/start',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({businessKey:'scale-real'})})
if(!start.ok) throw Error(await start.text())
const pi=await start.json()
const history=await fetch(root+'/history/process-instance/'+pi.id).then(r=>r.json())
if(history.state!=='COMPLETED')throw Error('Completed template missing')
console.log(def.id,history.state,history.startTime)
