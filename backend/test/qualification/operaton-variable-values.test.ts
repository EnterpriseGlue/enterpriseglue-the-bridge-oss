/// <reference path="../../../packages/frontend-host/src/vite-env.d.ts" />
import { randomUUID } from 'node:crypto';
import { javaObjectView } from '../../../packages/backend-host/src/modules/mission-control/shared/java-object-view.js';
import { describe, expect, it, vi } from 'vitest';
import { camundaGetWithConnection } from '@enterpriseglue/shared/services/bpmn-engine-client.js';
import { modifyProcessInstanceVariables } from '../../../packages/frontend-host/src/features/mission-control/process-instance-detail/api/processInstances.js';
import { startProcessDefinition } from '../../../packages/frontend-host/src/features/mission-control/processes-overview/api/startProcess.js';
import { pageProcessInstances } from '../../../packages/backend-host/src/modules/mission-control/shared/process-instance-page.js';
import { startProcessInstanceById } from '../../../packages/backend-host/src/modules/mission-control/processes/service.js';
import { generateMigrationPlan, validateMigrationPlan, executeMigration } from '../../../packages/frontend-host/src/features/mission-control/migration-wizard/api/migration.js';
import { mappedPlan, migrationVariables } from '../../../packages/frontend-host/src/features/mission-control/migration-wizard/utils/migrationPayload.js';
import * as migrationService from '../../../packages/backend-host/src/modules/mission-control/migration/service.js';

// Exercise the real frontend write adapter against the disposable engine. Only
// the host HTTP hop is replaced; serialization and engine persistence are real.
const frontendApi = vi.hoisted(() => ({ post: vi.fn() }));
const startConnection = vi.hoisted(() => ({ value: null as { id: string; baseUrl: string; authType: string } | null }));
vi.mock('../../../packages/frontend-host/src/shared/api/client.js', () => ({ apiClient: frontendApi }));
vi.mock('@enterpriseglue/shared/services/bpmn-engine-client.js', async original => {
  const actual = await original<typeof import('@enterpriseglue/shared/services/bpmn-engine-client.js')>();
  const post = (engineId: string, path: string, body: unknown) => {
    if (!startConnection.value || engineId !== startConnection.value.id) throw Error('Unexpected fixture engine');
    return actual.camundaPostWithConnection(startConnection.value, path, body);
  };
  const get = (engineId: string, path: string, params?: Record<string, unknown>) => {
    if (!startConnection.value || engineId !== startConnection.value.id) throw Error('Unexpected fixture engine');
    return actual.camundaGetWithConnection(startConnection.value, path, params);
  };
  return { ...actual, camundaGet: get, camundaPost: post, postMigrationGenerate: (id:string,body:unknown)=>post(id,'/migration/generate',body),
    postMigrationValidate:(id:string,body:unknown)=>post(id,'/migration/validate',body),postMigrationExecute:(id:string,body:unknown)=>post(id,'/migration/execute',body) };
});

// Real pinned Operaton HTTP transport; audit persistence is outside this fixture.
vi.mock('@enterpriseglue/shared/services/audit.js', () => ({ logAudit: vi.fn() }));
vi.mock('@enterpriseglue/shared/db/data-source.js', () => ({ getDataSource: () => { throw Error('Unexpected fixture database access'); } }));

