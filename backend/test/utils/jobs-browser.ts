import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { once } from 'node:events'
import express, { type Express } from 'express'
import { expect } from 'vitest'
import { getDataSource } from '@enterpriseglue/shared/db/data-source.js'
import { AuditLog } from '@enterpriseglue/shared/infrastructure/persistence/entities/AuditLog.js'
import type { provisionJobs } from './jobs-fixture.js'

export async function exerciseJobs(app: Express, token: string, engineId: string, base: string, type: string,
  fixture: Awaited<ReturnType<typeof provisionJobs>>, extended: boolean) {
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
  page.on('requestfailed', r => errors.push(r.method() + ' ' + new URL(r.url()).pathname + ' ' + (new URL(r.url()).searchParams.get('view') ?? '') + ' ' + r.failure()?.errorText))
  page.on('response', r => { if (r.status() >= 400) errors.push(r.status() + ' ' + new URL(r.url()).pathname) })
  page.setDefaultTimeout(12000)

  const { timer, failed, key } = fixture
  const native = async (path: string) => {
    const response = await fetch(base + path)
    expect(response.status, path).toBe(200)
    return response.json()
  }
  const go = async (extra = 'processDefinitionKey=' + key) => {
    await page.goto(origin + '/mission-control/jobs?engineId=' + engineId + '&' + extra)
    await page.locator('.eg-jobs .job-table tbody').waitFor()
  }
  const details = page.locator('.eg-jobs aside')
  const dialog = page.getByRole('dialog')
  const click = (name: string) => page.getByText(name, { exact: true }).filter({ visible: true }).first().click()
  const inspect = async (id: string) => {
    await page.locator('.job-table tr').filter({ hasText: id }).getByRole('link').click()
    await details.getByText(id, { exact: true }).waitFor()
  }
  const menu = async (name: string) => {
    await details.getByRole('button', { name: 'More actions' }).click()
    await page.getByRole('menuitem', { name, exact: true }).click()
  }
  const shot = async (label: string) => {
    if (process.env.EG_OPERATIONS_EVIDENCE) {
      await page.mouse.move(1,1)
      await page.evaluate(() => document.fonts.ready)
      await page.screenshot({path: process.env.EG_OPERATIONS_EVIDENCE + '/' + type + '-' + label + '.png'})
    }
  }
  async function submit(action: string, path: string, expected = 'verified') {
    await dialog.locator('#job-reason').fill('Review synthetic invoices')
    const [response] = await Promise.all([
      page.waitForResponse(r => r.url().endsWith('/' + path) && r.request().method() === 'POST'),
      dialog.getByRole('button', { name: new RegExp(action + '$') }).click(),
    ])
    expect(response.status(), (await response.text()).slice(0,200)).toBe(200)
    const result = await response.json()
    expect(result.status, action + ' ' + type).toBe(expected)
    await page.getByText(action + ' · ' + expected).waitFor()
    await page.getByText('Reading jobs…').waitFor({ state: 'hidden' })
    const log = await (await getDataSource()).getRepository(AuditLog).findOneBy({ id: result.id, resourceId: engineId })
    expect(JSON.parse(log!.details!)).toMatchObject({ action: path, reason: 'Review synthetic invoices', target: result.target })
  }
  try {
    await page.context().addCookies([{ name: 'accessToken', value: token, url: origin, httpOnly: true }])
    await go()
    await inspect(failed.id)
    await details.getByText(/^Incident /).waitFor()
    await shot('01-overview')
    await click('Stack trace')
    await dialog.getByText(/Exception details redacted/).first().waitFor()
    expect(await dialog.innerText()).not.toContain('invoiceReady')
    await page.keyboard.press('Escape')
    await click('View job log')
    await page.locator('.job-table tr').filter({ hasText: 'Failed' }).first().getByRole('link').click()
    await details.getByText(/^Incident /).waitFor()
    await shot('02-history')
    await click('Stack trace')
    await dialog.getByText(/Exception details redacted/).first().waitFor()
    await page.keyboard.press('Escape')
    await click('Back to jobs')
    await details.getByText(/^Incident /).waitFor()
    await details.getByText(failed.processInstanceId).click()
    await page.getByRole('tab', {name:'Jobs',exact:true}).waitFor()
    await page.locator('.job-table tbody tr').nth(1).waitFor()
    expect(await page.locator('.job-table tbody tr').count()).toBe(2)
    await click('Back to jobs')
    await details.getByText(/^Incident /).waitFor()
    await details.getByText('Retry job').click()
    await click('Set a new date and time')
    const future = new Date(Date.now() + 3 * 86400000).toISOString().slice(0,16)
    await page.locator('#job-due').fill(future)
    await shot('03-retry')
    await submit('Retry job','retry')
    const updated = await native('/job/' + failed.id)
    expect(updated.retries).toBe(1)
    expect(Date.parse(updated.dueDate)).toBe(Date.parse(future + 'Z'))
    await inspect(timer.id)
    await click('Edit due date')
    await page.locator('#job-due').fill(future)
    await submit('Edit due date','due-date')
    expect(Date.parse((await native('/job/' + timer.id)).dueDate)).toBe(Date.parse(future + 'Z'))
    await menu('Recalculate due date')
    await click('Current time')
    await shot('04-recalculate')
    await submit('Recalculate due date','due-date')
    expect(Math.abs(Date.parse((await native('/job/' + timer.id)).dueDate) - Date.now() - 7*86400000)).toBeLessThan(60000)
    await menu('Recalculate due date')
    await submit('Recalculate due date','due-date')
    expect(Date.parse((await native('/job/' + timer.id)).dueDate)).toBeGreaterThan(Date.now() + 6*86400000)
    await menu('Suspend job')
    await submit('Suspend job','suspension')
    expect((await native('/job/' + timer.id)).suspended).toBe(true)
    await click('Activate job')
    await submit('Activate job','suspension')
    expect((await native('/job/' + timer.id)).suspended).toBe(false)
    await details.getByText(timer.jobDefinitionId).click()
    await details.getByText('Set priority').waitFor()
    await shot('05-definitions')
    await click('Set priority')
    await page.locator('#job-amount').fill('91')
    await page.locator('label[for="job-include"]').click()
    await submit('Set priority','priority')
    const def = '/job-definition/' + timer.jobDefinitionId
    expect((await native(def)).overridingJobPriority).toBe(91)
    expect((await native('/job/' + timer.id)).priority).toBe(91)
    if (extended) {
      // Zero is a valid override, distinct from clearing the model override.
      await click('Set priority')
      await page.locator('#job-amount').fill('0')
      expect(await dialog.locator('#job-include').isChecked()).toBe(false)
      await submit('Set priority', 'priority')
      expect((await native(def)).overridingJobPriority).toBe(0)
      expect((await native('/job/' + timer.id)).priority).toBe(91)
    }
    await menu('Clear override')
    expect(await dialog.locator('#job-include').count()).toBe(0)
    await submit('Clear override','priority')
    expect((await native(def)).overridingJobPriority).toBeNull()
    expect((await native('/job/' + timer.id)).priority).toBe(91)
    for (const verb of ['Suspend','Activate']) {
      const label = verb + ' definition'
      await menu(label)
      await page.locator('label[for="job-include"]').click()
      await submit(label, 'definition-suspension')
      expect((await native(def)).suspended).toBe(verb === 'Suspend')
      expect((await native('/job/' + timer.id)).suspended).toBe(verb === 'Suspend')
    }
    await inspect(failed.jobDefinitionId)
    await menu('Retry failed jobs')
    await click('Set a new date and time')
    await page.locator('#job-due').fill(future)
    await submit('Retry failed jobs', 'definition-retry')
    for (const j of fixture.failures) expect((await native('/job/' + j.id)).retries).toBe(1)
    await click('Back to jobs')
    await details.getByText(timer.id, {exact:true}).waitFor()
    await menu('Execute now')
    await submit('Execute now', 'execute', 'accepted')
    expect((await native('/job/count?jobId=' + timer.id)).count).toBe(0)
    expect((await native('/history/job-log/count?jobId=' + timer.id + '&successLog=true')).count).toBeGreaterThan(0)
    // Restore both synthetic failures, then exercise the selected-row workflow.
    for (const j of fixture.failures) {
      const reset = await fetch(base + '/job/' + j.id + '/retries', {method:'PUT', headers:{'Content-Type':'application/json'},body:JSON.stringify({ retries:0 })})
      expect(reset.ok).toBe(true)
    }
    await go()
    await page.locator('label[for="jobs-all"]').click()
    await click('Retry selection')
    await submit('Retry selection', 'retry')
    for (const j of fixture.failures) {
      const result = await native('/job/' + j.id)
      expect(result.retries).toBe(1)
      expect(Date.parse(result.dueDate)).toBe(Date.parse(future + 'Z'))
    }
    await page.setViewportSize({width:390,height:844})
    await page.locator('.eg-jobs .cards .cds--tile').first().waitFor()
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true)
    await page.waitForFunction(() => (document.querySelector('.ps-sidebar-root')?.getBoundingClientRect().width || 0) <= 49)
    await page.getByText('Retry selection · verified').waitFor()
    const content = page.locator('#main-content')
    expect(await content.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
    await content.evaluate(el => { el.scrollTop = 0 })
    await shot('06-phone')
    await page.setViewportSize({width:1440,height:900})
    await page.goto(origin + '/mission-control/processes/instances/' + failed.processInstanceId + '?engineId=' + engineId)
    await page.getByRole('tab',{name:'Jobs',exact:true}).click()
    await page.locator('.eg-jobs .job-table tr').filter({hasText:failed.id}).waitFor()
    await shot('07-instance')
    await page.goto(origin + '/mission-control/processes?engineId=' + engineId + '&process=' + key + '&version=1')
    await page.getByRole('tab',{name:'Job definitions',exact:true}).click()
    await page.locator('.eg-jobs .job-table tr').filter({hasText:timer.jobDefinitionId}).waitFor()
    await shot('08-version')
    await click('Version actions')
    await page.getByRole('menuitem',{name:'Set priority'}).click()
    await page.locator('#job-amount').fill('87')
    await dialog.locator('#job-reason').fill('Approve version priority')
    const review = dialog.getByRole('button', { name: 'Set priority' })
    expect(await review.isEnabled()).toBe(extended)
    expect(await dialog.locator('#job-include').isChecked()).toBe(false)
    await dialog.getByText(extended ? /Only new jobs receive/ : /Future-only priority unavailable/).waitFor()
    await shot('09-priority-review')
    const definitions = [timer.jobDefinitionId, failed.jobDefinitionId]
    const queued = async (): Promise<{ id: string; priority: number; jobDefinitionId: string }[]> =>
      native('/job?processDefinitionKey=' + key)
    const previous = await queued()
    expect(previous).toHaveLength(3)
    expect(previous.every(j => j.priority !== 87)).toBe(true)
    if (extended) {
      await submit('Set priority', 'priority')
      for (const id of definitions) expect((await native('/job-definition/' + id)).overridingJobPriority).toBe(87)
      for (const job of previous) expect((await native('/job/' + job.id)).priority).toBe(job.priority)
      const start = await fetch(base + '/process-definition/key/' + key + '/start', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
      })
      expect(start.ok).toBe(true)
      const fresh = await native('/job?processInstanceId=' + (await start.json()).id)
      expect(fresh).toHaveLength(2)
      expect(fresh.map((j: { jobDefinitionId: string }) => j.jobDefinitionId).sort()).toEqual([...definitions].sort())
      for (const job of fresh) expect(job.priority).toBe(87)
      for (const job of previous) expect((await native('/job/' + job.id)).priority).toBe(job.priority)
      // Refresh the reviewed counts and exercise the explicit cascade as well.
      await page.reload()
      await page.getByRole('tab', { name: 'Job definitions', exact: true }).click()
      await click('Version actions')
      await page.getByRole('menuitem', { name: 'Set priority' }).click()
    }
    await page.locator('#job-amount').fill('93')
    await page.locator('label[for="job-include"]').click()
    await submit('Set priority', 'priority')
    for (const id of definitions) expect((await native('/job-definition/' + id)).overridingJobPriority).toBe(93)
    const included = await queued()
    expect(included).toHaveLength(extended ? 5 : 3)
    for (const job of included) expect(job.priority).toBe(93)
    // Freeze a repeating start event while editing its cadence. The first
    // occurrence has no instance and needs to remain readable until verified.
    const scheduleKey = await fixture.deployWeeklyTimer()
    const scheduled = '/job?processDefinitionKey=' + scheduleKey
    const [weekly] = await native(scheduled)
    expect(weekly.processInstanceId).toBeNull()
    await go('processDefinitionKey=' + scheduleKey)
    await inspect(weekly.id)
    await menu('Suspend job')
    await submit('Suspend job', 'suspension')
    await menu('Edit due date')
    const shifted = new Date(Date.now() - 3 * 60000).toISOString().slice(0, 16)
    const shiftedMs = Date.parse(shifted + 'Z')
    await page.locator('#job-due').fill(shifted)
    await page.locator('label[for="job-include"]').click()
    await submit('Edit due date', 'due-date')
    const path = '/job/' + weekly.id
    expect(Date.parse((await native(path)).dueDate)).toBe(shiftedMs)

    // Drive the executor directly if it has not already acquired the job.
    const resumed = await fetch(base + path + '/suspended', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ suspended: false }),
    })
    expect(resumed.status).toBe(204)
    const fired = await fetch(base + path + '/execute', { method: 'POST' })
    expect([204, 404]).toContain(fired.status)
    expect((await native('/history/job-log/count?jobId=' + weekly.id + '&successLog=true')).count).toBe(1)
    const occurrences = await native(scheduled)
    expect(occurrences).toHaveLength(1)
    expect(occurrences[0].id).not.toBe(weekly.id)
    // The engine repeat expression serializes its start with second precision.
    expect(Math.abs(Date.parse(occurrences[0].dueDate) - shiftedMs - 7 * 86400000)).toBeLessThan(1000)
    await go('')
    await page.getByRole('button', { name:'View cleanup' }).waitFor()
    expect(errors).toEqual([])
  } catch (error) {
    await shot('failure')
    console.error('Jobs diagnostics', type, errors, (await page.locator('body').innerText()).slice(-750))
    throw error
  } finally {
    await browser.close()
    server.close()
  }
}
