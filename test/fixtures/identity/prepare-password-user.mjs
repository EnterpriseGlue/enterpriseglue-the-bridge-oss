import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { request } from '@playwright/test';

// Only the disposable TLS stack creates these users. Return just the account
// ID so every browser journey can prove it reused the original account.
const fixture = parseEnv(readFileSync(process.argv[2], 'utf8'));
const baseURL = new URL(fixture.FRONTEND_URL);
assert.equal(baseURL.protocol, 'https:');
assert.equal(baseURL.hostname, 'localhost');
const username = process.argv[3];
assert.ok(['oidc-operator', 'entra-operator'].includes(username));
const admin = await request.newContext({ baseURL: baseURL.origin });
const user = await request.newContext({ baseURL: baseURL.origin });
try {
  const login = await admin.post('/api/auth/recovery/login', { data: {
    email: fixture.ADMIN_EMAIL, password: fixture.ADMIN_PASSWORD,
  } });
  assert.equal(login.status(), 200, 'Sign in as the disposable administrator');
  const csrf = await admin.get('/api/csrf-token');
  const created = await admin.post('/api/users', {
    headers: { 'x-xsrf-token': csrf.headers()['x-xsrf-token'] },
    data: { email: `${username}@localhost.test`, sendEmail: false },
  });
  assert.equal(created.status(), 201, 'Invite the password user');
  const { user: account, inviteUrl, oneTimePassword } = await created.json();
  const token = new URL(inviteUrl).pathname.split('/').pop();
  const verified = await user.post(`/api/invitations/${token}/verify-otp`, { data: { oneTimePassword } });
  assert.equal(verified.status(), 200, 'Verify the invitation');
  const completed = await user.post('/api/auth/complete-onboarding', { data: {
    firstName: 'Local', lastName: 'Operator', newPassword: randomBytes(24).toString('hex') + 'Aa1!',
  } });
  assert.equal(completed.status(), 200, 'Set the local password');
  const { user: onboarded } = await completed.json();
  assert.ok(account.id);
  assert.equal(onboarded.id, account.id);
  assert.equal(onboarded.isEmailVerified, true);
  process.stdout.write(account.id);
} finally {
  await Promise.all([admin.dispose(), user.dispose()]);
}
