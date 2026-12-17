import { expect, test } from '@playwright/test';
import { MockBrowserIdentityStack } from './utils/mockIdentityStack';

const longName = 'Customer onboarding production engine for the European region';

test.describe('Engine selector layout', () => {
  test('saves allowed routes and authentication independently in platform settings @access-control-layout', async ({ page }) => {
    await new MockBrowserIdentityStack().install(page, process.env.PLAYWRIGHT_BASE_URL || 'http://localhost:5173');
    let saved = { engineConnectionPolicy: { connectionModes: ['direct', 'customer_sidecar'], authTypes: ['basic', 'bearer', 'oauth2-client-credentials', 'none'] }, credentiallessCustomerSidecarsEnabled: false };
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
    let restricted = false;
    await page.route('**/api/authz/me/permissions', route => route.fulfill({ json: {
      userId: 'browser-admin-user', tenantId: null, projects: [], engines: [],
      platform: ['platform:dashboard:view', 'platform:engine:create-own'],
      platformActionAvailability: {
        allowedActions: restricted ? [] : ['engine.inventory.create'],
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
      engineOnboardingMode: restricted ? 'explicit_permission' : 'manual_allowed',
    } }));
    await page.route('**/engines-api/environment-tags', route => route.fulfill({ json: [] }));
    await page.goto('/engines');
    await page.getByRole('button', { name: /add your first engine/i }).click();
    await expect(page.getByText('You will own this engine', { exact: false })).toBeVisible();
    await expect(page.getByText('Who will use this engine?')).toHaveCount(0);
    await page.getByLabel('Engine name (required)').fill('My first engine');
    await page.getByLabel('Endpoint URL (required)').fill('https://engine.example.test/engine-rest');
    await expect(page.getByRole('button', { name: 'Create', exact: true })).toBeEnabled();
    await page.route('**/api/auth/platform-settings', route => route.fulfill({ json: {
      engineOnboardingMode: 'manual_allowed', engineConnectionPolicy: { connectionModes: ['customer_sidecar'], authTypes: ['bearer'] },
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
    restricted = true;
    await page.reload();
    await expect(page.getByText('Access Denied', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: /add your first engine/i })).toHaveCount(0);
  });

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
