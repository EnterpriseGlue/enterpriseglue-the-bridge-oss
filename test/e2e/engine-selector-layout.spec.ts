import { expect, test, type Page } from '@playwright/test';
import { MockBrowserIdentityStack } from './utils/mockIdentityStack';

async function capture(page: Page, name: string, narrow = false) {
  const root = process.env.EG_UI_EVIDENCE_DIR;
  if (!root) return;
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: [root, narrow ? 'narrow' : 'desktop', name + '.png'].join('/'), animations: 'disabled' });
}

const longName = 'Customer onboarding production engine for the European region';

test.describe('Engine selector layout', () => {
  test('saves allowed routes and authentication independently in platform settings @access-control-layout', async ({ page }) => {
    await new MockBrowserIdentityStack().install(page, process.env.PLAYWRIGHT_BASE_URL || 'http://localhost:5173');
    await page.setViewportSize({ width: 1440, height: 900 });
    let saved = { engineOnboardingMode: 'manual_allowed', engineConnectionPolicy: { connectionModes: ['direct', 'customer_sidecar'], authTypes: ['basic', 'bearer', 'oauth2-client-credentials', 'none'] }, credentiallessCustomerSidecarsEnabled: false };
    const updates: unknown[] = [];
    await page.route('**/api/admin/settings', route => {
      if (route.request().method() === 'PUT') {
        const change = route.request().postDataJSON();
        updates.push(change);
        saved = { ...saved, ...change };
        return route.fulfill({ json: { success: true } });
      }
      return route.fulfill({ json: saved });
    });
    await page.goto('/admin/settings/engines');
    const direct = page.getByRole('checkbox', { name: 'Direct to engine' });
    const bearer = page.getByRole('checkbox', { name: 'Bearer token' });
    await expect(direct).toBeChecked();
    await expect(bearer).toBeChecked();
    const savedPermission = page.getByRole('radio', { name: /Require explicit permission/ });
    await expect(savedPermission).toBeChecked();
    await page.getByText('Who can add engines?', { exact: true }).evaluate(element => element.scrollIntoView({ block: 'center' }));
    await capture(page, '08-restricted-registration');
    await page.getByText('All workspace members', { exact: true }).click();
    const save = page.getByRole('button', { name: 'Save registration' });
    await expect(save).toBeVisible();
    await save.scrollIntoViewIfNeeded();
    await capture(page, '06-registration-preview');
    await save.click();
    await expect.poll(() => updates[0]).toEqual({ engineOnboardingMode: 'self_service' });
    await expect(save).toHaveCount(0);
    updates.length = 0;
    const sidecarOnly = { ...saved.engineConnectionPolicy, connectionModes: ['customer_sidecar'] };
    await page.getByText('Direct to engine', { exact: true }).click();
    await expect.poll(() => updates).toEqual([{ engineConnectionPolicy: sidecarOnly }]);
    await expect(direct).not.toBeChecked();
    await page.getByText('Bearer token', { exact: true }).click();
    await expect.poll(() => updates[1]).toEqual({ engineConnectionPolicy: {
      ...sidecarOnly, authTypes: ['basic', 'oauth2-client-credentials', 'none'],
    } });
    await page.reload();
    await expect(direct).not.toBeChecked();
    await expect(bearer).not.toBeChecked();
    await expect(page.getByRole('checkbox', { name: /Allow peer-authenticated customer sidecars/ })).not.toBeChecked();
  });

  test('opens the first engine form for an ordinary user and honors a registration restriction @access-control-layout', async ({ page }) => {
    const identity = new MockBrowserIdentityStack();
    await identity.install(page, process.env.PLAYWRIGHT_BASE_URL || 'http://localhost:5173');
    await page.setViewportSize({ width: 1440, height: 900 });
    let restricted = false;
    let registry = false;
    await page.route('**/api/authz/me/permissions', route => route.fulfill({ json: {
      userId: 'browser-admin-user', tenantId: null, projects: [], engines: [],
      platform: ['platform:dashboard:view', 'project:create', ...(registry
        ? ['platform:engine:create', 'platform:engine-registration:manage'] : ['platform:engine:create-own'])],
      platformActionAvailability: {
        allowedActions: ['platform.dashboard.read', 'project.projects.create', ...(restricted ? [] : ['engine.inventory.create'])],
        restrictions: restricted ? {
          'engine.inventory.create': {
            reasonCode: 'engine_create_permission_required', managementSource: 'platform_policy',
            reason: 'Ask a platform administrator for permission to add engines.',
          },
        } : {},
      },
      generatedAt: Date.now(), authorizationVersion: restricted ? 'restricted' : 'allowed',
    } }));
    await page.route('**/api/auth/platform-settings', route => route.fulfill({ json: {
      engineOnboardingMode: restricted ? 'manual_allowed' : 'self_service',
    } }));
    await page.route('**/engines-api/environment-tags', route => route.fulfill({ json: [] }));
    await page.goto('/');
    await expect(page.getByRole('button', { name: 'Add engine', exact: true })).toBeVisible();
    await expect(page.getByRole('group', { name: 'Process activity filters' })).toHaveCount(0);
    await capture(page, '03-first-engine-dashboard');
    await page.getByRole('button', { name: 'Add engine', exact: true }).click();
    await expect(page.getByText('You will own this engine', { exact: false })).toBeVisible();
    await expect(page.getByText('Who will use this engine?')).toHaveCount(0);
    await expect(page.getByText('Connect through a customer gateway or sidecar', { exact: true })).toHaveCount(0);
    await capture(page, '04-add-engine');
    await page.getByLabel('Engine name (required)').fill('My first engine');
    await page.getByLabel('Endpoint URL (required)').fill('https://engine.example.test/engine-rest');
    await expect(page.getByRole('button', { name: 'Create', exact: true })).toBeEnabled();
    registry = true;
    await page.route('**/api/auth/platform-settings', route => route.fulfill({ json: {
      engineOnboardingMode: 'self_service', engineConnectionPolicy: { connectionModes: ['customer_sidecar'], authTypes: ['bearer'] },
      defaultGatewayBaseUrl: 'https://gateway.example.test',
    } }));
    await page.reload();
    await page.getByRole('button', { name: /add your first engine/i }).click();
    await expect(page.locator('dd').filter({ hasText: 'Connect through a customer gateway or sidecar' })).toBeVisible();
    await expect(page.locator('dd').filter({ hasText: 'Bearer token' })).toBeVisible();
    await expect(page.locator('#eng-auth, #eng-connection-mode')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Enter full URL' })).toHaveCount(0);
    await page.getByLabel('Engine name (required)').fill('My first sidecar');
    await page.getByLabel('Engine path (required)').fill('/team/engine-rest');
    await expect(page.getByText('https://gateway.example.test/team/engine-rest')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Create', exact: true })).toBeEnabled();
    registry = false;
    restricted = true;
    await page.reload();
    await expect(page.getByText('Access Denied', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: /add your first engine/i })).toHaveCount(0);
  });

  for (const member of [false, true]) {
    test((member ? 'assigned member' : 'modeler') + ' sees only applicable dashboard controls @access-control-layout', async ({ page }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      await new MockBrowserIdentityStack().install(page, process.env.PLAYWRIGHT_BASE_URL || 'http://localhost:5173');
      const id = 'workspace-member';
      const engines = member ? [{ resourceId: 'orders', permissions: ['engine:instance:view'], runtimePermissions: [] }] : [];
      const projects = ['Order fulfillment', 'Service requests'].map((name, index) => ({
        id: 'project-' + index, name, createdAt: 1797501600 - index * 86400, filesCount: index ? 5 : 7, members: [], myRole: 'owner',
      }));
      await page.route('**/api/auth/me', route => route.fulfill({ json: {
        id, firstName: 'Jules', lastName: 'Park', email: 'jules@example.test', platformRole: 'user',
        authProvider: 'oidc', isActive: true, isEmailVerified: true, mustResetPassword: false, createdAt: Date.now(),
        session: { principal: { type: 'user', id }, tenant: { id: null } },
      } }));
      await page.route('**/api/authz/me/permissions', route => route.fulfill({ json: {
        userId: id, tenantId: null, engines, projects: projects.map(p => ({ resourceId: p.id, permissions: ['project:files:view'] })),
        platform: ['platform:dashboard:view', 'project:create', 'platform:engine:create-own'],
        platformActionAvailability: {
          allowedActions: ['platform.dashboard.read', 'project.projects.create'],
          restrictions: { 'engine.inventory.create': {
            reasonCode: 'engine_create_permission_required', managementSource: 'platform_policy',
            reason: 'Registration requires permission.',
          } },
        },
        generatedAt: Date.now(), authorizationVersion: member ? 'member' : 'modeler',
      } }));
      await page.route('**/api/dashboard/stats', route => route.fulfill({ json: {
        totalProjects: 2, totalFiles: 12, fileTypes: { bpmn: 7, dmn: 3, form: 2 },
      } }));
      await page.route('**/api/auth/platform-settings', route => route.fulfill({ json: { engineOnboardingMode: 'manual_allowed' } }));
      await page.route(/\/git-api\/(providers|credentials)(?:\?.*)?$/, route => route.fulfill({ json: [] }));
      await page.route('**/vcs-api/projects/uncommitted-status*', route => route.fulfill({ json: { statuses: {} } }));
      await page.route('**/starbase-api/projects', route => route.fulfill({ json: projects }));
      await page.route('**/starbase-api/projects/*/members/me', route => route.fulfill({ json: { userId: id, role: 'owner' } }));
      await page.route('**/engines-api/engines*', route => route.fulfill({ json: member
        ? [{ id: 'orders', name: 'Order processing', type: 'operaton', baseUrl: 'https://orders.example.test/engine-rest', myRole: 'operator' }] : [] }));
      await page.route('**/mission-control-api/process-instances*', route => route.fulfill({ json: [
        { id: 'one', state: 'ACTIVE' }, { id: 'two', state: 'COMPLETED', startTime: '2026-12-18T09:00:00Z', endTime: '2026-12-18T09:00:04Z' },
      ] }));
      const engineRequests: string[] = [];
      page.on('request', request => {
        const path = new URL(request.url()).pathname;
        if (/\/(engines-api|mission-control-api|engine-access|engine-deployments)\b/.test(path)) engineRequests.push(path);
      });
      await page.goto('/');
      await expect(page.getByText('File Structure', { exact: true })).toBeVisible();
      await expect(page.getByRole('button', { name: /add engine/i })).toHaveCount(0);
      if (member) {
        await expect(page.getByText('Process States', { exact: true })).toBeVisible();
        await expect(page.getByRole('group', { name: 'Process activity filters' })).toBeVisible();
        await capture(page, '05-member-dashboard');
        await page.goto('/engines');
        await expect(page.getByText('Order processing', { exact: true }).first()).toBeVisible();
        await expect(page.getByRole('button', { name: /add.*engine/i })).toHaveCount(0);
        await capture(page, '07-assigned-engines');
      } else {
        await expect(page.getByRole('button', { name: 'New project' })).toBeEnabled();
        await expect(page.locator('body')).not.toContainText(/engine|mission control|time period|instances/i);
        await expect(page.getByRole('button', { name: /Order fulfillment/ })).toBeVisible();
        await capture(page, '01-modeler-dashboard');
        const navigation = page.getByRole('navigation', { name: 'Main navigation' });
        await navigation.getByText('Voyager', { exact: true }).click();
        await expect(navigation.getByText('Starbase', { exact: true })).toBeVisible();
        await expect(navigation.getByText(/Engines|Mission Control/)).toHaveCount(0);
        await capture(page, '09-modeler-navigation');
        await page.keyboard.press('Escape');
        await page.setViewportSize({ width: 390, height: 844 });
        await expect(page.locator('body')).not.toContainText(/engine|mission control|time period|instances/i);
        await capture(page, 'modeler-dashboard', true);
        await page.getByRole('button', { name: 'Open global navigation' }).click();
        await expect(page.locator('body')).not.toContainText(/engines|mission control/i);
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.goto('/starbase');
        await expect(page.getByText('Order fulfillment', { exact: true }).first()).toBeVisible();
        await expect(page.getByRole('button', { name: /new project/i })).toBeEnabled();
        await capture(page, '02-modeler-projects');
        await page.getByRole('button', { name: 'Options' }).first().click();
        await expect(page.getByText('Engine access', { exact: true })).toHaveCount(0);
        expect(engineRequests).toEqual([]);
      }
    });
  }

  test('shows full friendly engine names on unclipped rows @access-control-layout', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    const identityStack = new MockBrowserIdentityStack();
    await identityStack.install(page, process.env.PLAYWRIGHT_BASE_URL || 'http://localhost:5173');
    const engineIds = ['engine-0f3a9c2e-long-technical-identifier', 'engine-7b1d'];
    await page.route('**/api/authz/me/permissions', (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify({
      userId: 'browser-admin-user', tenantId: null,
      platform: ['platform:dashboard:view'],
      projects: [],
      engines: engineIds.map((resourceId) => ({ resourceId, permissions: ['engine:view', 'engine:instance:view', 'engine:definition:view'], runtimePermissions: [] })),
      generatedAt: Date.now(), authorizationVersion: 'browser-engine-selector-v1',
    }) }));
    let inventoryRequests = 0;
    await page.route(/\/engines-api\/engines(?:\?.*)?$/, (route) => {
      inventoryRequests += 1;
      return route.fulfill({ contentType: 'application/json', body: JSON.stringify([
        { id: 'engine-0f3a9c2e-long-technical-identifier', name: longName, baseUrl: 'https://engine-eu.example.test/engine-rest' },
        { id: 'engine-7b1d', name: null, baseUrl: 'https://orders.example.test:8443/engine-rest' },
      ]) });
    });

    await page.goto('/mission-control/processes');
    const selector = page.getByRole('combobox', { name: 'Engine', exact: true });
    await expect(selector).toBeVisible();
    await selector.click();
    const options = page.getByRole('option');
    await expect(options).toHaveCount(2);
    await expect(page.getByRole('option', { name: longName, exact: true })).toBeVisible();
    await expect(page.getByRole('option', { name: 'orders.example.test:8443', exact: true })).toBeVisible();
    // No raw engine ID is shown anywhere in the open menu.
    await expect(page.getByRole('listbox')).not.toContainText('engine-0f3a9c2e');
    // Every option is fully visible: not clipped vertically or horizontally.
    for (const option of await options.all()) {
      const fits = await option.evaluate((element) => {
        const label = element.querySelector('.cds--list-box__menu-item__option') ?? element;
        return label.scrollHeight <= label.clientHeight + 1 && label.scrollWidth <= label.clientWidth + 1;
      });
      expect(fits).toBe(true);
    }
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    expect(inventoryRequests).toBeGreaterThan(0);
  });
});
