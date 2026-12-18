import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { once } from 'node:events'
import express, { type Express } from 'express'
import { expect } from 'vitest'

type BrowserType = 'chromium'|'firefox'|'webkit'
type Scenario = {kind:'lock'; jobId:string} |
  {kind:'failures';batchId:string;jobId:string;cleanupId:string;trendEngine?:string}

export function exerciseMonitoring(app:Express,token:string,engineId:string,type:string,
  browser:BrowserType,batchId:string,jobId:string,cleanupId:string,trendEngine?:string) {
  return visit(app,token,engineId,type,browser,{kind:'failures',batchId,jobId,cleanupId,trendEngine})
}

export function exerciseLock(app:Express,token:string,engineId:string,type:string,browser:BrowserType,jobId:string) {
  return visit(app,token,engineId,type,browser,{kind:'lock',jobId})
}

async function visit(app:Express,token:string,engineId:string,type:string,browserType:BrowserType,scenario:Scenario) {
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

  const ui=page.locator('.eg-monitor')
  const click=(name:string)=>page.getByText(name,{exact:true}).filter({visible:true}).first().click()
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

  try {
    await page.context().addCookies([{name:'accessToken',value:token,url:origin,httpOnly:true}])
    const url=origin+'/mission-control/monitoring?engineId='+engineId
    await page.goto(url)
    const search=ui.locator('#monitor-search')
    await search.waitFor()
    const {jobId}=scenario
    if(scenario.kind==='lock'){
      await ui.getByText('All sources current',{exact:true}).waitFor()
      await search.fill(jobId)
      await ui.getByText('Long-running job lock',{exact:true}).first().waitFor()
      await shot('01-queue')
      await click('Long-running job lock')
      await ui.getByText('Same lock observed for 30 min',{exact:true}).first().waitFor()
      await ui.getByText('Medium confidence',{exact:true}).first().waitFor()
      await shot('02-investigation')
      await click('Open Jobs')
      await page.locator('.eg-jobs').getByText(jobId,{exact:true}).first().waitFor()
      await page.goBack()
      await ui.getByText('Same lock observed for 30 min',{exact:true}).first().waitFor()
      await click('Back to alerts')
      expect(await search.inputValue()).toBe(jobId)
      await click('Data sources')
      await ui.getByText(/Lock monitoring checks for the same active job lock/).waitFor()
      await shot('03-coverage')
      expect(errors).toEqual([])
      return
    }
    const {batchId,cleanupId,trendEngine}=scenario
    await shot('01-overview')
    if(browserType==='chromium'){
      await search.fill(cleanupId)
      await click('History cleanup failed')
      await click('Open History cleanup')
      await page.getByText('Monitoring alert',{exact:true}).first().waitFor()
      await page.getByText(cleanupId,{exact:true}).first().waitFor()
      await page.goto(url)
      await click('Acknowledged (1)')
      await search.fill(jobId)
      await click('Job retries exhausted')
      await click('Open Jobs')
      await page.locator('.eg-jobs').getByText(jobId,{exact:true}).first().waitFor()
      await page.goto(url)
    }
    if(browserType!=='chromium')await click('Acknowledged (2)')
    await search.fill(batchId)
    await ui.getByText('Batch retries exhausted',{exact:true}).first().click()
    await ui.getByText('7 failed jobs',{exact:true}).first().waitFor()
    await shot('02-investigation')
    if(browserType==='chromium'){
      const ack=ui.getByRole('button',{name:'Acknowledge',exact:true})
      await ack.click()
      await page.keyboard.press('Escape')
      await page.waitForFunction(()=>document.activeElement?.id==='monitor-ack')
      await ack.click()
      const submit=dialog.getByRole('button',{name:'Acknowledge',exact:true})
      expect(await submit.isDisabled()).toBe(true)
      await dialog.getByLabel('Handoff note').fill('Operations team is reviewing this batch.')
      await shot('03-handoff')
      const [res]=await Promise.all([page.waitForResponse(r=>r.url().endsWith('/monitoring/acknowledge')),submit.click()])
      expect(res.status()).toBe(200)
      await ui.getByText(/Reminders paused/).first().waitFor()
    }
    await ui.getByText('Acknowledged',{exact:true}).first().waitFor()
    await click('Open Batches')
    await page.locator('.eg-batches').getByText(batchId,{exact:true}).first().waitFor()
    await page.goBack()
    await ui.getByText('7 failed jobs',{exact:true}).first().waitFor()
    await click('Back to alerts')
    expect(await search.inputValue()).toBe(batchId)
    await page.goto(url)
    await click('Acknowledged (2)')
    await search.fill(batchId)
    await ui.getByText('Batch retries exhausted',{exact:true}).first().click()
    await ui.getByText(/Reminders paused/).first().waitFor()
    await click('Back to alerts')
    expect(await search.inputValue()).toBe(batchId)
    await click('Trends')
    await ui.getByText('Insufficient data',{exact:true}).waitFor()
    await shot('04-trends')
    await click('Rules')
    await click('Possible orphaned job')
    await ui.getByText(/Three consecutive reads/).first().waitFor()
    await click('Data sources')
    await ui.getByText(/Lock monitoring needs/).first().waitFor()
    await shot('05-sources')
    await click('Alerts')
    await page.setViewportSize({width:390,height:844})
    await shot('06-phone')
    await page.setViewportSize({width:720,height:450})
    await shot('07-reflow')
    if(trendEngine){
      await page.setViewportSize({width:1440,height:900})
      await page.goto(origin+'/mission-control/monitoring?engineId='+trendEngine)
      await click('Trends')
      await ui.getByText('7 of 7 consecutive daily samples',{exact:true}).first().waitFor()
      await ui.locator('.chart svg').first().waitFor()
      await shot('08-projection')
      await click('View daily counts')
      const counts=ui.locator('.cds--accordion .card, .cds--accordion tbody tr')
      await counts.nth(6).waitFor()
      const daily=await counts.allTextContents()
      expect(daily).toHaveLength(7)
      expect(new Set(daily.map(row=>row.match(/\d{4}-\d\d-\d\d/)?.[0])).size).toBe(7)
      for(const row of daily)expect(row).toContain('UTC')
    }
    expect(errors).toEqual([])
  }catch(error){
    console.error('Monitoring browser diagnostics',browserType,type,errors,(await page.locator('body').innerText()).slice(-580))
    await shot('failure')
    throw error
  }finally{
    await browser.close()
    server.close()
  }
}
