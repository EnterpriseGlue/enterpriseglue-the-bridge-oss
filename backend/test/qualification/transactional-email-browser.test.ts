import { chromium } from '@playwright/test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { sendCloudOrganizationNotification, sendMembershipDecisionEmail } from '@enterpriseglue/shared/services/email/cloud-organization.js';
import { sendEmailWithConfig } from '@enterpriseglue/shared/services/email/config.js';
import { accountMessagesSchema } from '@enterpriseglue/shared/services/email/account-messages.js';
import { renderCloudEmail, renderDiscovery, renderExistingAccount, renderMicrosoftVerification, renderSignIn } from '@enterpriseglue/shared/services/email/cloud-template.js';
import { renderAccountMail, renderInvitation } from '@enterpriseglue/shared/services/email/account-mail.js';
import { support } from '@enterpriseglue/shared/services/email/default-templates.js';
import { testMessages } from '../../__tests__/fixtures/account-messages.js';

vi.mock('@enterpriseglue/shared/db/data-source.js', () => ({
  getDataSource: async () => ({getRepository:()=>({
    findOneBy:async()=>({email:'alex@example.test',name:'Northwind Labs',slug:'northwind'}),
  })}),
}));
vi.mock('@enterpriseglue/shared/services/email/config.js', () => ({
  sendEmailWithConfig:vi.fn(async()=>({success:true})),
}));
vi.mock('@enterpriseglue/shared/config/index.js', async () => ({
  config: {frontendUrl:'https://app.example.test',tenancyCloudRequired:true,cloudAccountIdentityEnabled:true,
    cloudOrganizationReviewEmail:'review@example.test',documentationOrigin:'https://docs.example.test',
    accountMessages:process.env.EG_EMAIL_FIXTURE ? JSON.parse(process.env.EG_EMAIL_FIXTURE)
      : (await import('../../__tests__/fixtures/account-messages.js')).testMessages},
}));

