import { accountFixture } from './account-entry-fixture';
import { test, expect } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';

test('documentation sign-in is an account-only journey on desktop and mobile @documentation-account', async ({ page }, testInfo) => {
  await accountFixture(page);
  const writes: string[] = [];
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
  await page.route('**/api/**', async (route) => {
    const request = route.request(); const path = new URL(request.url()).pathname;
    if (!path.startsWith('/api/')) return route.continue();
    if (request.method() === 'POST') writes.push(path);
    const body = path === '/api/tenancy/capabilities' ? { mode: 'pooled', rootTenantAliasesEnabled: false, tenantScopedLoginRequired: true, databaseIsolation: 'postgres-rls', customDomainsEnabled: true, organizationDiscoveryEnabled: true, signedPlacementAssertionsEnabled: true }
      : path === '/api/plugins/v1/frontend' ? { apiVersion: 'frontend-bootstrap.plugin.enterpriseglue.io/v1', revision: 1, issues: [], plugins: [] }
      : path === '/api/auth/cloud-signup/email/challenge' ? { siteKey: null }
      : path === '/api/auth/cloud-signup/providers' ? [{ id: 'google', displayName: 'Google', protocol: 'oidc' }]
      : {};
    await route.fulfill({ status: ['/api/auth/me', '/api/auth/refresh'].includes(path) ? 401 : 200, contentType: 'application/json', body: JSON.stringify(body) });
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/documentation/access?state=${'s'.repeat(43)}&challenge=${'c'.repeat(43)}`);
  await expect(page.getByRole('heading', { name: 'Continue to EnterpriseGlue' }), errors.join('\n')).toBeVisible();
  await expect(page.locator('.cds--g100 .eg-login-shell--process')).toHaveCSS('background-color', 'rgb(8, 9, 13)');
  await expect(page.locator('.eg-login-landscape')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Continue with Google' })).toBeVisible();
  await expect(page.getByText(/without joining an organization/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Create an organization' })).toHaveCount(0);
  await page.getByRole('link', { name: 'Continue with email' }).focus();
  await expect(page.getByRole('link', { name: 'Continue with email' })).toBeFocused();
  // Capture canonical visual evidence once; exercise the journey in every browser.
  if (testInfo.project.name === 'chromium') await page.screenshot({ path: testInfo.outputPath('documentation-account-desktop-1440x900.png') });
  // Signup and returning login now use one account chooser.
  await expect(page.getByRole('link', {name:'Continue with email'})).toHaveAttribute('href','/signup/email?intent=documentation');
  await page.getByRole('link', { name: 'Continue with email' }).click();
  await expect(page).toHaveURL(/\/signup\/email\?intent=documentation$/);
  expect(writes.some((path) => path.startsWith('/api/platform/cloud'))).toBe(false);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole('textbox', { name: 'Email address' })).toBeVisible();
  await expect(page.locator('.cds--g100 .eg-login-shell--process')).toHaveCSS('background-color', 'rgb(8, 9, 13)');
  await expect(page.getByRole('button', { name: 'Continue with email' })).toBeEnabled();
  await expect(page.getByText('Could not continue')).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  if (testInfo.project.name === 'chromium') await page.screenshot({ path: testInfo.outputPath('documentation-account-mobile.png') });
});

test('documentation profile edits the shared account without organization onboarding @documentation-account', async ({ page, browserName }, testInfo) => {
  await accountFixture(page, { settings: true });
  const writes: string[] = []; let fail = true;
  const evidence = testInfo.project.name === 'chromium' ? process.env.DOCUMENTATION_ACCOUNT_EVIDENCE_DIR : undefined;
  await page.setViewportSize({width:1440, height:900});
  const providers = [
    { id: 'google', displayName: 'Google', organization: null, protocol: 'oidc', linked: true },
    { id: 'work', displayName: 'Microsoft', organization: null, protocol: 'oidc', linked: false },
  ];
  const user = { id: 'reader', email: 'reader@example.test', accountAccess: { platformAdministrator: false, passkeyEnrollment: true }, firstName: 'Alex', lastName: 'Reader', isActive: true, isEmailVerified: true, mustResetPassword: false, createdAt: Date.now(), session: { principal: { type: 'user', id: 'reader' }, tenant: { id: null } } };
  await page.route('**/api/**', async route => {
    const request=route.request();const path=new URL(request.url()).pathname;
    if(!path.startsWith('/api/'))return route.continue();
    if(!['GET','HEAD'].includes(request.method()))writes.push(path);
    if(path==='/api/auth/me'&&request.method()==='PATCH'){
      if(fail)return route.fulfill({status:503,json:{error:'Unavailable'}});
      Object.assign(user,request.postDataJSON());
    }
    const body=path==='/api/auth/me/identity-providers'?{providers}
      :path==='/api/authz/me/permissions'?{userId:user.id, tenantId:null, platform:['platform:tenants:self-create'], projects:[], engines:[], tenant:null, authorizationVersion:'account-settings', generatedAt:Date.now()}
      :path==='/api/auth/me'?user
      :path==='/api/auth/documentation/configuration'?{documentationOrigin:'https://docs.example.test'}
      :path==='/api/tenancy/capabilities'?{mode:'pooled',rootTenantAliasesEnabled:false,tenantScopedLoginRequired:true,databaseIsolation:'postgres-rls',customDomainsEnabled:true,organizationDiscoveryEnabled:true,signedPlacementAssertionsEnabled:true}
      :path==='/api/plugins/v1/frontend'?{apiVersion:'frontend-bootstrap.plugin.enterpriseglue.io/v1',revision:1,issues:[],plugins:[]}:{};
    await route.fulfill({status:200,json:body});
  });
  await page.goto('/documentation/access?view=account');
  await expect(page.getByRole('heading',{name:'Account settings',level:1})).toBeVisible();
  await expect(page.getByText(user.email,{exact:true})).toBeVisible();
  await expect(page.getByRole('form', {name:'Profile'})).toBeVisible();
  await expect(page.locator('.eg-login-landscape')).toBeVisible();
  await expect(page.locator('.eg-login-landscape')).toHaveAttribute('aria-hidden', 'true');
  await expect(page.getByRole('region', {name:'Sign-in methods'})).toBeVisible();
  await expect(page.getByText('Google connected')).toBeVisible();
  if (await page.evaluate(() => typeof PublicKeyCredential !== 'undefined')) {
    await expect(page.getByRole('button', {name:'Add a passkey'})).toBeEnabled();
  }
  await expect(page.getByRole('button', {name:/Google/})).toHaveCount(0);
  const connect = page.getByRole('button', {name:'Connect or verify Microsoft'});
  await expect(connect).toBeEnabled();
  await connect.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('button', {name:'Confirm and continue'})).toBeFocused();
  if (evidence) {
    await mkdir(evidence, {recursive:true});
    await page.evaluate(()=>document.fonts.ready);
    await page.screenshot({path:join(evidence,'confirm-connection.png')});
  }
  // macOS WebKit includes buttons in sequential keyboard navigation with Option+Tab.
  await page.keyboard.press(browserName === 'webkit' && process.platform === 'darwin' ? 'Alt+Tab' : 'Tab');
  await expect(page.getByRole('button', {name:'Cancel'})).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(connect).toBeFocused();
  await expect(page.getByRole('link',{name:'Open EnterpriseGlue'})).toHaveAttribute('href','/login');
  await expect(page.getByRole('link',{name:'Request an organization'})).toHaveAttribute('href','/cloud/onboarding?new=1');
  const firstName = page.getByRole('textbox',{name:'First name',exact:true});
  await firstName.fill('Unsaved');
  await expect(connect).toBeDisabled();
  await page.getByRole('button',{name:'Discard changes'}).click();
  await expect(firstName).toHaveValue('Alex');
  await expect(connect).toBeEnabled();
  await expect(page.getByRole('button',{name:'Save profile'})).toBeDisabled();
  await firstName.fill('Taylor');
  await page.getByRole('button',{name:'Save profile',exact:true}).click();
  await expect(page.getByText('Your profile could not be saved. Please try again.',{exact:true})).toBeVisible();
  fail=false;await page.getByRole('button',{name:'Save profile',exact:true}).click();
  await expect(page.getByRole('status')).toHaveText('Your profile has been updated.');
  if (evidence) await page.screenshot({path:join(evidence,'saved-profile.png')});
  await page.reload();await expect(page.getByRole('textbox',{name:'First name',exact:true})).toHaveValue('Taylor');
  await expect(connect).toBeEnabled();
  for(const width of [1440,390,320,720]){
    const height=width===1440?900:width===720?450:844;
    await page.setViewportSize({width,height});
    await expect(page.locator('.cds--g100 .eg-login-shell--process')).toHaveCSS('background-color', 'rgb(8, 9, 13)');
    await expect(page.locator('.eg-settings-section').first()).toHaveCSS('background-color', 'rgb(38, 38, 38)');
    await expect(page.locator('.eg-login-landscape')).toBeVisible({ visible: width > 1056 });
    await expect(page.getByRole('link',{name:'Back to documentation'})).toHaveAttribute('href','https://docs.example.test/?account=1');
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
    if(evidence){
      await page.evaluate(()=>document.fonts.ready);
      await page.screenshot({path:join(evidence,`shared-account-${width}x${height}.png`)});
      if (width === 390) {
        // The application scrolls its fixed body, so measure it before capturing every row.
        await page.setViewportSize({ width, height: await page.evaluate(() => document.body.scrollHeight) });
        await page.screenshot({path:join(evidence,'mobile-full.png')});
        await page.setViewportSize({width,height});
      }
    }
    await connect.scrollIntoViewIfNeeded();
    await expect(connect).toBeInViewport({ratio:1});
    await page.evaluate(()=>document.body.scrollTo(0,0));
  }
  expect(writes).toEqual(['/api/auth/me','/api/auth/me']);
  await expect(page.getByRole('button',{name:'Create an organization'})).toHaveCount(0);
});

test('account sign-in preserves the profile destination and a new handoff overrides it @documentation-account',async({page})=>{
  await accountFixture(page);
  let authenticated=false;
  await page.route('**/api/**',async route=>{
    const path=new URL(route.request().url()).pathname;
    if(!path.startsWith('/api/'))return route.continue();
    if(['/api/auth/me','/api/auth/refresh'].includes(path)&&!authenticated)return route.fulfill({status:401,json:{error:'Sign in'}});
    const body=path==='/api/auth/me'?{id:'reader',email:'reader@example.test',firstName:'Alex',lastName:'Reader',isEmailVerified:true,session:{principal:{type:'user',id:'reader'},tenant:{id:null}}}
      :path==='/api/auth/documentation/configuration'?{documentationOrigin:'https://docs.example.test'}
      :path==='/api/auth/cloud-signup/providers'?[]
      :path==='/api/tenancy/capabilities'?{mode:'pooled',rootTenantAliasesEnabled:false,tenantScopedLoginRequired:true,databaseIsolation:'postgres-rls',customDomainsEnabled:true,organizationDiscoveryEnabled:true,signedPlacementAssertionsEnabled:true}
      :path==='/api/plugins/v1/frontend'?{apiVersion:'frontend-bootstrap.plugin.enterpriseglue.io/v1',revision:1,issues:[],plugins:[]}:{};
    await route.fulfill({status:200,json:body});
  });
  await page.goto('/documentation/access?view=account');
  await page.getByRole('link',{name:'Log in with a passkey'}).click();
  await expect(page).toHaveURL(/signup\/email\/signin\?intent=documentation$/);
  authenticated=true;await page.goto('/documentation/access');
  await expect(page.getByRole('heading',{name:'Account settings',level:1})).toBeVisible();
  await expect(page.getByRole('textbox',{name:'First name',exact:true})).toHaveValue('Alex');
  await expect(page).toHaveURL(/\/documentation\/access\?view=account$/);
  expect(await page.evaluate(() => sessionStorage.getItem('enterpriseglue.documentation.account-view'))).toBeNull();
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Account settings', level: 1 })).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'First name', exact: true })).toHaveValue('Alex');
  // A fresh documentation handoff takes precedence over an abandoned account view.
  await page.evaluate(()=>sessionStorage.setItem('enterpriseglue.documentation.account-view','true'));
  await page.goto(`/documentation/access?state=${'s'.repeat(43)}&challenge=${'c'.repeat(43)}`);
  await expect(page.getByRole('heading',{name:'Documentation access',exact:true})).toBeVisible();
  await expect(page.getByRole('button',{name:'Continue reading',exact:true})).toBeVisible();
});
