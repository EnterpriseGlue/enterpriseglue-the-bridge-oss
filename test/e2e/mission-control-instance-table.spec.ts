import { expect, test } from '@playwright/test';
import { MockBrowserIdentityStack } from './utils/mockIdentityStack';

test('keeps process rows compact and exposes full names and identifiers', async ({ page, baseURL, browserName }) => {
  const engineId = 'table-engine';
  const name = 'International business account onboarding and compliance review';
  const parent = 'c5527e50-1758-45af-9844-aa13978110d7';
  const items = [
    {
      id: 'ACC-2026-10481', state: 'COMPLETED', processDefinitionName: name, version: 12,
      superProcessInstanceId: parent, startTime: '2026-12-18T08:37:23Z', endTime: '2026-12-18T08:55:16Z',
    },
    { id: 'ACC-2026-10480', state: 'ACTIVE', processDefinitionName: 'Invoice' },
  ];

  await page.setViewportSize({ width: 1440, height: 900 });
  await new MockBrowserIdentityStack().install(page, baseURL || 'http://localhost:5173');
  await page.route('**/api/authz/me/permissions', route => route.fulfill({ json: {
    userId: 'browser-admin-user', tenantId: null, platform: ['platform:dashboard:view'], projects: [],
    engines: [{ resourceId: engineId, permissions: ['engine:view', 'engine:instance:view', 'engine:definition:view'], runtimePermissions: [] }],
    generatedAt: Date.now(), authorizationVersion: 'instance-table',
  } }));
  await page.route(/\/engines-api\/engines(?:\?.*)?$/, route => route.fulfill({ json: [{ id: engineId, name: 'Operations' }] }));
  await page.route('**/mission-control-api/**', route => route.fulfill({
    json: new URL(route.request().url()).pathname.endsWith('/process-instances/query') ? { items, continuation: 'end' }
      : route.request().url().endsWith('/query/count') ? { kind: 'exact', count: items.length, countedAt: new Date().toISOString() } : [],
  }));
  await page.goto(`/mission-control/processes?engineId=${engineId}`);
  const table = page.locator('table').filter({ has: page.getByRole('columnheader', { name: 'Instance ID' }) });
  const rows = table.locator('tbody tr');
  await expect(rows).toHaveCount(2);
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  const label = rows.first().locator('[tabindex="0"]').filter({ hasText: name });
  const tooltip = page.getByRole('tooltip', { name });
  await label.hover();
  await expect(tooltip).toBeVisible();
  await page.mouse.move(20, 20);
  await expect(tooltip).toBeHidden();
  await label.focus();
  await expect(tooltip).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(tooltip).toBeHidden();
  await expect(rows.last().getByText('Invoice')).not.toHaveAttribute('tabindex', '0');

  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: (value: string) => { document.body.dataset.copied = value; } },
    });
  });
  // By default macOS WebKit uses Option+Tab to include buttons in keyboard navigation.
  const nextControl = browserName === 'webkit' && process.platform === 'darwin' ? 'Alt+Tab' : 'Tab';
  for (const id of [items[0].id, parent]) {
    const link = rows.first().getByTitle(id, { exact: true });
    await link.focus();
    await page.keyboard.press(nextControl);
    const copy = rows.first().getByRole('button', { name: 'Copy to clipboard' }).and(page.locator(':focus'));
    await expect(copy).toHaveCSS('opacity', '1');
    await copy.press('Enter');
    await expect(page.locator('body')).toHaveAttribute('data-copied', id);
  }

  for (const width of [1440, 1280, 720]) {
    await page.setViewportSize({ width, height: 900 });
    await expect.poll(() => rows.evaluateAll(elements => elements.map(row => row.getBoundingClientRect().height))).toEqual([32, 32]);
    await expect(rows.first().getByTitle(items[0].id)).toHaveCSS('white-space', 'nowrap');
    const dates = rows.first().locator('time');
    await expect(dates).toHaveCount(2);
    expect(await dates.evaluateAll(nodes => nodes.every(date => {
      const cell = date.closest('td')!;
      const lineHeight = parseFloat(getComputedStyle(cell).lineHeight);
      return date.getBoundingClientRect().height <= lineHeight && cell.scrollWidth <= cell.clientWidth;
    }))).toBe(true);
    expect(await rows.first().locator('button[title]').evaluateAll(nodes =>
      nodes.every(node => node.scrollWidth <= node.clientWidth))).toBe(true);
    const scroll = await table.evaluate(element => {
      const viewport = element.parentElement!;
      viewport.scrollLeft = viewport.scrollWidth;
      return { table: viewport.scrollLeft > 0, page: document.documentElement.scrollWidth > window.innerWidth };
    });
    expect(scroll).toEqual({ table: width === 720, page: false });
  }
});
