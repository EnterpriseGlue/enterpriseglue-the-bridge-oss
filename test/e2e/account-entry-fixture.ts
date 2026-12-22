import { createHash } from 'node:crypto';
import type { Page } from '@playwright/test';
import { sampleEntry } from '../fixtures/account-entry';

export async function accountFixture(page: Page, { settings = false } = {}) {
  const ownerId = 'test.accounts';
  const plugin = settings
    ? `{routes: [{
        path: 'cloud/onboarding', authz: {actionId: 'platform.tenants.self_create'},
        element: host.runtime.react.createElement('h1', null, 'Request an organization')
      }], accountPanels: {methodHint: Object.assign(() => null, {presentation: {
        offerEnrollmentInSettings: true, connectionLabel: name => 'Connect or verify ' + name
      }})}}`
    : '{}';
  const source = 'globalThis.__ENTERPRISEGLUE_REGISTER_SYSTEM_FRONTEND_MODULE_V1__({' +
    'ownerId:"test.accounts",accountEntry:'+JSON.stringify(sampleEntry)+',activate(host){return '+plugin+'}});';
  const entryPath = '/test-accounts.js';
  const integrity = 'sha256-'+createHash('sha256').update(source).digest('base64');
  await page.route('**'+entryPath,route=>route.fulfill({contentType:'text/javascript',body:source}));
  await page.route('**/.well-known/enterpriseglue/runtime-config.json',route=>route.fulfill({
    json: {systemFrontendModules:[{ownerId,entryPath,integrity,required:true}]},
  }));
}
