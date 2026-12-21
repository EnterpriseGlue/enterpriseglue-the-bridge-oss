import type { Request } from 'express';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { camundaGet } from '@enterpriseglue/shared/services/bpmn-engine-client.js';
import { permissionService } from '@enterpriseglue/shared/services/platform-admin/permissions.js';
import { javaObjectView } from '../../../../../packages/backend-host/src/modules/mission-control/shared/java-object-view.js';
import { getProcessInstanceVariables, getProcessInstanceVariableHistory } from '../../../../../packages/backend-host/src/modules/mission-control/shared/mission-control-service.js';
import { presentRuntimeVariables, presentHistoricVariables, presentVariableHistory } from '../../../../../packages/backend-host/src/modules/mission-control/shared/variable-visibility.js';

vi.mock('@enterpriseglue/shared/services/bpmn-engine-client.js', () => ({ camundaGet: vi.fn() }));
vi.mock('@enterpriseglue/shared/services/platform-admin/index.js', () => ({ platformSettingsService: {} }));
vi.mock('@enterpriseglue/shared/services/platform-admin/permissions.js', () => ({
  EnginePermissions: { VARIABLES_VALUE_VIEW: 'engine:variables:value:view' },
  permissionService: { hasPermission: vi.fn(), getVisibleRuntimeResources: vi.fn() },
}));

