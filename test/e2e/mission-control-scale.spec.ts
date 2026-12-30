import { expect, test } from '@playwright/test';
import { getE2ECredentials, getE2ESeedData } from './utils/credentials';

// The seeded engine must point at the local legacy Operaton scale fixture.
// This is an opt-in browser qualification, separate from the mock smoke lane.
if (process.env.EG_HISTORY_SCALE_BROWSER === 'true') {
  test('browses mixed and finished history through the authenticated host', async ({ page }) => {
    expect(process.env.E2E_CAMUNDA_BASE_URL).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/engine-rest$/);
    const { email, password } = getE2ECredentials();
    const { engineId } = getE2ESeedData();
    expect(engineId).toBeTruthy();
    await page.goto('/login');
    await page.getByLabel(/email/i).fill(email!);
    await page.getByLabel('Password', { exact: true }).fill(password!);
    await page.getByRole('button', { name: 'Log in', exact: true }).click();
    await expect(page.getByRole('heading', { name: /dashboard/i })).toBeVisible();
    const definitions = page.waitForResponse(response => new URL(response.url()).pathname.endsWith('/process-definitions'));
    await page.goto('/mission-control/processes?engineId=' + encodeURIComponent(engineId!));
    const list = await definitions;
    expect(list.status()).toBe(200);
    expect(await list.json()).toEqual(expect.arrayContaining([expect.objectContaining({ key: 'ScaleOrders' })]));
    await page.locator('#sidebar-process-filter').click();
    await expect(page.getByRole('option', { name: /ScaleOrders/ })).toBeVisible();
    await page.keyboard.press('Escape');
    const query = () => page.waitForResponse(response => {
      if (!new URL(response.url()).pathname.endsWith('/process-instances/query')) return false;
      const body = response.request().postDataJSON();
      return body.engineId === engineId && body.filters.completed;
    });
    const first = query();
    await page.locator('label[for="sidebar-status-completed"]').click();
    const result = await first;
    expect(result.status()).toBe(200);
    const body = await result.json();
    expect(body.items).toHaveLength(50);
    expect(body.items.some((r: any) => r.state === 'SUSPENDED' && r.hasIncident)).toBe(true);
    expect(body.items.some((r: any) => r.state === 'COMPLETED')).toBe(true);
    const ids = new Set(body.items.map((row: any) => row.id));
    expect(ids.has('scale-000000001')).toBe(false);
    expect(ids.has('scale-000000002')).toBe(true);
    const rendered = page.locator('table').filter({ has: page.getByRole('columnheader', { name: 'Instance ID' }) }).locator('tbody tr');
    await expect(rendered).toHaveCount(50);
    const next = query();
    await page.getByRole('button', { name: 'Next page' }).click();
    const second = await next;
    expect(second.status()).toBe(200);
    const pageTwo = await second.json();
    expect(pageTwo.items).toHaveLength(50);
    expect(new Set([...ids, ...pageTwo.items.map((row: any) => row.id)]).size).toBe(100);
    await expect(rendered).toHaveCount(50);
    await page.locator('label[for="sidebar-status-incidents"]').click();
    const history = page.waitForResponse(response => {
      if (!new URL(response.url()).pathname.endsWith('/process-instances/query')) return false;
      const { filters } = response.request().postDataJSON();
      return filters.completed && !filters.active && !filters.withIncidents;
    });
    await page.locator('label[for="sidebar-status-active"]').click();
    const finished = await history;
    expect(finished.status()).toBe(200);
    const completed = (await finished.json()).items;
    expect(completed).toHaveLength(50);
    expect(completed.every((row: any) => row.state === 'COMPLETED')).toBe(true);
    await expect(rendered).toHaveCount(50);
    await expect(page.getByText('Could not load process instances')).toHaveCount(0);
  });
}
