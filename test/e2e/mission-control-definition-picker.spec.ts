import { expect, test, type Page } from '@playwright/test';
import { MockBrowserIdentityStack } from './utils/mockIdentityStack';

const engineId = 'menu-engine';
const longName = 'International customer onboarding and enhanced due diligence for business accounts';
const longKey = 'international_customer_onboarding_enhanced_due_diligence_business_accounts';
const definitions = [
  { id: 'onboard-2', key: longKey, name: 'Former name', version: 2 },
  { id: 'onboard-12', key: longKey, name: longName, version: 12, deploymentId: 'earlier' },
  { id: 'review-2', key: 'review', name: 'Account review', version: 2 },
  { id: 'review-3', key: 'review', name: 'Account review', version: 3, deploymentId: 'later' },
  ...Array.from({ length: 40 }, (_, i) => ({
    id: `payment-${i}`, key: `payment_${i}`, name: `Payment validation ${i}`, version: 1,
  })),
];

async function openOverview(page: Page, section: string, canReadDates = true) {
  const stack = new MockBrowserIdentityStack();
  await stack.install(page, process.env.PLAYWRIGHT_BASE_URL || 'http://localhost:5173');
  const permissions = ['engine:view', 'engine:instance:view', 'engine:definition:view'];
  if (canReadDates) permissions.push('engine:deploy:view');
  await page.route('**/api/authz/me/permissions', route => route.fulfill({ json: {
    userId: 'browser-admin-user', tenantId: null, platform: ['platform:dashboard:view'], projects: [],
    engines: [{ resourceId: engineId, permissions, runtimePermissions: [] }],
    generatedAt: Date.now(), authorizationVersion: 'definition-test',
  } }));
  await page.route(/\/engines-api\/engines(?:\?.*)?$/, route => route.fulfill({ json: [{ id: engineId, name: 'Operations' }] }));
  await page.route(`**/engines-api/engines/${engineId}/deployments`, route => route.fulfill({ json: [
    { id: 'earlier', deploymentTime: '2026-05-08T10:00:00Z' },
    { id: 'later', deploymentTime: '2026-10-04T03:00:00+0200' },
  ] }));
  await page.route('**/mission-control-api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('-definitions')) return route.fulfill({ json: definitions });
    if (path.endsWith('/query')) return route.fulfill({ json: { items: [], continuation: 'end' } });
    if (path.endsWith('/query/count')) return route.fulfill({ json: { kind: 'exact', count: 0, countedAt: new Date().toISOString() } });
    if (path.endsWith('process-instances')) return route.fulfill({ json: { items: [], total: 0 } });
    if (path.endsWith('/xml')) return route.fulfill({ json: { bpmn20Xml: '', dmnXml: '' } });
    return route.fulfill({ json: [] });
  });
  await page.goto(`/mission-control/${section}?engineId=${engineId}`);
}

for (const kind of ['process', 'decision']) {
  test(`${kind} menu scrolls, sorts and selects a version without changing instance search`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openOverview(page, kind === 'process' ? 'processes' : 'decisions');
    const trigger = page.locator(`#sidebar-${kind}-filter`);
    const prefix = kind === 'process' ? '#sidebar-' : '#sidebar-decision-';
    const instanceSearch = page.locator(prefix + 'search');
    const version = page.locator(prefix + 'version-filter');
    const sidebar = page.locator('.ps-sidebar-root');
    await expect(sidebar).toHaveCSS('width', '272px');
    await instanceSearch.fill('case-123');
    const main = page.locator('#main-content');
    const before = await main.boundingBox();
    await trigger.click();
    const dialog = page.getByRole('dialog', { name: `Choose a ${kind}` });
    const search = dialog.getByRole('combobox');
    const list = dialog.getByRole('listbox');
    const options = list.getByRole('option');
    await expect(search).toBeFocused();
    await expect(options).toHaveCount(42);
    await expect(options.first()).toContainText('Account review');
    await expect(options.nth(1)).toContainText(longName);
    await expect(options.nth(1)).toContainText('v12');
    expect(await main.boundingBox()).toEqual(before);
    await list.hover();
    await page.mouse.wheel(0, 750);
    await expect.poll(() => list.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
    await expect(search).toBeInViewport();
    await dialog.getByText('Z–A', { exact: false }).click();
    await expect(options.first()).toContainText('Payment validation 39');
    await dialog.getByText('Recently deployed').click();
    await expect(options.first()).toContainText('4 Oct 2026');
    await expect(options.nth(1)).toContainText('8 May 2026');
    await search.fill('ENHANCED_DUE');
    await expect(options).toHaveCount(1);
    await search.press('ArrowDown');
    await search.press('Enter');
    await expect(dialog).toHaveCount(0);
    await expect(trigger).toBeFocused();
    await expect(trigger).toContainText(longName);
    await expect(trigger).toContainText(longKey);
    expect(await trigger.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await expect(version).toContainText('v12 (Latest)');
    await version.click();
    await page.getByRole('option', { name: 'v2', exact: true }).click();
    await expect(version).toContainText('v2');
    await trigger.click();
    await expect(search).toBeFocused();
    await expect(search).toHaveValue('ENHANCED_DUE');
    await expect(search).toHaveJSProperty('selectionStart', 0);
    await expect(search).toHaveJSProperty('selectionEnd', 'ENHANCED_DUE'.length);
    await expect(options).toHaveCount(1);
    await options.filter({ hasText: longName }).click();
    await expect(dialog).toHaveCount(0);
    await expect(version).toContainText('v2');
    await trigger.click();
    await expect(search).toBeFocused();
    await page.keyboard.type('Account review');
    await expect(search).toHaveValue('Account review');
    await expect(options).toHaveCount(1);
    await options.filter({ hasText: 'Account review' }).click();
    await expect(version).toContainText('v3 (Latest)');
    await version.click();
    await page.getByRole('option', { name: 'All versions' }).click();
    await expect(version).toContainText('All versions');
    await expect(instanceSearch).toHaveValue('case-123');
    await sidebar.getByRole('button', { name: `Clear ${kind}` }).click();
    await expect(trigger).toHaveText(`Select ${kind}`);
  });
}

test('compact filters use the rail and handle unavailable deployment dates', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 720 });
  const deploymentRequests: string[] = [];
  page.on('request', request => {
    if (request.url().endsWith('/deployments')) deploymentRequests.push(request.url());
  });
  await openOverview(page, 'processes', false);
  await expect(page.locator('.ps-sidebar-root')).toHaveCSS('width', '48px');
  await page.getByRole('button', { name: 'Open filters' }).click();
  const trigger = page.locator('#sidebar-process-filter');
  await trigger.click();
  const dialog = page.getByRole('dialog', { name: 'Choose a process' });
  await dialog.getByText('Recently deployed').click();
  await expect(dialog.getByText(/Deployment times unavailable/)).toBeVisible();
  expect(deploymentRequests).toEqual([]);
  await expect(dialog.getByRole('option').first()).toContainText('Account review');
  expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await dialog.getByRole('combobox').fill('missing name');
  await expect(dialog.getByText('No matching processes')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(trigger).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'Open filters' })).toBeFocused();
  await page.getByRole('button', { name: 'Open filters' }).click();
  await trigger.click();
  const search = dialog.getByRole('combobox');
  await expect(search).toHaveValue('missing name');
  await expect(search).toBeFocused();
  await page.keyboard.type('payment_12');
  await expect(search).toHaveValue('payment_12');
  await expect(dialog.getByRole('option')).toHaveCount(1);
});

