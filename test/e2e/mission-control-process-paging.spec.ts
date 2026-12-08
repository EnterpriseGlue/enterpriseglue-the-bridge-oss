import { expect, test } from '@playwright/test';
import { MockBrowserIdentityStack } from './utils/mockIdentityStack';

test('pages and searches across active and completed process instances', async ({ page }) => {
  const engineId = 'paging-engine';
  const stack = new MockBrowserIdentityStack();
  await stack.install(page, process.env.PLAYWRIGHT_BASE_URL || 'http://localhost:5173');
  await page.route('**/api/authz/me/permissions', route => route.fulfill({ json: {
    userId: 'browser-admin-user', tenantId: null, platform: ['platform:dashboard:view'], projects: [],
    engines: [{ resourceId: engineId, permissions: ['engine:view', 'engine:instance:view', 'engine:definition:view'], runtimePermissions: [] }],
    generatedAt: Date.now(), authorizationVersion: 'paging-test',
  } }));
  await page.route(/\/engines-api\/engines(?:\?.*)?$/, route => route.fulfill({ json: [{ id: engineId, name: 'Paging engine' }] }));
  await page.route(/\/mission-control-api\/process-definitions\?/, route => route.fulfill({ json: [] }));
  await page.addInitScript(() => localStorage.setItem('mission-control-process-filters', JSON.stringify({
    state: { selectedStates: [{ id: 'active', label: 'Active' }, { id: 'completed', label: 'Completed' }] }, version: 0,
  })));
  const rows = Array.from({ length: 107 }, (_, i) => ({
    id: `instance-${String(i + 1).padStart(3, '0')}`, state: i % 2 ? 'COMPLETED' : 'ACTIVE',
  }));
  const requests: URLSearchParams[] = [];
  await page.route(/\/mission-control-api\/process-instances\?/, route => {
    const query = new URL(route.request().url()).searchParams;
    requests.push(query);
    const matches = rows.filter(row => row.id.includes(query.get('search') || ''));
    const offset = Number(query.get('firstResult'));
    return route.fulfill({ json: { items: matches.slice(offset, offset + Number(query.get('maxResults'))), total: matches.length } });
  });
  await page.goto(`/mission-control/processes?engineId=${engineId}`);
  await expect(page.getByText('107 Process Instances', { exact: true })).toBeVisible();
  const table = page.locator('table').filter({ has: page.getByRole('columnheader', { name: 'Instance ID' }) });
  const ids = table.locator('tbody tr td:nth-child(3)');
  await expect(ids).toHaveText(rows.slice(0, 50).map(row => row.id));
  await table.locator('label[for="select-instance-001"]').click();
  await expect(page.getByText('1 of 107 Process Instances selected')).toBeVisible();
  await page.getByRole('button', { name: /next page/i }).click();
  await expect(ids).toHaveText(rows.slice(50, 100).map(row => row.id));
  expect(Object.fromEntries(requests.at(-1)!)).toMatchObject({ firstResult: '50', maxResults: '50', active: 'true', completed: 'true', includeTotal: 'true' });
  await expect(table.getByRole('checkbox', { checked: true })).toHaveCount(0);
  await page.locator('#sidebar-search').fill('instance-107');
  await expect(ids).toHaveText(['instance-107']);
  expect(requests.at(-1)!.get('firstResult')).toBe('0');
  await expect(page.getByRole('button', { name: /next page/i })).toHaveCount(0);
});
