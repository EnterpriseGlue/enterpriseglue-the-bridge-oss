import { test, expect, type Page } from '@playwright/test'
import { MockBrowserIdentityStack } from './utils/mockIdentityStack'
import { monitorBrowserDiagnostics } from './utils/browserDiagnostics'

const engineId = 'jobs-engine'
const base = '/mission-control/jobs?engineId=' + engineId

async function install(page: Page, write = false) {
  const diagnostics = monitorBrowserDiagnostics(page)
  const stack = new MockBrowserIdentityStack()
  await stack.install(page, process.env.PLAYWRIGHT_BASE_URL || 'http://localhost:5173')
  await page.route('**/api/authz/me/permissions', route => route.fulfill({ json: {
    userId: 'browser-admin-user', tenantId: null, platform: ['platform:dashboard:view'], projects: [],
    engines: [{ resourceId: engineId, permissions: ['engine:view', 'engine:edit', 'engine:instance:view', ...(write ? ['engine:instance:retry','engine:process:modify'] : [])], runtimePermissions: [] }],
    generatedAt: Date.now(), authorizationVersion: 'jobs-test',
  } }))
  await page.route(/\/engines-api\/engines(?:\?.*)?$/, route => route.fulfill({ json: [{
    id: engineId, name: 'Invoice processing', tenancyMode: 'dedicated', type: 'operaton',
    tenantResolutionStatus: 'ready', runtimeAccessScope: 'engine_wide',
  }, { id: 'outside', name: 'Restricted engine', type: 'camunda7' }] }))
  const writes: string[] = []
  const rows = ['one','two'].map(id => ({
    id, revision:'a'.repeat(64), activity:'Validate ' + id, process:'Invoice v3', processDefinitionId:'invoice:3', instance:'instance-' + id,
    type:'async-continuation', config:null, priority:10, due:null, retries:0, failure:true, paused:false, def:'worker',
  }))
  await page.route(/\/mission-control-api\/job-management(?:\?|\/)/, route => {
    const req = route.request()
    const params = new URL(req.url()).searchParams
    if (req.method() === 'POST') {
      const id = req.url().split('/').slice(-2)[0]
      writes.push(id)
      expect(req.postDataJSON()).toMatchObject({ retries:1, engineId, confirmed:true, reason:'Ready' })
      expect(req.postDataJSON()).not.toHaveProperty('dueDate')
      return route.fulfill({ json:{ status:id === 'one' ? 'verified' : 'failed', target:id } })
    }
    expect(params.get('engineId')).toBe(engineId)
    if (params.get('view') === 'trace') return route.fulfill({ json:{rows:[],total:0,trace:null} })
    if (params.get('view') === 'history') return route.fulfill({ json:{rows:[],total:0} })
    const empty = params.has('activityId')
    return route.fulfill({ json:{rows:empty ? [] : rows, total:empty ? 0 : 2, counts:[2,2,0,0]} })
  })
  return { diagnostics, writes }
}

test('Jobs preserves read-only scope, keyboard access and empty history', async ({page}) => {
  const {diagnostics,writes} = await install(page)
  await page.goto(base)
  const failed = page.getByRole('button',{name:/Failed\s*2/})
  await failed.focus()
  await page.keyboard.press('Enter')
  await expect(failed).toHaveAttribute('aria-pressed','true')
  await page.getByRole('link',{name:'Validate one'}).click()
  await expect(page.getByText('Read only',{exact:true})).toBeVisible()
  await expect(page.getByRole('button',{name:'Retry job'})).toHaveCount(0)
  await page.getByText('Stack trace').click()
  await expect(page.getByText('No trace is available for this failure.')).toBeVisible()
  await page.keyboard.press('Escape')
  await page.getByText('View job log').click()
  await expect(page.getByText('No recorded events')).toBeVisible()
  await page.getByText('Back to jobs').click()
  await expect(failed).toHaveAttribute('aria-pressed','true')
  expect(writes).toEqual([])
  await diagnostics.expectClean('Jobs read access')
})

test('Jobs selection reports per-job partial failure and keeps the previous date', async ({page}) => {
  const {diagnostics,writes} = await install(page,true)
  await page.goto(base)
  await page.locator('label[for="jobs-all"]').click()
  await page.getByText('Retry selection').click()
  const modal = page.getByRole('dialog')
  await expect(modal.getByRole('button',{name:'Retry selection'})).toBeDisabled()
  await modal.locator('#job-reason').fill('Ready')
  await modal.getByRole('button',{name:'Retry selection'}).click()
  await expect(page.getByText('Partial update')).toBeVisible()
  await expect(page.getByText(/two · failed/)).toBeVisible()
  expect(writes).toEqual(['one','two'])
  await diagnostics.expectClean('Jobs partial failure')
})

for (const extended of [true, false]) {
  test('Version priority scope with ' + (extended ? 'full' : 'partial') + ' engine support', async ({ page }) => {
    const { diagnostics } = await install(page, true)
    const changes: string[] = []
    await page.route(/\/mission-control-api\/job-management(?:\?|\/)/, route => {
      const req = route.request()
      if (req.method() === 'POST') {
        expect(req.postDataJSON()).toMatchObject({ priority: 0, includeJobs: !extended, engineId, confirmed: true, reason: 'Reviewed' })
        expect(req.url()).toMatch(/\/priority$/)
        const target = req.url().split('/').at(-2)!
        changes.push(target)
        return route.fulfill({ json: { status: 'verified', target } })
      }
      const rows = ['one', 'two'].map((id, i) => ({
        id, revision: 'a'.repeat(64), activity: 'Check ' + id, process: 'Invoice v3', processDefinitionId: 'invoice:3',
        existing: i + 1, exhausted: 0, priority: i ? 5 : null, futureOnlyPriority: !i || extended,
        type: 'timer', config: null, instance: null, failure: false, paused: false, def: id,
      }))
      return route.fulfill({ json: { rows, total: 2 } })
    })
    await page.goto(base + '&processDefinitionId=invoice:3')
    await page.getByRole('button', { name: 'Version actions' }).click()
    await page.getByRole('menuitem', { name: 'Set priority' }).click()
    const dialog = page.getByRole('dialog')
    await expect(dialog.getByText('Mixed priorities')).toBeVisible()
    const save = dialog.getByRole('button', { name: 'Set priority' })
    const include = dialog.getByRole('checkbox', { name: 'Include existing jobs (3)' })
    await expect(include).not.toBeChecked()
    await dialog.locator('#job-reason').fill('Reviewed')
    await expect(save).toBeDisabled()
    await dialog.locator('#job-amount').fill('0')
    if (extended) {
      await expect(dialog.getByText(/Only new jobs receive/)).toBeVisible()
    } else {
      await expect(dialog.getByText('Future-only priority unavailable')).toBeVisible()
      await expect(save).toBeDisabled()
      await include.focus()
      await page.keyboard.press('Space')
    }
    await expect(save).toBeEnabled()
    await save.click()
    await expect(page.getByText('Set priority · verified')).toBeVisible()
    expect(changes).toEqual(['one', 'two'])
    await diagnostics.expectClean('Priority scope')
  })
}
