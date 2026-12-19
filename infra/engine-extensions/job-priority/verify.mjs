// Destructive fixture only for fresh, loopback Run instances with REST
// authentication and engine authorization enabled. Dispose of both after use.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'

const ports = process.argv.slice(2)
if (process.env.EG_DISPOSABLE_OPERATIONS !== 'true' || ports.length !== 2 ||
    !ports.every(p => /^[1-9]\d{0,4}$/.test(p) && Number(p) <= 65535)) {
  throw new Error('Provide disposable Camunda and Operaton test ports, in that order')
}

for (const [index, port] of ports.entries()) {
  const type = index === 0 ? 'camunda' : 'operaton'
  test(type + ' future-only authorization and reset', async () => {
    const base = 'http://127.0.0.1:' + port + '/engine-rest'
    const auth = (user, password) => 'Basic ' + Buffer.from(user + ':' + password).toString('base64')
    const admin = auth('demo', 'demo')
    const request = async (method, path, body, expected, authorization = admin) => {
      const headers = {}
      if (authorization) headers.authorization = authorization
      if (body !== undefined && !(body instanceof FormData)) {
        headers['content-type'] = 'application/json'
        body = JSON.stringify(body)
      }
      const response = await fetch(base + path, { method, headers, body, redirect: 'error' })
      assert.equal(response.status, expected, method + ' ' + path + ' returned ' + response.status)
      return expected === 200 ? response.json() : response.body?.cancel()
    }
    const get = path => request('GET', path, undefined, 200)
    const suffix = '/enterpriseglue/job-priority/v1'
    await request('GET', suffix, undefined, 401, null)
    assert.deepEqual(await get(suffix), { futureOnlyPriority: 1 })
    const key = 'priority' + randomUUID().replaceAll('-', '')
    const reader = 'reader' + key
    const password = randomUUID()
    const form = new FormData()
    form.append('deployment-name', key)
    form.append('process', new Blob([`<definitions xmlns="http://www.omg.org/spec/BPMN/20100524/MODEL"
      xmlns:engine="http://${type}.org/schema/1.0/bpmn" targetNamespace="eg">
      <process id="${key}" isExecutable="true" engine:historyTimeToLive="1" engine:jobPriority="17">
        <startEvent id="start"/><sequenceFlow id="flow" sourceRef="start" targetRef="delay"/>
        <intermediateCatchEvent id="delay"><timerEventDefinition>
          <timeDuration>P7D</timeDuration>
        </timerEventDefinition></intermediateCatchEvent>
        <sequenceFlow id="out" sourceRef="delay" targetRef="end"/><endEvent id="end"/>
      </process></definitions>`]), key + '.bpmn')
    await request('POST', '/deployment/create', form, 200)
    const start = async () => {
      const process = await request('POST', '/process-definition/key/' + key + '/start', {}, 200)
      const jobs = await get('/job?processInstanceId=' + process.id)
      assert.equal(jobs.length, 1)
      return jobs[0]
    }
    const old = await start()
    assert.equal(old.priority, 17)
    const def = '/job-definition/' + old.jobDefinitionId
    const path = suffix + '/' + old.jobDefinitionId
    await request('POST', '/user/create', { profile: { id: reader, firstName: 'Read', lastName: 'Only' }, credentials: { password } }, 204)
    await request('POST', '/authorization/create', {
      type: 1, permissions: ['READ', 'READ_INSTANCE'], userId: reader, resourceType: 6, resourceId: key,
    }, 200)
    await request('GET', def, undefined, 200, auth(reader, password))
    for (const prefix of ['', '/engine/default']) {
      await request('PUT', prefix + path, 42, 401, null)
      await request('PUT', prefix + path, 42, 403, auth(reader, password))
      assert.equal((await get(def)).overridingJobPriority, null)
    }
    await request('PUT', '/engine/default' + path, -10, 204)
    const fresh = await start()
    assert.equal(fresh.priority, -10)
    assert.equal((await get('/job/' + old.id)).priority, 17)
    await request('PUT', def + '/jobPriority', { priority: null, includeJobs: false }, 204)
    assert.equal((await start()).priority, 17)
    assert.equal((await get('/job/' + fresh.id)).priority, -10)
    assert.equal((await get('/job/' + old.id)).priority, 17)
  })
}
