import { expect, test } from '@playwright/test';
import { monitorBrowserDiagnostics } from '../utils/browserDiagnostics';
import { hasE2ECredentials } from '../utils/credentials';
import { loginForMissionControl } from '../utils/missionControlLogin';

const shouldSkip = !hasE2ECredentials();

test.describe('Smoke: Mission Control engine health', () => {
  test.skip(shouldSkip, 'E2E_USER/E2E_PASSWORD not set');

  test('engine inventory and repeated health polling stay valid @smoke @mission-control', async ({ page }) => {
    await loginForMissionControl(page);
    const diagnostics = monitorBrowserDiagnostics(page);
    const inventoryResponse = page.waitForResponse((response) => (
      response.request().method() === 'GET'
      && /\/engines-api\/engines(?:\?|$)/.test(response.url())
    ));
    const healthResponse = page.waitForResponse((response) => (
      response.request().method() === 'GET'
      && /\/engines-api\/engines\/[^/]+\/health(?:\?|$)/.test(response.url())
    ));

    await page.goto('/t/default/engines');
    await expect(page.getByRole('heading', { name: 'Engines', exact: true })).toBeVisible();
    expect((await inventoryResponse).status()).toBe(200);
    const firstHealthResponse = await healthResponse;
    expect(firstHealthResponse.status()).toBe(200);
    expect(Number.isSafeInteger((await firstHealthResponse.json()).checkedAt)).toBe(true);
    for (let poll = 0; poll < 2; poll += 1) {
      const response = await page.request.get(firstHealthResponse.url());
      expect(response.status(), `engine health poll ${poll + 2}`).toBe(200);
      expect(Number.isSafeInteger((await response.json()).checkedAt)).toBe(true);
    }
    await expect(page.getByText(/Connected|Disconnected|Unknown/).first()).toBeVisible();

    await page.waitForTimeout(2_000);
    await diagnostics.expectClean('Mission Control engine health polling');
    diagnostics.dispose();
  });
});
