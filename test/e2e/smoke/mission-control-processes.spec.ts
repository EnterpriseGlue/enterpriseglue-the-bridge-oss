import { test, expect, type Page } from '@playwright/test';
import { hasE2ECredentials } from '../utils/credentials';
import { loginForMissionControl } from '../utils/missionControlLogin';
import { getMockProcessFixture } from '../utils/mockCamundaFixture';
import { monitorBrowserDiagnostics } from '../utils/browserDiagnostics';

const shouldSkip = !hasE2ECredentials();
const requireMock = process.env.E2E_REQUIRE_MISSION_CONTROL_MOCK === 'true';

async function waitForJsonResponse(page: Page, pathFragment: string, method = 'GET') {
  const response = await page.waitForResponse((candidate) => {
    return candidate.request().method() === method && new URL(candidate.url()).pathname.endsWith(pathFragment);
  });
  expect(response.status()).toBe(200);
  return response.json();
}

async function expectMissionControlState(page: Page, expected: RegExp) {
  await expect(page).toHaveURL(/\/mission-control\/processes/);
  await expect
    .poll(async () => {
      const bodyText = (await page.locator('body').innerText()).replace(/\s+/g, ' ');
      if (requireMock) {
        return expected.test(bodyText) && !/Access Denied|No Active Engine|Failed to load/i.test(bodyText);
      }
      return (
        expected.test(bodyText)
        || /Access Denied|No Active Engine|Failed to load/i.test(bodyText)
      );
    })
    .toBe(true);
}

test.describe('Smoke: Mission Control processes', () => {
  test.skip(shouldSkip, 'E2E_USER/E2E_PASSWORD not set');

  test('processes list loads @smoke @mission-control', async ({ page }) => {
    const fixture = requireMock ? await getMockProcessFixture() : null;
    await loginForMissionControl(page);
    const diagnostics = monitorBrowserDiagnostics(page);
    const definitionsPromise = requireMock
      ? waitForJsonResponse(page, '/mission-control-api/process-definitions')
      : Promise.resolve(null);
    const instancesPromise = requireMock
      ? waitForJsonResponse(page, '/mission-control-api/process-instances/query', 'POST')
      : Promise.resolve(null);

    let countReads = 0;
    page.on('request', request => {
      if (new URL(request.url()).pathname.endsWith('/process-instances/query/count')) countReads++;
    });
    await page.goto('/mission-control/processes');
    const [definitions, instances] = await Promise.all([definitionsPromise, instancesPromise]);
    if (requireMock) {
      expect(Array.isArray(definitions)).toBe(true);
      expect(Array.isArray(instances.items)).toBe(true);
      expect(instances.items.length).toBeLessThanOrEqual(50);
      expect(instances.items.length).toBeGreaterThan(0);
      expect(['end', 'more', 'unknown']).toContain(instances.continuation);
      expect(countReads).toBe(0);
      if (instances.coverage === 'liveOnly') {
        await expect(page.getByText(/Live only · History unavailable/)).toBeVisible();
        await expect(page.getByRole('button', { name: 'Calculate total' })).toHaveCount(0);
      } else if (instances.continuation === 'end') {
        await expect(page.getByText(`1–${instances.items.length} of ${instances.items.length}`, { exact: true })).toBeVisible();
      } else {
        const countPromise = page.waitForResponse(response => response.status() === 200 &&
          response.request().method() === 'POST' && new URL(response.url()).pathname.endsWith('/process-instances/query/count'));
        await page.getByRole('button', { name: 'Calculate total' }).click();
        const total = await (await countPromise).json();
        expect(['exact', 'observed']).toContain(total.kind);
        expect(total.count).toBeGreaterThanOrEqual(instances.items.length);
        expect(countReads).toBeGreaterThanOrEqual(2);
      }
      expect(definitions.some((definition: any) => {
        return definition?.key === fixture?.listProcessDefinitionKey && definition?.name === fixture?.listProcessDefinitionName;
      })).toBe(true);
    }
    await expectMissionControlState(page, requireMock && fixture?.listProcessDefinitionName
      ? new RegExp(`Processes|${fixture.listProcessDefinitionName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'i')
      : /To view a diagram|Process Instances|Processes/i);
    await diagnostics.expectClean('Mission Control process overview');
    diagnostics.dispose();
  });
});
