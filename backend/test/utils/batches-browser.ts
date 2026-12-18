import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { once } from 'node:events'
import express, { type Express } from 'express'
import { expect } from 'vitest'
import { getDataSource } from '@enterpriseglue/shared/db/data-source.js'
import { AuditLog } from '@enterpriseglue/shared/infrastructure/persistence/entities/AuditLog.js'
import type { provisionBatches } from './batches-fixture.js'

export async function exerciseBatches(app: Express, token: string, engineId: string, base: string, type: string,
  fixture: Awaited<ReturnType<typeof provisionBatches>>, browserType: 'chromium'|'firefox'|'webkit',
  automatic?:{batchId:string;verify:(result:{accepted:string[];rejected:string[]})=>Promise<void>}) {
  const playwright = createRequire(import.meta.url)('@playwright/test') as typeof import('@playwright/test')
  const dist = fileURLToPath(new URL('../../../frontend/dist/', import.meta.url))
  const host = express().use(express.static(dist))
    .get(/^\/(?:t\/default\/)?mission-control(?:\/.*)?$/, (_, res) => res.sendFile('index.html', { root: dist }))
    .use(app)
  const server = host.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Loopback listener required')
  const origin = 'http://127.0.0.1:' + address.port
  const browser = await playwright[browserType].launch()
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' })
  const errors: string[] = []
  let stage='navigation'
  page.on('pageerror', e => errors.push(e.name))
  page.on('console', message => {
    if (['warning', 'error'].includes(message.type())) errors.push(stage + ' ' + message.type() + ': ' + message.text().slice(0, 180))
  })
  page.on('requestfailed', r => errors.push(r.method() + ' ' + new URL(r.url()).pathname + ' ' + (new URL(r.url()).searchParams.get('view') ?? '') + ' ' + r.failure()?.errorText))
  page.on('response', r => { if (r.status() >= 400) errors.push(r.status() + ' ' + new URL(r.url()).pathname) })
  page.setDefaultTimeout(20000)

  const ui=page.locator('.eg-batches')
  const click=(name:string)=>page.getByText(name,{exact:true}).filter({visible:true}).first().click()
  const check=(id:string)=>page.locator('label[for="'+id+'"]').first().click()
  const advance=()=>page.locator('#batch-continue').click()
  const dialog=page.getByRole('dialog')
  const shot=async (label:string)=>{
    stage=label
    await page.mouse.move(1,1)
    await page.evaluate(()=>document.fonts.ready)
    await page.waitForTimeout(300)
    if(process.env.EG_OPERATIONS_EVIDENCE)await page.screenshot({path:process.env.EG_OPERATIONS_EVIDENCE+'/'+type+'-'+browserType+'-'+label+'.png'})
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true)
    expect(await page.getByText(/something went wrong|application error/i).count()).toBe(0)
  }
  async function submit(path:string, action:()=>Promise<unknown>){
    const [res]=await Promise.all([
      page.waitForResponse(r=>r.request().method()==='POST'&&r.url().endsWith('/batch-management/'+path)),action(),
    ])
    expect(res.status(),(await res.text()).slice(0,120)).toBe(200)
    const outcome=await res.json()
    expect(outcome.status).toBe('accepted')
    const audit=await (await getDataSource()).getRepository(AuditLog).findOneBy({id:outcome.id,resourceId:engineId})
    expect(JSON.parse(audit!.details!)).toMatchObject({reason:'Review sample batch'})
    return outcome
  }
  try {
    await page.context().addCookies([{name:'accessToken',value:token,url:origin,httpOnly:true}])
    if (automatic) {
      await page.goto(origin+'/mission-control/batches?engineId='+engineId)
      const search=ui.getByRole('searchbox').first()
      await search.fill(automatic.batchId)
      await ui.getByText(automatic.batchId,{exact:true}).first().waitFor()
      await click('Review failed jobs')
      await ui.getByText('Retry all (7)',{exact:true}).waitFor()
      await click('View stack trace')
      await dialog.getByText(/Exception details redacted/).first().waitFor()
      expect(await dialog.innerText()).not.toContain('invoiceReleaseApproved')
      await shot('11-executor-trace')
      await page.keyboard.press('Escape')
      await dialog.waitFor({state:'hidden'})
      await click('Retry all (7)')
      await dialog.locator('#batch-reason').fill('Review sample batch')
      await shot('12-executor-retry')
      const result=await submit('retry',()=>dialog.getByRole('button',{name:'Retry all',exact:true}).click())
      await automatic.verify(result)
      await click('Back to batches')
      await ui.getByRole('tab',{name:'Completed',exact:true}).click()
      await search.fill(automatic.batchId)
      await ui.getByText(automatic.batchId,{exact:true}).first().waitFor()
      await ui.getByRole('complementary',{name:'Batch details'}).getByText('Completed',{exact:true}).waitFor()
      await shot('13-executor-complete')
      expect(errors).toEqual([])
      return
    }
    const blocked=await fixture.blocked(8)
    const target=await fixture.start()
    // Search must reach a real engine-only batch past the first inventory group.
    if (browserType==='chromium') {
      const oldest = await fixture.api('/process-instance/suspended-async',{processInstanceIds:[target],suspended:true})
      for(let i=0;i<100;i+=5) {
        await Promise.all(Array.from({length:5},()=>fixture.api('/process-instance/suspended-async',{
          processInstanceIds:[target],suspended:true,
        })))
      }
      const batchPage=await fixture.api('/batch?firstResult=100&maxResults=10&sortBy=batchId&sortOrder=desc')
      expect(batchPage.length).toBeGreaterThan(0)
      expect(oldest.id).toBeTruthy()
      await page.goto(origin+'/mission-control/batches?engineId='+engineId)
      const lookup=ui.getByRole('searchbox').first()
      await lookup.fill(batchPage[0].id)
      await ui.getByText(batchPage[0].id,{exact:true}).first().waitFor()
      await click('Filters')
      await ui.getByText('Clear filters',{exact:true}).waitFor()
      await shot('09-global-search')
      await click('Clear filters')
    }
    if (browserType!=='chromium') await page.goto(origin+'/mission-control/batches?engineId='+engineId)
    const search=ui.getByRole('searchbox').first()
    await search.fill(blocked.id)
    await ui.getByText(blocked.id,{exact:true}).first().waitFor()
    await ui.getByText('Review failed jobs',{exact:false}).first().waitFor()
    await shot('01-overview')
    await click('Review failed jobs')
    await ui.getByText('Retry all (8)').waitFor()
    await shot('02-recovery')
    const picks=ui.locator('tbody .check label')
    await picks.first().click()
    await ui.getByRole('button',{name:'Next page'}).click()
    await picks.last().click()
    await ui.getByText('2 selected').waitFor()
    await click('Retry selected')
    await dialog.locator('#batch-reason').fill('Review sample batch')
    await shot('03-retry')
    const retry=await submit('retry',()=>dialog.getByRole('button',{name:'Retry selected'}).click())
    expect(retry.accepted).toHaveLength(2)
    await ui.getByText('Retry all (6)').waitFor()
    for(const id of retry.accepted)await fixture.execute(id)
    await click('Back to batches')
    await click('New batch')
    await check('operation-suspend')
    await shot('04-new')
    await advance()
    await page.locator('#filter-ids').fill(target)
    await page.locator('#filter-business').fill(fixture.key)
    await click('Save query')
    await dialog.locator('#save-name').fill('Invoice exception')
    await dialog.getByRole('button',{name:'Save',exact:true}).click()
    await click('Reset')
    await click('Invoice exception')
    await ui.getByText('Complete the saved filters').waitFor()
    expect(await page.locator('#filter-business').inputValue()).toBe('')
    expect(await page.locator('#filter-ids').inputValue()).toBe(target)
    expect(await ui.getByRole('button',{name:'Apply filters'}).isDisabled()).toBe(true)
    expect(await page.evaluate(()=>Object.values(localStorage).join(' '))).not.toContain(fixture.key)
    await shot('10-private-filters')
    await page.locator('#filter-business').fill(fixture.key)
    await click('Apply filters')
    await check('pick-'+target)
    await advance()
    await page.locator('#review-reason').fill('Review sample batch')
    await ui.getByRole('heading',{name:'1 record in scope',exact:true}).waitFor()
    await shot('05-review')
    const created=await submit('suspend',advance)
    await ui.getByText('Batch accepted',{exact:true}).waitFor()
    await click('Monitor batch')
    await ui.getByText(created.resultId,{exact:true}).first().waitFor()
    await fixture.finish(created.resultId)
    expect((await fixture.api('/process-instance/'+target)).suspended).toBe(true)
    await ui.getByRole('tab',{name:'Completed',exact:true}).click()
    await search.fill(created.resultId)
    await ui.getByText(created.resultId,{exact:true}).first().waitFor()
    await shot('06-history')
    await page.setViewportSize({width:390,height:844})
    await shot('07-mobile')
    await page.setViewportSize({width:720,height:450})
    await shot('08-reflow')
    expect(errors).toEqual([])
  }catch(error){
    console.error('Batch browser diagnostics',browserType,type,errors,(await page.locator('body').innerText()).slice(-580))
    await shot('failure')
    throw error
  }finally{
    await browser.close()
    server.close()
  }
}
