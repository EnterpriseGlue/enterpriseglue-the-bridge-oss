import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { once } from 'node:events'
import request from 'supertest'
import express, { type Express } from 'express'
import { expect } from 'vitest'
import { getDataSource } from '@enterpriseglue/shared/db/data-source.js'
import { AuditLog } from '@enterpriseglue/shared/infrastructure/persistence/entities/AuditLog.js'
import { getBatchStatistics, postJobRetriesAsync } from '@enterpriseglue/shared/services/bpmn-engine-client.js'
import { readBatchProgress } from '../../../packages/backend-host/src/modules/mission-control/batches/statistics.js'
import { provisionHistory } from './operations-fixture.js'

export async function exerciseCleanup(
  app: Express, token: string, engineId: string, base: string, type: 'camunda7' | 'operaton', enforced: boolean,
) {
  const { chromium } = createRequire(import.meta.url)('@playwright/test') as typeof import('@playwright/test')
  const dist = fileURLToPath(new URL('../../../frontend/dist/', import.meta.url))
  const host = express().use(express.static(dist))
    .get(/^\/(?:t\/default\/)?mission-control(?:\/.*)?$/, (_, res) => res.sendFile('index.html', { root: dist }))
    .use(app)
  const server = host.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Loopback listener required')
  const origin = 'http://127.0.0.1:' + address.port
  const browser = await chromium.launch()
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' })
  const errors: string[] = []
  page.on('pageerror', e => errors.push(e.name))
  page.on('console', message => {
    if (['warning', 'error'].includes(message.type())) errors.push(message.type() + ': ' + message.text().slice(0, 180))
  })
  page.on('requestfailed', r => errors.push(r.method() + ' ' + new URL(r.url()).pathname + ' ' + r.failure()?.errorText))
  page.on('response', r => { if (r.status() >= 400) errors.push(r.status() + ' ' + new URL(r.url()).pathname) })
  page.setDefaultTimeout(25000)
  const go = async () => {
    const response = await page.goto(origin + '/mission-control/history-cleanup?engineId=' + engineId)
    expect(response?.status()).toBe(200)
  }
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const tab = (name: string) => page.getByRole('tab', { name, exact: true }).click()
  const evidence = process.env.EG_OPERATIONS_EVIDENCE
  const shot = async (label: string) => {
    if (evidence) await page.screenshot({ path: evidence + '/' + type + '-' + label + '.png', fullPage: true })
  }
  async function submit(name: string, action: 'retry' | 'retention' | 'run', expected: 'verified' | 'failed' | 'accepted' = 'verified') {
    await page.locator('#cleanup-reason').fill('Disposable acceptance fixture')
    // Carbon danger buttons include an additional screen-reader warning.
    const [response] = await Promise.all([
      page.waitForResponse(r => r.url().endsWith('/history-cleanup/' + action) && r.request().method() === 'POST'),
      page.getByRole('button', { name: new RegExp(name, 'i') }).click(),
    ])
    expect(response.status(), (await response.text()).slice(0, 180)).toBe(200)
    const result = await response.json()
    expect(result.status).toBe(expected)
    const label = { retry: 'Retry', retention: 'Retention', run: 'Cleanup' }[action]
    await page.getByText(new RegExp(label + ' · ' + (action === 'run' ? '(accepted|verified)' : expected))).waitFor()
    await page.getByText('Reading cleanup status…').waitFor({ state: 'hidden' })
    const audit = await (await getDataSource()).getRepository(AuditLog).findOneBy({ id: result.id, resourceId: engineId })
    const intent = JSON.parse(audit!.details!)
    expect(intent).toMatchObject({ action, reason: 'Disposable acceptance fixture' })
    return { intent, payload: response.request().postDataJSON() }
  }
  try {
    await page.context().addCookies([{ name: 'accessToken', value: token, url: origin, httpOnly: true }])
    const fixture = await provisionHistory(base, type)
    async function definitions(kind: 'process' | 'decision') {
      const key = fixture.key + (kind === 'decision' ? 'dmn' : '')
      const result = await fetch(base + '/' + kind + '-definition?key=' + key)
      expect(result.status).toBe(200)
      const rows = await result.json() as { id: string; version: number; historyTimeToLive: number | null }[]
      expect(rows.map(row => row.version).sort()).toEqual([1, 2])
      return { original: rows.find(row => row.version === 1)!, active: rows.find(row => row.version === 2)! }
    }
    async function clearRetention(kind: 'process' | 'decision', previous: number, originalDays: number) {
      const { original, active } = await definitions(kind)
      expect(original.historyTimeToLive).toBe(originalDays)
      expect(active.historyTimeToLive).toBe(previous)
      const api = '/t/default/mission-control-api/history-cleanup'
      const authorization = 'Bearer ' + token
      const review = await request(app).get(api).query({ engineId, inventory: 'full' })
        .set('Authorization', authorization).expect(200)
      await request(app).post(api + '/retention').set('Authorization', authorization).send({
        engineId, revision: review.body.revision, reason: 'Unconfirmed clearing must be rejected', confirmed: true,
        category: kind, definitionId: active.id, version: 2, previous, days: null, acknowledgeRisk: false,
      }).expect(400)
      expect((await definitions(kind)).active.historyTimeToLive).toBe(previous)
      const edit = page.getByRole('button', { name: /Edit retention for .* version 2$/ })
      const row = page.getByRole('row').filter({ has: edit })
      await row.getByText(previous + ' days', { exact: true }).waitFor()
      await edit.click()
      await page.locator('label[for="clear-retention"]').click()
      await page.getByText('No retention period', { exact: true }).waitFor()
      await page.locator('#cleanup-reason').fill('Disposable acceptance fixture')
      expect(await page.locator('#retention-days').isDisabled()).toBe(true)
      expect(await page.getByRole('button', { name: /Clear retention/i }).isDisabled()).toBe(true)
      await page.locator('label[for="cleanup-confirm"]').click()
      const { intent, payload } = await submit('Clear retention', 'retention', enforced ? 'failed' : 'verified')
      const impact = { category: kind, version: 2, previous, days: null }
      expect(payload).toMatchObject({ ...impact, definitionId: active.id, acknowledgeRisk: true })
      expect(intent).toMatchObject({ target: active.id, impact })
      // Independent REST read. An absent field or zero is not a cleared TTL.
      const saved = await definitions(kind)
      expect(saved.original).toEqual(original)
      if (enforced) {
        expect(saved.active).toEqual(active)
        await page.getByText(/The engine rejected the retention change/).waitFor()
      } else {
        expect(saved.active).toEqual({ ...active, historyTimeToLive: null })
      }
      const refreshed = page.waitForResponse(r => r.url().includes('/history-cleanup?') && r.request().method() === 'GET')
      await button('Refresh').click()
      const overview = await (await refreshed).json()
      expect(overview.inventory[kind]).toContainEqual(expect.objectContaining({
        definitionId: active.id, version: 2, ttlDays: enforced ? previous : null,
      }))
      await row.getByText(enforced ? previous + ' days' : 'Not set', { exact: true }).waitFor()
      await page.getByText('Reading cleanup status…').waitFor({ state: 'hidden' })
      await shot(kind + (enforced ? '-required' : '-cleared'))
    }
    await go()
    await button('Review cleanup').waitFor()
    await page.locator('#history-search').fill(fixture.key)
    await shot('inventory')
    const edit = button('Edit retention for Invoice receipt version 2')
    await edit.click()
    await page.keyboard.press('Escape')
    await page.getByRole('dialog').waitFor({ state: 'hidden' })
    await edit.click()
    await page.locator('#retention-days').fill('45')
    await submit('Save retention', 'retention')
    await clearRetention('process', 45, 60)
    const category = page.getByRole('combobox', { name: 'History type' })
    await category.click()
    await page.getByRole('option', { name: 'Decisions', exact: true }).click()
    await page.locator('#history-search').fill(fixture.key + 'dmn')
    await page.getByRole('button', { name: /Edit retention for .* version 2$/ }).click()
    await page.locator('#retention-days').fill('0')
    await page.getByText('Immediate eligibility').waitFor()
    await page.locator('label[for="cleanup-confirm"]').click()
    await submit('Save retention', 'retention')
    await clearRetention('decision', 0, 180)
    const metric = async () => (await (await fetch(base + '/metrics/history-cleanup-removed-process-instances/sum')).json()).result
    const before = await metric()
    const workers = await fetch(base + '/history/cleanup/jobs').then(r => r.json())
    expect(workers).toHaveLength(1)
    const job = base + '/job/' + workers[0].id
    const reset = await fetch(job + '/retries', { method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ retries: 0 }) })
    expect(reset.ok).toBe(true)
    await button('Refresh').click()
    await button('View failure').click()
    await button('Review retry').click()
    await submit('Retry job', 'retry')
    expect((await (await fetch(job)).json()).retries).toBeGreaterThan(0)
    await tab('Eligible history')
    await button('Review cleanup').click()
    await shot('review')
    await page.locator('label[for="cleanup-confirm"]').click()
    await submit('Run cleanup', 'run', 'accepted')
    await expect.poll(async () => (await fetch(base + '/history/process-instance/' + fixture.id)).status,
      { timeout: 45000, interval: 1000 }).toBe(404)
    expect((await fetch(base + '/history/process-instance/' + fixture.retainedId)).status).toBe(200)
    expect((await fetch(base + '/process-instance/' + fixture.runningId)).status).toBe(200)
    await expect.poll(metric, { timeout: 15000, interval: 500 }).toBeGreaterThan(before)
    await button('Refresh').click()
    await page.getByText('Cleanup · verified').waitFor()
    await tab('Removed history')
    await page.getByText('Reading cleanup status…').waitFor({ state: 'hidden' })
    await shot('removed')
    await page.goto(origin + '/mission-control/jobs?engineId=' + engineId)
    // The desktop table and responsive cards both render the job ID.
    await page.getByRole('table', { name: 'Engine jobs' }).getByText(workers[0].id, { exact: true }).waitFor()
    await shot('jobs')
    await button('View cleanup').click()
    await page.getByText('Cleanup · verified').waitFor()
    await page.goto(origin + '/mission-control/batches?engineId=' + engineId)
    await button('View cleanup').click()
    await page.getByRole('table', { name: 'Batches eligible for cleanup' })
      .getByRole('cell', { name: 'process-set-removal-time', exact: true }).waitFor()
    const target = new URL(page.url())
    expect(target.searchParams.get('engineId')).toBe(engineId)
    expect(target.searchParams.get('category')).toBe('batch')
    await shot('batches')
    // Exercise both corrected REST helpers against a real failed process timer.
    // The timer is due in a week, so retrying it cannot finish the instance.
    const jobs = await fetch(base + '/job?processInstanceId=' + fixture.runningId).then(r => r.json())
    expect(jobs).toHaveLength(1)
    const timerId = jobs[0].id
    const resetTimer = await fetch(base + '/job/' + timerId + '/retries', { method: 'PUT',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ retries: 0 }) })
    expect(resetTimer.ok).toBe(true)
    const recovery = await postJobRetriesAsync<{ id: string }>(engineId, { jobIds: [timerId], retries: 2 })
    expect(recovery.id).toBeTruthy()
    const stats = await getBatchStatistics<{ id: string }>(engineId, recovery.id)
    if (stats) expect(stats.id).toEqual(recovery.id)
    await expect.poll(async () => {
      const result = await fetch(base + '/history/batch/' + recovery.id)
      return result.ok && Boolean((await result.json()).endTime)
    }, { timeout: 50000, interval: 1000 }).toBe(true)
    expect((await (await fetch(base + '/job/' + timerId)).json()).retries).toBe(2)
    expect(await getBatchStatistics(engineId, recovery.id)).toBeNull()
    expect(await readBatchProgress(engineId, recovery.id)).toMatchObject({
      id: recovery.id, completedJobs: 1, remainingJobs: 0, failedJobs: 0,
    })
    expect(await page.getByText(/Something went wrong|Unexpected Application Error/i).count()).toBe(0)
    expect(errors).toEqual([])
  } catch (error) {
    await shot('failure')
    console.error('Browser diagnostics', type, errors, (await page.locator('body').innerText()).slice(0, 650))
    throw error
  } finally {
    await browser.close()
    server.close()
  }
}
