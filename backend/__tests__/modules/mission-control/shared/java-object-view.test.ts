import { decodeJavaBatch } from '../../../../../packages/backend-host/src/modules/mission-control/shared/java-decoder.js';
import { variablePreviewRead } from '../../../../../packages/backend-host/src/modules/mission-control/shared/binary-variables.js';
import { EventEmitter } from 'node:events';
import corpus from '../../../../../test/e2e/mock-camunda/fixtures/java-preview-cases.json' with { type: 'json' };
import type { Request } from 'express';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { camundaGet } from '@enterpriseglue/shared/services/bpmn-engine-client.js';
import { PresidioProvider } from '@enterpriseglue/shared/services/pii/providers/presidio-provider.js';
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
// JDK 17 ObjectOutputStream fixtures from a synthetic record with nested
// FileInfo, an erased List<String>, a null String and a LocalDate.
const typed = {
  onlyTime: 'rO0ABXNyAA1qYXZhLnRpbWUuU2VylV2EuhsiSLIMAAB4cHcIBBceNzuayf94',
  zone: 'rO0ABXNyAA1qYXZhLnRpbWUuU2VylV2EuhsiSLIMAAB4cHcTBwAQRXVyb3BlL0Ftc3RlcmRhbXg=',
  secondsEast: 'rO0ABXNyAA1qYXZhLnRpbWUuU2VylV2EuhsiSLIMAAB4cHcGCH8AAAEOeA==',
  offsetTime: 'rO0ABXNyAA1qYXZhLnRpbWUuU2VylV2EuhsiSLIMAAB4cHcECQzh8ng=',
  year: 'rO0ABXNyAA1qYXZhLnRpbWUuU2VylV2EuhsiSLIMAAB4cHcFCwAAB+p4',
  yearMonth: 'rO0ABXNyAA1qYXZhLnRpbWUuU2VylV2EuhsiSLIMAAB4cHcGDAAAB+oBeA==',
  monthDay: 'rO0ABXNyAA1qYXZhLnRpbWUuU2VylV2EuhsiSLIMAAB4cHcDDQIdeA==',
  period: 'rO0ABXNyAA1qYXZhLnRpbWUuU2VylV2EuhsiSLIMAAB4cHcNDgAAAAEAAAACAAAAA3g=',
  instantNano: 'rO0ABXNyAA1qYXZhLnRpbWUuU2VylV2EuhsiSLIMAAB4cHcNAgAAAABppBDAB1vNFXg=',
  negative: 'rO0ABXNyAA1qYXZhLnRpbWUuU2VylV2EuhsiSLIMAAB4cHcNAf//////////O4uHwHg=',
  negativeOffset: 'rO0ABXNyAA1qYXZhLnRpbWUuU2VylV2EuhsiSLIMAAB4cHcMBgAAB+oDARHw7AjseA==',
  comparator: 'rO0ABXNyABFqYXZhLnV0aWwuVHJlZU1hcAzB9j4tJWrmAwABTAAKY29tcGFyYXRvcnQAFkxqYXZhL3V0aWwvQ29tcGFyYXRvcjt4cHNyACdqYXZhLnV0aWwuQ29sbGVjdGlvbnMkUmV2ZXJzZUNvbXBhcmF0b3JkBIrwU05K0AIAAHhwdwQAAAAAeA==',
  documentDetails: 'rO0ABXNyABVQcm9iZSREb2N1bWVudERldGFpbHMAAAAAAAAAAAIAB0kABXBhZ2VzWgAIdmVyaWZpZWRMAAhkb2N1bWVudHQAEExQcm9iZSRGaWxlSW5mbztMAARub3RldAASTGphdmEvbGFuZy9TdHJpbmc7TAAKcmVjZWl2ZWRPbnQAFUxqYXZhL3RpbWUvTG9jYWxEYXRlO0wACXJldmlld2Vyc3QAEExqYXZhL3V0aWwvTGlzdDtMAAZzdGF0dXNxAH4AAnhwAAAABAFzcgAOUHJvYmUkRmlsZUluZm8AAAAAAAAAAAIAA0kACXNpemVCeXRlc0wABmZvcm1hdHEAfgACTAAEbmFtZXEAfgACeHAAAIJXdAADUERGdAAOc3VibWlzc2lvbi5wZGZwc3IADWphdmEudGltZS5TZXKVXYS6GyJIsgwAAHhwdwcDAAAH6gwHeHNyABFqYXZhLnV0aWwuQ29sbFNlcleOq7Y6G6gRAwABSQADdGFneHAAAAABdwQAAAACdAALSW50YWtlIHRlYW10AAxGaW5hbCByZXZpZXd4dAAOUGVuZGluZyByZXZpZXc=',
  localTime: 'rO0ABXNyAA1qYXZhLnRpbWUuU2VylV2EuhsiSLIMAAB4cHcCBPN4',
  localDateTime: 'rO0ABXNyAA1qYXZhLnRpbWUuU2VylV2EuhsiSLIMAAB4cHcJBQAAB+oMBwzheA==',
  instant: 'rO0ABXNyAA1qYXZhLnRpbWUuU2VylV2EuhsiSLIMAAB4cHcNAgAAAAAAAAAAAAAAAHg=',
  zonedDateTime: 'rO0ABXNyAA1qYXZhLnRpbWUuU2VylV2EuhsiSLIMAAB4cHccBgAAB7IBAf4EBwAQRXVyb3BlL0Ftc3RlcmRhbXg=',
  offsetDateTime: 'rO0ABXNyAA1qYXZhLnRpbWUuU2VylV2EuhsiSLIMAAB4cHcJCgAAB7IBAf8AeA==',
  duration: 'rO0ABXNyAA1qYXZhLnRpbWUuU2VylV2EuhsiSLIMAAB4cHcNAQAAAAAAAVGAAAAAAHg=',
  treeMap: 'rO0ABXNyABFqYXZhLnV0aWwuVHJlZU1hcAzB9j4tJWrmAwABTAAKY29tcGFyYXRvcnQAFkxqYXZhL3V0aWwvQ29tcGFyYXRvcjt4cHB3BAAAAAF0AAVyZWFkeXNyABFqYXZhLmxhbmcuQm9vbGVhbs0gcoDVnPruAgABWgAFdmFsdWV4cAF4',
  treeSet: 'rO0ABXNyABFqYXZhLnV0aWwuVHJlZVNldN2YUJOV7YdbAwAAeHBwdwQAAAACdAABYXQAAWJ4',
  uuid: 'rO0ABXNyAA5qYXZhLnV0aWwuVVVJRLyZA/eYbYUvAgACSgAMbGVhc3RTaWdCaXRzSgALbW9zdFNpZ0JpdHN4cBI0EjRWeJASEjRWeBI0EjQ=',
  missingString: 'rO0ABXQAH0phdmEgb2JqZWN0IHByZXZpZXcgdW5hdmFpbGFibGU=',
  integerKey: 'rO0ABXNyABFqYXZhLnV0aWwuSGFzaE1hcAUH2sHDFmDRAwACRgAKbG9hZEZhY3RvckkACXRocmVzaG9sZHhwP0AAAAAAAAF3CAAAAAIAAAABc3IAEWphdmEubGFuZy5JbnRlZ2VyEuKgpPeBhzgCAAFJAAV2YWx1ZXhyABBqYXZhLmxhbmcuTnVtYmVyhqyVHQuU4IsCAAB4cAAAAAxzcgARamF2YS5sYW5nLkJvb2xlYW7NIHKA1Zz67gIAAVoABXZhbHVleHABeA==',
} as const;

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