// ObjectOutputStream.writeObject fixtures from JDK 17. No JVM or process application is needed in PR CI.
const streams = {
  order: 'rO0ABXNyAA5GaXh0dXJlcyRPcmRlckEDCSg773IgAgAHSgACaWRbAAZjb3VudHN0AAJbSUwABmZpZWxkc3QAD0xqYXZhL3V0aWwvTWFwO0wABG5hbWV0ABJMamF2YS9sYW5nL1N0cmluZztMAAVzdGF0ZXQAEExGaXh0dXJlcyRTdGF0ZTtMAAhzdGF0dXNlc3QAEExqYXZhL3V0aWwvTGlzdDtMAAV0b2tlbnEAfgADeHIAE0ZpeHR1cmVzJFJlY29yZEJhc2X6Dw5dsWewCQIAAUkACHJldmlzaW9ueHAAAAACf/////////91cgACW0lNumAmduqypQIAAHhwAAAAAgAAAAIAAAAFc3IAF2phdmEudXRpbC5MaW5rZWRIYXNoTWFwNMBOXBBswPsCAAFaAAthY2Nlc3NPcmRlcnhyABFqYXZhLnV0aWwuSGFzaE1hcAUH2sHDFmDRAwACRgAKbG9hZEZhY3RvckkACXRocmVzaG9sZHhwP0AAAAAAAAx3CAAAABAAAAADdAAGYWN0aXZlc3IAEWphdmEubGFuZy5Cb29sZWFuzSBygNWc+u4CAAFaAAV2YWx1ZXhwAXQABmFtb3VudHNyABFqYXZhLmxhbmcuSW50ZWdlchLioKT3gYc4AgABSQAFdmFsdWV4cgAQamF2YS5sYW5nLk51bWJlcoaslR0LlOCLAgAAeHAAAAAqdAADcmVmdAAPWsO8cmljaMCA7aC87byNeABxAH4AFX5yAA5GaXh0dXJlcyRTdGF0ZQAAAAAAAAAAEgAAeHIADmphdmEubGFuZy5FbnVtAAAAAAAAAAASAAB4cHQABVJFQURZc3IAE2phdmEudXRpbC5BcnJheUxpc3R4gdIdmcdhnQMAAUkABHNpemV4cAAAAAN3BAAAAAN0AAZJU1NVRUR0AAZMQVBTRURweHQACXNlY3JldDEyMw==',
  statuses: 'rO0ABXNyABNqYXZhLnV0aWwuQXJyYXlMaXN0eIHSHZnHYZ0DAAFJAARzaXpleHAAAAACdwQAAAACdAAGSVNTVUVEdAAGTEFQU0VEeA==',
  fixed: 'rO0ABXNyABpqYXZhLnV0aWwuQXJyYXlzJEFycmF5TGlzdNmkPL7NiAbSAgABWwABYXQAE1tMamF2YS9sYW5nL09iamVjdDt4cHVyABNbTGphdmEubGFuZy5TdHJpbmc7rdJW5+kde0cCAAB4cAAAAAJ0AAhhcHByb3ZlZHQABWRyYWZ0',
  immutable: 'rO0ABXNyABFqYXZhLnV0aWwuQ29sbFNlcleOq7Y6G6gRAwABSQADdGFneHAAAAABdwQAAAACdAAFYXBwbGV0AARwZWFyeA==',
  map: 'rO0ABXNyABFqYXZhLnV0aWwuSGFzaE1hcAUH2sHDFmDRAwACRgAKbG9hZEZhY3RvckkACXRocmVzaG9sZHhwP0AAAAAAAAN3CAAAAAQAAAACdAAEdXNlcnQABEFzaGF0AAV0b2tlbnQACXNlbnNpdGl2ZXg=',
  custom: 'rO0ABXNyAA9GaXh0dXJlcyRDdXN0b21AwHKnmkXffgMAAHhwdwgABmN1c3RvbXg=',
  unsafe: 'rO0ABXNyABFqYXZhLnV0aWwuSGFzaE1hcAUH2sHDFmDRAwACRgAKbG9hZEZhY3RvckkACXRocmVzaG9sZHhwP0AAAAAAAAF3CAAAAAIAAAABdAAJX19wcm90b19fdAADYmFkeA==',
  cycle: 'rO0ABXNyABNqYXZhLnV0aWwuQXJyYXlMaXN0eIHSHZnHYZ0DAAFJAARzaXpleHAAAAABdwQAAAABcQB+AAF4',
  money: 'rO0ABXNyABRqYXZhLm1hdGguQmlnRGVjaW1hbFTHFVf5gShPAwACSQAFc2NhbGVMAAZpbnRWYWx0ABZMamF2YS9tYXRoL0JpZ0ludGVnZXI7eHIAEGphdmEubGFuZy5OdW1iZXKGrJUdC5TgiwIAAHhwAAAAAnNyABRqYXZhLm1hdGguQmlnSW50ZWdlcoz8nx+pO/sdAwAGSQAIYml0Q291bnRJAAliaXRMZW5ndGhJABNmaXJzdE5vbnplcm9CeXRlTnVtSQAMbG93ZXN0U2V0Qml0SQAGc2lnbnVtWwAJbWFnbml0dWRldAACW0J4cQB+AAL///////////////7////+AAAAAXVyAAJbQqzzF/gGCFTgAgAAeHAAAAACMDl4eA==',
  dates: 'rO0ABXNyABFqYXZhLnV0aWwuQ29sbFNlcleOq7Y6G6gRAwABSQADdGFneHAAAAABdwQAAAACc3IADWphdmEudGltZS5TZXKVXYS6GyJIsgwAAHhwdwcDAAAH6gEBeHNyAA5qYXZhLnV0aWwuRGF0ZWhqgQFLWXQZAwAAeHB3CAAAAAAAAAAAeHg=',
  shared: 'rO0ABXNyABpqYXZhLnV0aWwuQXJyYXlzJEFycmF5TGlzdNmkPL7NiAbSAgABWwABYXQAE1tMamF2YS9sYW5nL09iamVjdDt4cHVyABRbW0xqYXZhLmxhbmcuU3RyaW5nOzJNCa2EMuRXAgAAeHAAAAACdXIAE1tMamF2YS5sYW5nLlN0cmluZzut0lbn6R17RwIAAHhwAAAAAnQAA29uZXQAA3R3b3VxAH4ABQAAAAJxAH4ACHEAfgAH',
  repeated: 'rO0ABXVyABNbTGphdmEubGFuZy5PYmplY3Q7kM5YnxBzKWwCAAB4cAAAAAJ1cQB+AAAAAAACdXEAfgAAAAAAAnVxAH4AAAAAAAJ1cQB+AAAAAAACdXEAfgAAAAAAAnVxAH4AAAAAAAJ1cQB+AAAAAAACdXEAfgAAAAAAAnVxAH4AAAAAAAJ1cQB+AAAAAAACdXEAfgAAAAAAAnVxAH4AAAAAAAJ1cQB+AAAAAAACdXEAfgAAAAAAAnVxAH4AAAAAAAJ0AANlbmRxAH4AEXEAfgAQcQB+AA9xAH4ADnEAfgANcQB+AAxxAH4AC3EAfgAKcQB+AAlxAH4ACHEAfgAHcQB+AAZxAH4ABXEAfgAEcQB+AANxAH4AAg==',
  deep: 'rO0ABXVyABNbTGphdmEubGFuZy5PYmplY3Q7kM5YnxBzKWwCAAB4cAAAAAF1cQB+AAAAAAABdXEAfgAAAAAAAXVxAH4AAAAAAAF1cQB+AAAAAAABdXEAfgAAAAAAAXVxAH4AAAAAAAF1cQB+AAAAAAABdXEAfgAAAAAAAXVxAH4AAAAAAAF1cQB+AAAAAAABdXEAfgAAAAAAAXVxAH4AAAAAAAF1cQB+AAAAAAABdXEAfgAAAAAAAXVxAH4AAAAAAAF1cQB+AAAAAAABdXEAfgAAAAAAAXVxAH4AAAAAAAF1cQB+AAAAAAABdXEAfgAAAAAAAnVxAH4AAAAAAAJ1cQB+AAAAAAACdXEAfgAAAAAAAnVxAH4AAAAAAAJ1cQB+AAAAAAACdXEAfgAAAAAAAnVxAH4AAAAAAAJ1cQB+AAAAAAACdXEAfgAAAAAAAnVxAH4AAAAAAAJ1cQB+AAAAAAACdXEAfgAAAAAAAnVxAH4AAAAAAAJ1cQB+AAAAAAACdXEAfgAAAAAAAnQAA2VuZHEAfgAlcQB+ACRxAH4AI3EAfgAicQB+ACFxAH4AIHEAfgAfcQB+AB5xAH4AHXEAfgAccQB+ABtxAH4AGnEAfgAZcQB+ABhxAH4AF3EAfgAW',
  set: 'rO0ABXNyABdqYXZhLnV0aWwuTGlua2VkSGFzaFNldNhs11qV3SoeAgAAeHIAEWphdmEudXRpbC5IYXNoU2V0ukSFlZa4tzQDAAB4cHcMAAAAED9AAAAAAAACdAABQXQAAUJ4',
  all: 'rO0ABXVyABNbTGphdmEubGFuZy5PYmplY3Q7kM5YnxBzKWwCAAB4cAAAAAZzcgAQamF2YS5sYW5nLkRvdWJsZYCzwkopa/sEAgABRAAFdmFsdWV4cgAQamF2YS5sYW5nLk51bWJlcoaslR0LlOCLAgAAeHA/+AAAAAAAAHNyAA9qYXZhLmxhbmcuRmxvYXTa7cmi2zzw7AIAAUYABXZhbHVleHEAfgADwCAAAHNyAA9qYXZhLmxhbmcuU2hvcnRoTTcTNGDaUgIAAVMABXZhbHVleHEAfgADAAJzcgATamF2YS5sYW5nLkNoYXJhY3RlcjSLR9lrGiZ4AgABQwAFdmFsdWV4cABac3IADmphdmEubGFuZy5CeXRlnE5ghO5Q9RwCAAFCAAV2YWx1ZXhxAH4AA/1zcgAOamF2YS5sYW5nLkxvbmc7i+SQzI8j3wIAAUoABXZhbHVleHEAfgADAAAAAAAAAAc=',
};
const valueInfo = { serializationDataFormat: 'application/x-java-serialized-object' };
const java = (value: string) => ({ type: 'Object', valueInfo, value });
const view = (value: string) => javaObjectView()(java(value));
const request = {
  user: { userId: 'viewer' }, authzResource: { type: 'engine', id: 'engine' },
  method: 'GET', headers: { prefer: 'java-object-view=fields' },
  app: { locals: { piiSettingsResolver: async () => ({
    piiRegexEnabled: true, piiScopes: ['processDetails', 'history'], piiRedactionStyle: '[hidden]',
  }) } },
} as unknown as Request;