describe('real Operaton serialized variable values', () => {
  it('runs the canonical reviewed migration plan and JSON variables through real engine execution',async()=>{
    const baseUrl=process.env.OPERATON_VARIABLE_FIXTURE_URL;
    if(!baseUrl||!/^http:\/\/127\.0\.0\.1:\d+\/engine-rest$/.test(baseUrl))throw Error('A disposable loopback Operaton endpoint is required');
    const key=`migration_wire_${randomUUID().replace(/-/g,'')}`,deployments:string[]=[],ids:string[]=[];
    startConnection.value={id:key,baseUrl,authType:'none'};
    try{
      for(const version of [1,2]){
        const form=new FormData();form.set('deployment-name',`${key}-${version}`);
        form.set('process.bpmn',new Blob([`<?xml version="1.0" encoding="UTF-8"?><bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" xmlns:camunda="http://camunda.org/schema/1.0/bpmn" targetNamespace="fixture"><bpmn:process id="${key}" name="Version ${version}" isExecutable="true" camunda:historyTimeToLive="1"><bpmn:startEvent id="start"/><bpmn:sequenceFlow id="f1" sourceRef="start" targetRef="review"/><bpmn:userTask id="review" name="Review version ${version}"/></bpmn:process></bpmn:definitions>`],{type:'application/xml'}),'process.bpmn');
        const response=await fetch(`${baseUrl}/deployment/create`,{method:'POST',body:form,signal:AbortSignal.timeout(15000)});expect(response.status).toBe(200);
        const deployed=await response.json() as any;deployments.push(deployed.id);ids.push((Object.values(deployed.deployedProcessDefinitions) as any[])[0].id);
      }
      const instance=await startProcessInstanceById(key,ids[0],{});
      frontendApi.post.mockImplementation(async(path:string,body:any)=>{
        const {engineId,...payload}=body;expect(engineId).toBe(key);
        if(path.endsWith('/generate'))return migrationService.generateMigrationPlan(engineId,payload);
        if(path.endsWith('/plan/validate'))return migrationService.validateMigrationPlan(engineId,payload);
        if(path.endsWith('/execute-direct')){await migrationService.executeMigrationDirect(engineId,payload);return {ok:true};}
        throw Error('Unexpected migration fixture hop');
      });
      const plan=mappedPlan(await generateMigrationPlan(ids[0],ids[1],key,false),{},{},{})!;
      expect(plan.instructions.some(i=>i.sourceActivityIds.includes('review')&&i.targetActivityIds.includes('review'))).toBe(true);
      const variables=migrationVariables([{name:'details',type:'JSON',value:'{"stage":"migrated","values":[1,true,null]}',scope:'GLOBAL'}]);
      const validation=await validateMigrationPlan(plan,[instance.id],key,variables);
      expect([...validation.instructionReports,...Object.values(validation.variableReports||{})].every(r=>!r.failures?.length)).toBe(true);
      expect(await executeMigration({engineId:key,migrationPlan:plan,processInstanceIds:[instance.id],variables,auditReason:'Owned migration wiring fixture'})).toEqual({ok:true});
      expect(await camundaGetWithConnection(startConnection.value,`/process-instance/${instance.id}`)).toMatchObject({definitionId:ids[1]});
      expect(await camundaGetWithConnection(startConnection.value,`/process-instance/${instance.id}/variables`)).toMatchObject({details:{type:'Json',value:{stage:'migrated',values:[1,true,null]}}});
    }finally{
      frontendApi.post.mockReset();startConnection.value=null;
      for(const id of deployments.reverse()){const response=await fetch(`${baseUrl}/deployment/${encodeURIComponent(id)}?cascade=true`,{method:'DELETE',signal:AbortSignal.timeout(15000)});expect(response.status).toBe(204);}
    }
  },60000);

  it('starts an exact older definition through the frontend and backend service without selecting latest', async () => {
    const baseUrl = process.env.OPERATON_VARIABLE_FIXTURE_URL;
    if (!baseUrl) throw Error('A disposable OPERATON_VARIABLE_FIXTURE_URL is required');
    const url = new URL(baseUrl);
    if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || url.pathname !== '/engine-rest'
      || url.username || url.password || url.search || url.hash) throw Error('The fixture must be a loopback Operaton endpoint');
    const key = `exact_start_${randomUUID().replace(/-/g, '')}`, deployments: string[] = [], ids: string[] = [];
    startConnection.value = { id: key, baseUrl, authType: 'none' };
    try {
      for (const version of [1, 2]) {
        const form = new FormData(); form.set('deployment-name', `${key}-${version}`);
        form.set('process.bpmn', new Blob([`<?xml version="1.0" encoding="UTF-8"?>
          <bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" xmlns:camunda="http://camunda.org/schema/1.0/bpmn" targetNamespace="fixture">
            <bpmn:process id="${key}" isExecutable="true" camunda:historyTimeToLive="1">
              <bpmn:startEvent id="start"/><bpmn:sequenceFlow id="f1" sourceRef="start" targetRef="review${version}"/>
              <bpmn:userTask id="review${version}" name="Review version ${version}"/>
            </bpmn:process>
          </bpmn:definitions>`], { type: 'application/xml' }), 'process.bpmn');
        const response = await fetch(`${baseUrl}/deployment/create`, { method: 'POST', body: form, signal: AbortSignal.timeout(15000) });
        expect(response.status).toBe(200);
        const deployed = await response.json() as any; deployments.push(deployed.id);
        const definitions = Object.values(deployed.deployedProcessDefinitions) as Array<{ id: string; version: number }>;
        expect(definitions).toHaveLength(1); expect(definitions[0].version).toBe(version); ids.push(definitions[0].id);
      }
      frontendApi.post.mockReset(); frontendApi.post.mockImplementation(async (path, body) => {
        expect(path).toBe(`/mission-control-api/process-definitions/${encodeURIComponent(ids[0])}/start`);
        const { engineId, ...payload } = body;
        return startProcessInstanceById(engineId, ids[0], payload);
      });
      const receipt = await startProcessDefinition(ids[0], { engineId: key, businessKey: 'exact-version', variables: { amount: { type: 'Integer', value: 42 } } });
      expect(receipt.definitionId).toBe(ids[0]); expect(receipt.definitionId).not.toBe(ids[1]);
      expect(await camundaGetWithConnection(startConnection.value, '/task', { processInstanceId: receipt.id })).toMatchObject([{ taskDefinitionKey: 'review1' }]);
      expect(await camundaGetWithConnection(startConnection.value, `/process-instance/${receipt.id}/variables`)).toMatchObject({ amount: { value: 42 } });
      expect(frontendApi.post).toHaveBeenCalledOnce();
    } finally {
      frontendApi.post.mockReset(); startConnection.value = null;
      for (const id of deployments.reverse()) {
        const response = await fetch(`${baseUrl}/deployment/${encodeURIComponent(id)}?cascade=true`, { method: 'DELETE', signal: AbortSignal.timeout(15000) });
        expect(response.status).toBe(204);
      }
    }
  }, 60000);

  it('shows engine-created Java objects alongside native JSON through runtime, task and completed history reads', async () => {
    const baseUrl = process.env.OPERATON_VARIABLE_FIXTURE_URL;
    if (!baseUrl) throw Error('A disposable OPERATON_VARIABLE_FIXTURE_URL is required');
    const url = new URL(baseUrl);
    if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || url.pathname !== '/engine-rest'
      || url.username || url.password || url.search || url.hash) throw Error('The fixture must be a loopback Operaton endpoint');
    const key = `json_values_${randomUUID().replace(/-/g, '')}`;
    const connection = { id: key, baseUrl, authType: 'none' };
    let deploymentId: string | undefined;
    const json = async (path: string, body?: unknown) => {
      const response = await fetch(`${baseUrl}${path}`, { method: body === undefined ? 'GET' : 'POST',
        signal: AbortSignal.timeout(15000), headers: { 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body) });
      if (!response.ok) throw Error(`Owned Operaton fixture HTTP ${response.status}`);
      return response.status === 204 ? undefined : response.json();
    };
    try {
      const form = new FormData();
      form.set('deployment-name', key);
      form.set('process.bpmn', new Blob([`<?xml version="1.0" encoding="UTF-8"?>
        <bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" xmlns:camunda="http://camunda.org/schema/1.0/bpmn" targetNamespace="fixture">
          <bpmn:process id="${key}" isExecutable="true" camunda:historyTimeToLive="1">
            <bpmn:startEvent id="start"/><bpmn:sequenceFlow id="f1" sourceRef="start" targetRef="prepare"/>
            <bpmn:manualTask id="prepare">
              <bpmn:extensionElements><camunda:inputOutput>
                <camunda:outputParameter name="statuses"><camunda:list>
                  <camunda:value>ISSUED</camunda:value><camunda:value>LAPSED</camunda:value>
                </camunda:list></camunda:outputParameter>
              </camunda:inputOutput></bpmn:extensionElements>
            </bpmn:manualTask>
            <bpmn:sequenceFlow id="prepared" sourceRef="prepare" targetRef="review"/>
            <bpmn:userTask id="review" name="Review typed values"/><bpmn:sequenceFlow id="f2" sourceRef="review" targetRef="end"/><bpmn:endEvent id="end"/>
          </bpmn:process>
        </bpmn:definitions>`], { type: 'application/xml' }), 'process.bpmn');
      const deployed = await fetch(`${baseUrl}/deployment/create`, { method: 'POST', body: form, signal: AbortSignal.timeout(15000) });
      expect(deployed.status).toBe(200);
      deploymentId = (await deployed.json() as { id: string }).id;
      const expected = { tenant: 'fixture-a', nested: [1, true, null] };
      const instance = await json(`/process-definition/key/${key}/start`, { variables: {
        details: { type: 'Json', value: JSON.stringify(expected) }, text: { type: 'String', value: '{plain text}' },
        count: { type: 'Integer', value: 42 }, approved: { type: 'Boolean', value: true }, amount: { type: 'Double', value: 12.5 },
      } });
      const runtime = await camundaGetWithConnection<Record<string, unknown>>(connection, `/process-instance/${instance.id}/variables`);
      // A BPMN output creates a real Java ArrayList without enabling binary REST writes.
      const checkStatuses = (wire: unknown) => {
        expect(wire).toMatchObject({ type: 'Object', value: expect.stringMatching(/^rO0AB/),
          valueInfo: { serializationDataFormat: 'application/x-java-serialized-object' } });
        expect(javaObjectView()(wire)).toMatchObject({ type: 'Object', value: ['ISSUED', 'LAPSED'] });
      };
      checkStatuses(runtime.statuses);
      expect(runtime).toMatchObject({ details: { type: 'Json', value: expected }, text: { type: 'String', value: '{plain text}' },
        count: { type: 'Integer', value: 42 }, approved: { type: 'Boolean', value: true }, amount: { type: 'Double', value: 12.5 } });
      const tasks = await json(`/task?processInstanceId=${instance.id}`);
      expect(tasks).toHaveLength(1);
      const taskValues = await camundaGetWithConnection<Record<string, unknown>>(connection, `/task/${tasks[0].id}/variables`);
      expect(taskValues).toMatchObject({ details: { type: 'Json', value: expected } });
      checkStatuses(taskValues.statuses);
      const edited = { ...expected, stage: 'reviewed' };
      frontendApi.post.mockImplementation(async (path: string, body: { engineId: string; modifications: Record<string, unknown> }) => {
        expect(path).toBe(`/mission-control-api/process-instances/${instance.id}/variables`);
        expect(body.engineId).toBe(key);
        return json(`/process-instance/${instance.id}/variables`, { modifications: body.modifications });
      });
      const modifications = {
        details: { type: 'Json', value: edited },
        added: { type: 'Json', value: ['bulk', 2, true, null] },
        jsonString: { type: 'Json', value: 'JSON string' },
        jsonNull: { type: 'Json', value: null },
        count: { type: 'Integer', value: 43 },
      };
      await modifyProcessInstanceVariables(instance.id, { engineId: key, modifications });
      expect(frontendApi.post).toHaveBeenCalledOnce();
      expect(modifications.details.value).toEqual(edited);
      expect(await camundaGetWithConnection(connection, `/process-instance/${instance.id}/variables`)).toMatchObject({
        details: { type: 'Json', value: edited }, added: { type: 'Json', value: modifications.added.value },
        jsonString: { type: 'Json', value: 'JSON string' }, jsonNull: { type: 'Json', value: null }, count: { type: 'Integer', value: 43 },
      });
      await json(`/task/${tasks[0].id}/complete`, {});
      expect(await json(`/history/process-instance/${instance.id}`)).toMatchObject({ state: 'COMPLETED' });
      const activities = await camundaGetWithConnection<unknown[]>(connection, '/history/activity-instance', {
        processInstanceId: instance.id, sortBy: 'startTime', sortOrder: 'asc', firstResult: 0, maxResults: 200,
      });
      expect(activities).toHaveLength(4);
      const historic = await camundaGetWithConnection<Array<{ name: string; type: string; value: unknown }>>(connection,
        '/history/variable-instance', { processInstanceId: instance.id });
      checkStatuses(historic.find(variable => variable.name === 'statuses'));
      expect(historic.find(variable => variable.name === 'details')).toMatchObject({ type: 'Json', value: edited });
      expect(historic.find(variable => variable.name === 'added')).toMatchObject({ type: 'Json', value: modifications.added.value });
    } finally {
      frontendApi.post.mockReset();
      if (deploymentId) {
        const removed = await fetch(`${baseUrl}/deployment/${encodeURIComponent(deploymentId)}?cascade=true`,
          { method: 'DELETE', signal: AbortSignal.timeout(15000) });
        expect(removed.status).toBe(204);
      }
    }
  }, 60000);
});

