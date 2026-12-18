import { test, expect, type Page } from '@playwright/test'
import { MockBrowserIdentityStack } from './utils/mockIdentityStack'
import { monitorBrowserDiagnostics } from './utils/browserDiagnostics'

const engineId = 'cleanup-engine'
const base = '/mission-control/history-cleanup?engineId=' + engineId

async function install(page: Page, mode: 'dedicated' | 'shared' = 'dedicated') {
  const diagnostics = monitorBrowserDiagnostics(page)
  const stack = new MockBrowserIdentityStack()
  await stack.install(page, process.env.PLAYWRIGHT_BASE_URL || 'http://localhost:5173')
  await page.route('**/api/authz/me/permissions', route => route.fulfill({ json: {
    userId: 'browser-admin-user', tenantId: null, platform: ['platform:dashboard:view'], projects: [],
    engines: [{ resourceId: engineId, permissions: ['engine:view', 'engine:edit', 'engine:instance:view'], runtimePermissions: [] }],
    generatedAt: Date.now(), authorizationVersion: 'cleanup-test',
  } }))
  await page.route(/\/engines-api\/engines(?:\?.*)?$/, route => route.fulfill({ json: [{
    id: engineId, name: 'Invoice processing', tenancyMode: mode, type: 'operaton',
    tenantResolutionStatus: 'ready', runtimeAccessScope: 'engine_wide',
  }, { id: 'outside', name: 'Restricted engine', type: 'camunda7' }] }))
  const requests: URLSearchParams[] = []
  await page.route(/\/mission-control-api\/history-cleanup\?/, route => {
    const query = new URL(route.request().url()).searchParams
    requests.push(query)
    const invoice = { key: 'invoice', name: 'Invoice receipt', version: 2, tenantId: null,
      ttlDays: 30, finished: 632, cleanable: 73 }
    return route.fulfill({ json: {
      engineId, observedAt: '2026-12-17T17:00:00Z',
      window: { enabled: true, start: '2026-12-18T02:00:00Z', end: '2026-12-18T04:00:00Z' },
      jobs: [{ id: 'cleanup-01', dueDate: '2026-12-18T02:00:00Z', retries: 3, suspended: false, hasException: false }],
      metrics: { start: '2026-12-17T00:00:00Z', processes: 328, decisions: 52, batches: null },
      inventory: {
        process: [...Array.from({ length: 5 }, (_, i) => ({ ...invoice, name: i ? 'Invoice ' + i : invoice.name,
          definitionId: 'inv-' + i })), { ...invoice, name: 'Archived invoice', definitionId: 'inv-old', version: 1, ttlDays: null }],
        decision: [{ ...invoice, key: 'approver', name: 'Assign approver', definitionId: 'dec' }],
        batch: null,
      },
    } })
  })
  return { diagnostics, requests }
}

test('shows read-only retention, worker state and keyboard engine switching', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const { diagnostics, requests } = await install(page)
  await page.goto(base)
  await expect(page.getByRole('heading', { name: 'History cleanup' })).toBeVisible()
  const redundantPreloads = await page.evaluate(() => {
    const scripts = new Set(Array.from(document.scripts, script => script.src))
    return Array.from(document.querySelectorAll<HTMLLinkElement>('link[rel="modulepreload"]'), link => link.href)
      .filter(url => scripts.has(url))
  })
  expect(redundantPreloads).toEqual([])
  await expect(page.getByRole('cell', { name: 'Invoice receipt', exact: true })).toBeVisible()
  await expect(page.getByRole('cell', { name: '30 days' }).first()).toBeVisible()
  await expect(page.getByRole('button', { name: 'Review cleanup' })).toHaveCount(0)
  await expect(page.locator('.hc-summary').getByText('Unavailable', { exact: true })).toBeVisible()
  const tab = (name: string) => page.getByRole('tab', { name }).click()
  await tab('Cleanup jobs')
  await expect(page.getByText('cleanup-01')).toBeVisible()
  await tab('Eligible history')
  await page.evaluate(() => document.fonts.ready)
  await page.screenshot({ path: testInfo.outputPath('history-cleanup.png') })
  const selector = page.getByRole('combobox', { name: 'Engine', exact: true })
  await selector.focus()
  await page.keyboard.press('Enter')
  await page.getByRole('option', { name: 'Restricted engine' }).click()
  await expect(page.getByText('History cleanup access denied')).toBeVisible()
  await expect(page.getByRole('cell', { name: 'Invoice receipt', exact: true })).toHaveCount(0)
  await selector.click()
  await page.getByRole('option', { name: 'Invoice processing' }).click()
  await expect(page.getByRole('cell', { name: 'Invoice receipt', exact: true })).toBeVisible()
  expect(requests.every(query => query.get('engineId') === engineId)).toBe(true)
  await diagnostics.expectClean('Engine switching')
})

test('pages results and preserves decision filters across metric periods', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1100 })
  const { diagnostics, requests } = await install(page)
  await page.goto(base)
  const tab = (name: string) => page.getByRole('tab', { name }).click()
  await page.getByRole('button', { name: /Next page/i }).click()
  await expect(page.getByRole('cell', { name: 'Archived invoice', exact: true })).toBeVisible()
  await expect(page.getByRole('cell', { name: 'Not set', exact: true })).toBeVisible()
  const select = async (label: string, value: string) => {
    await page.getByRole('combobox', { name: label }).click()
    await page.getByRole('option', { name: value, exact: true }).click()
  }
  await select('History type', 'Decisions')
  await expect(page.getByRole('cell', { name: 'Assign approver', exact: true })).toBeVisible()
  expect(requests.at(-1)?.get('inventory')).toBe('full')
  await tab('Removed history')
  await select('Reporting period', 'This month')
  await expect.poll(() => requests.at(-1)?.get('period')).toBe('month')
  await tab('Eligible history')
  await expect(page.getByRole('cell', { name: 'Assign approver' })).toBeVisible()
  expect(requests.every(query => query.get('engineId') === engineId)).toBe(true)
  await diagnostics.expectClean('History selection')
})

test('reflows at 200 percent and on phones, including partial reports', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.setViewportSize({ width: 720, height: 450 })
  const { diagnostics, requests } = await install(page)
  await page.goto(base)
  const select = async (label: string, value: string) => {
    const picker = page.getByRole('combobox', { name: label })
    await picker.focus()
    await picker.press('Enter')
    await page.getByRole('option', { name: value, exact: true }).click()
  }
  await select('History type', 'Decisions')
  await expect(page.locator('.hc-compact').getByText(/Assign approver/)).toBeVisible()
  for (const width of [720, 390]) {
    await page.setViewportSize({ width, height: width === 720 ? 450 : 844 })
    await expect(page.getByRole('button', { name: 'Refresh', exact: true })).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
  }
  await select('History type', 'Batches')
  await expect(page.locator('.hc-compact').getByText(/Assign approver/)).toHaveCount(0)
  await expect(page.getByText('Report unavailable')).toBeVisible()
  await expect(page.getByRole('cell', { name: 'Assign approver', exact: true })).toHaveCount(0)
  expect(requests.every(query => query.get('engineId') === engineId)).toBe(true)
  await diagnostics.expectClean('History cleanup')
})

test('does not request unscoped cleanup data on shared engines', async ({ page }) => {
  const { diagnostics, requests } = await install(page, 'shared')
  await page.goto(base)
  await expect(page.getByText('History cleanup unavailable')).toBeVisible()
  expect(requests).toHaveLength(0)
  await diagnostics.expectClean('Shared-engine guard')
})
