import { expect, type Page } from '@playwright/test';

// These revocation rehearsals model installations where registration is a
// separate explicit grant. Preserve the real policy and all inventory checks.
export async function restrictFixtureRegistration(admin: Page): Promise<() => Promise<void>> {
  const path = '/api/admin/settings';
  const response = await admin.request.get(path);
  expect(response.status()).toBe(200);
  const { engineOnboardingMode: original } = await response.json();
  if (original === 'manual_allowed' || original === 'hybrid') return async () => {};
  expect(['self_service', 'hybrid_self_service']).toContain(original);
  const host = new URL(admin.url()).hostname;
  if (!['localhost', '127.0.0.1', '[::1]'].includes(host) && !host.endsWith('.local')) {
    throw new Error('Preconfigure permission-gated registration for a remote rehearsal');
  }
  const changeMode = async (engineOnboardingMode: string) => {
    const csrf = await admin.request.get('/api/csrf-token');
    const token = csrf.headers()['x-xsrf-token'];
    expect(token).toBeTruthy();
    const update = await admin.request.put(path, {
      headers: { 'X-XSRF-TOKEN': token }, data: { engineOnboardingMode },
    });
    expect(update.status()).toBe(200);
  };
  await changeMode(original === 'self_service' ? 'manual_allowed' : 'hybrid');
  return () => changeMode(original);
}
