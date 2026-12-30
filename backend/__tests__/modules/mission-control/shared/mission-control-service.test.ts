import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import {
  camundaGet,
  getHistoricVariableInstances,
  getHistoricTaskInstances,
  getHistoricDecisionInstances,
  getUserOperationLog,
} from '@enterpriseglue/shared/services/bpmn-engine-client.js';
import { ProcessInstanceSchema } from '@enterpriseglue/shared/schemas/mission-control/process.js';

let getActivityCountsByState: typeof import('../../../../../packages/backend-host/src/modules/mission-control/shared/mission-control-service.js').getActivityCountsByState;
let getProcessInstanceVariables: typeof import('../../../../../packages/backend-host/src/modules/mission-control/shared/mission-control-service.js').getProcessInstanceVariables;
let getProcessInstanceVariableHistory: typeof import('../../../../../packages/backend-host/src/modules/mission-control/shared/mission-control-service.js').getProcessInstanceVariableHistory;
let getProcessInstanceExecutionDetails: typeof import('../../../../../packages/backend-host/src/modules/mission-control/shared/mission-control-service.js').getProcessInstanceExecutionDetails;
let listProcessDefinitions: typeof import('../../../../../packages/backend-host/src/modules/mission-control/shared/mission-control-service.js').listProcessDefinitions;
let listProcessInstancesDetailed: typeof import('../../../../../packages/backend-host/src/modules/mission-control/shared/mission-control-service.js').listProcessInstancesDetailed;
let resolveProcessDefinition: typeof import('../../../../../packages/backend-host/src/modules/mission-control/shared/mission-control-service.js').resolveProcessDefinition;

vi.mock('@enterpriseglue/shared/services/bpmn-engine-client.js', () => ({
  camundaGet: vi.fn(),
  camundaPost: vi.fn(),
  camundaPut: vi.fn(),
  camundaDelete: vi.fn(),
  setJobDuedate: vi.fn(),
  getExternalTasks: vi.fn(),
  setExternalTaskRetries: vi.fn(),
  getHistoricVariableInstances: vi.fn(),
  getHistoricTaskInstances: vi.fn(),
  getHistoricDecisionInstances: vi.fn(),
  getUserOperationLog: vi.fn(),
}));