test('process and decision menus remember independent text and reset only the active search', async ({ page }) => {
  await openOverview(page, 'processes');
  const process = page.locator('#sidebar-process-filter');
  const decision = page.locator('#sidebar-decision-filter');
  const search = page.getByRole('dialog').getByRole('combobox');
  const sidebar = page.locator('.ps-sidebar-root');
  await process.click();
  await search.fill('onboarding');
  await search.press('Escape');
  await sidebar.getByText('Decisions', { exact: true }).click();
  await decision.click();
  await expect(search).toHaveValue('');
  await search.fill('review');
  await search.press('Escape');
  await sidebar.getByText('Processes', { exact: true }).click();
  await process.click();
  await expect(search).toHaveValue('onboarding');
  await search.press('Escape');
  await sidebar.getByRole('button', { name: 'Reset' }).click();
  await process.click();
  await expect(search).toHaveValue('');
  await search.press('Escape');
  await sidebar.getByText('Decisions', { exact: true }).click();
  await decision.click();
  await expect(search).toHaveValue('review');
});

test('edits and clears evaluation time in Decisions without clearing search', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  let history = new URLSearchParams();
  page.on('request', request => {
    const url = new URL(request.url());
    if (url.pathname.endsWith('/history/decisions')) history = url.searchParams;
  });
  await openOverview(page, 'decisions');
  const search = page.locator('#sidebar-decision-search');
  await search.fill('case-123');
  await page.getByRole('button', { name: 'Set evaluation time' }).press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Filter by Evaluation Time' });
  await expect(dialog).toBeVisible();
  await dialog.evaluate(el => Promise.all(el.getAnimations().map(a => a.finished)));
  for (const [bound, date] of [['from', '2026-12-12'], ['to', '2026-12-19']]) {
    const input = dialog.locator(`#mc-decision-modal-date-${bound}`);
    await input.fill(date);
    await input.press(bound === 'from' ? 'Tab' : 'Enter');
    await expect(input).toHaveValue(date);
    await dialog.locator(`#mc-decision-modal-time-${bound}`).fill('20:48');
  }
  await dialog.getByRole('button', { name: 'Apply' }).click();
  await expect(dialog).toBeHidden();
  const edit = page.getByRole('button', { name: 'Edit evaluation time' });
  await expect(edit).toHaveAccessibleName('Edit evaluation time From 12 Dec 2026 20:48 To 19 Dec 2026 20:48');
  const [after, before] = await page.evaluate(() => [
    new Date('2026-12-12T20:48:00.000').toISOString(), new Date('2026-12-19T20:48:59.999').toISOString(),
  ]);
  await expect.poll(() => history.get('evaluatedAfter')).toBe(after);
  await expect.poll(() => history.get('evaluatedBefore')).toBe(before);
  await edit.click();
  await expect(dialog.locator('#mc-decision-modal-date-from')).toHaveValue('2026-12-12');
  await expect(dialog.locator('#mc-decision-modal-time-to')).toHaveValue('20:48');
  await dialog.getByRole('button', { name: 'Apply' }).click();
  await expect(dialog).toBeHidden();
  await page.getByRole('button', { name: 'Clear evaluation time' }).click();
  await expect(page.getByRole('button', { name: 'Set evaluation time' })).toBeVisible();
  await expect(search).toHaveValue('case-123');
  await expect.poll(() => history.get('evaluatedAfter')).toBeNull();
  await expect.poll(() => history.get('evaluatedBefore')).toBeNull();
});
