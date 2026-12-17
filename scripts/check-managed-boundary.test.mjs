import assert from 'node:assert/strict';
import test from 'node:test';
import { verifyContents } from './check-managed-boundary.mjs';

test('rejects managed destinations, branding and publisher credentials in public builds', () => {
  for (const text of ['https://app.enterpriseglue.ai', '/cloud/organizations', 'EnterpriseGlue Cloud',
    'DOCUMENTATION_UPDATE_TOKEN', 'io.enterpriseglue.cloud-system', 'enterpriseglue-homepage']) {
    assert.throws(() => verifyContents('frontend/src/a.ts', text), /deployment-specific/);
  }
  verifyContents('packages/shared/src/a.ts', 'identity provider, session or tenant');
});

test('one historical enum remains readable only at the signed protocol boundary', () => {
  const wire = "z.enum(['/cloud/onboarding', '/login', '/documentation/access'])";
  const schema = 'packages/shared/src/schemas/auth/cloud-microsoft-email.ts';
  verifyContents(schema, wire);
  assert.throws(() => verifyContents(schema, wire + wire));
  assert.throws(() => verifyContents('packages/frontend-host/dist/main.js', wire));
});