describe('Java object inspection', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(permissionService.hasPermission).mockResolvedValue(true);
  });

  it('reads inherited and nested DTO fields, enums, shared strings, modified UTF-8 and exact longs', () => {
    const name = 'Zürich\0🌍';
    expect(view(streams.order)).toEqual({ type: 'Object', valueInfo, value: {
      revision: 2, id: '9223372036854775807', counts: [2, 5], fields: { active: true, amount: 42, ref: name },
      name, state: 'READY', statuses: ['ISSUED', 'LAPSED', null], token: 'secret123',
    } });
  });

  it.each([
    ['statuses', ['ISSUED', 'LAPSED']], ['fixed', ['approved', 'draft']], ['immutable', ['apple', 'pear']],
    ['shared', [['one', 'two'], ['two', 'one']]], ['set', ['A', 'B']], ['all', [1.5, -2.5, 2, 'Z', -3, 7]],
    ['money', '123.45'], ['dates', ['2026-01-01', '1970-01-01T00:00:00.000Z']],
  ] as const)('presents the JDK %s fixture', (key, expected) => {
    expect(view(streams[key])).toEqual({ type: 'Object', valueInfo, value: expected });
  });

  it.each([
    streams.custom, streams.cycle, streams.unsafe, streams.deep, streams.repeated,
    'not a stream', streams.order.slice(0, -4), streams.statuses + 'junk', 'rO0AB' + 'A'.repeat(524288),
  ])('isolates unsupported, invalid or excessive input %# without exposing the stream', (input) => {
    expect(view(input)).toEqual({ type: 'Object', valueInfo, value: 'Java object preview unavailable' });
  });

  it('keeps a valid sibling readable after a graph exceeds the response limit', () => {
    const render = javaObjectView();
    expect(render(java(streams.repeated))).toMatchObject({ value: 'Java object preview unavailable' });
    expect(render(java(streams.statuses))).toMatchObject({ value: ['ISSUED', 'LAPSED'] });
  });

  it('respects explicit redaction markers even when the engine supplied a value', async () => {
    const hidden = { ...java(streams.order), valueRedacted: true };
    vi.mocked(camundaGet).mockResolvedValueOnce({ id: 'pi' }).mockResolvedValueOnce({ hidden });
    const data = await getProcessInstanceVariables('engine', 'pi', true);
    expect(await presentRuntimeVariables(request, data)).toMatchObject({ hidden: { value: null, valueRedacted: true } });
  });

  it('leaves other formats and already structured values alone', () => {
    for (const entry of [
      { ...java(streams.order), type: 'Json' }, { ...java(streams.order), type: 'String' },
      { type: 'Object', value: streams.order },
      { ...java(''), value: null }, { ...java(''), value: { a: 1 } },
      { type: 'Object', value: '{"a":1}', valueInfo: { serializationDataFormat: 'application/json' } },
    ]) expect(javaObjectView()(entry)).toBe(entry);
  });

  it('keeps the existing read contract and only presents fields before PII redaction for opted-in readers', async () => {
    const variables = { customer: java(streams.map), details: { type: 'Json', value: { status: ['A', false, null] } } };
    vi.mocked(camundaGet).mockResolvedValueOnce({ id: 'pi' }).mockResolvedValueOnce(variables)
      .mockResolvedValueOnce({ id: 'pi' }).mockResolvedValueOnce(variables);
    const original = await getProcessInstanceVariables('engine', 'pi');
    expect(original.customer).toEqual({ value: streams.map, type: 'Object' });
    const data = await getProcessInstanceVariables('engine', 'pi', true);
    for (const req of [{ ...request, headers: {} }, { ...request, method: 'POST' }]) {
      expect(await presentRuntimeVariables(req as Request, data)).toEqual(variables);
    }
    const result = await presentRuntimeVariables(request, data);
    expect(result).toEqual({ customer: { type: 'Object', valueInfo, value: { user: 'Asha', token: '[hidden]' } }, details: variables.details });
    expect(data.customer.value).toBe(streams.map);
    expect(camundaGet).toHaveBeenCalledTimes(4);
  });

  it('keeps the format through history updates and the snapshot fallback', async () => {
    const row = { ...java(streams.statuses), id: 'var1', name: 'statuses' };
    vi.mocked(camundaGet).mockResolvedValueOnce([{ ...row, type: 'variableUpdate', variableType: 'Object' }])
      .mockResolvedValueOnce([]).mockResolvedValueOnce(row);
    for (const source of ['update', 'snapshot']) {
      const entries = await getProcessInstanceVariableHistory('engine', 'pi', 'var1');
      expect(await presentVariableHistory(request, entries), source).toMatchObject([{ type: 'Object', value: ['ISSUED', 'LAPSED'] }]);
    }
  });

  it('does not disclose bytes or fields to metadata readers and respects scoped tenant grants', async () => {
    vi.mocked(permissionService.hasPermission).mockResolvedValue(false);
    vi.mocked(permissionService.getVisibleRuntimeResources).mockResolvedValue([{ resourceKey: 'proc', runtimeTenantId: 'a' }] as never);
    const entry = { ...java(streams.map), id: '1', processDefinitionKey: 'proc', tenantId: 'a' };
    expect(await presentRuntimeVariables(request, { customer: entry })).toEqual({
      customer: { id: '1', type: 'Object', value: null, valueRedacted: true },
    });
    expect(await presentVariableHistory(request, [entry])).toEqual([{ id: '1', type: 'Object', value: null, valueRedacted: true }]);
    const history = await presentHistoricVariables(request, [entry, { ...entry, id: '2', tenantId: 'b' }]);
    expect(history[0]).toMatchObject({ value: { user: 'Asha', token: '[hidden]' } });
    expect(history[1]).toEqual({ id: '2', processDefinitionKey: 'proc', tenantId: 'b', type: 'Object', value: null, valueRedacted: true });
  });
});
