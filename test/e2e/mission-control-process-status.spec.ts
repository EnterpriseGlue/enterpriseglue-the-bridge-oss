import { expect, test, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { MockBrowserIdentityStack } from './utils/mockIdentityStack'

const engineId = 'operations'
const definition = { id: 'InvoiceReceipt:2:demo', key: 'InvoiceReceipt', name: 'Invoice Receipt', version: 2 }
const bpmn20Xml = readFileSync(join(__dirname, 'fixtures/mission-control-invoice.bpmn'), 'utf8')
const history = [
  ['start', 'Invoice received', 'startEvent'], ['assign', 'Assign Approver Group', 'businessRuleTask'],
  ['approve', 'Approve Invoice', 'userTask'], ['decision', 'Invoice approved?', 'exclusiveGateway'],
  ['transfer', 'Prepare Bank Transfer', 'userTask'], ['archive', 'Archive Invoice', 'serviceTask'],
]
const timestamp = (i: number) => new Date(Date.UTC(2026, 11, 18, 8, i)).toISOString()

async function install(page: Page, baseURL: string, large = false) {
  const issues: string[] = []
  page.on('pageerror', e => issues.push(e.message))
  page.on('console', m => { if (['error', 'warning'].includes(m.type())) issues.push(m.text()) })
  page.on('requestfailed', r => issues.push(`${r.failure()?.errorText} ${r.url()}`))
  page.on('response', r => { if (r.status() >= 400) issues.push(`${r.status()} ${r.url()}`) })
  await page.setViewportSize({ width: 1440, height: 900 })
  await new MockBrowserIdentityStack().install(page, baseURL)
  await page.route('**/api/authz/me/permissions', route => route.fulfill({ json: {
    userId: 'browser-admin-user', tenantId: null, platform: ['platform:dashboard:view'], projects: [],
    engines: [{ resourceId: engineId, permissions: ['engine:view', 'engine:instance:view', 'engine:definition:view', 'engine:process:start', 'engine:instance:delete', 'engine:process:modify', 'engine:instance:retry'], runtimePermissions: [] }],
    generatedAt: Date.now(), authorizationVersion: 'process-status',
  } }))
  await page.route(/\/engines-api\/engines(?:\?.*)?$/, route => route.fulfill({ json: [{ id: engineId, name: 'ION Engine' }] }))
  page.on('request', request => {
    if (new URL(request.url()).pathname.includes('/engines-api/saved-filters')) issues.push(request.url())
  })
  await page.addInitScript(() => {
    localStorage.setItem('mission-control-split-pane-sizes', JSON.stringify({ version: 0, state: { sizes: {
      'processes-split-pane-size-v2': '61%', 'instance-detail-split-pane-size': '54%',
    } } }))
  })
  const archive = large ? 12480 : 6
  // One of the 14 archive instances has two independent job failures.
  const doubleFailure = 'pr-35204'
  const reviewParents = new Set(['pr-35213', 'pr-35209'])
  const summary = { active: 25 + archive, incidents: 16, suspended: 2, completed: 18, canceled: 4, openIncidents: 17, propagated: { review: 2 } }
  const counts = {
    active: { approve: 18, review: 1, transfer: 6, archive }, incidents: { archive: 14, review: 2 },
    suspended: { approve: 1, archive: 1 }, canceled: { approve: 3, archive: 1 }, completed: { paid: 15, reject: 3 }, summary,
  }
  const firstPage: string[] = [
    'ACTIVE', 'INCIDENT', 'SUSPENDED', 'COMPLETED', 'CANCELED', 'INCIDENT', 'INCIDENT', 'COMPLETED', 'ACTIVE', 'SUSPENDED',
    ...Array(13).fill('INCIDENT'), ...Array(16).fill('COMPLETED'), ...Array(3).fill('CANCELED'), ...Array(8).fill('ACTIVE'),
  ]
  const allowed = { allowed: true }
  const denied = { allowed: false, reason: 'Action unavailable for this runtime resource' }
  const rows = firstPage.map((state, index) => ({
    runtimeActionDecisions: index === 8
      ? { retry: denied, suspension: denied, terminate: denied, modify: denied }
      : { retry: allowed, suspension: allowed, terminate: allowed, modify: allowed },
    id: 'pr-' + (35214 - index), processDefinitionId: definition.id, processDefinitionKey: definition.key,
    processDefinitionName: definition.name, version: 2, startTime: timestamp(30 - index),
    endTime: ['COMPLETED', 'CANCELED'].includes(state) ? timestamp(45) : null,
    state: state === 'INCIDENT' ? (index === 5 ? 'SUSPENDED' : 'ACTIVE') : state, hasIncident: state === 'INCIDENT',
  }))
  await page.route('**/mission-control-api/**', async route => {
    const { pathname, searchParams } = new URL(route.request().url())
    const send = (json: unknown) => route.fulfill({ json })
    if (pathname.endsWith('/process-definitions')) return send([definition])
    if (pathname.endsWith('/xml')) return send({ bpmn20Xml })
    if (pathname.endsWith('/activity-counts-by-state')) {
      expect(searchParams.get('statusMode')).toBe('instance')
      return send(counts)
    }
    if (pathname.endsWith('/query') || pathname.endsWith('/query/count')) {
      const { filters } = route.request().postDataJSON()
      const id = filters.activityId
      const filtered = !filters.active && filters.withIncidents
      const items = filtered ? rows.filter(row => row.hasIncident && (!id || id === (reviewParents.has(row.id) ? 'review' : 'archive'))) : rows
      const count = filtered ? items.length : summary.active + 40
      return send(pathname.endsWith('/count') ? { kind: 'exact', count, countedAt: new Date().toISOString() }
        : count > items.length ? { items, continuation: 'more', nextCursor: 'page-two' } : { items, continuation: 'end' })
    }
    const pid = pathname.match(/process-instances\/([^/]+)/)?.[1]
    if (!pid) return send([])
    const call = reviewParents.has(pid) || pid === 'multiple' || pid === 'call-start'
    const childFailure = call && pid !== 'call-start'
    const node = call ? 'review' : 'archive'
    if (pathname.endsWith('/history/activity-instances')) {
      const steps = call ? [...history.slice(0, 4), ['review', 'Review Invoice', 'callActivity']] : history
      const records = steps.map(([activityId, activityName, activityType], i) => ({
        id: 'exec-' + i, activityInstanceId: 'exec-' + i, executionId: pid, activityId, activityName, activityType,
        startTime: timestamp(30 + i), endTime: activityId === node ? null : timestamp(31 + i),
        ...(activityId === 'review' && childFailure && { calledProcessInstanceId: 'review-8124' }),
      }))
      if (pid === 'multiple') records.push({
        ...records[records.length - 1], id: 'parallel', activityInstanceId: 'parallel',
        executionId: 'parallel', calledProcessInstanceId: 'review-8125',
      })
      return send(records)
    }
    if (pathname.endsWith('/incidents')) {
      const first = {
        id: 'fault', activityId: node, incidentType: 'failedJob', incidentTimestamp: timestamp(36),
        incidentMessage: childFailure ? 'The approval service timed out.'
          : call ? 'The review process could not start.' : 'The document archive did not respond.',
        rootCauseIncidentId: childFailure ? 'review-fault' : 'fault',
      }
      return send(pid === doubleFailure ? [first, {
        ...first, id: 'second', rootCauseIncidentId: 'second', incidentMessage: 'The archive rejected the second document.',
      }] : [first])
    }
    if (pathname.endsWith('/activity-instances')) return send({
      childActivityInstances: [{ id: call ? 'exec-4' : 'exec-5', activityId: node, executionIds: [pid] }],
    })
    if (pathname.endsWith('/variables')) return send({})
    if (pathname.endsWith('/' + pid)) return send({ ...(rows.find(row => row.id === pid) ?? rows[1]), id: pid, definitionId: definition.id, suspended: false })
    return send([])
  })
  return issues
}

async function expectNoSavedFilters(page: Page) {
  await expect(page.getByText('Saved filters', { exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: /^(Save|Save as|Delete saved filter)$/ })).toHaveCount(0)
}

async function openOverview(page: Page) {
  await page.goto(`/mission-control/processes?engineId=${engineId}`)
  await page.locator('#sidebar-process-filter').click()
  await page.getByRole('option', { name: /Invoice Receipt/ }).click()
  await page.getByRole('button', { name: 'Live only' }).click()
  await page.getByRole('button', { name: 'All states' }).click()
  await expectNoSavedFilters(page)
  await expect(page.getByRole('button', { name: 'Start', exact: true })).toBeVisible()
}

async function capture(page: Page, name: string) {
  await page.mouse.move(8, 8)
  await page.evaluate(() => Promise.all(document.getAnimations().filter(a => a.effect?.getTiming().iterations !== Infinity).map(a => a.finished.catch(() => {}))))
  await page.evaluate(() => document.fonts.ready.then(() => undefined))
  await expect(page.getByText('Something went wrong', { exact: true })).toHaveCount(0)
  if (!process.env.PROCESS_STATUS_SCREENSHOTS) return
  const last = page.locator('#sidebar-status-canceled')
  if (await last.count()) await last.scrollIntoViewIfNeeded()
  await page.screenshot({
    path: join(process.env.PROCESS_STATUS_SCREENSHOTS, name + '.png'), animations: 'disabled',
  })
}

async function expectConsistentBadges(page: Page) {
  const pills = page.locator('.eg-status-badge:not([aria-haspopup])')
  await expect(pills.first()).toBeVisible()
  await page.evaluate(() => document.fonts.ready)
  const metrics = await pills.evaluateAll(items => items.map(pill => {
    const box = pill.getBoundingClientRect()
    const icon = pill.querySelector('svg')!.getBoundingClientRect()
    const count = pill.querySelector('.eg-status-count')!
    const style = getComputedStyle(count)
    // The viewer transforms the overlay by the inverse of the diagram zoom.
    // Fractional browser coordinates can differ by a subpixel.
    return {
      pill: [box.width, box.height].map(Math.round),
      icon: [icon.width, icon.height, icon.left - box.left, icon.top - box.top].map(Math.round),
      font: [style.fontSize, style.lineHeight, style.fontWeight],
      countFits: count.scrollWidth <= count.clientWidth,
    }
  }))
  for (const metric of metrics) {
    expect(metric).toEqual({ pill: [48, 24], icon: [16, 16, 6, 4], font: ['14px', '16px', '600'], countFits: true })
  }
}

async function expectClearWatermark(page: Page) {
  const logo = page.locator('.bjs-powered-by')
  await expect(logo).toBeInViewport({ ratio: 1 })
  // Measure both boxes in the same frame while the instance sidebar animates.
  const { viewer, canvas } = await page.locator('.eg-bpmn-viewer .bjs-container').evaluate(el => ({
    viewer: el.getBoundingClientRect().toJSON(),
    canvas: el.querySelector(':scope > .djs-container')!.getBoundingClientRect().toJSON(),
  }))
  expect(canvas).toEqual(viewer)
  await expect(logo).toHaveCSS('background-color', 'rgb(255, 255, 255)')
  await logo.click({ trial: true })
}

async function expectIncidentCall(page: Page) {
  const visual = page.locator('g.djs-shape[data-element-id="review"] > .djs-visual')
  const border = visual.locator(':scope > rect:first-child')
  await expect(border).toHaveCSS('stroke', 'rgb(218, 30, 40)')
  await expect(border).toHaveCSS('stroke-width', '5px')
  // Only the activity outline is rounded. The BPMN plus marker has a square frame.
  await expect(visual.locator(':scope > rect[rx]:not([rx="0"])')).toHaveCount(1)
}

test('keeps the full canvas usable around the linked watermark during zoom and pan', async ({ page, baseURL }) => {
  const issues = await install(page, baseURL!)
  await openOverview(page)
  const model = page.locator('.djs-container svg .viewport').first()
  await expect(page.locator('[data-node="paid"]')).toBeVisible()
  await expectClearWatermark(page)

  // Drag the pool's bottom-right corner directly behind the linked logo.
  const logo = await page.locator('.bjs-powered-by').boundingBox()
  const pool = page.locator('g.djs-shape[data-element-id="pool"] > .djs-visual > rect').first()
  const bounds = await pool.boundingBox()
  const x = logo!.x + logo!.width / 2
  const y = logo!.y + logo!.height / 2
  const canvas = await page.locator('.bjs-container > .djs-container').boundingBox()
  const startX = canvas!.x + 16
  const startY = canvas!.y + 16
  await page.mouse.move(startX, startY)
  await page.mouse.down()
  await page.mouse.move(startX + x - bounds!.x - bounds!.width, startY + y - bounds!.y - bounds!.height, { steps: 6 })
  await page.mouse.up()
  const moved = await pool.boundingBox()
  expect(Math.abs(moved!.x + moved!.width - x)).toBeLessThan(2)
  expect(Math.abs(moved!.y + moved!.height - y)).toBeLessThan(2)
  await expectClearWatermark(page)

  const before = await model.getAttribute('transform')
  await page.getByRole('button', { name: 'Zoom in' }).click()
  await expect.poll(() => model.getAttribute('transform')).not.toBe(before)
  await expectClearWatermark(page)
  await page.getByRole('button', { name: 'Fit to screen' }).click()
  await expectClearWatermark(page)
  await page.locator('.bjs-powered-by').click()
  await expect(page.locator('.bjs-powered-by-lightbox .link')).toHaveAttribute('href', 'https://bpmn.io')
  expect(issues).toEqual([])
})

test('drills down to distinct parents and follows a recorded call', async ({ page, baseURL }) => {
  const issues = await install(page, baseURL!)
  await openOverview(page)
  const call = page.locator('[data-node="review"][data-state="incidents"]')
  await expect(call).toHaveText('2')
  await expect(call).toHaveAccessibleName(/Incident in called process/)
  await expectIncidentCall(page)
  const archive = page.locator('.eg-status-badge[data-node="archive"]')
  await expect(archive).toHaveCount(4)
  await expectConsistentBadges(page)
  const columns = await archive.evaluateAll(pills => pills.map(pill => Math.round(pill.getBoundingClientRect().x)))
  expect(new Set(columns).size).toBe(2)
  await expect(page.getByRole('columnheader', { name: 'Status' })).toHaveCount(0)
  await expect(page.locator('tbody tr')).toHaveCount(50)
  if (process.env.PROCESS_STATUS_SCREENSHOTS && await page.getByText('Jobs', { exact: true }).isVisible()) {
    await page.getByText('Operations', { exact: true }).click()
  }
  await capture(page, 'overview')
  await call.click()
  await expect(page.locator('tbody tr')).toHaveCount(2)
  await expect(page.getByRole('img', { name: 'Suspended · Incident' })).toBeVisible()
  await capture(page, 'filtered')
  await page.getByTitle('pr-35213', { exact: true }).first().click()
  await expect(page).toHaveURL(/instances\/pr-35213/)
  await expectIncidentCall(page)
  await expectClearWatermark(page)
  await expect(call).toHaveText('1')
  await expect(page.locator('g.djs-connection.highlight-completed-flow')).toHaveCount(4)
  await call.click()
  const child = page.getByRole('button', { name: 'View called instance' })
  await expect(child).toBeVisible()
  const header = page.getByRole('group', { name: 'Activity summary' })
  await expect(header).toContainText('Review Invoice')
  await expect(header).toContainText('1 execution')
  await expect(header).not.toContainText('Ended')
  const incident = page.getByRole('region', { name: 'Process incident' })
  await expect(incident).toContainText('Incident in called process')
  await expect(incident).toContainText('The approval service timed out.')
  await expect(incident).not.toContainText('Review Invoice')
  await expectIncidentCall(page)
  await capture(page, 'call-activity')
  await child.click()
  await expect(page).toHaveURL(/instances\/review-8124\?.*fromInstance=pr-35213/)
  expect(issues).toEqual([])
})

test('keeps runtime actions aligned and prevents row changes during a bulk selection', async ({ page, baseURL, browserName }) => {
  const issues = await install(page, baseURL!)
  await openOverview(page)
  const rows = page.locator('tbody tr')
  await expect(rows).toHaveCount(50)
  const active = rows.nth(0)
  const incident = rows.nth(1)
  const suspended = rows.nth(2)
  const cancel = active.getByRole('button', { name: 'Cancel process instance' })
  const retry = incident.getByRole('button', { name: /Retry failed jobs/ })
  const pause = active.getByRole('button', { name: 'Suspend process instance' })
  const resume = suspended.getByRole('button', { name: 'Resume process instance' })
  for (const button of [pause, resume, retry, cancel]) {
    await expect(button).toBeEnabled()
    await expect(button.locator('svg')).toHaveCSS('fill', 'rgb(0, 0, 0)')
  }
  await expect(active.getByRole('button', { name: /Retry/ })).toHaveCount(0)
  await expect(rows.nth(3).locator('td:last-child button')).toHaveCount(0)
  await expect(rows.nth(4).locator('td:last-child button')).toHaveCount(0)
  const lock = rows.nth(8).getByRole('img', { name: /Read-only/ })
  await expect(lock.locator('svg')).toHaveCSS('fill', 'rgb(0, 0, 0)')
  await lock.focus()
  await expect(lock).toBeFocused()
  const reason = page.getByRole('tooltip').filter({ hasText: /Read-only/ })
  await expect(reason).toBeVisible()
  expect(await reason.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
  await expect(rows.nth(8).locator('td:last-child button')).toHaveCount(0)
  for (const width of [1440, 1260]) {
    await page.setViewportSize({ width, height: 900 })
    const controls = await incident.locator('td:last-child button').evaluateAll(buttons => buttons.map(button => {
      const box = button.getBoundingClientRect()
      const icon = button.querySelector('svg')!.getBoundingClientRect()
      return [box.x, box.width, box.height, icon.width, icon.height]
    }))
    expect(controls).toHaveLength(3)
    for (const [, w, h, iw, ih] of controls) {
      expect(w).toBeGreaterThanOrEqual(24)
      expect(h).toBeGreaterThanOrEqual(24)
      expect([iw, ih]).toEqual([16, 16])
    }
    expect((await pause.boundingBox())!.x).toEqual(controls[1][0])
    expect((await resume.boundingBox())!.x).toEqual(controls[1][0])
    expect((await cancel.boundingBox())!.x).toEqual(controls[2][0])
  }
  await page.setViewportSize({ width: 1440, height: 900 })
  const selection = active.getByRole('checkbox')
  await selection.focus()
  await page.keyboard.press('Space')
  await expect(selection).toBeChecked()
  const bulkCancel = page.getByRole('button', { name: 'Cancel (Batch)' })
  await expect(bulkCancel).toBeEnabled()
  await expect(bulkCancel).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
  await bulkCancel.hover()
  await expect(bulkCancel).toHaveCSS('background-color', 'rgb(218, 30, 40)')
  await page.mouse.move(8, 8)
  for (const button of [pause, resume, retry, cancel]) await expect(button).toBeDisabled()
  await expect(active.getByRole('img', { name: /Read-only/ })).toHaveCount(0)
  await selection.press('Space')
  await expect(pause).toBeEnabled()
  await pause.focus()
  // macOS WebKit includes buttons in keyboard navigation with Option+Tab.
  await page.keyboard.press(browserName === 'webkit' && process.platform === 'darwin' ? 'Alt+Tab' : 'Tab')
  await expect(cancel).toBeFocused()
  await expect(cancel).toHaveCSS('background-color', 'rgb(218, 30, 40)')
  await expect(cancel.locator('svg')).toHaveCSS('fill', 'rgb(255, 255, 255)')
  await cancel.press('Enter')
  await expect(page.getByRole('dialog', { name: /Cancel Process Instance/i })).toBeVisible()
  expect(issues).toEqual([])
})

test('shows a direct failure on the single-instance execution path', async ({ page, baseURL }) => {
  const issues = await install(page, baseURL!)
  await page.goto(`/mission-control/processes/instances/pr-35208?engineId=${engineId}`)
  await expect(page.locator('g.djs-shape.eg-local-incident.eg-instance-incident')).toHaveCount(1)
  await expect(page.locator('g.djs-connection.highlight-completed-flow')).toHaveCount(5)
  await expectConsistentBadges(page)
  await page.locator('[data-node="archive"][data-state="incidents"]').click()
  await expect(page.getByText(/document archive did not respond/)).toBeVisible()
  await expect(page.getByRole('region', { name: 'Process incident' })).toContainText('Failed job')
  await expect(page.getByRole('button', { name: 'Select Archive Invoice' })).toBeInViewport({ ratio: 0.9 })
  const actions = page.getByRole('group', { name: 'Instance actions' })
  const modify = actions.getByRole('button', { name: 'Modify process instance' })
  await expect(modify).toBeEnabled()
  for (const name of [/Retry failed jobs/, /Suspend process instance/, /Cancel process instance/]) {
    await expect(actions.getByRole('button', { name })).toBeEnabled()
  }
  for (const icon of await actions.locator('button:enabled svg').all()) {
    await expect(icon).toHaveCSS('fill', 'rgb(0, 0, 0)')
  }
  await capture(page, 'single-instance')
  await modify.press('Enter')
  await expect(page.getByRole('dialog', { name: 'Process Instance Modification Mode' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Start modification mode' })).toBeEnabled()
  expect(issues).toEqual([])
})

test('explains the counts, filters affected instances and lets operators read both incidents', async ({ page, baseURL }) => {
  const issues = await install(page, baseURL!)
  await openOverview(page)
  const filter = page.getByRole('button', { name: '16 with incidents' })
  await expect(filter).toHaveAttribute('aria-pressed', 'false')
  await page.getByRole('button', { name: 'Calculate total' }).click()
  await expect(page.getByText('71 Process Instances', { exact: true })).toBeVisible()
  await expect(page.locator('[data-node="review"][data-state="incidents"]')).toHaveText('2')
  if (process.env.PROCESS_STATUS_SCREENSHOTS && await page.getByText('Jobs', { exact: true }).isVisible()) {
    await page.getByText('Operations', { exact: true }).click()
  }
  const info = page.getByRole('button', { name: 'How incidents are counted' })
  await info.press('Enter')
  const heading = page.getByText('17 open incidents', { exact: true })
  await expect(heading).toBeVisible()
  await expect.poll(() => heading.evaluate(element => {
    const rect = element.getBoundingClientRect()
    return element.contains(document.elementFromPoint(rect.x + 4, rect.y + 4))
  })).toBe(true)
  await capture(page, 'incident-counts')
  await page.keyboard.press('Escape')
  await filter.click()
  await expect(page.locator('tbody tr')).toHaveCount(16)
  await expect(page.getByText('16 Process Instances', { exact: true })).toBeVisible()
  const selected = page.getByRole('button', { name: 'With incidents', exact: true })
  await expect(selected).toHaveAttribute('aria-pressed', 'true')
  await selected.click()
  await expect(page.locator('tbody tr')).toHaveCount(50)
  await filter.click()
  await expect(page.locator('tbody tr')).toHaveCount(16)
  await page.getByTitle('pr-35204', { exact: true }).first().click()
  await expect(page.getByRole('group', { name: 'Instance summary' })).toContainText('Invoice Receipt')
  await expect(page.getByRole('region', { name: 'Process incident' })).toContainText('2 open incidents in this instance')
  await expect(page.locator('[data-node="archive"][data-state="incidents"]')).toHaveText('2')
  await capture(page, 'two-incidents')
  await page.getByRole('button', { name: 'View 2 incidents' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.locator('pre').first()).toHaveText('The document archive did not respond.')
  await dialog.getByLabel('Open incidents in this instance').selectOption('second')
  await expect(dialog.locator('pre').first()).toHaveText('The archive rejected the second document.')
  await capture(page, 'incident-picker')
  expect(issues).toEqual([])
})

test('compacts large counts and retains the exact breakdown at low zoom', async ({ page, baseURL }) => {
  const issues = await install(page, baseURL!, true)
  await openOverview(page)
  const badge = page.locator('[data-node="archive"][data-state="active"]')
  await expect(badge).toHaveAccessibleName(/12,480/)
  await expect(badge).toHaveText(/12.5k|12,480/)
  await capture(page, 'large-counts')
  const compact = page.locator('[data-node="archive"][aria-haspopup="dialog"]')
  for (let i = 0; i < 6 && !await compact.isVisible(); i++) {
    await page.getByRole('button', { name: 'Zoom out' }).click()
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))))
  }
  await expect(compact).toHaveAttribute('data-state', 'incidents')
  await compact.click()
  await expect(page.getByRole('dialog').getByRole('button', { name: /12,480/ })).toBeVisible()
  await capture(page, 'compact')
  expect(issues).toEqual([])
})

test('keeps the call border for local failures and selects among recorded child instances', async ({ page, baseURL }) => {
  const issues = await install(page, baseURL!)
  await page.goto(`/mission-control/processes/instances/call-start?engineId=${engineId}`)
  await expectIncidentCall(page)
  await expect(page.locator('[data-node="review"]')).toHaveAccessibleName(/Incident at call activity/)
  await page.locator('[data-node="review"]').click()
  await expect(page.getByText(/review process could not start/)).toBeVisible()
  await expect(page.getByRole('button', { name: 'View called instance' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Open linked details' })).toHaveCount(0)
  await capture(page, 'call-start')
  await page.goto(`/mission-control/processes/instances/multiple?engineId=${engineId}`)
  await page.locator('[data-node="review"][data-state="incidents"]').click()
  await page.getByRole('button', { name: 'View called instance' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('button', { name: 'review-8124' })).toBeVisible()
  await dialog.getByRole('button', { name: 'review-8125' }).click()
  await expect(page).toHaveURL(/instances\/review-8125\?.*fromInstance=multiple/)
  expect(issues).toEqual([])
})

test('keeps the selected overview and keyboard badge controls when resizing to 200% zoom and phone width', async ({ page, baseURL }) => {
  const issues = await install(page, baseURL!, true)
  await openOverview(page)
  await expect(page.locator('[data-node="archive"][data-state="active"]')).toHaveAccessibleName(/12,480/)
  for (const [width, height] of [[720, 450], [390, 844]]) {
    await page.setViewportSize({ width, height })
    const compact = page.getByRole('button', { name: 'Open filters' })
    await compact.click()
    await expect(page.locator('#sidebar-process-filter')).toContainText('Invoice Receipt')
    await expect(page.locator('#sidebar-status-completed')).toBeChecked()
    await expectNoSavedFilters(page)
    await page.keyboard.press('Escape')
    await expect(compact).toBeFocused()
    await page.getByRole('button', { name: 'Fit to screen' }).click()
    await expectClearWatermark(page)
    const entry = page.locator('[data-node="archive"][aria-haspopup="dialog"]')
    await expect(entry).toHaveAttribute('data-state', 'incidents')
    await entry.focus()
    await expect(page.getByRole('tooltip').filter({ hasText: '12,480' })).toBeVisible()
    await entry.press('Enter')
    await expect(page.getByRole('dialog').getByRole('button', { name: /12,480/ })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect.poll(async () => {
      const farEnd = await page.locator('[data-node="paid"]').boundingBox()
      return farEnd ? farEnd.x + farEnd.width : Infinity
    }).toBeLessThanOrEqual(width)
  }
  expect(issues).toEqual([])
})

test('keeps overview criteria in memory and starts fresh on reload', async ({ page, baseURL }) => {
  const issues = await install(page, baseURL!)
  await openOverview(page)
  await expect(page.locator('#sidebar-status-completed')).toBeChecked()
  await expect(page.locator('#sidebar-process-filter')).toContainText('Invoice Receipt')
  const search = page.waitForResponse(response => {
    const url = new URL(response.url())
    return url.pathname.endsWith('/process-instances/query') && response.request().postDataJSON().filters.search === 'pr-35213'
  })
  await page.locator('#sidebar-search').fill('pr-35213')
  await expect(page.locator('#sidebar-search')).toHaveValue('pr-35213')
  expect(await (await search).finished()).toBeNull()
  expect(await page.evaluate(() => localStorage.getItem('mission-control-process-filters'))).toBeNull()
  await page.reload()
  await expect(page.locator('#sidebar-process-filter')).toContainText('Select process')
  await expect(page.locator('#sidebar-search')).toHaveValue('')
  await expect(page.locator('#sidebar-status-completed')).not.toBeChecked()
  await expect(page.locator('#sidebar-status-active')).toBeChecked()
  expect(issues).toEqual([])
})

test('shows an editable start time range and clears it without resetting the process', async ({ page, baseURL }) => {
  const issues = await install(page, baseURL!)
  await page.goto(`/mission-control/processes?engineId=${engineId}&process=${definition.key}&version=2`)
  await expect(page.locator('#sidebar-process-filter')).toContainText('Invoice Receipt')
  await page.getByText('Operations', { exact: true }).click()
  await expect(page.getByText('Jobs', { exact: true })).not.toBeInViewport()
  await page.getByRole('button', { name: 'Live only' }).click()
  await page.getByRole('button', { name: 'All states' }).click()
  await page.getByRole('button', { name: 'Set start time' }).press('Enter')
  const dialog = page.getByRole('dialog', { name: 'Filter by Start Time' })
  await expect(dialog).toBeVisible()
  await dialog.evaluate(el => Promise.all(el.getAnimations().map(a => a.finished)))
  for (const [bound, date] of [['from', '2026-12-12'], ['to', '2026-12-19']]) {
    const input = dialog.locator(`#mc-process-modal-date-${bound}`)
    await input.fill(date)
    await input.press(bound === 'from' ? 'Tab' : 'Enter')
    await expect(input).toHaveValue(date)
    await dialog.locator(`#mc-process-modal-time-${bound}`).fill('20:48')
  }
  await dialog.getByRole('button', { name: 'Apply' }).click()
  await expect(dialog).toBeHidden()
  const edit = page.getByRole('button', { name: 'Edit start time' })
  await expect(edit).toHaveAccessibleName('Edit start time From 12 Dec 2026 20:48 To 19 Dec 2026 20:48')
  await expect(page.locator('[data-node="review"][data-state="incidents"]')).toHaveText('2')
  await expect(edit).toBeInViewport({ ratio: 1 })
  await edit.click()
  await expect(dialog.locator('#mc-process-modal-date-from')).toHaveValue('2026-12-12')
  await expect(dialog.locator('#mc-process-modal-time-to')).toHaveValue('20:48')
  await dialog.getByRole('button', { name: 'Apply' }).click()
  await expect(dialog).toBeHidden()
  await capture(page, 'start-time')
  await page.getByRole('button', { name: 'Clear start time' }).click()
  await expect(page.getByRole('button', { name: 'Set start time' })).toBeVisible()
  await expect(edit).toHaveCount(0)
  await expect(page.locator('#sidebar-process-filter')).toContainText('Invoice Receipt')
  await expect(page.locator('#sidebar-status-completed')).toBeChecked()
  expect(issues).toEqual([])
})
