import { expect, test, type Page, type TestInfo } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { monitorBrowserDiagnostics } from './utils/browserDiagnostics'
import { MockBrowserIdentityStack } from './utils/mockIdentityStack'

const engineId = 'operations'
const definition = { id: 'InvoiceReceipt:2:demo', key: 'InvoiceReceipt', name: 'Invoice Receipt', version: 2 }
const decision = {
  id: 'approval:3:demo', key: 'approval', name: 'Invoice approval', version: 3,
  decisionRequirementsDefinitionId: 'invoices:3:demo', decisionRequirementsDefinitionKey: 'invoices',
}
const evaluation = {
  id: 'evaluation-2381', decisionDefinitionId: decision.id, decisionDefinitionKey: decision.key,
  decisionDefinitionName: decision.name, processInstanceId: 'invoice-2381', evaluationTime: '2026-12-18T08:30:00Z',
}
const batch = { id: '1042', camundaBatchId: 'engine-1042', type: 'Retry failed jobs', createdAt: evaluation.evaluationTime,
  status: 'RUNNING', progress: 35, totalJobs: 20, completedJobs: 7 }
const bpmn20Xml = readFileSync(join(__dirname, 'fixtures/mission-control-invoice.bpmn'), 'utf8')
const dmnXml = `<?xml version="1.0" encoding="UTF-8"?>
<definitions xmlns="https://www.omg.org/spec/DMN/20191111/MODEL/" id="invoices" name="Invoices" namespace="https://example.test/invoices">
  <decision id="approval" name="Invoice approval">
    <decisionTable id="approval-rules" hitPolicy="UNIQUE">
      <input id="amount" label="Invoice amount"><inputExpression id="amount-expression" typeRef="double"><text>amount</text></inputExpression></input>
      <output id="reviewer" label="Reviewer" name="reviewer" typeRef="string" />
      <rule id="standard"><inputEntry id="low"><text>&lt; 1000</text></inputEntry><outputEntry id="lead"><text>"Team lead"</text></outputEntry></rule>
      <rule id="high"><inputEntry id="large"><text>&gt;= 1000</text></inputEntry><outputEntry id="director"><text>"Director"</text></outputEntry></rule>
    </decisionTable>
  </decision>
</definitions>`

async function fixture(page: Page, baseURL: string, failures: string[]) {
  await page.setViewportSize(test.info().project.use.viewport ?? { width: 1440, height: 900 })
  await new MockBrowserIdentityStack().install(page, baseURL)
  const diagnostics = monitorBrowserDiagnostics(page)
  const failed = new Set(failures)
  const requests: string[] = []
  const failedUrls = new Map<string, string>()
  await page.route('**/api/authz/me/permissions', route => route.fulfill({ json: {
    userId: 'browser-admin-user', tenantId: null, platform: ['platform:dashboard:view'], projects: [],
    engines: [{ resourceId: engineId, permissions: ['engine:view', 'engine:instance:view', 'engine:definition:view'], runtimePermissions: [] }],
    generatedAt: Date.now(), authorizationVersion: 'load-errors',
  } }))
  await page.route(/\/engines-api\/engines(?:\?.*)?$/, route => route.fulfill({ json: [{ id: engineId, name: 'Operations' }] }))
  await page.route('**/mission-control-api/**', route => {
    const url = new URL(route.request().url())
    const path = url.pathname.split('/mission-control-api/')[1]
    requests.push(path)
    if (failed.has(path)) {
      failedUrls.set(path, url.href)
      return route.fulfill({ status: 503, contentType: 'text/html', body: '<html>Private gateway response</html>' })
    }
    if (failedUrls.has(path)) expect(url.href).toBe(failedUrls.get(path))
    const send = (json: unknown) => route.fulfill({ json })
    if (path === 'process-definitions') return send([definition])
    if (path === 'decision-definitions') return send([decision])
    if (path.endsWith('/edit-target')) return send({ canShowEditButton: false })
    if (path.endsWith('/xml')) return send({ bpmn20Xml, dmnXml })
    if (path === 'history/decisions') return send([evaluation])
    if (path.endsWith('/inputs')) return send([{ clauseName: 'Invoice amount', type: 'Double', value: 750 }])
    if (path.endsWith('/outputs')) return send([{ clauseName: 'Reviewer', type: 'String', value: 'Team lead', ruleId: 'standard' }])
    if (path.endsWith('/invoice-2381')) return send({
      id: 'invoice-2381', processDefinitionId: definition.id, definitionId: definition.id, processDefinitionKey: definition.key,
      processDefinitionName: definition.name, processDefinitionVersion: 2, state: 'ACTIVE', startTime: evaluation.evaluationTime,
    })
    if (path.endsWith('/history/activity-instances')) return send([{ id: 'step-1', activityId: 'approve', activityName: 'Approve Invoice',
      activityType: 'userTask', executionId: 'invoice-2381', startTime: evaluation.evaluationTime }])
    if (path.endsWith('/activity-instances')) return send({ childActivityInstances: [{ id: 'step-1', activityId: 'approve' }] })
    if (path.endsWith('/incidents')) return send([{ id: 'incident-2', activityId: 'approve', incidentType: 'failedJob' }])
    if (path.endsWith('/variables')) return send({})
    if (path === 'batches') return send([batch])
    if (path === 'batches/' + batch.id) return send({ batch })
    return send([])
  })
  return {
    requests,
    async retry(path: string, title: string) {
      failed.delete(path)
      const alert = page.getByRole('alert', { name: title })
      const retry = alert.locator('..').getByRole('button', { name: 'Try again' })
      await retry.scrollIntoViewIfNeeded()
      await expect(retry).toBeInViewport({ ratio: 1 })
      await retry.press('Enter')
      await expect(alert).toHaveCount(0)
      await expect.poll(() => requests.filter(p => p === path)).toHaveLength(2)
    },
    async verify() {
      await expect(page.locator('body')).not.toContainText(/Unexpected Application Error|Private gateway response/)
      const entries = diagnostics.current()
      const urls = entries.filter(d => d.kind === 'http').map(d => d.url!)
      expect(urls.map(url => new URL(url).pathname.split('/mission-control-api/')[1]).sort()).toEqual([...failures].sort())
      for (const entry of entries) {
        if (entry.kind === 'http') expect(entry.message).toMatch(/^GET HTTP 503\b/)
        else expect(entry).toMatchObject({ kind: 'console', url: expect.stringMatching(/^https?:/),
          message: expect.stringMatching(/^error: Failed to load resource: the server responded with a status of 503\b/) })
        expect(urls).toContain(entry.url)
      }
    },
  }
}