describe('real Operaton process instance paging', () => {
  it('returns the second 50 instances in start-time order across active and completed states', async () => {
    const baseUrl = process.env.OPERATON_VARIABLE_FIXTURE_URL;
    if (!baseUrl || !/^http:\/\/127\.0\.0\.1:\d+\/engine-rest$/.test(baseUrl)) throw Error('A disposable loopback Operaton fixture is required');
    const key = 'paging_' + randomUUID().replace(/-/g, '');
    const connection = { id: key, baseUrl, authType: 'none' };
    const deployment = new FormData();
    deployment.set('deployment-name', key);
    deployment.set('process.bpmn', new Blob([`<definitions xmlns="http://www.omg.org/spec/BPMN/20100524/MODEL" xmlns:camunda="http://camunda.org/schema/1.0/bpmn" targetNamespace="paging">
      <process id="${key}" name="Paging fixture" isExecutable="true" camunda:historyTimeToLive="1">
        <startEvent id="start"/><sequenceFlow id="a" sourceRef="start" targetRef="wait"/>
        <userTask id="wait"/><sequenceFlow id="b" sourceRef="wait" targetRef="end"/><endEvent id="end"/>
      </process></definitions>`], { type: 'application/xml' }), 'process.bpmn');
    const response = await fetch(baseUrl + '/deployment/create', { method: 'POST', body: deployment });
    expect(response.status).toBe(200);
    const { id: deploymentId } = await response.json() as { id: string };
    startConnection.value = connection;
    try {
      const states = new Map<string, string>();
      for (let i = 0; i < 108; i++) {
        const receipt = await fetch(`${baseUrl}/process-definition/key/${key}/start`, {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
        });
        expect(receipt.status).toBe(200);
        const { id } = await receipt.json() as { id: string };
        if (i === 107) {
          const canceled = await fetch(`${baseUrl}/process-instance/${id}?deleteReason=paging-test`, { method: 'DELETE' });
          expect(canceled.status).toBe(204);
          continue;
        }
        if (i % 2 === 0) {
          const [task] = await camundaGetWithConnection<Array<{ id: string }>>(connection, '/task', { processInstanceId: id });
          const done = await fetch(`${baseUrl}/task/${task!.id}/complete`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
          expect(done.status).toBe(204);
        }
        states.set(id, i % 2 === 0 ? 'COMPLETED' : 'ACTIVE');
      }
      const history = await camundaGetWithConnection<Array<{ id: string; startTime: string }>>(
        connection, '/history/process-instance', { processDefinitionKey: key });
      const expected = history.filter(row => states.has(row.id)).sort((a, b) =>
        Date.parse(b.startTime) - Date.parse(a.startTime) || a.id.localeCompare(b.id));
      expect(expected).toHaveLength(107);
      for (const firstResult of [0, 50, 100]) {
        const page = await pageProcessInstances(key, { processDefinitionKey: key, active: 'true', completed: 'true', firstResult, maxResults: 50 },
          null, undefined, async rows => rows);
        expect(page.total).toBe(expected.length);
        expect(page.items.map(({ id, state }) => ({ id, state }))).toEqual(
          expected.slice(firstResult, firstResult + 50).map(({ id }) => ({ id, state: states.get(id) })));
      }
      const boundary = expected.find(row => states.get(row.id) === 'COMPLETED')!.startTime;
      const atBoundary = expected.filter(row => Date.parse(row.startTime) === Date.parse(boundary));
      const bounded = await pageProcessInstances(key, { processDefinitionKey: key, active: 'true', completed: 'true',
        startedAfter: boundary, startedBefore: boundary }, null, undefined, async rows => rows);
      expect(bounded.total).toBe(atBoundary.length);
      expect(bounded.items.map(row => row.id)).toEqual(atBoundary.map(row => row.id));

      // Move one of the newest active rows into the suspended-incident group.
      // The combined status filter must still return it once in the same position.
      const incidentId = expected.find(row => states.get(row.id) === 'ACTIVE')!.id;
      const incident = await fetch(`${baseUrl}/execution/${incidentId}/create-incident`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ incidentType: 'pagingTest', message: 'Paging test' }),
      });
      expect(incident.status).toBe(200);
      const suspended = await fetch(`${baseUrl}/process-instance/${incidentId}/suspended`, {
        method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ suspended: true }),
      });
      expect(suspended.status).toBe(204);
      const mixed = await pageProcessInstances(key, {
        processDefinitionKey: key, statusMode: 'instance', active: 'true', withIncidents: 'true', completed: 'true',
        firstResult: 0, maxResults: 50,
      }, null, undefined, async rows => rows);
      expect(mixed.total).toBe(expected.length);
      expect(mixed.items.map(row => row.id)).toEqual(expected.slice(0, 50).map(row => row.id));
      expect(mixed.items.filter(row => row.hasIncident)).toMatchObject([{ id: incidentId, state: 'SUSPENDED' }]);
    } finally {
      startConnection.value = null;
      const cleanup = await fetch(`${baseUrl}/deployment/${deploymentId}?cascade=true`, { method: 'DELETE' });
      expect(cleanup.status).toBe(204);
    }
  }, 120000);
});
