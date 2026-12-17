import type { AccountEntryV1 } from '@enterpriseglue/enterprise-plugin-api/frontend';

let active: AccountEntryV1 | undefined;
export const accountEntry = () => active;

// Only the integrity-checked, required system module loader calls this during startup.
// This is presentation data, never permission to join, review or switch tenants.
export function validateAccountEntry(input: AccountEntryV1): AccountEntryV1 {
  function text(value: unknown): string {
    if (typeof value !== 'string' || !value.trim() || value.length > 500 || /[<>\r\n]/.test(value)) {
      throw new Error('Invalid account presentation');
    }
    return value;
  }
  function dictionary(values: Readonly<Record<string, string>>) {
    if (!values || typeof values !== 'object' || Array.isArray(values) || Object.keys(values).length > 100) {
      throw new Error('Invalid account labels');
    }
    const result: Record<string,string> = Object.create(null);
    for (const [id,label] of Object.entries(values)) {
      if (!/^[a-z][a-z0-9-]{0,62}$/.test(id)) throw new Error('Invalid label key');
      result[id] = text(label);
    }
    return Object.freeze(result);
  }
  const paths = [input.requestPath, input.reviewPath, input.directoryPath];
  if (input.version !== 1 || new Set(paths).size !== paths.length ||
      paths.some(path => typeof path !== 'string' || path.length > 128 ||
        !/^\/[a-z][a-z0-9-]*(?:\/[a-z][a-z0-9-]*)+$/.test(path) ||
        /^\/(?:api|t|auth|admin|login|signup|documentation)\//.test(path))) {
    throw new Error('Invalid account entry routes');
  }
  return Object.freeze({
    version: 1, requestPath: input.requestPath, reviewPath: input.reviewPath, directoryPath: input.directoryPath,
    intro: text(input.intro), linkHelp: text(input.linkHelp), guides: dictionary(input.guides),
    guideIntro: text(input.guideIntro), libraryIntro: text(input.libraryIntro),
    providerHints: dictionary(input.providerHints), requestLabel: text(input.requestLabel),
    listLabel: text(input.listLabel), anotherLabel: text(input.anotherLabel),
  });
}

export function installAccountEntry(value: AccountEntryV1 | undefined) {
  active = value && validateAccountEntry(value);
}
