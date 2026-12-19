import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { request } from '@playwright/test';

// Scope all setup and the generated credentials to the disposable TLS stack.
const fixture = parseEnv(readFileSync(process.argv[2], 'utf8'));
const baseURL = new URL(fixture.FRONTEND_URL);
assert.equal(baseURL.protocol, 'https:');
assert.equal(baseURL.hostname, 'localhost');

const admin = await request.newContext({ baseURL: baseURL.origin });

async function onboard(email, password, headers) {
  const created = await admin.post('/api/users', {
    headers,
    data: { email, sendEmail: false },
  });
  assert.equal(created.status(), 201, 'Invite the password user');
  const { user: account, inviteUrl, oneTimePassword } = await created.json();
  const token = new URL(inviteUrl).pathname.split('/').pop();
  const user = await request.newContext({ baseURL: baseURL.origin });
  try {
    const verified = await user.post(`/api/invitations/${token}/verify-otp`, { data: { oneTimePassword } });
    assert.equal(verified.status(), 200, 'Verify the invitation');
    const completed = await user.post('/api/auth/complete-onboarding', { data: {
      firstName: 'Local', lastName: 'Operator', newPassword: password,
    } });
    assert.equal(completed.status(), 200, 'Set the local password');
    const { user: onboarded } = await completed.json();
    assert.ok(account.id);
    assert.equal(onboarded.id, account.id);
    assert.equal(onboarded.isEmailVerified, true);
    return account.id;
  } finally {
    await user.dispose();
  }
}

async function grantAndVerifyOperator(email, password, userId, headers) {
  const created = await admin.post('/engines-api/engines', {
    headers,
    data: {
      name: 'Manual access before SSO', type: 'operaton',
      baseUrl: 'http://operaton-mock:9080/engine-rest', deploymentDiscoveryEnabled: false,
    },
  });
  assert.equal(created.status(), 201, 'Register the existing engine');
  const { id: engineId } = await created.json();
  assert.ok(engineId);
  const added = await admin.post('/engines-api/engines/' + engineId + '/members', {
    headers, data: { email, role: 'operator', deliveryMethod: 'manual' },
  });
  assert.equal(added.status(), 201, 'Grant the existing password user direct engine access');
  const grant = await added.json();
  assert.equal(grant.invited, false);
  assert.equal(grant.userId, userId);
  assert.equal(grant.role, 'operator');
  assert.ok(grant.id);

  // A fresh cookie jar proves password login works independently of onboarding.
  const local = await request.newContext({ baseURL: baseURL.origin });
  try {
    const login = await local.post('/api/auth/login', { data: { email, password } });
    assert.equal(login.status(), 200, 'Sign in with the local password before configuring SSO');
    assert.equal((await login.json()).user.id, userId);
    const inventory = await local.get('/engines-api/engines', { maxRetries: 2 });
    assert.equal(inventory.status(), 200);
    assert.deepEqual((await inventory.json()).map(engine => engine.id), [engineId]);
    assert.equal((await local.get('/engines-api/engines/' + engineId, { maxRetries: 2 })).status(), 200);
    return { engineId, assignmentId: grant.id };
  } finally {
    await local.dispose();
  }
}

try {
  // Use one recovery session for both invitations. Retry only connection
  // resets on reads, never the invitation, password or membership writes.
  const ready = await admin.get('/api/auth/branding', { maxRetries: 2 });
  assert.equal(ready.status(), 200, 'Reach the backend through the TLS frontend');
  const login = await admin.post('/api/auth/recovery/login', { data: {
    email: fixture.ADMIN_EMAIL, password: fixture.ADMIN_PASSWORD,
  } });
  assert.equal(login.status(), 200, 'Sign in as the disposable administrator');
  const csrf = await admin.get('/api/csrf-token', { maxRetries: 2 });
  assert.equal(csrf.status(), 200);
  const headers = { 'x-xsrf-token': csrf.headers()['x-xsrf-token'] };
  assert.ok(headers['x-xsrf-token']);
  const password = () => randomBytes(24).toString('hex') + 'Aa1!';
  const oidcId = await onboard('oidc-operator@localhost.test', password(), headers);
  const email = 'entra-operator@localhost.test';
  const localPassword = password();
  const entraId = await onboard(email, localPassword, headers);
  assert.notEqual(oidcId, entraId);
  const grant = await grantAndVerifyOperator(email, localPassword, entraId, headers);
  // Only opaque IDs cross the process boundary.
  process.stdout.write([oidcId, entraId, grant.engineId, grant.assignmentId].join(' '));
} finally {
  await admin.dispose();
}