// JDK 17 is the base corpus. Newer JDKs store only streams with different
// bytes. The assertion table is independent of the Java fixture generator.
const timestamp = '2026-03-04T12:34:56.123456789Z';
const calendar = { instant: '2026-03-04T12:34:56.000Z', zone: 'Europe/Amsterdam' };
const items = ['a', 'b'];
const fileMap = { file: 'item' };
const expectedCases = {
  timestamp, calendar, sqlDate: '2026-03-04', sqlTime: '12:34:56',
  xmlDate: '2026-03-04T12:34:56.123+01:00', currency: 'EUR', locale: 'nl-NL',
  uri: 'https://example.test/receipt', builder: 'hello',
  emptyList: [], emptySet: [], emptyMap: {}, singletonList: ['a'], singletonSet: ['a'], singletonMap: fileMap,
  readonlyList: items, readonlySet: items, readonlyMap: fileMap, syncList: items, deque: items,
  concurrentMap: fileMap, vector: items, copyOnWrite: items, linkedMap: fileMap, linkedSet: items,
  enumMap: { PENDING: 'review' }, enumKey: { PENDING: 'review' }, enumSet: ['PENDING'],
  longKey: [{ key: 23, value: 'review' }], nullKey: [{ key: null, value: 'item' }],
  properties: {}, atomic: 7, bitSet: [0, 9], extendedList: { items, fields: { reviewer: 'Reviewer' } },
  nestedTimestamp: { extra: timestamp, label: 'complete' }, nestedCalendar: { extra: calendar, label: 'complete' },
  nestedWrapped: { extra: items, label: 'complete' }, nestedVector: { extra: items, label: 'complete' },
  nestedCycle: { extra: ['item', null], label: 'complete' },
  partialReview: { attachment: null, email: 'agent@example.test', note: null, reviewers: items,
    status: 'In review', token: 'test-token-813', updated: timestamp },
  repeatedOpaque: [null, 'after', null], ambiguous: 'Java object preview unavailable',
  nestedComparator: { extra: null, label: 'complete' }, nestedKeys: { extra: null, label: 'complete' },
  mixed: { stringEntries: { '12': 'text', token: 'test-token-813' },
    entries: [{ key: 12, value: 'numeric' }, { key: '9223372036854775807', value: 'exact' }] },
  nestedSecret: { tokenCount: 321, secretNote: ['test-token-813'], public: 'ok' },
  typedNull: { label: 'complete', extra: null }, propertiesValue: { category: 'invoice' },
};
const omissions: Record<string, Array<{ path: string[]; reason: string }>> = {
  nestedCycle: [{ path: ['extra', '1'], reason: 'cycle' }],
  partialReview: [{ path: ['attachment'], reason: 'custom' }],
  repeatedOpaque: [{ path: ['0'], reason: 'custom' }, { path: ['2'], reason: 'custom' }],
  nestedComparator: [{ path: ['extra'], reason: 'comparator' }],
  nestedKeys: [{ path: ['extra'], reason: 'map-key' }],
};

