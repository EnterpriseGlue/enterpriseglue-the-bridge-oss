import { expect, test } from '@playwright/test';
import { monitorBrowserDiagnostics } from './utils/browserDiagnostics';
import { MockBrowserIdentityStack } from './utils/mockIdentityStack';

const engineId = 'paging-engine';

test.beforeEach(async ({ page }) => {
  const stack = new MockBrowserIdentityStack();
  await stack.install(page, process.env.PLAYWRIGHT_BASE_URL || 'http://localhost:5173');
  await page.route('**/api/authz/me/permissions', route => route.fulfill({ json: {
    userId: 'browser-admin-user', tenantId: null, platform: ['platform:dashboard:view'], projects: [],
    engines: [{ resourceId: engineId, permissions: ['engine:view', 'engine:instance:view', 'engine:definition:view'], runtimePermissions: [] }],
    generatedAt: Date.now(), authorizationVersion: 'paging-test',
  } }));
  await page.route(/\/engines-api\/engines(?:\?.*)?$/, route => route.fulfill({ json: [{ id: engineId, name: 'Paging engine' }] }));
});

test('recovers from a gateway error, a list timeout and a stale cursor without losing filters', async ({ page }, testInfo) => {
  // Keep the entire status filter in view while selecting Completed.
  await page.setViewportSize({ width: 1440, height: 1100 });
  const diagnostics = monitorBrowserDiagnostics(page);
  const requests: { cursor?: string, filters: Record<string, unknown> }[] = [];
  const definition = { id: 'order:1:demo', key: 'order', name: 'Order processing', version: 1 };
  await page.route(/\/mission-control-api\/process-definitions\?/, route => route.fulfill({ json: [definition] }));
  let countReads = 0;
  await page.route('**/mission-control-api/process-instances/query/count', route => {
    countReads++;
    return route.fulfill({ json: { kind: 'exact', count: 51, countedAt: new Date().toISOString() } });
  });
  await page.route('**/mission-control-api/process-instances/query', route => {
    const query = route.request().postDataJSON();
    requests.push(query);
    if (requests.length === 1) return route.fulfill({
      status: 502, contentType: 'text/html', body: '<html><body>Private gateway details</body></html>',
    });
    if (requests.length === 2 || (query.cursor && !requests.at(-2)?.cursor)) return route.fulfill({
      status: 504, json: { code: 'browse_timeout', error: 'The engine took too long. Try a narrower time range.' },
    });
    if (query.cursor) return route.fulfill({
      status: 409, json: { code: 'cursor_stale', error: 'Results changed. Refresh the list.' },
    });
    return route.fulfill({ json: {
      items: Array.from({ length: 50 }, (_, i) => ({
        id: `order-${i + 1}`, state: 'ACTIVE', processDefinitionId: definition.id, processDefinitionKey: definition.key,
        processDefinitionName: definition.name, version: 1, startTime: new Date(Date.UTC(2026, 11, 18, 8, 59 - i)).toISOString(),
      })),
      continuation: 'more', nextCursor: 'page-two',
    } });
  });

  await page.goto(`/t/default/mission-control/processes?engineId=${engineId}`);
  const retry = page.getByRole('button', { name: 'Try again', exact: true });
  const refresh = page.getByRole('button', { name: 'Refresh list' });
  const pagination = page.getByRole('navigation', { name: 'Process instance pages' });
  const first = page.getByRole('cell', { name: 'order-1', exact: true });
  await expect(page.getByRole('alert', { name: 'Could not load process instances' })).toContainText('HTTP 502');
  await expect(page.locator('body')).not.toContainText('Private gateway details');
  await retry.click();
  const timeout = page.getByRole('alert', { name: 'The engine took too long to respond' });
  await expect(timeout).toContainText('shorter time range');
  await retry.press('Escape');
  await expect(retry).toBeVisible();
  await retry.press('Enter');
  await expect(first).toBeVisible();
  await expect(retry).toHaveCount(0);
  expect(requests[1]).toEqual(requests[0]);
  expect(requests[2]).toEqual(requests[0]);

  await page.locator('label[for="sidebar-status-completed"]').click();
  await expect.poll(() => requests.at(-1)?.filters.completed).toBe(true);
  await page.getByRole('button', { name: /next page/i }).click();
  await expect(timeout).toBeVisible();
  await expect(pagination).toHaveCount(0);
  await retry.click();
  const outdated = page.getByRole('alert', { name: 'This page of results is out of date' });
  await expect(outdated).toContainText('first page with your filters unchanged');
  await expect(pagination).toHaveCount(0);
  await expect(page.getByRole('columnheader', { name: 'Instance ID' })).toHaveCount(0);
  await expect(refresh).toBeInViewport();
  expect(requests.at(-1)).toEqual(requests.at(-2));
  expect(requests.at(-1)?.cursor).toBe('page-two');
  const resize = async (width: number, height: number) => {
    await page.setViewportSize({ width, height });
    // Let the sidebar finish expanding or collapsing before measuring the panes.
    await page.evaluate(async () => {
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      await Promise.allSettled(document.getAnimations()
        .filter(animation => animation.effect?.getTiming().iterations !== Infinity)
        .map(animation => animation.finished));
    });
  };
  for (const [width, height] of [[1440, 900], [720, 450], [390, 844]]) {
    await resize(width, height);
    await expect(refresh).toBeInViewport({ ratio: 1 });
    await expect(outdated).toBeInViewport({ ratio: 1 });
    if (testInfo.project.name === 'chromium') {
      const suffix = width === 1440 ? '' : `-${width}`;
      await page.screenshot({ path: testInfo.outputPath(`process-instances-stale${suffix}.png`), animations: 'disabled' });
    }
  }
  await resize(1440, 900);
  await refresh.press('Enter');
  await expect(first).toBeVisible();
  await expect(refresh).toHaveCount(0);
  await expect(pagination).toBeVisible();
  expect(requests.at(-1)?.cursor).toBeUndefined();
  expect(requests.at(-1)?.filters).toEqual(requests.at(-2)?.filters);
  await expect(page.locator('#sidebar-status-completed')).toBeChecked();
  await expect(page.getByRole('button', { name: 'Calculate total' })).toBeVisible();
  expect(countReads).toBe(0);
  if (testInfo.project.name === 'chromium') {
    await page.screenshot({ path: testInfo.outputPath('process-instances-refreshed.png'), animations: 'disabled' });
  }
  await expect(page.locator('body')).not.toContainText('Unexpected Application Error');
  // Only the deliberately failed list requests may generate diagnostics.
  const entries = diagnostics.current();
  const queryUrl = new URL('/t/default/mission-control-api/process-instances/query', page.url()).href;
  expect(entries.filter(entry => entry.kind === 'http')).toEqual([
    { kind: 'http', url: queryUrl, message: expect.stringMatching(/^POST HTTP 502\b/) },
    { kind: 'http', url: queryUrl, message: expect.stringMatching(/^POST HTTP 504\b/) },
    { kind: 'http', url: queryUrl, message: expect.stringMatching(/^POST HTTP 504\b/) },
    { kind: 'http', url: queryUrl, message: expect.stringMatching(/^POST HTTP 409\b/) },
  ]);
  for (const entry of entries.filter(entry => entry.kind !== 'http')) {
    expect(entry).toMatchObject({
      kind: 'console', url: queryUrl,
      message: expect.stringMatching(/^error: Failed to load resource: the server responded with a status of (502|504|409)\b/),
    });
  }
});