it('keeps complete email actions and readable fields at desktop, zoom and phone widths', async () => {
  const config = accountMessagesSchema.parse(process.env.EG_EMAIL_FIXTURE ? JSON.parse(process.env.EG_EMAIL_FIXTURE) : testMessages);
  const to = 'alex@example.test';
  const origin = 'https://app.example.test';
  const url = origin+'/api/auth/cloud-signup/email/verify?token=sample';
  const inviteUrl = origin+'/t/northwind/invite/sample';
  const name = 'Northwind Labs';
  const cases: Record<string,ReturnType<typeof renderCloudEmail>> = {
    signin:renderSignIn(url),
    reading:renderSignIn(url+'&intent=documentation',true),
    existing:renderExistingAccount(origin+'/login'),
    microsoft:renderMicrosoftVerification(origin+'/api/auth/cloud-signup/microsoft/email/verify?token=sample'),
    discovery:renderDiscovery(origin+'/login#discovery_token=sample','Alex'),
    support:support({userEmail:to,subject:'Support request',message:'Design & delivery'}),
    verification:renderAccountMail('email_verification',{platformName:'EnterpriseGlue',firstName:'Alex',to,url:origin+'/verify-email?token=sample'}),
    welcome:renderAccountMail('welcome',{platformName:'EnterpriseGlue',firstName:'Alex',to,url:origin+'/login',temporaryPassword:'Example only'}),
    reset:renderAccountMail('password_reset',{platformName:'EnterpriseGlue',firstName:'Alex',to,url:origin+'/password-reset?token=sample'}),
    stress:renderCloudEmail({subject:'A'.repeat(160),detail:'B'.repeat(300),actions:[{label:'C'.repeat(160),url}]}),
  };
  for (const resourceType of ['tenant','project','engine','platform_user'] as const) {
    const resourceName = resourceType==='project' ? 'Order review' : resourceType==='engine' ? 'Order processing' : undefined;
    cases[resourceType]=renderInvitation({to,invitedByName:'Morgan',tenantName:name,resourceName,inviteUrl,resourceType},'EnterpriseGlue');
  }
  const common = {schemaName:'cloud-organization-notification',schemaVersion:1,
    requestId:'51e4c1fd-08a0-4b13-b944-c7a8db607ef1',accountId:'reader',name,email:to,slug:'northwind'} as const;
  const capture = vi.mocked(sendEmailWithConfig);
  for (const kind of ['review_requested','received','ready','approved','joined','declined','rejected'] as const) {
    capture.mockClear();
    if(kind==='joined'||kind==='declined')await sendMembershipDecisionEmail('northwind','reader',kind==='joined'?'approve':'decline');
    else if(kind==='rejected')await sendCloudOrganizationNotification({...common,kind,reason:'Please choose a different organization address.'});
    else await sendCloudOrganizationNotification({...common,kind});
    expect(capture).toHaveBeenCalledTimes(1);
    const [,recipient,subject,html,text]=capture.mock.calls[0]!;
    expect(recipient).toBe(kind==='review_requested'?'review@example.test':to);
    expect(text).toBeTruthy();
    cases[kind]={subject,html,text:text!};
  }
  const folder=process.env.EG_EMAIL_EVIDENCE;
  const logo = await readFile('../frontend/public/favicon-light.png');
  const browser=await chromium.launch();
  try {
    const page=await browser.newPage();
    await page.route('**/*',route=>route.request().url()==='https://app.example.test/favicon-light.png'
      ? route.fulfill({body:logo,contentType:'image/png'}) : route.abort());
    for(const [width,scheme] of [[1440,'light'],[720,'light'],[390,'dark'],[320,'light']] as const){
      await page.setViewportSize({width,height:900});
      await page.emulateMedia({colorScheme:scheme});
      if(folder)await mkdir(join(folder,String(width)),{recursive:true});
      for (const [key,mail] of Object.entries(cases)){
        await page.setContent(mail.html);
        expect(await page.locator('body').innerText()).not.toMatch(/{{|\{(?:name|email|minutes)\}|\b(?:undefined|null)\b/);
        expect(await page.locator('h1').count()).toBe(1);
        const metrics=await page.evaluate(()=>({
          fits:document.documentElement.scrollWidth<=innerWidth+1,
          actions:[...document.links].map(el=>({href:el.href,height:el.getBoundingClientRect().height,right:el.getBoundingClientRect().right})),
          background:getComputedStyle(document.querySelector('table')!).backgroundColor,
        }));
        expect(metrics.fits,key+' width '+width).toBe(true);
        expect(metrics.background).toBe(scheme==='dark'?'rgb(38, 38, 38)':'rgb(255, 255, 255)');
        for(const link of metrics.actions){
          expect(link.height).toBeGreaterThanOrEqual(44);
          expect(link.right).toBeLessThanOrEqual(width+1);
          expect(mail.text).toContain(link.href);
        }
        if(folder && ['project','review_requested','ready','verification'].includes(key) && [1440,390].includes(width))
          await page.screenshot({path:join(folder,String(width),key+'.png')});
      }
    }
    // Check the reading order and links with remote images and CSS removed.
    for(const [key,mail] of Object.entries(cases)){
      await page.setContent(mail.html.replace(/<style>[\s\S]*?<\/style>|<img\b[^>]*>| style="[^"]*"/gi,''));
      const content = await page.locator('body').innerText();
      expect(content,key).toContain('EnterpriseGlue');
      const actions=await page.evaluate(()=>Array.from(document.links,node=>({url:node.href,label:node.innerText})));
      expect(actions.length,key).toBe(key==='support'?0:1+(key==='review_requested'||key==='ready'&&!!config.ready.guide||
        key==='received'&&!!config.received.guide||key==='approved'&&!!config.approved.guide?1:0));
      for(const {url,label} of actions) {
        expect(label.trim()).not.toBe('');
        expect(mail.text).toContain(label+'\n'+url);
      }
    }
    if(folder)await writeFile(join(folder,'samples.json'),JSON.stringify(cases));
  } finally {await browser.close()}
},60_000);
