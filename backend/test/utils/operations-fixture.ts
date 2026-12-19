import { readFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'

// This helper creates only isolated synthetic definitions and completed instances.
// Refuse remote engines and require explicit opt-in even on loopback.
export async function provisionHistory(base: string, type: 'camunda7' | 'operaton') {
  if (process.env.EG_DISPOSABLE_OPERATIONS !== 'true' || !/^http:\/\/127\.0\.0\.1:\d+\/engine-rest$/.test(base)) {
    throw new Error('Use a disposable operations fixture')
  }
  const key = 'egfixture' + randomUUID().replace(/-/g, '')
  const ns = type === 'camunda7' ? 'http://camunda.org/schema/1.0/' : 'http://operaton.org/schema/1.0/'
  const decision = (await readFile(new URL('../../../test/e2e/operaton-container/fixtures/authorization-decision.dmn', import.meta.url), 'utf8'))
    .replace('http://operaton.org/schema/1.0/', ns).replace('egdecision', key + 'dmn')
  async function post(path: string, payload: FormData | object) {
    const response = await fetch(base + path, { method: 'POST', ...(payload instanceof FormData ? { body: payload } :
      { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }) })
    if (!response.ok) throw new Error(path + ' ' + response.status + ' ' + (await response.text()).slice(0, 280))
    return response.json()
  }
  for (const ttl of [60, 30]) {
    const form = new FormData()
    form.append('deployment-name', key)
    form.append('process', new Blob([`<?xml version="1.0" encoding="UTF-8"?>
      <definitions xmlns="http://www.omg.org/spec/BPMN/20100524/MODEL" xmlns:engine="${ns}bpmn" targetNamespace="eg">
        <process id="${key}" name="Invoice receipt" isExecutable="true" engine:historyTimeToLive="${ttl}">
          <startEvent id="start"/><sequenceFlow id="flow" sourceRef="start" targetRef="end"/><endEvent id="end"/>
        </process>
      </definitions>`]), key + '.bpmn')
    form.append('decision', new Blob([decision]), key + '.dmn')
    if (ttl === 30) {
      form.append('timer', new Blob([`<?xml version="1.0" encoding="UTF-8"?>
        <definitions xmlns="http://www.omg.org/spec/BPMN/20100524/MODEL" xmlns:engine="${ns}bpmn" targetNamespace="eg">
          <process id="timer${key}" name="Payment reminder" isExecutable="true" engine:historyTimeToLive="30">
            <startEvent id="start"/><sequenceFlow id="one" sourceRef="start" targetRef="reminder"/>
            <intermediateCatchEvent id="reminder"><timerEventDefinition>
              <timeDuration>P7D</timeDuration>
            </timerEventDefinition></intermediateCatchEvent>
            <sequenceFlow id="two" sourceRef="reminder" targetRef="end"/><endEvent id="end"/>
          </process>
        </definitions>`]), 'timer.bpmn')
    }
    await post('/deployment/create', form)
  }
  const { id } = await post('/process-definition/key/' + key + '/start', {})
  const retained = await post('/process-definition/key/' + key + '/start', {})
  const running = await post('/process-definition/key/timer' + key + '/start', {})
  const batch = await post('/history/process-instance/set-removal-time', {
    historicProcessInstanceIds: [id], absoluteRemovalTime: new Date(Date.now() - 86400000).toISOString().replace('Z', '+0000'),
  })
  for (let attempt = 0; attempt < 50; attempt++) {
    const result = await fetch(base + '/history/batch/' + batch.id)
    if (result.ok && (await result.json()).endTime) return { id, key, batchId: batch.id, retainedId: retained.id, runningId: running.id }
    await new Promise(resolve => setTimeout(resolve, 1000))
  }
  throw new Error('Fixture batch did not finish')
}