test('pages and searches across active and completed process instances', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const diagnostics = monitorBrowserDiagnostics(page);
  const definition = { id: 'order:1:demo', key: 'order', name: 'Order processing', version: 1 };
  await page.route(/\/mission-control-api\/process-definitions\?/, route => route.fulfill({ json: [definition] }));
  const rows = Array.from({ length: 107 }, (_, i) => ({
    id: `instance-${String(i + 1).padStart(3, '0')}`, state: i % 2 ? 'COMPLETED' : 'ACTIVE',
    processDefinitionId: definition.id, processDefinitionKey: definition.key, processDefinitionName: definition.name,
    version: 1, startTime: new Date(Date.UTC(2026, 11, 18, 8, 59 - i)).toISOString(),
    endTime: i % 2 ? new Date(Date.UTC(2026, 11, 18, 9, 9 - i)).toISOString() : undefined,
  }));
  let unavailable: 'budget' | 'timeout' | undefined;
  const requests: { cursor?: string, limit: number, filters: Record<string, unknown> }[] = [];
  let countReads = 0;
  let polls = 0;
  const job = '1c6724c6-571b-4b1f-950a-693a89bfd090';
  let releaseCount!: () => void;
  const gate = new Promise<void>(resolve => { releaseCount = resolve; });
  await page.route('**/mission-control-api/process-instances/query/count', async route => {
    const { filters, background, jobId } = route.request().postDataJSON();
    expect(background).toBe(true);
    if (jobId) {
      expect(jobId).toBe(job);
      polls++;
    } else countReads++;
    if (unavailable) {
      return route.fulfill({ json: { kind: 'unavailable', reason: unavailable, countedAt: new Date().toISOString() } });
    }
    if (filters.search) {
      return route.fulfill({ json: { kind: 'unavailable', reason: 'filter', countedAt: new Date().toISOString() } });
    }
    if (filters.completed && !filters.withIncidents) {
      if (!jobId) return route.fulfill({ status: 202, json: { kind: 'pending', jobId: job } });
      await gate;
    }
    const count = rows.filter(row => row.id.includes(filters.search || '')).length;
    const kind = filters.withIncidents ? 'observed' : 'exact';
    return route.fulfill({ json: { kind, count, countedAt: new Date().toISOString() } });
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
  const table = page.locator('table').filter({ has: page.getByRole('columnheader', { name: 'Instance ID' }) });
  const ids = table.locator('tbody tr td:nth-child(3)');
  await expect(ids).toHaveText(rows.slice(0, 50).map(row => row.id));
  const calculate = page.getByRole('button', { name: 'Calculate total' });
  await expect(calculate).toBeInViewport();
  expect(countReads).toBe(0);
  await page.getByRole('button', { name: /next page/i }).click();
  await expect(ids).toHaveText(rows.slice(50, 100).map(row => row.id));
  await page.getByRole('button', { name: /previous page/i }).click();
  await expect(ids).toHaveText(rows.slice(0, 50).map(row => row.id));
  expect(countReads).toBe(0);
  await calculate.press('Enter');
  await expect(page.getByText(/Counting…/)).toBeVisible();
  if (testInfo.project.name === 'chromium') {
    await page.screenshot({ path: testInfo.outputPath('process-instances-counting.png'), animations: 'disabled' });
  }
  await page.getByRole('button', { name: /next page/i }).click();
  await expect(ids).toHaveText(rows.slice(50, 100).map(row => row.id));
  await expect(page.getByText(/Counting…/)).toBeVisible();
  expect(countReads).toBe(1);
  await page.getByRole('button', { name: /previous page/i }).click();
  await expect(ids).toHaveText(rows.slice(0, 50).map(row => row.id));
  releaseCount();
  await expect(page.getByText('107 Process Instances', { exact: true })).toBeVisible();
  await expect(page.getByText(/1–50 of 107 · Counted at/)).toBeVisible();
  expect(polls).toBe(1);
  if (testInfo.project.name === 'chromium') {
    await page.screenshot({ path: testInfo.outputPath('process-instances-total.png'), animations: 'disabled' });
  }
  await table.locator('label[for="select-instance-001"]').click();
  await expect(page.getByText('1 of 107 Process Instances selected')).toBeVisible();
  await page.getByRole('button', { name: /next page/i }).click();
  await expect(ids).toHaveText(rows.slice(50, 100).map(row => row.id));
  expect(requests.at(-1)).toMatchObject({ cursor: '50', limit: 50, filters: { active: true, completed: true } });
  expect(countReads).toBe(1);
  await expect(table.getByRole('checkbox', { checked: true })).toHaveCount(0);
  unavailable = 'budget';
  await page.locator('label[for="sidebar-status-incidents"]').click();
  await expect(calculate).toBeVisible();
  expect(countReads).toBe(1);
  await calculate.click();
  await expect(page.getByText(/Total unavailable/)).toBeVisible();
  await expect(ids).toHaveCount(50);
  const retry = page.getByRole('button', { name: 'Retry count' });
  await expect(retry).toBeInViewport();
  if (testInfo.project.name === 'chromium') {
    await page.screenshot({ path: testInfo.outputPath('process-instances-retry.png'), animations: 'disabled' });
  }
  unavailable = 'timeout';
  await retry.click();
  await expect.poll(() => countReads).toBe(3);
  await expect(retry).toBeVisible();
  unavailable = undefined;
  await retry.click();
  await expect(page.getByText(/Last measured 107 at/)).toBeVisible();
  await page.locator('label[for="sidebar-status-incidents"]').click();
  await page.locator('#sidebar-search').fill('instance-');
  await expect(page.getByText(/Narrow the filter/)).toBeVisible();
  await expect(calculate).toHaveCount(0);
  await page.locator('#sidebar-search').fill('instance-107');
  await expect(ids).toHaveText(['instance-107']);
  expect(requests.at(-1)!.cursor).toBeUndefined();
  await expect(page.getByText('1 Process Instance', { exact: true })).toBeVisible();
  expect(countReads).toBe(4);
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
  expect(countReads).toBe(4);
  await diagnostics.expectClean('Mission Control paging and totals');
  diagnostics.dispose();
});
