import { expect, test, type Page, type Route } from '@playwright/test';
import { UserDirectoryListResponseSchema } from '@enterpriseglue/shared/schemas/platform-admin/user-directory.js';
import { MockBrowserIdentityStack } from './utils/mockIdentityStack';
import { captureManualScreenshot } from './utils/manualScreenshots';

const now = Date.UTC(2026, 6, 30, 8, 0, 0);
const user = {
  id: '00000000-0000-4000-8000-000000000020',
  email: 'operator@example.test',
  firstName: 'Operations',
  lastName: 'User',
};
const engine = {
  id: 'engine-operaton-production',
  name: 'Production Operaton',
  baseUrl: 'https://operaton.example.test/engine-rest',
  type: 'operaton',
  lifecycleStatus: 'active',
};
const engineSet = {
  id: 'engine-set-production',
  tenantId: 'default',
  key: 'production',
  name: 'Production engines',
  description: 'Customer-facing workflow engines',
  selector: { mode: 'engine_ids', engineIds: [engine.id] },
  selectorFingerprint: 'gallery-production',
  source: 'manual',
  sourceRef: null,
  ownershipMode: 'manual',
  isArchived: false,
  createdAt: now,
  updatedAt: now,
};
const roles = [
  {
    id: 'system.tenant.viewer',
    key: 'system.tenant.viewer',
    name: 'Tenant Viewer',
    description: 'Read tenant and engine information.',
    scope: 'engine',
    kind: 'system',
    isEditable: false,
    isAssignable: true,
    isArchived: false,
    permissionCount: 6,
    createdAt: now,
    updatedAt: now,
  },
  {
    id: 'custom.engine.operator',
    key: 'custom.engine.operator',
    name: 'Workflow Operator',
    description: 'Operate assigned workflow engines.',
    scope: 'engine',
    kind: 'custom',
    isEditable: true,
    isAssignable: true,
    isArchived: false,
    permissionCount: 3,
    createdAt: now,
    updatedAt: now,
  },
  {
    id: 'system.platform.viewer',
    key: 'system.platform.viewer',
    name: 'Platform Viewer',
    description: 'Read platform information.',
    scope: 'platform',
    kind: 'system',
    isEditable: false,
    isAssignable: true,
    isArchived: false,
    permissionCount: 3,
    createdAt: now,
    updatedAt: now,
  },
];
const permissions = [
  {
    key: 'engine:instance:view',
    label: 'View process instances',
    description: 'View process instances without changing runtime state.',
    scope: 'engine',
    category: 'Mission Control',
    kind: 'system',
  },
  {
    key: 'engine:variables:view',
    label: 'View process variable values',
    description: 'View non-sensitive process variable values.',
    scope: 'engine',
    category: 'Mission Control variables',
    kind: 'system',
  },
  {
    key: 'engine:variables:edit',
    label: 'Edit process variable values',
    description: 'Change process variable values for an assigned engine.',
    scope: 'engine',
    category: 'Mission Control variables',
    kind: 'system',
  },
  {
    key: 'platform:settings:view',
    label: 'View platform settings',
    description: 'View global platform settings.',
    scope: 'platform',
    category: 'Platform administration',
    kind: 'system',
  },
];
const groups = [
  {
    id: 'group-platform-administrators',
    key: 'platform-administrators',
    name: 'Platform administrators',
    description: 'Canonical platform administrator membership.',
    source: 'system',
    sourceRef: 'bootstrap',
    ownershipMode: 'config_locked',
    sourceHash: null,
    lastAppliedAt: now,
    driftStatus: null,
    isSystem: true,
    isArchived: false,
    createdById: null,
    createdAt: now,
    updatedAt: now,
  },
  {
    id: 'group-operations',
    key: 'operations',
    name: 'Operations',
    description: 'Manually managed operations users.',
    source: 'manual',
    sourceRef: null,
    ownershipMode: 'manual',
    sourceHash: null,
    lastAppliedAt: null,
    driftStatus: null,
    isSystem: false,
    isArchived: false,
    createdById: 'browser-admin-user',
    createdAt: now,
    updatedAt: now,
  },
];
const memberships = [
  {
    id: 'membership-bootstrap',
    groupId: groups[0].id,
    groupKey: groups[0].key,
    groupName: groups[0].name,
    userId: user.id,
    userDisplayName: 'Operations User',
    userEmail: user.email,
    source: 'system',
    sourceRef: 'bootstrap:initial-admin',
    expiresAt: null,
    createdById: null,
    createdAt: now,
    updatedAt: now,
  },
  {
    id: 'membership-manual',
    groupId: groups[0].id,
    groupKey: groups[0].key,
    groupName: groups[0].name,
    userId: user.id,
    userDisplayName: 'Operations User',
    userEmail: user.email,
    source: 'manual',
    sourceRef: 'admin:break-glass-review',
    expiresAt: null,
    createdById: 'browser-admin-user',
    createdAt: now,
    updatedAt: now,
  },
  {
    id: 'membership-operations-manual',
    groupId: groups[1].id,
    groupKey: groups[1].key,
    groupName: groups[1].name,
    userId: user.id,
    userDisplayName: 'Operations User',
    userEmail: user.email,
    source: 'manual',
    sourceRef: 'admin:operations',
    expiresAt: null,
    createdById: 'browser-admin-user',
    createdAt: now,
    updatedAt: now,
  },
];
const projectTarget = {
  id: 'project-target-payments',
  projectId: 'project-payments',
  projectName: 'Payments automation',
  engineId: engine.id,
  engineName: engine.name,
  environmentId: 'production',
  environment: { id: 'production', name: 'Production' },
  status: 'active',
  source: 'manual',
  sourceRef: null,
  ownershipMode: 'manual',
  driftStatus: null,
  allowManualDeploy: true,
  allowCiDeploy: true,
  allowApiDeploy: false,
  allowImport: false,
  approvalStatus: 'approved',
  policyTags: ['production'],
  createdAt: now,
  updatedAt: now,
};