for (const version of ['17', '21', '25'] as const) {
  const cases = { ...corpus['17'], ...corpus[version] };
  describe(`JDK ${version} preview streams`, () => {
    it('covers every generated fixture', () => {
      expect(Object.keys(cases).sort()).toEqual(Object.keys(expectedCases).sort());
    });

    it.each(Object.keys(expectedCases) as Array<keyof typeof expectedCases>)('presents %s accurately', key => {
      const result = view(cases[key]) as { value: unknown; javaPreview: { status: string; omitted?: unknown; utcProjection?: boolean } };
      expect(result.value).toEqual(expectedCases[key]);
      if (key === 'ambiguous') {
        expect(result.javaPreview).toEqual({ status: 'unavailable', reason: 'unsupported', diagnostic: 'custom' });
        return;
      }
      expect(result.javaPreview.status).toBe('available');
      expect(result.javaPreview.omitted).toEqual(omissions[key]);
      expect(!!result.javaPreview.utcProjection).toBe(['sqlDate', 'sqlTime'].includes(key));
    });
  });
}
describe('Java object inspection', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(permissionService.hasPermission).mockResolvedValue(true);
  });

  it('rejects malformed detail preferences, limits concurrent reads and releases each slot once', () => {
    const response = () => Object.assign(new EventEmitter(), { setHeader: vi.fn() });
    const check = (res: ReturnType<typeof response>, req = request) => {
      const next = vi.fn();
      variablePreviewRead(req, res as any, next);
      return next.mock.calls[0][0];
    };
    expect(check(response(), Object.assign({}, request, { headers: { prefer: 'java-object-view=fields, java-object-ref=bad' } })))
      .toMatchObject({ statusCode: 400 });
    const readers = Array.from({ length: 16 }, response);
    const extra = response();
    try {
      for (const reader of readers) expect(check(reader)).toBeUndefined();
      expect(check(extra)).toMatchObject({ code: 'VARIABLE_PREVIEW_BUSY', statusCode: 503 });
      expect(extra.setHeader).toHaveBeenCalledWith('Retry-After', '1');
      readers[0].emit('finish');
      readers[0].emit('close');
      expect(check(extra)).toBeUndefined();
      expect(check(response())).toMatchObject({ statusCode: 503 });
    } finally {
      for (const res of [...readers, extra]) res.emit('close');
    }
  });

  it('bounds the worker queue, times out and recovers for a subsequent read', async () => {
    const jobs = Array.from({ length: 18 }, () => decodeJavaBatch([streams.map], 10));
    const results = await Promise.all(jobs);
    expect(results.filter(result => result === 'busy').length).toBeGreaterThanOrEqual(2);
    expect(results).toContain('timeout');
    expect(await decodeJavaBatch([streams.map], 5000)).toMatchObject([{ row: { javaPreview: { status: 'available' } } }]);
  }, 10000);

  it('withholds opaque fields before masking and strips attachment metadata from both read contracts', async () => {
    const file = { type: 'File', value: 'JVBERi0A', valueInfo: { filename: 'private-file.pdf' } };
    const variables = {
      file, webp: { type: 'Bytes', value: Buffer.from('RIFF0000WEBP').toString('base64') },
      broken: { type: 'Bytes', value: '!!' }, large: java('rO0AB' + 'A'.repeat(524287)),
      nested: { type: 'Json', value: { image: 'data:image/png;base64,iVBORw0KGgo=', base64: 'private', content: 'A'.repeat(40000), safe: 'ready' } },
    };
    const legacy = await presentRuntimeVariables({ ...request, headers: {} } as Request, variables);
    const view = await presentRuntimeVariables(request, variables);
    expect(legacy.file).toEqual({ type: 'File', valueRedacted: true, value: null });
    expect(view.file).toEqual({ type: 'File', value: null, binaryPreview: { kind: 'PDF', sizeBytes: 6, status: 'metadata' } });
    expect(view.webp).toMatchObject({ binaryPreview: { kind: 'WebP', sizeBytes: 12 } });
    expect(view.broken).toMatchObject({ binaryPreview: { status: 'invalid' } });
    expect(view.large).toMatchObject({ value: null, binaryPreview: { status: 'limit' } });
    for (const body of [view, legacy]) {
      expect(body.nested).toMatchObject({ value: { safe: 'ready', image: '[hidden]', base64: '[hidden]', content: '[hidden]' } });
      expect(JSON.stringify(body)).not.toMatch(/rO0AB|JVBER|iVBOR|private|AAAAAA/);
    }
    vi.mocked(permissionService.hasPermission).mockResolvedValue(false);
    const denied = await presentRuntimeVariables(request, variables);
    expect(JSON.stringify(denied)).not.toMatch(/binaryPreview|javaPreview|ready|ref|valueInfo/);
  });

  it('preserves numeric key and subclass field declarations without guessing generics', () => {
    expect(view(corpus['17'].mixed)).toMatchObject({ javaPreview: { fields: [
      { path: ['entries', '0', 'key'], type: 'java.lang.Integer' },
      { path: ['entries', '1', 'key'], type: 'java.lang.Long' },
    ] } });
    expect(view(corpus['17'].extendedList)).toMatchObject({ javaPreview: { fields: [
      { path: ['fields', 'reviewer'], type: 'java.lang.String' },
    ] } });
  });

  it('rejects damage following a skippable field and never includes raw input in diagnostics', () => {
    const encoded = corpus['17'].partialReview;
    for (const payload of [encoded.slice(0, -8), encoded + 'more', corpus['17'].ambiguous, streams.custom, streams.cycle]) {
      const result = view(payload);
      expect(result).toMatchObject({ value: 'Java object preview unavailable', javaPreview: { status: 'unavailable' } });
      expect(JSON.stringify(result)).not.toMatch(/rO0AB|JavaPreviewCases|private-format|opaque-payload|813/);
    }
  });

  it('applies masking and row restrictions to partial fields, wrapped values and mixed maps on every route', async () => {
    const sample = corpus['17'];
    const entries = [java(sample.partialReview), java(sample.mixed), java(sample.nestedSecret),
      { ...java(sample.partialReview), valueRedacted: true }];
    const runtime = await presentRuntimeVariables(request, Object.fromEntries(entries.map((v, i) => [String(i), v])));
    for (const values of [Object.values(runtime), await presentVariableHistory(request, entries),
      await presentHistoricVariables(request, entries)]) {
      expect(values[0]).toMatchObject({ javaPreview: { className: 'JavaPreviewCases$Review', omitted: omissions.partialReview },
        value: { updated: timestamp, status: 'In review', email: '[hidden]', token: '[hidden]', attachment: null } });
      expect(values[1]).toMatchObject({ value: { stringEntries: { token: '[hidden]' } } });
      expect(values[2]).toMatchObject({ value: { public: 'ok', secretNote: '[hidden]', tokenCount: '[hidden]' } });
      expect(values[3]).toEqual({ type: 'Object', value: null, valueRedacted: true });
      expect(JSON.stringify(values)).not.toMatch(/agent@example|test-token-813|opaque-payload|rO0AB/);
    }
  });

  it.each(['text-first', 'time-first'])('isolates decoded clock values from identical text in the masking cache (%s)', async order => {
    const req = { ...request, tenant: { tenantId: order } } as unknown as Request;
    const fake = {
      type: 'Json', value: {
        javaPreview: { className: 'private', fields: [{ path: ['updated'], type: 'java.sql.Timestamp' }] },
        updated: timestamp, customerSSN: 'private', token: timestamp, phone: '5551234567',
      },
    };
    const time = java(corpus['17'].timestamp);
    // Sequential reads deliberately warm the same tenant's cache in both directions.
    for (const entry of (order === 'text-first' ? [fake, time] : [time, fake])) {
      const row = (await presentRuntimeVariables(req, { row: entry })).row;
      if (entry === time) {
        expect(row).toMatchObject({ javaPreview: { className: 'java.sql.Timestamp' }, value: timestamp });
      } else {
        expect(row).toMatchObject({ value: {
          javaPreview: { className: '[hidden]' }, updated: expect.stringContaining('[hidden]'),
          token: '[hidden]', customerSSN: '[hidden]', phone: '[hidden]',
        } });
      }
    }
  });

  it('distinguishes a repeated Java Instant from identical text in the same array', async () => {
    // JDK 17 ObjectOutputStream.writeObject(new Object[]{instant, instant.toString(), instant}).
    const array = 'rO0ABXVyABNbTGphdmEubGFuZy5PYmplY3Q7kM5YnxBzKWwCAAB4cAAAAANzcgANamF2YS50aW1lLlNlcpVdhLobIkiyDAAAeHB3DQIAAAAAaagm8AdbzRV4dAAeMjAyNi0wMy0wNFQxMjozNDo1Ni4xMjM0NTY3ODlacQB+AAM=';
    const [row] = await presentHistoricVariables(request, [java(array)]);
    expect(row).toMatchObject({
      javaPreview: { className: 'java.lang.Object[]' },
      value: [timestamp, expect.stringContaining('[hidden]'), timestamp],
    });
  });

  it('preserves actual clocks in erased fields and masks sensitive siblings and descriptor text', async () => {
    const renamed = (from: string, to: string) => {
      expect(to.length).toBe(from.length);
      const bytes = Buffer.from(corpus['17'].nestedTimestamp, 'base64');
      const i = bytes.indexOf(from);
      expect(i).toBeGreaterThan(0);
      bytes.write(to, i, 'ascii');
      return java(bytes.toString('base64'));
    };
    const rows = await presentVariableHistory(request, [
      java(corpus['17'].nestedTimestamp), java(typed.instantNano), java(typed.onlyTime),
      renamed('extra', 'token'), renamed('JavaPreviewCases', 'Example123456789'),
    ]);
    expect(rows[0]).toMatchObject({ value: { extra: timestamp } });
    expect(rows[1]).toMatchObject({ value: '2026-03-01T10:11:12.123456789Z' });
    expect(rows[2]).toMatchObject({ value: '23:30:55.999999999' });
    expect(rows[3]).toMatchObject({ value: { token: '[hidden]' } });
    expect(rows[4]).toMatchObject({ javaPreview: { className: 'Example[hidden]$Details' } });
  });

  it('honors provider detections on class metadata and decoded times, even for phone findings', async () => {
    const provider = vi.spyOn(PresidioProvider.prototype, 'analyze').mockImplementation(async text =>
      text === timestamp || text === 'JavaPreviewCases$Review'
        ? [{ start: 0, end: text.length, type: 'PHONE' }] : []);
    const req = { ...request, tenant: { tenantId: 'external' }, app: { locals: { piiSettingsResolver: async () => ({
      piiRegexEnabled: true, piiExternalProviderEnabled: true, piiExternalProviderType: 'presidio',
      piiMaxPayloadSizeBytes: 4096, piiScopes: ['history'], piiRedactionStyle: '[hidden]',
    }) } } } as unknown as Request;
    try {
      const [row] = await presentVariableHistory(req, [java(corpus['17'].partialReview)]);
      expect(row).toMatchObject({ javaPreview: { className: '[hidden]' }, value: { updated: '[hidden]', token: '[hidden]' } });
      expect(provider).toHaveBeenCalledWith('JavaPreviewCases$Review', expect.anything());
      expect(provider).toHaveBeenCalledWith(timestamp, expect.anything());
      expect(JSON.stringify(provider.mock.calls)).not.toMatch(/test-token-813|opaque-payload|rO0AB/);
    } finally { provider.mockRestore(); }
  });

  it('never sends partial metadata, diagnostics or types on metadata-only reads', async () => {
    vi.mocked(permissionService.hasPermission).mockResolvedValue(false);
    vi.mocked(permissionService.getVisibleRuntimeResources).mockResolvedValue([]);
    const entries = [java(corpus['17'].partialReview), java(corpus['17'].ambiguous)];
    const restricted = { type: 'Object', value: null, valueRedacted: true };
    expect(await presentRuntimeVariables(request, { partial: entries[0] })).toEqual({ partial: restricted });
    for (const read of [presentVariableHistory, presentHistoricVariables]) {
      expect(await read(request, entries)).toEqual([restricted, restricted]);
    }
  });

  it('distinguishes declarations from display values and never guesses generic types', () => {
    expect(view(typed.documentDetails)).toMatchObject({
      javaPreview: {
        status: 'available', className: 'Probe$DocumentDetails',
        fields: expect.arrayContaining([
          { path: ['document', 'sizeBytes'], type: 'int' },
          { path: ['note'], type: 'java.lang.String' },
          { path: ['reviewers'], type: 'java.util.List' },
          { path: ['receivedOn'], type: 'java.time.LocalDate' },
        ]),
      },
      value: { note: null, document: { sizeBytes: 33367 }, receivedOn: '2026-12-07' },
    });
    expect(view(typed.missingString)).toMatchObject({ javaPreview: { status: 'available' } });
    expect(view(typed.comparator)).toMatchObject({ javaPreview: { status: 'unavailable', reason: 'unsupported' } });
    expect(view(typed.integerKey)).toMatchObject({ value: [{ key: 12, value: true }], javaPreview: { status: 'available' } });
    expect(view('invalid')).toMatchObject({ javaPreview: { reason: 'invalid' } });
    expect(view('rO0AB' + 'A'.repeat(524288))).toMatchObject({ javaPreview: { reason: 'limit' } });
  });

  it.each([
    ['onlyTime', '23:30:55.999999999'], ['zone', 'Europe/Amsterdam'], ['secondsEast', '+00:04:30'],
    ['offsetTime', '12:30-03:30'], ['year', '2026'], ['yearMonth', '2026-01'], ['monthDay', '--02-29'],
    ['period', 'P1Y2M3D'], ['instantNano', '2026-03-01T10:11:12.123456789Z'],
    ['negative', '-PT0.001S'], ['negativeOffset', '2026-03-01T17:15-05:00'],
    ['localTime', '12:00'], ['localDateTime', '2026-12-07T12:30'], ['instant', '1970-01-01T00:00:00Z'],
    ['zonedDateTime', '1970-01-01T01:00+01:00[Europe/Amsterdam]'], ['offsetDateTime', '1970-01-01T00:00Z'],
    ['duration', 'PT86400S'], ['uuid', '12345678-1234-1234-1234-123456789012'],
    ['treeMap', { ready: true }], ['treeSet', ['a', 'b']],
  ] as const)('reads JDK %s without loading the class', (key, value) => {
    expect(view(typed[key])).toMatchObject({ value, javaPreview: { status: 'available' } });
  });

  it('reads inherited and nested DTO fields, enums, shared strings, modified UTF-8 and exact longs', () => {
    expect(view(streams.order)).toMatchObject({
      javaPreview: { fields: expect.arrayContaining([
        { path: ['id'], type: 'long' }, { path: ['counts'], type: 'int[]' },
      ]) },
    });
    const name = 'Zürich\0🌍';
    expect(view(streams.order)).toEqual({ type: 'Object', javaPreview: expect.objectContaining({ status: 'available' }), valueInfo, value: {
      revision: 2, id: '9223372036854775807', counts: [2, 5], fields: { active: true, amount: 42, ref: name },
      name, state: 'READY', statuses: ['ISSUED', 'LAPSED', null], token: 'secret123',
    } });
  });

  it.each([
    ['statuses', ['ISSUED', 'LAPSED']], ['fixed', ['approved', 'draft']], ['immutable', ['apple', 'pear']],
    ['shared', [['one', 'two'], ['two', 'one']]], ['set', ['A', 'B']], ['all', [1.5, -2.5, 2, 'Z', -3, 7]],
    ['money', '123.45'], ['dates', ['2026-01-01', '1970-01-01T00:00:00.000Z']],
  ] as const)('presents the JDK %s fixture', (key, expected) => {
    expect(view(streams[key])).toEqual({ type: 'Object', javaPreview: expect.objectContaining({ status: 'available' }), valueInfo, value: expected });
  });

  it.each([
    streams.custom, streams.cycle, streams.unsafe, streams.deep, streams.repeated,
    'not a stream', streams.order.slice(0, -4), streams.statuses + 'junk', 'rO0AB' + 'A'.repeat(524288),
  ])('isolates unsupported, invalid or excessive input %# without exposing the stream', (input) => {
    expect(view(input)).toEqual({ type: 'Object', javaPreview: expect.objectContaining({ status: 'unavailable', reason: expect.stringMatching(/^(unsupported|invalid|limit)$/) }), valueInfo, value: 'Java object preview unavailable' });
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

  it.each([{}, request.headers])('honors row restrictions before projecting any response with headers %j', async headers => {
    const req = { ...request, headers } as Request;
    const hidden = { ...java(streams.order), valueRedacted: true, extension: { raw: 'private' } };
    const metadata = { type: 'Object', value: null, valueRedacted: true };
    expect(await presentRuntimeVariables(req, { hidden })).toEqual({ hidden: metadata });
    expect(await presentVariableHistory(req, [hidden])).toEqual([metadata]);
    expect(await presentHistoricVariables(req, [hidden])).toEqual([metadata]);
  });

  it('binds requested historic collections to their process even with a broad read grant', async () => {
    const req = Object.assign({}, request, { query: { processInstanceId: 'expected' } });
    const matching = { type: 'String', value: 'public', processInstanceId: 'expected' };
    const other = { ...java(streams.map), processInstanceId: 'other' };
    expect(await presentHistoricVariables(req, [matching, other, java(streams.map)])).toEqual([matching]);
  });

  it('derives process scope before masking matching ID fragments without trusting the engine marker', async () => {
    const processInstanceId = 'a1b2c3d4-e5f6-7890-abcd-ef1234567890';
    const base = { ...java(corpus['17'].partialReview), name: 'review', processInstanceId };
    const global = { ...base, id: 'root', executionId: processInstanceId, isProcessExecution: false };
    const local = { ...base, id: 'child', executionId: processInstanceId.slice(0, -1) + '1', isProcessExecution: true };
    const rows = await presentHistoricVariables(request, [
      local, global, { ...global, executionId: null }, { ...global, valueRedacted: true },
      { ...global, processInstanceId: 'other' },
    ], processInstanceId);
    expect(rows).toHaveLength(4);
    expect(rows[0]).toMatchObject({ isProcessExecution: false, executionId: expect.stringContaining('[hidden]') });
    expect(rows[1]).toMatchObject({ isProcessExecution: true, executionId: expect.stringContaining('[hidden]'),
      processInstanceId: expect.stringContaining('[hidden]'), value: { token: '[hidden]', updated: timestamp } });
    expect(rows[2]).not.toHaveProperty('isProcessExecution');
    expect(rows[3]).not.toHaveProperty('isProcessExecution');
    expect(rows[3]).toMatchObject({ valueRedacted: true, value: null });
    expect((await presentHistoricVariables(request, [local]))[0]).not.toHaveProperty('isProcessExecution');
    expect((await presentHistoricVariables({ ...request, headers: {} } as Request, [global], processInstanceId))[0])
      .not.toHaveProperty('isProcessExecution');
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
      const unmasked = { ...req, app: { locals: { piiSettingsResolver: async () => ({ piiRegexEnabled: false }) } } };
      expect(await presentRuntimeVariables(unmasked as unknown as Request, data)).toEqual(variables);
      const metadata = { type: 'Object', valueRedacted: true, value: null };
      expect(await presentRuntimeVariables(req as Request, data)).toEqual({ customer: metadata, details: variables.details });
      for (const read of [presentVariableHistory, presentHistoricVariables]) {
        expect(await read(req as Request, [{ ...variables.customer, raw: streams.map }])).toEqual([metadata]);
      }
    }
    const result = await presentRuntimeVariables(request, data);
    expect(result).toEqual({ customer: { type: 'Object', javaPreview: { status: 'available', className: 'java.util.HashMap', fields: [] }, valueInfo, value: { user: 'Asha', token: '[hidden]' } }, details: variables.details });
    expect(data.customer.value).toBe(streams.map);
    expect(camundaGet).toHaveBeenCalledTimes(4);
  });

  it('applies the same nested PII policy to JSON text and structured values in each display read', async () => {
    const value = { public: 'available', nested: [{ token: 'fixture-only', email: 'person@example.test' }] };
    const encoded = { type: 'Object', valueInfo: { serializationDataFormat: 'application/json' }, value: JSON.stringify(value) };
    const data = [encoded, { type: 'Json', value }];
    const runtime = await presentRuntimeVariables(request, { encoded, native: data[1] });
    for (const result of [[runtime.encoded, runtime.native], await presentVariableHistory(request, data),
      await presentHistoricVariables(request, data)]) {
      const [text, native] = result as any[];
      expect(native.value).toEqual({ public: 'available', nested: [{ token: '[hidden]', email: '[hidden]' }] });
      expect(JSON.parse(text.value)).toEqual(native.value);
      expect(JSON.stringify(result)).not.toContain('fixture-only');
    }
    expect(encoded.value).toBe(JSON.stringify(value));
  });

  it.each(['detail', 'snapshot'])('withholds %s rows without verified process and variable ownership', async (source) => {
    for (const [processInstanceId, variableInstanceId] of [['other', 'var1'], ['pi', 'wrong'], [undefined, 'var1'], ['pi', undefined]]) {
      const row = { ...java(typed.documentDetails), id: variableInstanceId, variableInstanceId, processInstanceId };
      if (source === 'detail') vi.mocked(camundaGet).mockResolvedValueOnce([row]);
      else vi.mocked(camundaGet).mockResolvedValueOnce([]).mockResolvedValueOnce(row);
      expect(await getProcessInstanceVariableHistory('engine', 'pi', 'var1')).toEqual([]);
    }
  });

  it('keeps the format through history updates and the snapshot fallback', async () => {
    const row = { ...java(streams.statuses), id: 'var1', processInstanceId: 'pi', variableInstanceId: 'var1', name: 'statuses' };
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
    const history = await presentHistoricVariables(request, [
      entry, { ...entry, id: '2', tenantId: 'b' }, { ...entry, ...java(typed.documentDetails) },
    ]);
    expect(history[2]).toMatchObject({ value: { pages: 4 }, javaPreview: { status: 'available' } });
    expect(history[0]).toMatchObject({ value: { user: 'Asha', token: '[hidden]' } });
    expect(history[1]).toEqual({ id: '2', processDefinitionKey: 'proc', tenantId: 'b', type: 'Object', value: null, valueRedacted: true });
  });
});
