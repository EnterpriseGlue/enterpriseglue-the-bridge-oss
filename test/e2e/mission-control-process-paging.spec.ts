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
  const rows = Array.from({ length: 107 }, (_, i) => ({
    id: `instance-${String(i + 1).padStart(3, '0')}`, state: i % 2 ? 'COMPLETED' : 'ACTIVE',
  }));
  let unavailable = false;
  const requests: { cursor?: string, limit: number, filters: Record<string, unknown> }[] = [];
  let countReads = 0;
  let releaseCount!: () => void;
  const gate = new Promise<void>(resolve => { releaseCount = resolve; });
  await page.route('**/mission-control-api/process-instances/query/count', async route => {
    const { filters } = route.request().postDataJSON();
    if (unavailable) {
      return route.fulfill({ json: { kind: 'unavailable', reason: 'timeout', countedAt: new Date().toISOString() } });
    }
    if (filters.search) {
      return route.fulfill({ json: { kind: 'unavailable', reason: 'filter', countedAt: new Date().toISOString() } });
    }
    if (filters.completed && !filters.withIncidents) {
      countReads++;
      await gate;
    }
    const count = rows.filter(row => row.id.includes(filters.search || '')).length;
    return route.fulfill({ json: { kind: 'exact', count, countedAt: new Date().toISOString() } });
  });
  await page.route('**/mission-control-api/process-instances/query', route => {
    const query = route.request().postDataJSON();
    requests.push(query);
    const matches = rows.filter(row => row.id.includes(query.filters.search || ''));
    const offset = Number(query.cursor ?? 0);
    const more = offset + query.limit < matches.length;
    return route.fulfill({ json: { items: matches.slice(offset, offset + query.limit), continuation: more ? 'more' : 'end',
      nextCursor: more ? String(offset + query.limit) : undefined } });
  });
  await page.goto(`/mission-control/processes?engineId=${engineId}`);
  await page.locator('label[for="sidebar-status-incidents"]').click();
  await page.locator('label[for="sidebar-status-completed"]').click();
  await expect(page.getByText(/Counting…/)).toBeVisible();
  const table = page.locator('table').filter({ has: page.getByRole('columnheader', { name: 'Instance ID' }) });
  const ids = table.locator('tbody tr td:nth-child(3)');
  await expect(ids).toHaveText(rows.slice(0, 50).map(row => row.id));
  await page.getByRole('button', { name: /next page/i }).click();
  await expect(ids).toHaveText(rows.slice(50, 100).map(row => row.id));
  await expect(page.getByText(/Counting…/)).toBeVisible();
  expect(countReads).toBe(1);
  await page.getByRole('button', { name: /previous page/i }).click();
  await expect(ids).toHaveText(rows.slice(0, 50).map(row => row.id));
  releaseCount();
  await expect(page.getByText('107 Process Instances', { exact: true })).toBeVisible();
  await table.locator('label[for="select-instance-001"]').click();
  await expect(page.getByText('1 of 107 Process Instances selected')).toBeVisible();
  await page.getByRole('button', { name: /next page/i }).click();
  await expect(ids).toHaveText(rows.slice(50, 100).map(row => row.id));
  expect(requests.at(-1)).toMatchObject({ cursor: '50', limit: 50, filters: { active: true, completed: true } });
  expect(countReads).toBe(1);
  await expect(table.getByRole('checkbox', { checked: true })).toHaveCount(0);
  unavailable = true;
  await page.locator('#sidebar-search').fill('instance-');
  await expect(page.getByText(/Total unavailable/)).toBeVisible();
  await expect(ids).toHaveCount(50);
  unavailable = false;
  await page.getByRole('button', { name: 'Retry count' }).click();
  await expect(page.getByText(/Narrow the filter/)).toBeVisible();
  await page.locator('#sidebar-search').fill('instance-107');
  await expect(ids).toHaveText(['instance-107']);
  expect(requests.at(-1)!.cursor).toBeUndefined();
  await expect(page.getByText('1 Process Instance', { exact: true })).toBeVisible();
  await page.locator('label[for="sidebar-status-active"]').click();
  await page.getByRole('button', { name: 'Set finished time' }).click();
  const dialog = page.getByRole('dialog', { name: 'Filter by Finished Time' });
  await expect(dialog).toBeVisible();
  await dialog.evaluate(el => Promise.all(el.getAnimations().map(a => a.finished)));
  await dialog.locator('#mc-process-modal-date-from').fill('2026-10-10');
  await dialog.locator('#mc-process-modal-date-from').press('Tab');
  await dialog.getByRole('button', { name: 'Apply' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator('#sidebar-status-active')).toBeDisabled();
  await expect.poll(() => requests.at(-1)).toMatchObject({ sortBy: 'endTime', filters: {
    active: false, completed: true, finishedAfter: expect.any(String),
  } });
  await page.getByRole('button', { name: 'Clear finished time' }).click();
  await expect(page.locator('#sidebar-status-active')).toBeEnabled();
  await expect(page.getByRole('button', { name: /next page/i })).toHaveCount(0);
});