describe('mission-control-service', () => {
  it('limits diagram history to a single lookahead batch and suppresses partial counts', async () => {
    vi.mocked(camundaGet).mockResolvedValueOnce(Array.from({ length: 1001 }, (_, i) => ({
      id: String(i), processDefinitionId: 'orders',
    })));
    const counts = await getActivityCountsByState('engine', 'orders', { statusMode: 'instance', bounded: 'true' });
    expect(counts).toMatchObject({ coverage: 'unavailable', completed: {} });
    expect(counts).not.toHaveProperty('summary');
    expect(camundaGet).toHaveBeenCalledTimes(1);
    expect(camundaGet).toHaveBeenCalledWith('engine', '/history/process-instance',
      expect.objectContaining({ firstResult: 0, maxResults: 1001 }), expect.any(AbortSignal));
  });

  beforeAll(async () => {
    ({
      getActivityCountsByState,
      getProcessInstanceVariables,
      getProcessInstanceVariableHistory,
      getProcessInstanceExecutionDetails,
      listProcessDefinitions,
      listProcessInstancesDetailed,
      resolveProcessDefinition,
    } = await import('../../../../../packages/backend-host/src/modules/mission-control/shared/mission-control-service.js'));
  });

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(camundaGet).mockReset();
  });

  it('reads the live process-variable endpoint instead of history so accepted edits are visible', async () => {
    vi.mocked(camundaGet).mockResolvedValueOnce({ id: 'proc-1' } as any).mockResolvedValueOnce({
      requestBody: { value: { foo: 'bar' }, type: 'Json' },
      validStatuses: { value: ['ISSUED', 'LAPSED'], type: 'Object' },
    } as any);

    const result = await getProcessInstanceVariables('engine-1', 'proc-1');

    expect(result).toEqual({
      requestBody: { value: { foo: 'bar' }, type: 'Json' },
      validStatuses: { value: ['ISSUED', 'LAPSED'], type: 'Object' },
    });
    expect(camundaGet).toHaveBeenCalledWith('engine-1', '/process-instance/proc-1/variables');
  });

  it('resolves opaque definition IDs once per collection and preserves runtime tenant lineage', async () => {
    const id = 'opaque-definition-id';
    vi.mocked(camundaGet).mockImplementation(async (_engine, path, params) => {
      if (path === '/process-instance' && params?.withIncident) return [] as any;
      if (path === '/process-instance') return [
        { id: 'instance-1', definitionId: id, tenantId: 'runtime-blue', suspended: false },
        { id: 'instance-2', definitionId: id, tenantId: 'runtime-blue', suspended: false },
      ] as any;
      if (path === '/process-definition/' + id) return { id, key: 'a-long-definition-key', version: 7, tenantId: 'runtime-blue' } as any;
      return [] as any;
    });
    const rows = await listProcessInstancesDetailed('engine-1', { active: 'true', tenantIdIn: ['runtime-blue'] });
    expect(rows).toHaveLength(2);
    expect(rows.every(row => row.processDefinitionKey === 'a-long-definition-key' && row.version === 7 && row.tenantId === 'runtime-blue')).toBe(true);
    expect(ProcessInstanceSchema.array().safeParse(rows).success).toBe(true);
    expect(vi.mocked(camundaGet).mock.calls.filter(([, path]) => path === '/process-definition/' + id)).toHaveLength(1);
    expect(camundaGet).toHaveBeenCalledWith('engine-1', '/process-instance', expect.objectContaining({ tenantIdIn: ['runtime-blue'] }));
  });

  it('resolves opaque completed definition IDs without publishing a non-finite version', async () => {
    const id = 'opaque-history-definition';
    vi.mocked(camundaGet).mockImplementation(async (_engine, path) => {
      if (path === '/history/process-instance') return [{ id: 'completed-1', processDefinitionId: id, processDefinitionKey: 'long-key', state: 'COMPLETED', tenantId: null }] as any;
      if (path === '/process-definition/' + id) return { id, key: 'long-key', version: 4, tenantId: null } as any;
      throw new Error('unexpected engine path');
    });
    const rows = await listProcessInstancesDetailed('engine-1', { completed: 'true', withoutTenantId: true });
    expect(rows).toEqual([expect.objectContaining({ id: 'completed-1', processDefinitionKey: 'long-key', version: 4, state: 'COMPLETED', tenantId: null })]);
    expect(ProcessInstanceSchema.array().safeParse(rows).success).toBe(true);
  });

  for (const [name, change] of [
    ['identity', { id: 'foreign-id' }], ['key', { key: 'foreign-key' }],
    ['tenant', { tenantId: 'runtime-red' }], ['version', { version: Number.NaN }],
    ['zero version', { version: 0 }],
  ] as const) it(`rejects opaque definition ${name} drift instead of guessing metadata`, async () => {
    vi.mocked(camundaGet).mockImplementation(async (_engine, path) => {
      if (path === '/process-instance') return [{ id: 'instance-1', definitionId: 'opaque', tenantId: 'runtime-blue' }] as any;
      if (path === '/process-definition/opaque') {
        return Object.assign({ id: 'opaque', key: 'expected', version: 1, tenantId: 'runtime-blue' }, change);
      }
      throw new Error('unexpected engine path');
    });
    await expect(listProcessInstancesDetailed('engine-1', { active: 'true', processDefinitionKey: 'expected', tenantIdIn: ['runtime-blue'] })).rejects.toThrow('Process definition identity');
  });

  it('passes shared runtime-tenant filters through the compatibility definition list', async () => {
    vi.mocked(camundaGet).mockResolvedValueOnce([] as any);

    await listProcessDefinitions('engine-1', {
      key: 'invoice',
      tenantIdIn: ['runtime-a'],
      maxResults: 10,
    });

    expect(camundaGet).toHaveBeenCalledWith('engine-1', '/process-definition', {
      key: 'invoice',
      tenantIdIn: ['runtime-a'],
      maxResults: 10,
    });
  });

  it('includes a suspended instance with an incident in the suspended metric drill-down', async () => {
    vi.mocked(camundaGet)
      .mockResolvedValueOnce([{ id: 'stopped', definitionId: 'invoice:3:definition-1', suspended: true }])
      .mockResolvedValueOnce([{ id: 'stopped' }])
      .mockResolvedValueOnce([]);
    const rows = await listProcessInstancesDetailed('engine-1', { suspended: 'true' });
    expect(rows).toEqual([expect.objectContaining({ id: 'stopped', state: 'SUSPENDED', hasIncident: true })]);
  });

  it('preserves runtime tenant lineage while normalizing process-instance rows', async () => {
    vi.mocked(camundaGet)
      .mockResolvedValueOnce([{
        id: 'instance-1',
        definitionId: 'invoice:3:definition-1',
        tenantId: 'runtime-blue',
        suspended: false,
      }] as any)
      .mockResolvedValueOnce([] as any)
      .mockResolvedValueOnce([] as any);

    const result = await listProcessInstancesDetailed('engine-1', {
      active: 'true',
      processDefinitionKey: 'invoice',
      tenantIdIn: ['runtime-blue'],
    });

    expect(result).toEqual([
      expect.objectContaining({
        id: 'instance-1',
        processDefinitionKey: 'invoice',
        tenantId: 'runtime-blue',
        state: 'ACTIVE',
      }),
    ]);
    expect(camundaGet).toHaveBeenNthCalledWith(1, 'engine-1', '/process-instance', {
      active: true,
      suspended: false,
      processDefinitionKey: 'invoice',
      tenantIdIn: ['runtime-blue'],
      withoutTenantId: undefined,
      maxResults: undefined,
    });
  });

  it('resolves an exact definition version inside its authorized runtime tenant', async () => {
    vi.mocked(camundaGet).mockResolvedValueOnce([{ id: 'definition-2', key: 'invoice' }] as any);

    await resolveProcessDefinition(
      'engine-1',
      { key: 'invoice', version: '2' },
      'runtime-a',
    );

    expect(camundaGet).toHaveBeenCalledWith('engine-1', '/process-definition', {
      key: 'invoice',
      version: 2,
      tenantIdIn: ['runtime-a'],
    });
  });

  it('keeps compatibility with engines that return an unwrapped variable value', async () => {
    vi.mocked(camundaGet).mockResolvedValueOnce({ id: 'proc-1' } as any).mockResolvedValueOnce({ legacyVar: 'ok' } as any);

    const result = await getProcessInstanceVariables('engine-1', 'proc-1');

    expect(result).toEqual({
      legacyVar: { value: 'ok', type: 'string' },
    });
  });

  it('returns sorted variable history detail rows when historic updates exist', async () => {
    vi.mocked(camundaGet).mockResolvedValueOnce([
      {
        id: 'detail-older',
        variableInstanceId: 'var-1',
        processInstanceId: 'proc-1',
        variableName: 'amount',
        value: 100,
        variableType: 'Integer',
        time: '2026-03-08T09:00:00.000Z',
        activityInstanceId: 'act-1',
        executionId: 'exec-1',
        revision: 1,
      },
      {
        id: 'detail-newer',
        variableInstanceId: 'var-1',
        processInstanceId: 'proc-1',
        variableName: 'amount',
        value: 200,
        variableType: 'Integer',
        time: '2026-03-08T10:00:00.000Z',
        activityInstanceId: 'act-1',
        executionId: 'exec-1',
        revision: 2,
      },
    ] as any);

    const result = await getProcessInstanceVariableHistory('engine-1', 'proc-1', 'var-1');

    expect(camundaGet).toHaveBeenCalledWith('engine-1', '/history/detail', {
      processInstanceId: 'proc-1',
      variableInstanceId: 'var-1',
      variableUpdates: true,
    });
    expect(result).toEqual([
      expect.objectContaining({ id: 'detail-newer', value: 200, revision: 2 }),
      expect.objectContaining({ id: 'detail-older', value: 100, revision: 1 }),
    ]);
  });

  it('falls back to historic variable snapshot when no detail rows exist', async () => {
    vi.mocked(camundaGet)
      .mockResolvedValueOnce([] as any)
      .mockResolvedValueOnce({
        id: 'var-1',
        processInstanceId: 'proc-1',
        name: 'amount',
        value: 250,
        type: 'Integer',
        createTime: '2026-03-08T08:00:00.000Z',
        activityInstanceId: 'act-2',
        executionId: 'exec-2',
        taskId: 'task-1',
      } as any);

    const result = await getProcessInstanceVariableHistory('engine-1', 'proc-1', 'var-1');

    expect(camundaGet).toHaveBeenNthCalledWith(1, 'engine-1', '/history/detail', {
      processInstanceId: 'proc-1',
      variableInstanceId: 'var-1',
      variableUpdates: true,
    });
    expect(camundaGet).toHaveBeenNthCalledWith(2, 'engine-1', '/history/variable-instance/var-1');
    expect(result).toEqual([
      expect.objectContaining({
        id: 'var-1',
        variableInstanceId: 'var-1',
        variableName: 'amount',
        value: 250,
        revision: null,
      }),
    ]);
  });

  it('deduplicates canceled badge counts by process instance per activity', async () => {
    vi.mocked(camundaGet).mockImplementation(async (_engineId: string, path: string) => {
      if (path === '/process-definition/def-1/statistics') return [] as any;
      if (path === '/process-instance') return [] as any;
      if (path === '/history/activity-instance') {
        return [
          { activityId: 'approveInvoice', processInstanceId: 'proc-1' },
          { activityId: 'approveInvoice', processInstanceId: 'proc-1' },
          { activityId: 'approveInvoice', processInstanceId: 'proc-2' },
          { activityId: 'archiveInvoice', processInstanceId: 'proc-3' },
        ] as any;
      }
      return [] as any;
    });

    const result = await getActivityCountsByState('engine-1', 'def-1');

    expect(result.canceled).toEqual({
      approveInvoice: 2,
      archiveInvoice: 1,
    });
  });

  it('counts distinct parents per node, deduplicates propagated roots and gives incidents priority', async () => {
    const processDefinitionId = 'invoice:2:demo';
    const process = (id: string) => ({ id, processDefinitionId });
    const row = (processInstanceId: string, activityId = 'review') => ({ processInstanceId, activityId });
    const endTime = '2026-12-19T13:00:00Z';
    vi.mocked(camundaGet).mockImplementation(async (_engine, path, query) => {
      expect(query?.processDefinitionId).toBe(processDefinitionId);
      expect(query?.maxResults).toBe(100);
      if (path === '/history/process-instance') return [
        process('parent'), process('live'), process('paused'), { ...process('paid'), endTime },
        { ...process('other'), processDefinitionId: 'other' },
      ] as any;
      if (path === '/process-instance') return query?.suspended
        ? [{ id: 'parent' }, { id: 'paused' }] as any
        : ['parent', 'paused', 'early'].map(id => ({ id, definitionId: processDefinitionId, suspended: id !== 'early' })) as any;
      if (path === '/incident') return [
        { ...row('parent'), id: 'i1', rootCauseIncidentId: 'child' },
        { ...row('parent'), id: 'i2', causeIncidentId: 'i1', rootCauseIncidentId: 'child' },
        { ...row('parent'), id: 'i3', causeIncidentId: 'i3' },
        { ...row('other'), id: 'wrong-scope' },
        { ...row('early', 'send'), id: 'async-before' },
      ] as any;
      if (query?.unfinished) return [row('live'), row('live'), row('parent'), row('parent', 'parallel'), row('paused')]
        .map((item, index) => ({ ...item, id: 'activity-' + index })) as any;
      if (query?.canceled) return [];
      const end = { id: 'end', ...row('paid', 'end'), activityType: 'noneEndEvent', endTime };
      return [end, { ...end, id: 'end-2' }] as any;
    });
    await expect(getActivityCountsByState('engine-1', processDefinitionId, { statusMode: 'instance' })).resolves.toEqual({
      active: { review: 1 }, suspended: { review: 1 }, incidents: { review: 1, send: 1 },
      canceled: {}, completed: { end: 1 },
      summary: { active: 1, suspended: 1, incidents: 2, openIncidents: 3, completed: 1, canceled: 0, propagated: { review: 1 }, direct: { review: 1 } },
    });
  });

  it('includes suspended failures and limits incident drill-down to the requested call site', async () => {
    const processDefinitionId = 'invoice:2:demo';
    vi.mocked(camundaGet).mockImplementation(async (_engine, path, query) => {
      if (path === '/incident') return [
        { id: 'incident-1', activityId: 'review', processInstanceId: 'parent' },
        { id: 'incident-2', activityId: 'other', processInstanceId: 'elsewhere' },
      ] as any;
      if (path === '/history/process-instance') return [];
      expect(path).toBe('/process-instance');
      expect(query?.withIncident).toBe(true);
      expect(query?.active).toBeUndefined();
      return ['parent', 'elsewhere'].map(id => ({ id, definitionId: processDefinitionId, suspended: true })) as any;
    });
    const rows = await listProcessInstancesDetailed('engine-1', {
      statusMode: 'instance', processDefinitionId, activityId: 'review', withIncidents: 'true',
    });
    expect(rows).toEqual([expect.objectContaining({ id: 'parent', state: 'SUSPENDED', hasIncident: true })]);
  });

  it('counts activities from processes started within the inclusive range across all badge states', async () => {
    const processDefinitionId = 'invoice:1:id';
    const startedAfter = '2026-11-09T09:50:00.000Z';
    const startedBefore = '2026-11-09T10:02:59.999Z';
    const endTime = '2026-11-09T10:10:00.000Z';
    const process = (id: string, startTime = startedAfter) => ({ id, startTime, processDefinitionId });
    const activity = (processInstanceId: string, activityId = 'approve') => ({ processInstanceId, activityId });
    const endEvent = (processInstanceId: string, activityId = 'end') => ({
      ...activity(processInstanceId, activityId),
      activityType: 'noneEndEvent',
      endTime,
    });
    vi.mocked(camundaGet).mockImplementation(async (_engine, path, query) => {
      expect(query?.processDefinitionId).toBe(processDefinitionId);
      if (path === '/history/process-instance') return [
        process('active'),
        process('incident'),
        process('suspended', startedBefore),
        { ...process('canceled'), state: 'EXTERNALLY_TERMINATED', endTime },
        { ...process('completed', startedBefore), endTime },
        { ...process('old', '2026-11-09T09:49:59.999Z'), endTime },
        process('older-active', '2026-11-09T09:40:00.000Z'),
        process('late', '2026-11-09T10:03:00.000Z'),
        { ...process('other-version'), processDefinitionId: 'invoice:2:id' },
      ] as any;
      if (path === '/process-instance') return [{ id: 'suspended' }] as any;
      if (path === '/incident') return [activity('incident'), activity('older-active')] as any;
      if (path === '/history/activity-instance') {
        expect(query).not.toHaveProperty('startedBefore');
        if (query?.unfinished) return [
          { ...activity('active'), startTime: '2026-11-09T10:05:00.000Z' },
          activity('incident'), activity('suspended'), activity('older-active'), activity('late'), activity('other-version'),
        ] as any;
        if (query?.canceled) return [
          activity('canceled'), activity('canceled'), activity('active'), activity('old'),
        ] as any;
        return [
          endEvent('completed'), endEvent('canceled'), endEvent('old'),
          { ...endEvent('completed', 'early-branch-end'), endTime: '2026-11-09T10:00:00.000Z' },
        ] as any;
      }
      throw new Error(`Unexpected engine path: ${path}`);
    });

    await expect(getActivityCountsByState('engine-1', processDefinitionId, { startedAfter, startedBefore })).resolves.toEqual({
      active: { approve: 1 },
      incidents: { approve: 1 },
      suspended: { approve: 1 },
      canceled: { approve: 1 },
      completed: { end: 1 },
    });
    expect(camundaGet).toHaveBeenCalledWith('engine-1', '/history/process-instance', {
      processDefinitionId,
      startedAfter: '2026-11-09T09:50:00.000+0000',
      startedBefore: '2026-11-09T10:02:59.999+0000',
    });
  });

  it('returns empty badges when the start-time filter matches no processes', async () => {
    vi.mocked(camundaGet).mockResolvedValue([]);

    await expect(getActivityCountsByState('engine-1', 'def-1', { startedBefore: '2026-11-09T10:02:59.999Z' })).resolves.toEqual({
      active: {}, incidents: {}, suspended: {}, canceled: {}, completed: {},
    });
    expect(camundaGet).toHaveBeenCalledTimes(1);
  });

  it('aggregates lazy execution details and filters tasks by taskId when provided', async () => {
    vi.mocked(getHistoricVariableInstances).mockResolvedValueOnce([
      { id: 'var-1', name: 'approvalReason', value: 'Need manager sign-off', type: 'String' },
    ] as any);
    vi.mocked(getHistoricTaskInstances).mockResolvedValueOnce([
      { id: 'task-1', name: 'Approve request', assignee: 'demo' },
      { id: 'task-2', name: 'Ignore me', assignee: 'demo' },
    ] as any);
    vi.mocked(getHistoricDecisionInstances).mockResolvedValueOnce([
      { id: 'decision-1', decisionDefinitionKey: 'risk-check' },
    ] as any);
    vi.mocked(getUserOperationLog).mockResolvedValueOnce([
      { id: 'op-1', operationType: 'ModifyVariable', property: 'approvalReason' },
    ] as any);

    const result = await getProcessInstanceExecutionDetails('engine-1', 'proc-1', {
      activityInstanceId: 'act-inst-1',
      executionId: 'exec-1',
      taskId: 'task-1',
    });

    expect(result).toEqual({
      activityInstanceId: 'act-inst-1',
      executionId: 'exec-1',
      taskId: 'task-1',
      variables: [{ id: 'var-1', name: 'approvalReason', value: 'Need manager sign-off', type: 'String' }],
      tasks: [{ id: 'task-1', name: 'Approve request', assignee: 'demo' }],
      decisions: [{ id: 'decision-1', decisionDefinitionKey: 'risk-check' }],
      userOperations: [{ id: 'op-1', operationType: 'ModifyVariable', property: 'approvalReason' }],
    });
    expect(getHistoricVariableInstances).toHaveBeenCalledWith('engine-1', expect.objectContaining({ processInstanceId: 'proc-1', activityInstanceIdIn: ['act-inst-1'] }));
    expect(getHistoricTaskInstances).toHaveBeenCalledWith('engine-1', expect.objectContaining({ processInstanceId: 'proc-1', activityInstanceIdIn: ['act-inst-1'] }));
    expect(getHistoricDecisionInstances).toHaveBeenCalledWith('engine-1', expect.objectContaining({ processInstanceId: 'proc-1', activityInstanceIdIn: ['act-inst-1'] }));
    expect(getUserOperationLog).toHaveBeenCalledWith('engine-1', expect.objectContaining({ processInstanceId: 'proc-1', executionId: 'exec-1' }));
  });
});
