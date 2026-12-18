import { randomUUID } from 'node:crypto'

export async function provisionJobs(base: string, type: 'camunda7' | 'operaton') {
  if (process.env.EG_DISPOSABLE_OPERATIONS !== 'true' || !/^http:\/\/127\.0\.0\.1:\d+\/engine-rest$/.test(base)) {
    throw new Error('Jobs fixtures require disposable loopback engines')
  }
  const key = 'invoice' + randomUUID().replace(/-/g, '')
  const ns = type === 'camunda7' ? 'http://camunda.org/schema/1.0/bpmn' : 'http://operaton.org/schema/1.0/bpmn'
  async function post(path: string, body: FormData | object) {
    const response = await fetch(base + path, { method: 'POST', ...(body instanceof FormData ? { body } :
      { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) })
    if (!response.ok) throw new Error(path + ' ' + response.status + ' ' + (await response.text()).slice(0, 320))
  }
  const form = new FormData()
  form.append('deployment-name', key)
  form.append('process', new Blob([`<?xml version="1.0" encoding="UTF-8"?>
    <definitions xmlns="http://www.omg.org/spec/BPMN/20100524/MODEL" xmlns:engine="${ns}" targetNamespace="eg">
      <process id="${key}" name="Invoice approval" isExecutable="true" engine:historyTimeToLive="30">
        <startEvent id="start"/><sequenceFlow id="one" sourceRef="start" targetRef="fork"/>
        <parallelGateway id="fork"/>
        <sequenceFlow id="two" sourceRef="fork" targetRef="reminder"/>
        <intermediateCatchEvent id="reminder"><timerEventDefinition>
          <timeDuration>P7D</timeDuration>
        </timerEventDefinition></intermediateCatchEvent>
        <sequenceFlow id="three" sourceRef="reminder" targetRef="end"/><endEvent id="end"/>
        <sequenceFlow id="four" sourceRef="fork" targetRef="validateInvoice"/>
        <serviceTask id="validateInvoice" engine:asyncBefore="true" engine:expression="\${invoiceReady}">
          <extensionElements><engine:failedJobRetryTimeCycle>R1/PT1S</engine:failedJobRetryTimeCycle></extensionElements>
        </serviceTask>
        <sequenceFlow id="five" sourceRef="validateInvoice" targetRef="finish"/><endEvent id="finish"/>
      </process>
    </definitions>`]), key + '.bpmn')
  await post('/deployment/create', form)
  for (let i = 0; i < 2; i++) await post('/process-definition/key/' + key + '/start', {})
  async function deployWeeklyTimer() {
    const scheduleKey = key + 'Weekly'
    const weekly = new FormData()
    weekly.append('deployment-name', scheduleKey)
    weekly.append('process', new Blob([`<definitions xmlns="http://www.omg.org/spec/BPMN/20100524/MODEL" xmlns:engine="${ns}" targetNamespace="eg">
      <process id="${scheduleKey}" name="Weekly invoices" isExecutable="true" engine:historyTimeToLive="30">
        <startEvent id="weekly"><timerEventDefinition><timeCycle>R4/P7D</timeCycle></timerEventDefinition></startEvent>
        <sequenceFlow id="done" sourceRef="weekly" targetRef="complete"/><endEvent id="complete"/>
      </process>
    </definitions>`]), scheduleKey + '.bpmn')
    await post('/deployment/create', weekly)
    return scheduleKey
  }
  type Job = { id: string; processInstanceId: string; processDefinitionId: string; jobDefinitionId: string; retries: number; exceptionMessage?: string }
  for (let i = 0; i < 90; i++) {
    const jobs = await fetch(base + '/job?processDefinitionKey=' + key).then(r => r.json()) as Job[]
    const failures = jobs.filter(j => j.exceptionMessage && j.retries === 0)
    const timer = jobs.find(j => !j.exceptionMessage)
    if (failures.length === 2 && timer) return { timer, failed: failures[0], failures, key, deployWeeklyTimer }
    await new Promise(resolve => setTimeout(resolve, 500))
  }
  throw new Error('Expected two exhausted jobs and two timers')
}