const json = (route: Route, body: unknown, status = 200) => route.fulfill({
  status,
  contentType: 'application/json',
  body: JSON.stringify(body),
});

async function installGalleryStack(page: Page, projectIds: string[] = []): Promise<void> {
  const stack = new MockBrowserIdentityStack();
  await stack.install(page, process.env.PLAYWRIGHT_BASE_URL || 'http://localhost:5173');
  await page.route('**/api/authz/me/permissions', (route) => json(route, {
    userId: 'browser-admin-user',
    tenantId: null,
    platform: [
      'platform:dashboard:view',
      'platform:settings:view',
      'platform:settings:manage',
      'platform:user:manage',
      'platform:user:view',
      'platform:users:view',
      'platform:users:create',
      'platform:users:update',
      'platform:users:deactivate',
      'platform:users:delete',
      'platform:users:permanent-delete',
      'platform:users:unlock',
      'platform:authz:roles:view',
      'platform:authz:roles:manage',
      'platform:authz:permissions:view',
      'platform:authz:assignments:view',
      'platform:authz:assignments:create',
      'platform:authz:assignments:delete',
      'platform:authz:groups:view',
      'platform:authz:groups:manage',
      'platform:authz:check',
      'platform:authz:policies:view',
      'platform:authz:policies:manage',
      'platform:engine-sets:view',
      'platform:engine-sets:manage',
      'platform:project-engine-targets:view',
      'platform:project-engine-targets:manage',
      'platform:audit:view',
      'platform:sso-providers:view',
      'platform:sso-providers:manage',
      'platform:sso-assignments:view',
      'platform:sso-assignments:manage',
    ],
    projects: projectIds.map(resourceId => ({ resourceId, permissions: ['project:files:view'] })),
    engines: [{
      resourceId: engine.id,
      permissions: ['engine:instance:view'],
      runtimePermissions: [],
    }],
    generatedAt: now,
    authorizationVersion: 'carbon-gallery-v1',
  }));
  await page.route('**/api/authz/roles', (route) => json(route, roles));
  await page.route('**/api/authz/permissions', (route) => json(route, permissions));
  await page.route('**/api/authz/role-assignments**', (route) => json(route, [{
    id: 'assignment-operator',
    principalType: 'user',
    principalId: user.id,
    userId: user.id,
    principalDisplayName: 'Operations User',
    principalSecondary: `${user.email} · ${user.id}`,
    roleId: roles[1].id,
    roleKey: roles[1].key,
    roleName: roles[1].name,
    resourceType: 'engine_set',
    resourceId: engineSet.id,
    resourceDisplayName: engineSet.name,
    resourceSecondary: `${engineSet.key} · ${engineSet.id}`,
    source: 'sso',
    sourceRef: 'identity.oidc.browser-mock/operators',
    expiresAt: null,
    createdAt: now,
  }]));
  await page.route('**/api/authz/groups**', (route) => json(route, [groups[1], groups[0]]));
  await page.route('**/api/authz/group-memberships**', (route) => json(route, memberships));
  await page.route('**/api/authz/engine-sets**', (route) => json(route, [engineSet]));
  await page.route('**/api/authz/project-engine-targets**', (route) => json(route, [projectTarget]));
  await page.route('**/api/authz/runtime-resources**', (route) => json(route, []));
  await page.route('**/api/authz/runtime-resource-sets**', (route) => json(route, []));
  await page.route('**/api/authz/policies', (route) => json(route, []));
  await page.route('**/api/authz/audit**', (route) => json(route, []));
  await page.route('**/api/authz/api-clients', (route) => json(route, []));
  await page.route('**/api/authz/service-accounts**', (route) => json(route, []));
  await page.route('**/api/authz/external-engines**', (route) => json(route, []));
  await page.route('**/api/authz/external-engine-systems**', (route) => json(route, []));
  await page.route('**/api/identity/mappings', (route) => json(route, []));
  await page.route('**/engines-api/engines', (route) => json(route, [engine]));
  await page.route('**/engines-api/saved-filters**', (route) => json(route, []));
  await page.route('**/mission-control-api/process-definitions**', (route) => json(route, []));
  await page.route('**/mission-control-api/process-instances**', (route) => json(route, new URL(route.request().url()).searchParams.has('includeTotal') ? { items: [], total: 0 } : []));
  await page.route('**/api/admin/projects**', (route) => json(route, [{
    id: projectTarget.projectId,
    name: projectTarget.projectName,
  }]));
  await page.route('**/api/admin/users/search**', (route) => json(route, [user]));
}