async function capture(page: Page, info: TestInfo, name: string) {
  await page.evaluate(() => document.fonts.ready.then(() => undefined))
  await expect(page.locator('body')).not.toContainText(/Unexpected Application Error|Private gateway response/)
  if (info.project.use.browserName === 'chromium') {
    await page.screenshot({ path: info.outputPath(name + '.png'), animations: 'disabled' })
  }
}

test('instance history and incident reads recover independently', async ({ page, baseURL }, info) => {
  const activity = 'process-instances/invoice-2381/history/activity-instances'
  const incidents = 'process-instances/invoice-2381/incidents'
  const requests = await fixture(page, baseURL!, [activity, incidents])
  await page.goto('/t/default/mission-control/processes/instances/invoice-2381?engineId=operations')
  await expect(page.getByRole('alert', { name: 'Incident status unavailable' })).toBeVisible()
  await expect(page.getByRole('alert', { name: 'Could not load activity history' })).toBeVisible()
  await expect(page.getByText('No activity history.')).toHaveCount(0)
  await expect(page.locator('g.djs-shape').first()).toBeVisible()
  await capture(page, info, 'process-instance')
  await requests.retry(activity, 'Could not load activity history')
  await expect(page.getByRole('button', { name: 'Select Approve Invoice' })).toBeVisible()
  await expect(page.getByRole('alert', { name: 'Incident status unavailable' })).toBeVisible()
  await requests.retry(incidents, 'Incident status unavailable')
  await expect(page.getByRole('region', { name: 'Process incident' })).toContainText('1 open incident')
  await requests.verify()
})

test('decision history keeps its filter and shows a count only on success', async ({ page, baseURL }, info) => {
  const requests = await fixture(page, baseURL!, ['history/decisions'])
  await page.goto('/t/default/mission-control/decisions?engineId=operations&decision=approval&version=3')
  await expect(page.getByRole('alert', { name: 'Could not load decision instances' })).toBeVisible()
  await expect(page.getByText('0 Decision Instances')).toHaveCount(0)
  expect(requests.requests.filter(p => p === 'history/decisions')).toHaveLength(1)
  await expect(page.getByText(/Director/).first()).toBeVisible()
  await capture(page, info, 'decisions')
  await requests.retry('history/decisions', 'Could not load decision instances')
  await expect(page.getByText('1 Decision Instance', { exact: true })).toBeVisible()
  await expect(page.getByText(evaluation.id).first()).toBeVisible()
  expect(requests.requests.filter(p => p.endsWith('/xml'))).toHaveLength(1)
  await requests.verify()
})

test('decision outputs can be retried while inputs remain available', async ({ page, baseURL }, info) => {
  const outputs = 'history/decisions/' + evaluation.id + '/outputs'
  const requests = await fixture(page, baseURL!, [outputs])
  await page.goto('/t/default/mission-control/decisions/instances/' + evaluation.id + '?engineId=operations')
  await expect(page.getByRole('alert', { name: 'Could not load decision outputs' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Could not load decision outputs' })).toBeInViewport({ ratio: 1 })
  await expect(page.getByRole('cell', { name: '750' })).toBeVisible()
  await expect(page.getByText(/Director/).first()).toBeVisible()
  await capture(page, info, 'decision-instance')
  await requests.retry(outputs, 'Could not load decision outputs')
  await expect(page.getByRole('region', { name: 'Decision outputs' }).getByRole('cell', { name: '"Team lead"' })).toBeVisible()
  expect(requests.requests.filter(p => p.endsWith('/inputs'))).toHaveLength(1)
  await requests.verify()
})

test('batch details hide progress and actions until fresh data arrives', async ({ page, baseURL }, info) => {
  const requests = await fixture(page, baseURL!, ['batches/' + batch.id])
  await page.goto('/t/default/mission-control/batches/' + batch.id + '?engineId=operations')
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('alert', { name: 'Could not load batch details' })).toBeVisible()
  await expect(dialog.getByRole('progressbar')).toHaveCount(0)
  await expect(dialog.getByRole('button', { name: /Pause batch|Cancel batch/ })).toHaveCount(0)
  await dialog.getByRole('button', { name: 'Try again' }).focus()
  await capture(page, info, 'batch-details')
  await requests.retry('batches/' + batch.id, 'Could not load batch details')
  await expect(dialog.getByText('35%')).toBeVisible()
  await requests.verify()
})