test.describe('Carbon UX screenshot gallery', () => {
  test.setTimeout(90_000);

  test('restores an unprefixed admin session after pooled tenancy is known @tenant-workspace', async ({ page }) => {
    await installGalleryStack(page);
    let tenancyReady = false;
    let authStartedBeforeTenancy = false;
    await page.route('**/api/tenancy/capabilities', async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 300));
      tenancyReady = true;
      await json(route, {
        mode: 'pooled',
        rootTenantAliasesEnabled: false,
        tenantScopedLoginRequired: true,
        databaseIsolation: 'postgres_rls',
        customDomainsEnabled: false,
        signedPlacementAssertionsEnabled: false,
      });
    });
    await page.route('**/api/auth/me', (route) => {
      authStartedBeforeTenancy ||= !tenancyReady;
      return route.fallback();
    });
    await page.route('**/api/authz/me/permissions', (route) => json(route, {
      userId: 'browser-admin-user',
      tenantId: null,
      platform: ['platform:tenants:view', 'platform:settings:manage'],
      projects: [],
      engines: [],
      generatedAt: now,
      authorizationVersion: 'carbon-gallery-pooled-v1',
    }));
    await page.route('**/api/platform/tenants', (route) => json(route, []));

    await page.goto('/admin/tenants');
    await expect(page.getByRole('heading', { name: 'Tenants', exact: true })).toBeVisible();
    expect(authStartedBeforeTenancy).toBe(false);
  });

  test('opens the warm dashboard while its supplementary context loads @tenant-workspace', async ({ page }, testInfo) => {
    await installGalleryStack(page);
    let blockContext = false;
    let finishContext: () => void = () => undefined;
    let accessibleInventoryRequests = 0;
    await page.route('**/engines-api/engines', (route) => {
      accessibleInventoryRequests += 1;
      return json(route, [engine]);
    });
    await page.route('**/api/dashboard/context', async (route) => {
      if (blockContext) await new Promise<void>((resolve) => { finishContext = resolve; });
      await json(route, { canViewProcessData: false, canViewMetrics: false, runtimeScopedEngineIds: [] });
    });
    await page.goto('/t/default/');
    await expect(page.getByRole('heading', { name: 'Dashboard', exact: true })).toBeVisible();
    await expect(page.locator('.eg-dashboard-controls').getByText(engine.name)).toBeVisible();
    blockContext = true;
    accessibleInventoryRequests = 0;
    await page.reload({ waitUntil: 'domcontentloaded' });
    try {
      await expect(page.locator('.eg-work-links')).toBeVisible({ timeout: 2_000 });
      const usableMs = await page.evaluate(() => performance.now());
      expect(usableMs).toBeLessThan(2_000);
      await testInfo.attach('warm dashboard fixture', { body: JSON.stringify({ usableMs }), contentType: 'application/json' });
      await expect(page.locator('.eg-dashboard-controls').getByText(engine.name)).toBeVisible();
      expect(accessibleInventoryRequests).toBe(1);
    } finally {
      finishContext();
    }
  });

  test('keeps retired engines and stored process labels out of the runtime UI @tenant-workspace', async ({ page }) => {
    await installGalleryStack(page);
    const retired = { ...engine, id: 'retired-record', name: 'Retired test engine', lifecycleStatus: 'decommissioned' };
    let runtimeRequests = 0;
    await page.route('**/engines-api/engines', (route) => json(route, [retired]));
    await page.route('**/mission-control-api/process-definitions**', (route) => {
      runtimeRequests += 1;
      return json(route, []);
    });
    await page.addInitScript(() => {
      localStorage.setItem('mission-control-process-filters', JSON.stringify({
        state: { selectedProcess: { id: 'archived', key: 'archived', label: 'Archived sample process', version: 1 }, selectedVersion: 1 },
        version: 0,
      }));
    });

    await page.goto('/t/default/mission-control/processes?engineId=retired-record');
    await expect(page.getByText('This engine is no longer available.')).toBeVisible();
    await expect(page.getByText('Archived sample process')).toHaveCount(0);
    await expect(page.getByText('Retired test engine')).toHaveCount(0);
    expect(runtimeRequests).toBe(0);
  });

  test('keeps engine names readable and distinguishes inventory failures from empty lists @tenant-workspace', async ({ page }) => {
    await installGalleryStack(page);
    const secondary = { ...engine, id: 'regional-payments-engine-id', name: 'Regional Payments and International Settlements Processing Engine' };
    await page.route('**/engines-api/engines', (route) => json(route, [engine, secondary]));
    let inventoryError = true;
    await page.route('**/engines-api/engines?includeManageableShared=true', (route) => inventoryError
      ? json(route, { error: 'Inventory unavailable' }, 503)
      : json(route, [engine, secondary]));
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/t/default/mission-control/processes?engineId=' + engine.id);
    const selector = page.locator('.eg-engine-dropdown').getByRole('combobox');
    await expect(selector).toBeVisible();
    await selector.click();
    const option = page.getByRole('option', { name: secondary.name });
    await expect(option).toBeVisible();
    await expect(option).not.toContainText(secondary.id);
    await expect(selector).not.toHaveAttribute('title', /.+/);
    const clipped = await option.evaluate((node) => node.scrollHeight > node.clientHeight || node.scrollWidth > node.clientWidth);
    expect(clipped).toBe(false);
    await expect.poll(() => selector.evaluate((button) => {
      const list = button.closest('.cds--list-box');
      const menu = list?.querySelector('.cds--list-box__menu');
      if (!list || !menu) return null;
      return Math.round(menu.getBoundingClientRect().top - button.getBoundingClientRect().bottom);
    })).toBeGreaterThanOrEqual(-1);
    await captureManualScreenshot(page, 'tenant-workspace-engine-selector.jpg');
    await option.click();
    await expect(selector).toContainText(secondary.name);
    await expect(page).toHaveURL(new RegExp('engineId=' + secondary.id));
    await expect.poll(() => selector.locator('.cds--list-box__label').evaluate((node) =>
      node.scrollWidth <= node.clientWidth && node.scrollHeight <= node.clientHeight,
    )).toBe(true);

    await page.goto('/t/default/engines');
    await expect(page.getByText('Failed to load engines')).toBeVisible();
    await expect(page.getByText(/No engines (configured|registered)/)).toHaveCount(0);
    inventoryError = false;
    await page.getByRole('button', { name: 'Retry' }).click();
    await expect(page.getByText(secondary.name, { exact: true })).toBeVisible();
  });

  test('keeps dashboard filters aligned with and without an engine @carbon-gallery', async ({ page }) => {
    await installGalleryStack(page);
    let availableEngines: typeof engine[] = [];
    await page.route('**/api/authz/me/permissions', (route) => json(route, {
      userId: 'browser-admin-user',
      tenantId: null,
      platform: ['platform:dashboard:view', 'project:create'],
      projects: [],
      engines: availableEngines.map(e => ({ resourceId: e.id, permissions: ['engine:instance:view'] })),
      generatedAt: now,
      authorizationVersion: 'dashboard-empty-state-v1',
    }));
    await page.route('**/engines-api/engines', (route) => json(route, availableEngines));
    await page.route('**/api/dashboard/context', (route) => json(route, {
      canViewActiveUsers: false,
      canViewProcessData: false,
      canViewMetrics: false,
      runtimeScopedEngineIds: [],
    }));
    await page.route('**/api/dashboard/stats', (route) => json(route, {
      totalProjects: 0,
      totalFiles: 0,
      fileTypes: {},
    }));

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');
    const controls = page.locator('.eg-dashboard-controls');
    await expect(page.getByRole('button', { name: 'Create project' })).toBeVisible();
    await expect(controls).toHaveCount(0);
    await expect(page.locator('body')).not.toContainText(/engine|mission control/i);
    await captureManualScreenshot(page, '204-dashboard-empty-filters-desktop.jpg');

    await page.setViewportSize({ width: 3600, height: 900 });
    await expect(controls).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Create project' })).toBeVisible();
    await captureManualScreenshot(page, '205-dashboard-empty-filters-wide.jpg', { stabilize: false });

    await page.setViewportSize({ width: 390, height: 844 });
    const emptyNarrowOverflow = await page.evaluate(() =>
      document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(emptyNarrowOverflow).toBe(0);
    await captureManualScreenshot(page, '208-dashboard-empty-filters-mobile.jpg', { stabilize: false });

    availableEngines = [engine];
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.reload();
    await expect(controls.getByText(engine.name)).toBeVisible();
    await expect(controls.getByText('0 with incidents')).toBeVisible();
    const populatedRightGap = await controls.locator('header').evaluate((element) =>
      element.getBoundingClientRect().right - element.lastElementChild!.getBoundingClientRect().right);
    expect(Math.abs(populatedRightGap)).toBeLessThan(2);
    await captureManualScreenshot(page, '206-dashboard-populated-filters-desktop.jpg');

    // A 720px CSS viewport exercises the same reflow pressure as a 1440px
    // desktop viewport at 200% browser zoom.
    await page.setViewportSize({ width: 720, height: 450 });
    const zoomReflowOverflow = await page.evaluate(() =>
      document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(zoomReflowOverflow).toBe(0);
    await captureManualScreenshot(page, '209-dashboard-populated-filters-zoom-reflow.jpg', { stabilize: false });

    await page.setViewportSize({ width: 390, height: 844 });
    const narrowOverflow = await page.evaluate(() =>
      document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(narrowOverflow).toBe(0);
    await captureManualScreenshot(page, '207-dashboard-populated-filters-mobile.jpg', { stabilize: false });
  });

  test('captures the final Carbon administration redesign surfaces @carbon-admin-redesign', async ({ page }) => {
    const projects = ['Order fulfillment', 'Customer onboarding', 'Service requests', 'Returns',
      'Billing', 'Shipping', 'Renewals', 'Approvals'].map((name, index) => ({
      id: 'gallery-project-' + index, name, filesCount: index < 4 ? 4 : 3, createdAt: now - index * 86_400_000,
    }));
    await installGalleryStack(page, projects.map(project => project.id));
    await page.route('**/starbase-api/projects', route => json(route, projects));
    await page.route('**/mission-control-api/incident-groups?*', route => json(route, { items: [], affected: 0 }));
    await page.route('**/mission-control-api/process-overview?*', route => json(route, {
      startedAfter: new Date(now - 7 * 86_400_000).toISOString(), startedBefore: new Date(now).toISOString(),
      starts: [0, 0, 0, 0, 0, 0, 1], active: 1, incidents: 0, suspended: 0, completed: 0, canceled: 0,
      measured: 0, averageMs: null,
    }));

    const dashboardUsers = Array.from({ length: 14 }, (_, index) => ({
      id: `gallery-user-${index + 1}`,
      email: `user.${index + 1}@example.test`,
      firstName: index === 0 ? 'Ada' : `Gallery ${index + 1}`,
      lastName: index === 0 ? 'Lovelace' : 'Operator',
      platformRole: index === 0 ? 'admin' : 'user',
      authProvider: index % 2 === 0 ? 'oidc' : 'local',
      authenticationSources: index % 2 === 0 ? ['oidc'] : ['local'],
      provisioningSource: index % 3 === 0 ? 'scim' : 'none',
      provisioningDirectoryKey: index % 3 === 0 ? 'entra-workforce' : null,
      isActive: index !== 12,
      isEmailVerified: true,
      adminStatus: index === 12 ? 'inactive' : 'active',
      createdAt: now,
      lastLoginAt: now - index * 3_600_000,
    }));

    await page.route('**/api/dashboard/context', (route) => json(route, {
      canViewActiveUsers: true,
      canViewProcessData: true,
      canViewMetrics: true,
      runtimeScopedEngineIds: [],
    }));
    await page.route('**/api/users/directory**', (route) => json(route, UserDirectoryListResponseSchema.parse({
      items: dashboardUsers.map((item) => ({
        id: item.id, email: item.email, firstName: item.firstName, lastName: item.lastName,
        displayName: `${item.firstName} ${item.lastName}`,
        status: item.isActive ? 'active' : 'deactivated', platformRole: item.platformRole,
        bootstrapAccess: item.platformRole, authenticationSources: item.authenticationSources,
        provisioningSource: item.provisioningSource, provisioningDirectoryKey: item.provisioningDirectoryKey,
        lastSignInAt: item.lastLoginAt,
        lastProvisionedAt: item.provisioningSource === 'scim' ? now - 7_200_000 : null,
        provisioningHealth: item.provisioningSource === 'scim' ? 'healthy' : 'not_applicable',
      })), total: dashboardUsers.length, limit: 200, offset: 0,
    })));
    await page.route('**/api/dashboard/stats', (route) => json(route, {
      totalProjects: projects.length,
      totalFiles: 28,
      fileTypes: { bpmn: 16, dmn: 7, form: 5 },
    }));
    await page.route('**/api/users', (route) => json(route, dashboardUsers));
    await page.route('**/mission-control-api/process-instances**', (route) => json(route,
      new URL(route.request().url()).searchParams.has('active') ? { items: [{ id: 'instance-running', state: 'ACTIVE' }], total: 1 } : { items: [], total: 0 }));

    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Dashboard', exact: true })).toBeVisible();
    const projectsPanel = page.locator('.eg-project-panel');
    await expect(projectsPanel.getByRole('heading', { name: 'My projects' })).toBeVisible();
    await expect(projectsPanel.getByRole('button', { name: 'View all projects (8)' })).toBeVisible();
    await expect(projectsPanel.locator('.eg-project-row')).toHaveCount(3);
    await expect(page.getByText(/File types ·|File Structure/)).toHaveCount(0);
    await captureManualScreenshot(page, '200-dashboard-carbon-grid-desktop.jpg');
    const firstProject = projectsPanel.getByRole('button', { name: 'Order fulfillment 4 files' });
    await projectsPanel.getByRole('button', { name: 'View all projects (8)' }).focus();
    await page.keyboard.press('Tab');
    await expect(firstProject).toBeFocused();
    await captureManualScreenshot(page, '201-dashboard-keyboard-project-desktop.jpg');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => window.scrollTo(0, 0));
    await expect(firstProject).toBeInViewport();
    await captureManualScreenshot(page, '202-dashboard-carbon-grid-mobile.jpg', { stabilize: false });
    await page.getByRole('region', { name: 'Engine overview' }).scrollIntoViewIfNeeded();
    await captureManualScreenshot(page, '203-dashboard-engine-overview-mobile.jpg', { stabilize: false });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.route('**/api/admin/settings**', (route) => json(route, {
      localPasswordLoginMode: 'enabled',
      ssoProviderSelectionMode: 'provider_list',
      inviteAllowAllDomains: true,
      inviteAllowedDomains: [],
    }));
    await page.route('**/api/admin/environment-tags**', (route) => json(route, []));
    await page.goto('/admin/settings/access-control');
    await expect(page.getByRole('heading', { name: 'Access control', exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Roles', exact: true })).toBeVisible();
    await captureManualScreenshot(page, '210-platform-settings-access-control-desktop.jpg');

    await page.getByRole('button', { name: 'Create role', exact: true }).click();
    await expect(page.getByRole('region', { name: 'Create custom role', exact: true })).toBeVisible();
    await captureManualScreenshot(page, '211-access-control-full-page-workflow-desktop.jpg');
    await page.keyboard.press('Escape');

    await page.setViewportSize({ width: 390, height: 844 });
    await captureManualScreenshot(page, '212-platform-settings-access-control-mobile.jpg', { stabilize: false });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.route('**/api/t/default/invitations/capabilities', (route) => json(route, {
      ssoRequired: true,
      emailConfigured: true,
    }));
    await page.goto('/admin/users');
    await expect(page.getByRole('heading', { name: 'User management', exact: true })).toBeVisible();
    await expect(page.getByText('1–10 of 14 items')).toBeVisible();
    await captureManualScreenshot(page, '220-data-heavy-user-administration-desktop.jpg');
    await page.getByText('1–10 of 14 items').scrollIntoViewIfNeeded();
    await captureManualScreenshot(page, '222-data-heavy-pagination-desktop.jpg', { stabilize: false });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => window.scrollTo(0, 0));
    await captureManualScreenshot(page, '221-data-heavy-user-administration-mobile.jpg', { stabilize: false });
  });

  test('captures user access ownership without the dashboard @carbon-gallery', async ({ page }) => {
    await installGalleryStack(page);
    await page.route('**/api/t/default/invitations/capabilities', (route) => json(route, {
      ssoRequired: true,
      emailConfigured: true,
    }));

    await page.goto('/admin/users');
    await expect(page.getByRole('heading', { name: 'User management' })).toBeVisible();
    await expect(page.getByRole('columnheader', { name: 'Authentication', exact: true })).toBeVisible();
    await expect(page.getByRole('columnheader', { name: 'Provisioning', exact: true })).toBeVisible();
    await expect(page.getByRole('columnheader', { name: 'Platform access', exact: true })).toBeVisible();
    await expect(page.getByRole('row').filter({ hasText: 'ada.lovelace@example.test' }).getByRole('cell', { name: 'SCIM 2.0 entra-workforce', exact: true })).toBeVisible();
    await captureManualScreenshot(page, '02-user-management-platform-role.jpg');
  });

  test('captures human-readable role, permission, assignment, group, and scope flows @carbon-gallery', async ({ page }) => {
    await installGalleryStack(page);
    let evaluationCount = 0;
    await page.route('**/api/authz/evaluate', async (route) => {
      evaluationCount += 1;
      const allowed = evaluationCount === 1;
      await json(route, {
        allowed,
        reason: allowed
          ? 'Allowed by the Workflow Operator assignment for Production engines.'
          : 'Denied because no active assignment grants this permission.',
        sources: allowed ? [{
          type: 'role_assignment',
          assignmentId: 'assignment-operator',
          roleId: roles[1].id,
          roleName: roles[1].name,
          principalType: 'user',
          principalId: user.id,
          resourceType: 'engine_set',
          resourceId: engineSet.id,
          permission: permissions[0].key,
          source: 'sso',
          sourceRef: 'identity.oidc.browser-mock/operators',
        }] : [],
      });
    });

    await page.goto('/admin/access-control');
    await expect(page.getByRole('heading', { name: 'Access Control' })).toBeVisible();

    const roleSearch = page.getByPlaceholder('Search roles');
    await roleSearch.fill('Tenant Viewer');
    await expect(page.getByRole('cell', { name: 'Tenant Viewer', exact: true })).toBeVisible();
    await captureManualScreenshot(page, '03-role-catalog-system.jpg');

    await page.getByRole('button', { name: 'Create role', exact: true }).click();
    await page.getByLabel('Role name', { exact: true }).fill('Production workflow reviewer');
    await page.getByRole('textbox', { name: /^Permissions/ }).fill('process');
    await captureManualScreenshot(page, '04-custom-role-editor-engine-permissions.jpg');
    await page.getByRole('combobox', { name: 'Role scope', exact: true }).click();
    await expect(page.getByRole('option', { name: 'Platform', exact: true })).toBeVisible();
    await captureManualScreenshot(page, '05-custom-role-scope-selector.jpg');
    await page.getByRole('option', { name: 'Platform', exact: true }).click();
    await captureManualScreenshot(page, '06-custom-role-editor-platform-permissions.jpg');
    await page.getByRole('region', { name: 'Create custom role', exact: true })
      .locator('.eg-settings-workflow__actions')
      .getByRole('button', { name: 'Cancel', exact: true })
      .click();
    await page.getByRole('dialog', { name: 'Leave without saving?' })
      .locator('button.cds--btn--danger', { hasText: 'Leave' }).click();

    await page.getByRole('link', { name: 'Permissions', exact: true }).click();
    const permissionSearch = page.getByRole('searchbox', { name: 'Filter table' });
    await permissionSearch.fill('variable');
    await expect(page.getByText('View process variable values', { exact: true }).first()).toBeVisible();
    await captureManualScreenshot(page, '07-permission-catalog-variable-view.jpg');
    await permissionSearch.fill('Edit process variable values');
    await expect(page.getByText('Edit process variable values', { exact: true }).first()).toBeVisible();
    await captureManualScreenshot(page, '08-permission-catalog-variable-edit.jpg');

    await page.getByRole('link', { name: 'Assignments', exact: true }).click();
    await page.getByRole('textbox', { name: 'User', exact: true }).fill('operator');
    await page.getByRole('button', { name: /Operations User.*operator@example\.test/ }).click();
    await page.getByRole('combobox', { name: 'Access target', exact: true }).click();
    await page.getByRole('option', { name: 'Engine set', exact: true }).click();
    await page.getByRole('combobox', { name: 'Engine set', exact: true }).click();
    await page.getByRole('option', { name: 'Production engines (production)', exact: true }).click();
    await page.getByRole('combobox', { name: 'Role', exact: true }).click();
    await page.getByRole('option', { name: 'Workflow Operator', exact: true }).click();
    await captureManualScreenshot(page, '09-role-assignments.jpg');

    await page.getByRole('link', { name: 'Effective Access', exact: true }).click();
    const effectivePanel = page.getByRole('tabpanel', { name: 'Effective Access', exact: true });
    await expect(effectivePanel).toBeVisible();
    await effectivePanel.getByRole('textbox', { name: 'User', exact: true }).fill('operator');
    await effectivePanel.getByRole('button', { name: /Operations User.*operator@example\.test/ }).click();
    await effectivePanel.getByRole('combobox', { name: 'Resource type', exact: true }).click();
    await page.getByRole('option', { name: 'Engine set', exact: true }).click();
    await effectivePanel.getByRole('combobox', { name: 'Engine set', exact: true }).click();
    await page.getByRole('option', { name: 'Production engines (production)', exact: true }).click();
    await effectivePanel.getByRole('combobox', { name: 'Permission', exact: true }).click();
    await page.getByRole('option', { name: /View process instances/ }).click();
    await effectivePanel.getByRole('button', { name: 'Check access', exact: true }).click();
    await expect(page.getByText('Access is allowed', { exact: true })).toBeVisible();
    await expect(page.getByText('The Workflow Operator assignment grants access to Production engines.', { exact: true })).toBeVisible();
    await captureManualScreenshot(page, '10-effective-access-platform-allow.jpg');
    await effectivePanel.getByRole('button', { name: 'Check access', exact: true }).click();
    await expect(page.getByText('Access is denied', { exact: true })).toBeVisible();
    await expect(page.getByText('No active assignment grants this permission.', { exact: true })).toBeVisible();
    await expect(page.getByText(/Denied because no active assignment/)).toHaveCount(0);
    await captureManualScreenshot(page, '11-effective-access-platform-deny.jpg');
    await effectivePanel.getByRole('combobox', { name: 'Resource type', exact: true }).click();
    await page.getByRole('option', { name: 'Tenant', exact: true }).click();
    await expect(effectivePanel.getByRole('combobox', { name: 'Permission', exact: true })).toBeDisabled();
    await expect(page.getByText('No compatible permissions', { exact: true })).toBeVisible();
    await expect(page.getByText('No permissions available for Tenant', { exact: true })).toBeVisible();
    await expect(page.getByText('Access is denied', { exact: true })).toHaveCount(0);
    await captureManualScreenshot(page, '82-effective-access-no-compatible-permissions.jpg');

    await page.getByRole('link', { name: 'Groups', exact: true }).click();
    await expect(page.getByText('Operations members', { exact: true })).toBeVisible();
    await captureManualScreenshot(page, '12-authorization-groups.jpg');
    await page.getByRole('button', { name: 'Actions for Platform administrators', exact: true }).click();
    await page.getByRole('menuitem', { name: 'View members', exact: true }).click();
    await expect(page.getByText('Platform administrators members', { exact: true })).toBeVisible();
    await expect(page.getByText('Membership is managed elsewhere', { exact: true })).toBeVisible();
    await expect(page.getByText('Initial platform administrator', { exact: true })).toBeVisible();
    await expect(page.getByText('Administrator recovery review', { exact: true })).toBeVisible();
    await captureManualScreenshot(page, '13-group-membership-platform-administrators.jpg');
    await page.getByRole('button', { name: 'Actions for Operations', exact: true }).click();
    await page.getByRole('menuitem', { name: 'View members', exact: true }).click();
    await page.getByRole('button', { name: 'Remove group member', exact: true }).click();
    const removeMemberDialog = page.getByRole('dialog', { name: 'Remove manual group member' });
    await expect(removeMemberDialog).toContainText('Operations User');
    await expect(removeMemberDialog).toContainText('operator@example.test');
    await expect(removeMemberDialog).toContainText(user.id);
    await captureManualScreenshot(page, '83-group-member-removal-human-labels.jpg');
    await removeMemberDialog.getByRole('button', { name: 'Cancel' }).click();

    await page.getByRole('link', { name: 'Runtime Resources', exact: true }).click();
    await expect(page.getByText('Choose an engine to inspect its runtime resource inventory.', { exact: true })).toBeVisible();
    await captureManualScreenshot(page, '14-runtime-resource-controls-empty-state.jpg');

    await page.getByRole('link', { name: 'Engine sets', exact: true }).click();
    await page.getByRole('button', { name: 'Create engine set', exact: true }).click();
    await page.getByLabel('Engine set name', { exact: true }).fill('Regulated production engines');
    await page.getByLabel('Label key', { exact: true }).fill('environment');
    await page.getByLabel('Label value', { exact: true }).fill('production');
    await page.getByRole('region', { name: 'Create engine set', exact: true })
      .locator('.eg-settings-workflow__body')
      .evaluate((element) => { element.scrollTop = element.scrollHeight; });
    await expect(page.getByRole('combobox', { name: 'Label match', exact: true })).toBeVisible();
    await captureManualScreenshot(page, '15-engine-set-editor.jpg');
    await page.keyboard.press('Escape');
    await page.getByRole('dialog', { name: 'Leave without saving?' })
      .locator('button.cds--btn--danger', { hasText: 'Leave' }).click();

    await page.getByRole('link', { name: 'Project Targets', exact: true }).click();
    await expect(page.getByRole('cell', { name: 'Payments automation', exact: true })).toBeVisible();
    await captureManualScreenshot(page, '16-project-target-controls.jpg');
  });

  test('captures the separated engine-governance modes and focused custom-role editor @carbon-gallery', async ({ page }) => {
    await installGalleryStack(page);
    let gallerySettings = {
      defaultEnvironmentTagId: 'environment-production',
      syncPushEnabled: true,
      syncPullEnabled: true,
      gitProjectTokenSharingEnabled: false,
      defaultDeployRoles: ['owner', 'delegate'],
      engineOnboardingMode: 'hybrid',
      projectEngineTargetMode: 'manual_allowed',
      engineAccessAuthority: 'transition_to_sso',
      projectAccessAuthority: 'manual',
      engineRuntimeAuthorizationMode: 'mirrored_engine_backstop',
      accessGovernanceSourceRef: null,
      accessGovernanceOwnershipMode: 'manual',
      accessGovernanceSourceHash: null,
      accessGovernanceLastAppliedAt: null,
      accessGovernanceDriftStatus: null,
      governanceBehavior: {
        manualEngineAccessMutationsAllowed: true,
        manualProjectAccessMutationsAllowed: true,
        manualEngineRegistrationAllowed: true,
        manualProjectEngineTargetMutationsAllowed: true,
        governanceSettingsMutations: 'allowed',
      },
      credentiallessCustomerSidecarsEnabled: true,
      inviteAllowAllDomains: true,
      inviteAllowedDomains: [],
      ssoAllEnginesAssignmentMappingsEnabled: false,
      ssoEngineOwnerAssignmentMappingsEnabled: false,
      ssoEngineDelegateAssignmentMappingsEnabled: false,
      ssoRegexClaimMappingsEnabled: false,
      ssoBroadEntitlementMappingsEnabled: false,
      ssoSecretViewMappingsEnabled: false,
      ssoUnredactedAuditMappingsEnabled: false,
      ssoPermanentDeleteMappingsEnabled: false,
      piiRegexEnabled: true,
      piiExternalProviderEnabled: false,
      piiExternalProviderType: null,
      piiExternalProviderEndpoint: null,
      piiExternalProviderAuthHeader: null,
      piiExternalProviderAuthToken: null,
      piiExternalProviderProjectId: null,
      piiExternalProviderRegion: null,
      piiRedactionStyle: 'mask',
      piiScopes: ['processDetails', 'history'],
      piiMaxPayloadSizeBytes: 1_000_000,
    };
    await page.route('**/api/admin/settings', async (route) => {
      if (route.request().method() === 'PUT') {
        gallerySettings = { ...gallerySettings, ...route.request().postDataJSON() };
        return json(route, { success: true });
      }
      return json(route, gallerySettings);
    });
    await page.route('**/api/admin/engines**', (route) => json(route, [{
      id: engine.id,
      name: engine.name,
      type: engine.type,
      ownerEmail: null,
      ownerName: null,
      delegateEmail: null,
      delegateName: null,
      createdAt: now,
    }]));
    await page.route('**/api/admin/environments', (route) => json(route, [{
      id: 'environment-production',
      name: 'Production',
      color: '#0F62FE',
      manualDeployAllowed: false,
      sortOrder: 1,
      isDefault: true,
      createdAt: now,
      updatedAt: now,
    }]));
    await page.route('**/api/authz/roles/custom.engine.operator', (route) => json(route, {
      ...roles[1],
      source: 'manual',
      sourceRef: null,
      ownershipMode: 'manual',
      sourceHash: null,
      lastAppliedAt: null,
      driftStatus: null,
      permissions: [
        'engine:instance:view',
        'engine:variables:view',
        'engine:variables:edit',
      ],
    }));

    await page.goto('/admin/settings/engines');
    await expect(page.getByText('Registration changes take effect after you select Save registration.', { exact: true })).toBeVisible();
    await expect(page.getByRole('radio', { name: /Hybrid ownership/ })).toBeChecked();
    await captureManualScreenshot(page, '29-engine-onboarding-and-authorization-modes.jpg');

    const runtimeEnforcement = page.getByRole('heading', { name: 'Runtime enforcement', exact: true });
    await runtimeEnforcement.scrollIntoViewIfNeeded();
    await expect(page.getByRole('radio', { name: /EnterpriseGlue with engine read-access backup/ })).toBeChecked();
    await page.locator('#engine-runtime-authorization-mode-enterpriseglue_authoritative')
      .evaluate((element: HTMLInputElement) => element.click());
    await expect(page.getByRole('radio', { name: /EnterpriseGlue only/ })).toBeChecked();
    await expect(page.getByText('EnterpriseGlue checks every request', { exact: true })).toBeVisible();
    await captureManualScreenshot(page, '30-runtime-authorization-mode-options.jpg');

    await page.setViewportSize({ width: 1280, height: 900 });
    await page.evaluate(() => { document.documentElement.style.zoom = '2'; });
    await expect.poll(() => page.evaluate(() =>
      document.documentElement.scrollWidth <= document.documentElement.clientWidth,
    )).toBe(true);
    await captureManualScreenshot(page, '74-engine-governance-modes-200-percent-zoom.jpg', { stabilize: false });

    await page.evaluate(() => { document.documentElement.style.zoom = '1'; });
    await page.setViewportSize({ width: 768, height: 900 });
    await expect.poll(() => page.evaluate(() =>
      document.documentElement.scrollWidth <= document.documentElement.clientWidth,
    )).toBe(true);
    await captureManualScreenshot(page, '75-engine-governance-modes-narrow.jpg', { stabilize: false });
    await page.setViewportSize({ width: 1440, height: 900 });

    await page.goto('/admin/settings/role-library');
    await page.getByRole('button', { name: /Workflow Operator/ }).click();
    await page.getByRole('button', { name: 'Edit role', exact: true }).click();
    await expect(page.locator('#role-library-edit-name')).toHaveValue('Workflow Operator');
    await expect(page.getByRole('region', { name: 'Edit custom role', exact: true }).getByText('3 selected', { exact: true })).toBeVisible();
    await captureManualScreenshot(page, '31-role-library-custom-role-editor.jpg');

    await page.goto('/mission-control/processes');
    const engineSelector = page.getByRole('combobox', { name: 'Engine', exact: true });
    await expect(engineSelector).toContainText('Production Operaton');
    await engineSelector.click();
    await expect(page.getByRole('option', { name: 'Production Operaton', exact: true })).toBeVisible();
    await expect(page.getByRole('option', { name: 'Production Operaton', exact: true })).not.toContainText(engine.id);
    await captureManualScreenshot(page, '40-mission-control-scoped-runtime-picker.jpg');
  });
});
