import { expect, test, type Locator, type Page } from '@playwright/test';
import { MockBrowserIdentityStack } from './utils/mockIdentityStack';

async function capture(page: Page, name: string, narrow = false, focus?: Locator) {
  const root = process.env.EG_UI_EVIDENCE_DIR;
  if (!root) return;
  await focus?.evaluate(node => node.scrollIntoView({ block: 'center' }));
  await page.mouse.move(1, 1);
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
    await expect(page.getByText('Unsaved registration change')).toBeVisible();
    await expect(page.getByText(/Current policy · Manual and API registration · Explicit permission required/)).toBeVisible();
    await expect(page.getByText('Changes save automatically.', { exact: true })).toHaveCount(0);
    await capture(page, '06-registration-preview');
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(savedPermission).toBeChecked();
    expect(updates).toEqual([]);
    await page.getByText('All workspace members', { exact: true }).click();
    await save.click();
    await expect.poll(() => updates[0]).toEqual({ engineOnboardingMode: 'self_service' });
    await expect(save).toHaveCount(0);
    await expect(page.getByRole('radio', { name: /All workspace members/ })).toBeChecked();
    await capture(page, '18-registration-saved');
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
    await expect(page.getByRole('radio', { name: /All workspace members/ })).toBeChecked();
    await capture(page, '19-connections');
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
    await expect(page.getByRole('button', { name: 'Create project' })).toBeVisible();
    await expect(page.locator('.eg-work-links .eg-dashboard-tile')).toHaveCount(0);
    await expect(page.locator('.eg-setup')).toHaveCount(2);
    const [projects, engines] = await page.locator('.eg-setup').evaluateAll(cards => cards.map(card => card.getBoundingClientRect()));
    expect(projects.right).toBeLessThan(engines.left);
    expect(projects.height).toBe(engines.height);
    for (const selector of ['h2', '.cds--btn']) {
      const [left, right] = await page.locator('.eg-setup ' + selector).evaluateAll(items => items.map(el => el.getBoundingClientRect().top));
      expect(left).toBe(right);
    }
    await capture(page, '03-first-engine-dashboard');
    await page.setViewportSize({ width: 390, height: 844 });
    const [first, second] = await page.locator('.eg-setup').evaluateAll(cards => cards.map(card => card.getBoundingClientRect()));
    expect(second.top).toBeGreaterThan(first.bottom);
    expect(second.right).toBeLessThanOrEqual(390);
    await capture(page, 'empty-workspace', true);
    await page.setViewportSize({ width: 1440, height: 900 });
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

  for (const assigned of [false, true]) {
    test('empty projects with ' + (assigned ? 'an idle engine' : 'modeling only') + ' @access-control-layout', async ({ page }) => {
      await new MockBrowserIdentityStack().install(page, process.env.PLAYWRIGHT_BASE_URL || 'http://localhost:5173');
      const errors: string[] = [];
      const engineRequests: string[] = [];
      page.on('pageerror', error => errors.push(error.message));
      page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
      page.on('response', response => { if (response.status() >= 400) errors.push(response.status() + ' ' + response.url()); });
      page.on('request', request => {
        if (/\/(engines-api|mission-control-api)\//.test(request.url())) engineRequests.push(request.url());
      });
      await page.route('**/api/authz/me/permissions', route => route.fulfill({ json: {
        userId: 'browser-admin-user', tenantId: null, projects: [],
        engines: assigned ? [{ resourceId: 'orders', permissions: ['engine:instance:view'] }] : [],
        platform: ['platform:dashboard:view', 'project:create'], generatedAt: Date.now(), authorizationVersion: 'empty',
      } }));
      await page.route('**/api/auth/platform-settings', route => route.fulfill({ json: { engineOnboardingMode: 'manual_allowed' } }));
      await page.route('**/api/dashboard/context', route => route.fulfill({ json: {
        canViewMetrics: assigned, canViewProcessData: assigned, canViewEngines: assigned, runtimeScopedEngineIds: [],
      } }));
      await page.route('**/engines-api/engines*', route => route.fulfill({ json: [
        { id: 'orders', name: 'Order processing', type: 'operaton', baseUrl: 'https://orders.example.test/engine-rest' },
      ] }));
      await page.route('**/mission-control-api/process-instances?*', route => route.fulfill({ json: { items: [], total: 0 } }));
      await page.route('**/mission-control-api/incident-groups?*', route => route.fulfill({ json: { items: [], affected: 0 } }));
      await page.route('**/mission-control-api/process-overview?*', route => {
        const days = Number(new URL(route.request().url()).searchParams.get('days'));
        const now = Date.now();
        return route.fulfill({ json: {
          startedAfter: new Date(now - days * 86_400_000).toISOString(), startedBefore: new Date(now).toISOString(),
          starts: Array(days === 7 ? 7 : days === 30 ? 6 : 9).fill(0),
          active: 0, incidents: 0, suspended: 0, completed: 0, canceled: 0, measured: 0, averageMs: null,
        } });
      });
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto('/');
      const create = page.getByRole('button', { name: 'Create project', exact: true });
      await expect(create).toBeVisible();
      await expect(page.getByRole('button', { name: 'Add engine' })).toHaveCount(0);
      await expect(page.locator('.eg-work-files, .eg-work-row, .eg-starts-chart')).toHaveCount(0);
      await expect(page.locator('.eg-work-links')).not.toContainText('Projects');
      if (assigned) {
        await expect(page.getByRole('button', { name: '0 Running now' })).toBeVisible();
        await expect(page.getByText('No processes started in this period.')).toBeVisible();
        await expect(page.getByRole('button', { name: 'View processes' })).toBeVisible();
      } else {
        await expect(page.locator('body')).not.toContainText(/engine|mission control|instances/i);
        expect(engineRequests).toEqual([]);
      }
      const view = assigned ? 'empty-with-engine' : 'empty-projects';
      await capture(page, view);
      await page.setViewportSize({ width: 390, height: 844 });
      await expect(create).toBeInViewport();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
      await capture(page, view, true);
      if (assigned) {
        await page.getByRole('button', { name: '90 days' }).click();
        await expect(page.getByText('No processes started in this period.')).toBeVisible();
        await expect(page.getByText(/Select a longer period/)).toHaveCount(0);
      } else {
        await page.route('**/starbase-api/projects', route => route.fulfill({ json: [] }));
        await page.route(/\/git-api\/(providers|credentials)(?:\?.*)?$/, route => route.fulfill({ json: [] }));
        await page.route('**/vcs-api/projects/uncommitted-status*', route => route.fulfill({ json: { statuses: {} } }));
        await create.click();
        const dialog = page.getByRole('dialog');
        await expect(dialog.getByLabel(/project name/i)).toBeVisible();
        await expect(dialog).not.toContainText(/engine/i);
        await capture(page, 'create-project', true);
        await page.setViewportSize({ width: 1440, height: 900 });
        await expect(dialog.getByLabel(/project name/i)).toBeVisible();
        await capture(page, '17-create-project');
        expect(engineRequests).toEqual([]);
      }
      expect(errors).toEqual([]);
    });
  }

  for (const mode of ['modeler', 'assigned member', 'large queue']) {
    const member = mode !== 'modeler';
    const large = mode === 'large queue';
    test(mode + ' sees only applicable dashboard controls @access-control-layout', async ({ page }) => {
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
        userId: id, tenantId: null, engines, projects: projects.map(p => ({
          resourceId: p.id, permissions: member ? ['project:files:view', 'project:files:edit'] : ['project:files:view'],
        })),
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
      await page.route('**/api/dashboard/context', route => route.fulfill({ json: {
        isPlatformAdmin: false, canViewActiveUsers: false, canViewEngines: member, canViewProcessData: member,
        canViewMetrics: member, runtimeScopedEngineIds: [],
      } }));
      await page.route('**/api/dashboard/stats', route => route.fulfill({ json: {
        totalProjects: 2, totalFiles: 12, fileTypes: { bpmn: 7, dmn: 3, form: 2 },
      } }));
      await page.route('**/api/auth/platform-settings', route => route.fulfill({ json: { engineOnboardingMode: 'manual_allowed' } }));
      await page.route(/\/git-api\/(providers|credentials)(?:\?.*)?$/, route => route.fulfill({ json: [] }));
      await page.route('**/vcs-api/projects/uncommitted-status*', route => route.fulfill({ json: { statuses: {} } }));
      await page.route('**/starbase-api/projects', route => route.fulfill({ json: projects }));
      const xml = `<definitions xmlns="http://www.omg.org/spec/BPMN/20100524/MODEL"
        xmlns:bpmndi="http://www.omg.org/spec/BPMN/20100524/DI" xmlns:dc="http://www.omg.org/spec/DD/20100524/DC"
        xmlns:di="http://www.omg.org/spec/DD/20100524/DI" id="Definitions" targetNamespace="http://example.test">
        <process id="orders">
          <startEvent id="placed"/><serviceTask id="validate" name="Validate order"/>
          <userTask id="payment" name="Verify payment"/><serviceTask id="ship" name="Arrange delivery"/><endEvent id="done"/>
          <sequenceFlow id="s1" sourceRef="placed" targetRef="validate"/><sequenceFlow id="s2" sourceRef="validate" targetRef="payment"/>
          <sequenceFlow id="s3" sourceRef="payment" targetRef="ship"/><sequenceFlow id="s4" sourceRef="ship" targetRef="done"/>
        </process>
        <bpmndi:BPMNDiagram id="diagram"><bpmndi:BPMNPlane bpmnElement="orders" id="plane">
          <bpmndi:BPMNShape bpmnElement="placed" id="placed_di"><dc:Bounds x="30" y="122" width="36" height="36"/></bpmndi:BPMNShape>
          <bpmndi:BPMNShape bpmnElement="validate" id="validate_di"><dc:Bounds x="120" y="100" width="120" height="80"/></bpmndi:BPMNShape>
          <bpmndi:BPMNShape bpmnElement="payment" id="payment_di"><dc:Bounds x="300" y="100" width="120" height="80"/></bpmndi:BPMNShape>
          <bpmndi:BPMNShape bpmnElement="ship" id="ship_di"><dc:Bounds x="480" y="100" width="120" height="80"/></bpmndi:BPMNShape>
          <bpmndi:BPMNShape bpmnElement="done" id="done_di"><dc:Bounds x="654" y="122" width="36" height="36"/></bpmndi:BPMNShape>
          <bpmndi:BPMNEdge bpmnElement="s1" id="s1_di"><di:waypoint x="66" y="140"/><di:waypoint x="120" y="140"/></bpmndi:BPMNEdge>
          <bpmndi:BPMNEdge bpmnElement="s2" id="s2_di"><di:waypoint x="240" y="140"/><di:waypoint x="300" y="140"/></bpmndi:BPMNEdge>
          <bpmndi:BPMNEdge bpmnElement="s3" id="s3_di"><di:waypoint x="420" y="140"/><di:waypoint x="480" y="140"/></bpmndi:BPMNEdge>
          <bpmndi:BPMNEdge bpmnElement="s4" id="s4_di"><di:waypoint x="600" y="140"/><di:waypoint x="654" y="140"/></bpmndi:BPMNEdge>
        </bpmndi:BPMNPlane></bpmndi:BPMNDiagram>
      </definitions>`;
      const file = { id: 'intake', projectId: projects[0].id, projectName: projects[0].name, type: 'bpmn',
        name: 'Order intake', folderBreadcrumb: [], folderId: null, createdAt: Date.now(), updatedAt: Date.now(), xml };
      await page.route('**/starbase-api/files/intake', route => route.fulfill({ json: file }));
      const decision = { ...file, id: 'shipping', name: 'Shipping rules', type: 'dmn', xml: `
        <definitions xmlns="https://www.omg.org/spec/DMN/20191111/MODEL/" id="definitions" name="Shipping" namespace="http://example.test">
          <decision id="shippingFee" name="Shipping rules"><decisionTable id="rates">
            <input id="value"><inputExpression id="amount" typeRef="number"><text>amount</text></inputExpression></input>
            <output id="output" name="fee" typeRef="number"/>
            <rule id="low"><inputEntry id="lowFrom"><text>&lt; 30</text></inputEntry><outputEntry id="full"><text>8</text></outputEntry></rule>
            <rule id="mid"><inputEntry id="midFrom"><text>[30..49]</text></inputEntry><outputEntry id="half"><text>4</text></outputEntry></rule>
            <rule id="high"><inputEntry id="freeFrom"><text>&gt;= 50</text></inputEntry><outputEntry id="free"><text>0</text></outputEntry></rule>
          </decisionTable></decision>
        </definitions>` };
      await page.route('**/starbase-api/files/shipping', route => route.fulfill({ json: decision }));
      await page.route('**/starbase-api/projects/project-0/files', route => route.fulfill({ json: [file, decision] }));
      await page.route('**/starbase-api/projects/project-0/files/{intake,shipping}/callers', route => route.fulfill({ json: [] }));
      await page.route('**/starbase-api/projects/project-0/engine-access', route => route.fulfill({ json: {
        accessedEngines: [], pendingRequests: [], availableEngines: [],
      } }));
      await page.route(/\/git-api\/(locks|repositories)(?:\?.*)?$/, route => route.fulfill({ json: [] }));
      await page.route('**/git-api/locks/*/events*', route => route.fulfill({ status: 204 }));
      await page.route('**/git-api/locks/*', route => route.fulfill({ json: { success: true } }));
      await page.route(/\/git-api\/locks(?:\?.*)?$/, route => {
        if (route.request().method() === 'GET') return route.fulfill({ json: { locks: [] } });
        const { fileId } = route.request().postDataJSON();
        return route.fulfill({ status: 201, json: { id: 'lock-' + fileId, fileId, userId: id, userName: 'Jules Park',
          acquiredAt: Date.now(), lastInteractionAt: Date.now(), heartbeatAt: Date.now(), expiresAt: Date.now() + 45000,
          sessionStatus: 'active', visibilityState: 'visible', visibilityChangedAt: Date.now() } });
      });
      await page.route(/\/mission-control-api\/(?:history\/variable-instances|process-instances\/(?:one|two|order-24|instance-49|instance-50)\/(?:history\/activity-instances|jobs|failed-external-tasks))\?/, route =>
        route.fulfill({ json: [] }));
      await page.route('**/mission-control-api/process-instances/*/variables?*', route => route.fulfill({ json: {} }));
      await page.route('**/mission-control-api/process-instances/*/activity-instances?*', route =>
        route.fulfill({ json: { childActivityInstances: [], childTransitionInstances: [] } }));
      await page.route('**/mission-control-api/process-definitions/edit-target?*', route =>
        route.fulfill({ json: large ? { canShowEditButton: false, canEdit: false } : {
          canShowEditButton: true, canEdit: true, engineId: 'orders', projectId: file.projectId,
          fileId: file.id, processKey: 'orders', processVersion: 12, engineDeploymentId: 'deployment',
          mappingSource: 'db-latest',
        } }));
      await page.route('**/starbase-api/projects/project-0/engine-deployments/latest', route => route.fulfill({ json: [{
        engineId: 'orders', engineName: 'Order processing', fileId: file.id, fileName: file.name, fileType: file.type,
        engineDeploymentId: 'deployment', artifacts: [{ kind: 'process', id: 'definition', key: 'orders', version: 12 }],
        deployedAt: file.updatedAt - 3600000, environmentTag: null, fileUpdatedAt: null, fileContentHash: 'a'.repeat(64),
        fileGitCommitId: null, fileGitCommitMessage: null, resourceName: 'orders.bpmn', artifactVersions: { orders: 12 },
        gitDeploymentId: null, gitCommitSha: null, gitCommitMessage: null, camundaDeploymentId: null,
        camundaDeploymentName: null, camundaDeploymentTime: null,
      }] }));
      await page.route(/\/api\/(?:starbase\/bridge\/mission-control|mission-control\/bridge\/starbase-edit)\/evaluate$/, route => route.fulfill({ json: {
        allowed: true, reasonCode: 'allowed', reason: 'Allowed', missingActions: [], projectId: file.projectId,
        fileId: file.id, engineId: 'orders', targetId: 'target',
        lineage: { definitionId: 'definition', definitionKey: 'orders', kind: 'process' },
      } }));
      await page.route('**/mission-control-api/process-definitions/definition/xml*', route =>
        route.fulfill({ json: { bpmn20Xml: xml.replace('Verify payment', 'Take payment') } }));
      await page.route('**/mission-control-api/process-definitions?*', route => route.fulfill({ json: [
        { id: 'definition', key: 'orders', name: 'Order intake', version: 12 },
      ] }));
      await page.route(/\/mission-control-api\/(?:history\/)?process-instances\/(one|two|order-24|instance-49|instance-50)\?/, route => {
        const id = new URL(route.request().url()).pathname.split('/').pop();
        return route.fulfill({ json: { id, definitionId: 'definition', processDefinitionId: 'definition',
          processDefinitionKey: 'orders', processDefinitionName: 'Order intake', processDefinitionVersion: 12,
          startTime: new Date(Date.now() - 74 * 60000).toISOString(), state: 'ACTIVE' } });
      });
      await page.route('**/starbase-api/projects/*/members/me', route => route.fulfill({ json: { userId: id, role: 'owner' } }));
      await page.route('**/engines-api/environment-tags', route => route.fulfill({ json: [{ id: 'prod', name: 'Production' }] }));
      await page.route('**/engines-api/engines*', route => route.fulfill({ json: member
        ? [{ id: 'orders', name: 'Order processing', environmentTagId: 'prod', type: 'operaton', baseUrl: 'https://orders.example.test/engine-rest', myRole: 'operator' }] : [] }));
      const oldest = Date.now() - 42 * 60000;
      const top = { id: 'a'.repeat(64), process: 'orders', version: 12, definitionId: 'definition', activity: 'payment',
        affected: large ? 23 : 2, oldest };
      const other = ['ship', 'Verify stock', 'Confirm delivery', 'Issue invoice', 'Validate tax', 'Calculate discount',
        'Reserve stock', 'Send receipt', 'Authorize refund', 'Allocate courier', 'Update balance', 'Notify customer'];
      const groups = large ? [top, ...other.map((activity, index) => ({ id: (index + 1).toString(16).padStart(64, '0'),
        process: index === 0 ? 'orders' : ['shipping', 'fulfillment', 'orders'][index % 3], version: 12, definitionId: 'definition', activity, affected: 1,
        oldest: oldest - (index + 1) * 3600000 }))] : [top];
      const overviewErrors: string[] = [];
      const overviewOpen = () => new URL(page.url()).pathname.includes('/mission-control/processes');
      page.on('pageerror', error => overviewErrors.push(error.message));
      page.on('console', message => {
        if (overviewOpen() && ['warning', 'error'].includes(message.type())) overviewErrors.push(message.text());
      });
      page.on('response', response => {
        if (overviewOpen() && response.status() >= 400) overviewErrors.push(response.status() + ' ' + response.url());
      });
      page.on('requestfailed', request => {
        if (overviewOpen()) overviewErrors.push(request.failure()?.errorText + ' ' + request.url());
      });
      await page.route('**/engines-api/saved-filters*', route => route.fulfill({ json: [] }));
      await page.route('**/mission-control-api/process-definitions/definition/active-activity-counts?*', route => route.fulfill({ json: {} }));
      await page.route('**/mission-control-api/process-definitions/definition/activity-counts-by-state?*', route =>
        route.fulfill({ json: { active: {}, incidents: { payment: top.affected }, suspended: {}, canceled: {}, completed: {} } }));
      await page.route('**/mission-control-api/incident-groups?*', route => {
        const q = new URL(route.request().url()).searchParams;
        expect(q.get('engineId')).toBe('orders');
        if (q.has('groupId')) {
          expect(large).toBe(true);
          expect(q.get('groupId')).toBe(groups[1].id);
          expect(q.get('process')).toBe('orders');
          expect(q.get('version')).toBe('12');
          expect(q.get('maxResults')).toBe('2');
          return route.fulfill({ json: { items: [groups[1]], total: 1, affected: 1, members: [{ id: 'order-24' }] } });
        }
        expect(q.has('startedAfter')).toBe(false);
        expect(q.get('maxResults')).toBe('3');
        return route.fulfill({ json: { items: groups.slice(0, Number(q.get('maxResults'))), total: groups.length,
          affected: groups.reduce((n, g) => n + g.affected, 0) } });
      });
      const periods: number[] = [];
      await page.route('**/mission-control-api/process-overview?*', route => {
        const q = new URL(route.request().url()).searchParams;
        expect(q.get('engineId')).toBe('orders');
        const days = Number(q.get('days'));
        periods.push(days);
        if (days === 90) return route.fulfill({ status: 503, json: { error: 'History unavailable' } });
        const now = Date.now();
        const completed = days === 7 ? 54 : 74;
        return route.fulfill({ json: {
          startedAfter: new Date(now - days * 86_400_000).toISOString(), startedBefore: new Date(now).toISOString(),
          starts: days === 7 ? [8, 10, 12, 15, 9, 10, 16] : [14, 12, 19, 20, 15, 20],
          active: large ? 6 : 17, incidents: large ? 13 : 2, suspended: 1, completed, canceled: 6, measured: completed, averageMs: 720000,
        } });
      });
      await page.route('**/mission-control-api/process-instances?*', route => {
        const query = new URL(route.request().url()).searchParams;
        expect(query.get('engineId')).toBe('orders');
        expect(query.get('includeTotal')).toBe('true');
        expect(query.get('maxResults')).toBe('1');
        expect(query.has('active') && query.has('withIncidents')).toBe(true);
        return route.fulfill({ json: { items: [], total: 37 } });
      });
      await page.route(/\/mission-control-api\/process-instances\/query(?:\/count)?$/, route => {
        const body = route.request().postDataJSON();
        const isCount = route.request().url().endsWith('/count');
        expect(body.engineId).toBe('orders');
        const query = new URLSearchParams();
        for (const [name, value] of Object.entries(body.filters)) if (value) query.set(name, String(value));
        const first = Number(body.cursor ?? 0);
        const limit = body.limit;
        const active = query.has('active');
        const timed = query.has('startedAfter');
        const focused = query.has('processDefinitionId');
        const completed = query.has('completed');
        if (!isCount) expect(limit).toBe(50);
        expect(query.has('search')).toBe(false);
        if (focused) {
          expect(query.get('processDefinitionId')).toBe('definition');
          expect(query.get('activityId')).toBe('payment');
          expect(active || completed).toBe(false);
        }
        if (timed) {
          const duration = Date.parse(query.get('startedBefore')!) - Date.parse(query.get('startedAfter')!);
          expect(duration).toBe(active ? 86_400_000 - 1 : 7 * 86_400_000);
          expect(query.has('suspended')).toBe(active);
          expect(query.has('canceled')).toBe(active);
        }
        expect(query.has('withIncidents')).toBe(!completed || active);
        const affected = large ? 35 : 2;
        const total = focused ? top.affected : timed ? (active ? 8 : completed ? 54 : large ? 13 : 2) : active ? 37 : affected;
        const items = Array.from({ length: total }, (_, i) => ({
          id: completed ? 'instance-' + i : ['one', 'two'][i] ?? 'order-' + (i + 1),
          processDefinitionKey: 'orders', version: 12, state: completed ? 'COMPLETED' : 'ACTIVE',
          hasIncident: !completed && (!active || i < 35),
          startTime: new Date(oldest - (i + 60) * 60000).toISOString(),
          endTime: completed ? new Date(oldest - (i + 48) * 60000).toISOString() : null,
        }));
        if (isCount) {
          expect(body.background).toBe(true);
          return route.fulfill({ json: { kind: 'exact', count: total, countedAt: new Date().toISOString() } });
        }
        const more = first + limit < total;
        return route.fulfill({ json: { items: items.slice(first, first + limit), continuation: more ? 'more' : 'end',
          nextCursor: more ? String(first + limit) : undefined } });
      });
      await page.route('**/mission-control-api/process-instances/*/incidents*', route => route.fulfill({ json: [
        route.request().url().includes('/order-24/')
          ? { id: 'shipping-timeout', activityId: 'ship', incidentTimestamp: new Date(oldest - 3600000).toISOString() }
          : { id: 'payment-timeout', activityId: 'payment', incidentTimestamp: new Date(oldest).toISOString() },
      ] }));
      const engineRequests: string[] = [];
      page.on('request', request => {
        const path = new URL(request.url()).pathname;
        if (/\/(engines-api|mission-control-api|engine-access|engine-deployments)\b/.test(path)) engineRequests.push(path);
      });
      await page.goto('/');
      const projectRows = page.locator('.eg-project-row');
      await expect(page.getByRole('heading', { name: 'My projects' })).toBeVisible();
      await expect(projectRows).toHaveCount(2);
      await expect(projectRows.first()).toHaveAccessibleName('Order fulfillment 7 files');
      await expect(projectRows.last()).toHaveAccessibleName('Service requests 5 files');
      await expect(page.getByText(/File types ·|File Structure|Last opened|Your Starbase projects and files/)).toHaveCount(0);
      await expect(page.getByRole('heading', { name: 'Continue working' })).toHaveCount(0);
      await expect(page.getByText('Saved for later')).toHaveCount(0);
      await expect(page.getByRole('button', { name: /Order fulfillment/ })).toBeVisible();
      await expect(page.getByRole('button', { name: /add engine/i })).toHaveCount(0);
      const home = page.getByRole('link', { name: 'EnterpriseGlue', exact: true });
      await expect(page.getByRole('button', { name: /Quick switch|View all incidents/ })).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'View all projects (2)' })).toBeVisible();
      await expect(page.locator('.eg-work-links').getByText('Projects')).toHaveCount(0);
      if (member) {
        await expect(page.getByRole('button', { name: '37 Running now' })).toBeVisible();
        await expect(page.getByRole('heading', { name: 'Order processing', exact: true })).toBeVisible();
        await expect(page.getByText('Production', { exact: true })).toBeVisible();
        const model = page.locator('[data-element-id="payment"].highlight-selected');
        const instance = (id: string) => page.getByRole('button', { name: id, exact: true });
        const overview = async (count: number, filter: 'incident activity' | 'incidents' | 'running' | 'completed' | 'all') => {
          if (filter === 'completed') {
            await expect(page.getByText('50 shown', { exact: true })).toBeVisible();
            await page.getByRole('button', { name: 'Calculate total', exact: true }).click();
          }
          await expect(page.getByText(count + ' Process Instances', { exact: true })).toBeVisible();
          await expect(page).toHaveURL(url => ['/mission-control/processes', '/t/default/mission-control/processes'].includes(url.pathname)
            && url.searchParams.get('engineId') === 'orders' && !url.searchParams.has('process')
            && !url.searchParams.has('node') && !url.searchParams.has('version'));
          await expect(page.getByRole('heading', { name: 'Filters' })).toBeVisible();
          await expect(page.getByRole('checkbox', { name: 'Incidents', exact: true })).toBeChecked({ checked: filter !== 'completed' });
          await expect(page.getByRole('checkbox', { name: 'Active', exact: true })).toBeChecked({ checked: filter === 'running' || filter === 'all' });
          await expect(page.getByRole('navigation', { name: 'Process views' })).toHaveCount(0);
          await expect(page.getByRole('tab', { name: 'Incidents', exact: true })).toHaveCount(0);
          await expect(page.getByText('Oldest incident', { exact: true })).toHaveCount(0);
          await expect(page.getByRole('link', { name: 'Explore process' })).toHaveCount(0);
          await expect(page.locator('.eg-result-sheet')).toHaveCount(0);
          if (filter === 'incident activity') {
            await expect(page.getByText('Job definitions', { exact: true }).first()).toBeVisible();
            await expect(model).toBeVisible();
            await expect(page.getByText('Order intake (v12)', { exact: true })).toBeVisible();
            await expect(page.locator('.djs-overlay').getByText(String(count), { exact: true })).toBeVisible();
          } else {
            await expect(page.getByText('To view a diagram, select a process in the Filters panel.')).toBeVisible();
            await expect(model).toHaveCount(0);
          }
          await expect(page.getByText(/could not load process instances|something went wrong/i)).toHaveCount(0);
          expect(overviewErrors).toEqual([]);
        };
        const breadcrumbs = page.getByRole('navigation', { name: 'Breadcrumb' });
        const processes = breadcrumbs.getByRole('link', { name: 'Processes', exact: true });
        const expectInstance = async (id: string) => {
          await expect(page).toHaveURL(url => url.pathname.endsWith('/processes/instances/' + id)
            && url.searchParams.get('engineId') === 'orders');
          await expect(breadcrumbs.getByText(id, { exact: true })).toBeVisible();
          await expect(processes).toHaveAttribute('href', /\/mission-control\/processes\?engineId=orders$/);
          await expect(page.locator('[data-element-id="payment"]').first()).toBeVisible();
          await expect(page.getByRole('navigation', { name: 'Incident investigation' })).toHaveCount(0);
          await expect(page.getByRole('button', { name: /^(Dashboard|Back to model|Back to processes|Previous|Next instance)$/ })).toHaveCount(0);
          await expect(page.getByText(/^\d+ of \d+$/)).toHaveCount(0);
          await expect(page.getByText(/NaNm/)).toHaveCount(0);
          expect(overviewErrors).toEqual([]);
        };
        const openInstance = async (id: string) => {
          await instance(id).click();
          await expectInstance(id);
        };
        if (large) {
          const activity = page.locator('.eg-dashboard-controls');
          await expect(activity.locator('.eg-work-row')).toHaveCount(3);
          await expect(activity.locator('.eg-work-row').first()).toContainText('23 affected');
          await expect(page.getByText('90%', { exact: true })).toBeVisible();
          await expect(page.getByRole('button', { name: /View successful instances|View completion times/ })).toHaveCount(0);
          const single = activity.getByRole('button', { name: /ship.*1 affected instance.*View instance/ });
          await expect(single).toBeVisible();
          await capture(page, '20-priorities');
          await single.click();
          await expectInstance('order-24');
          await expect(page.getByRole('region', { name: 'Process incident' })).toContainText('1 open incident in this instance');
          await capture(page, '22-single-instance');
          await page.goBack();
          await expect(single).toBeEnabled();
          await page.getByRole('button', { name: 'View all 35 instances with incidents' }).click();
          await overview(35, 'incidents');
          expect(new URL(page.url()).searchParams.has('startedAfter')).toBe(false);
          await capture(page, '21-all-incidents');
          await page.goBack();
          await activity.locator('.eg-work-row').first().press('Enter');
          await overview(23, 'incident activity');
          await capture(page, '15-live-model');
          await openInstance('one');
          await expect(page.getByRole('region', { name: 'Process incident' })).toContainText('1 open incident in this instance');
          await capture(page, '25-instance');
          await processes.click();
          await overview(23, 'incident activity');
          await page.goto('/');
          await page.getByRole('button', { name: '37 Running now' }).click();
          await overview(37, 'running');
          await capture(page, '29-running');
          await page.goBack();
          await page.getByRole('region', { name: 'Engine overview' }).evaluate(node => node.scrollIntoView({ block: 'center' }));
          await capture(page, '28-queue-metrics');
          await page.getByRole('button', { name: 'With incidents 13' }).click();
          await overview(13, 'incidents');
          await expect(page.getByRole('button', { name: /Edit start time.*From.*To/ })).toBeVisible();
          await capture(page, '16-period-incidents', false, page.getByRole('checkbox', { name: 'Incidents', exact: true }));
          const timedLink = page.url();
          expect(new URL(timedLink).searchParams.get('state')).toBe('incidents');
          expect(await page.evaluate(() => localStorage.getItem('mission-control-process-filters'))).toBeNull();
          await page.reload();
          await overview(13, 'incidents');
          await expect(page.getByRole('button', { name: /Edit start time.*From.*To/ })).toBeVisible();
          await page.getByRole('button', { name: 'Reset', exact: true }).click();
          await overview(37, 'running');
          await expect(page).toHaveURL(url => !url.searchParams.has('state') && !url.searchParams.has('startedAfter'));
          await home.click();
          await page.getByRole('button', { name: 'View completed instances' }).click();
          await overview(54, 'completed');
          await expect(page.getByText(/^1–50 of 54 · Counted at /)).toBeVisible();
          await capture(page, '27-history');
          await page.getByRole('button', { name: /next page/i }).click();
          await expect(instance('instance-50')).toBeVisible();
          await expect(page.getByText(/^51–54 of 54 · Counted at /)).toBeVisible();
          await openInstance('instance-50');
          await processes.click();
          await overview(54, 'completed');
          // A full navigation starts a new session. Legacy view names must
          // open the default overview without restoring the previous time range.
          for (const view of ['incidents', 'instances']) {
            await page.goto('/mission-control/processes?engineId=orders&view=' + view);
            await overview(37, 'running');
            await expect(page.getByRole('button', { name: 'Set start time' })).toBeVisible();
            await expect(page.locator('#sidebar-status-completed')).not.toBeChecked();
          }
          expect(overviewErrors).toEqual([]);
          return;
        }
        const heading = page.getByRole('heading', { name: 'Order processing', exact: true });
        await expect(heading).toHaveCSS('font-weight', '500');
        await expect(heading).toHaveCSS('font-family', /IBM Plex Sans Medium/);
        // The app freezes the visit's font selection before mounting. A cold
        // browser can legitimately choose the system font for this visit.
        const fallback = await page.evaluate(() => sessionStorage.getItem('enterpriseglue:system-font-for-visit') === '1');
        await expect.poll(() => page.evaluate(() => Array.from(document.fonts)
          .filter(face => face.family.replace(/["']/g, '') === 'IBM Plex Sans Medium')
          .map(face => face.status))).toEqual(fallback ? [] : ['loaded']);
        await expect(page.getByRole('button', { name: /payment.*2 affected/ })).toBeVisible();
        await expect(page.getByRole('group', { name: 'Process activity filters' })).toBeVisible();
        await capture(page, '05-member-dashboard');
        await page.keyboard.press('Control+k');
        await expect(page.getByRole('dialog', { name: 'Quick switch' })).toHaveCount(0);
        await page.getByRole('button', { name: /payment.*View model/ }).click();
        await overview(2, 'incident activity');
        await capture(page, '30-member-model');
        await openInstance('one');
        await breadcrumbs.getByRole('link', { name: 'Order intake (v12)' }).click();
        await overview(2, 'incident activity');
        await openInstance('two');
        await capture(page, '23-instance-edit');
        await page.getByRole('button', { name: 'Edit', exact: true }).click();
        await expect(page).toHaveURL(/\/starbase\/editor\/intake\?/);
        await expect(page.getByRole('button', { name: 'Keep draft' })).toBeVisible();
        await capture(page, '24-deployed-choice');
        await page.getByRole('button', { name: 'Keep draft' }).click();
        await expect(page.locator('[data-element-id="payment"]').first()).toBeVisible();
        await expect(page.getByRole('link', { name: /Back to (comparison|instance)/ })).toHaveCount(0);
        await capture(page, '26-instance-draft');
        await page.goBack();
        await expectInstance('two');
        await home.click();
        await expect(page.getByRole('button', { name: /payment.*View model/ })).toBeVisible();
        await page.goto('/t/default/starbase/editor/shipping');
        const shippingRule = page.locator('[data-element-id="freeFrom"]').first();
        await expect(shippingRule).toBeVisible();
        await page.evaluate(() => document.fonts.ready);
        await shippingRule.click();
        // Leave through the application so WebKit can finish releasing the editor lock.
        const released = page.waitForResponse(response => response.url().endsWith('/git-api/locks/lock-shipping')
          && response.request().method() === 'DELETE' && response.ok());
        await home.click();
        await released;
        await page.goto('/starbase/editor/intake');
        await page.locator('[data-element-id="payment"]').first().click();
        await home.click();
        await expect(page.getByRole('button', { name: /Order intake.*Verify payment.*Resume/ })).toBeVisible();
        await expect(page.getByRole('button', { name: /Shipping rules.*Rule 3.*Open/ })).toBeVisible();
        const resume = page.getByRole('button', { name: /Order intake.*Verify payment.*Resume/ });
        await expect(resume).toContainText('Changed since deployment v12 · Order processing');
        await expect(page.getByRole('button', { name: /^Order intake/ })).toHaveCount(1);
        await expect(page.getByRole('button', { name: /Compare/ })).toHaveCount(0);
        await expect(page.locator('.eg-project-panel')).toContainText('Continue working');
        await expect(page.locator('.eg-project-panel')).toContainText('My projects');
        await expect(projectRows).toHaveCount(2);
        await expect(resume).toContainText('Order fulfillment · BPMN · Verify payment');
        await expect(page.locator('.eg-recent-file').last()).toContainText('Order fulfillment · DMN · Rule 3');
        const [left, right] = await page.locator('.eg-work-grid > .eg-work-panel').evaluateAll(panels =>
          panels.map(panel => panel.getBoundingClientRect()));
        expect(left.right).toBeLessThan(right.left);
        expect(left.height).toBe(right.height);
        await capture(page, '10-continue-working');
        expect([...new Set(periods)]).toEqual([7]);
        const metrics = page.getByRole('region', { name: 'Engine overview' });
        await expect(metrics).toBeVisible();
        await page.setViewportSize({ width: 390, height: 844 });
        await expect(page.getByRole('button', { name: 'Logout' })).toBeInViewport({ ratio: 1 });
        await expect(projectRows.last()).toBeInViewport({ ratio: 1 });
        await capture(page, 'operator-dashboard', true);
        await page.setViewportSize({ width: 1440, height: 900 });
        await metrics.evaluate(node => node.scrollIntoView({ block: 'center' }));
        await page.mouse.move(1, 1);
        await expect(metrics.getByRole('button', { name: 'View all 80 instances started' })).toBeVisible();
        await expect(page.getByText('90%', { exact: true })).toBeVisible();
        await expect(page.getByText('12 min', { exact: true })).toBeVisible();
        await capture(page, '14-process-metrics');
        await page.setViewportSize({ width: 390, height: 844 });
        await metrics.evaluate(node => node.scrollIntoView({ block: 'start' }));
        await expect(page.getByText('12 min', { exact: true })).toBeInViewport();
        expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBe(0);
        await capture(page, 'operator-metrics', true);
        await page.getByRole('button', { name: '30 days' }).click();
        await expect(metrics.getByRole('button', { name: 'View all 100 instances started' })).toBeVisible();
        await capture(page, 'operator-month', true);
        await page.getByRole('button', { name: '90 days' }).click();
        await expect(page.getByRole('button', { name: 'Retry metrics' })).toBeVisible();
        await capture(page, 'operator-retry', true);
        await expect(metrics.getByRole('button', { name: 'View all 100 instances started' })).toHaveCount(0);
        await expect(page.getByRole('button', { name: '37 Running now' })).toBeVisible();
        expect([...new Set(periods)]).toEqual([7, 30, 90]);
        await page.setViewportSize({ width: 1440, height: 900 });
        await metrics.getByRole('button', { name: '7 days' }).click();
        await metrics.getByRole('button', { name: /8 starts from/ }).click();
        await overview(8, 'all');
        await capture(page, '32-day');
        await page.goBack();
        await metrics.getByRole('button', { name: 'With incidents 2' }).click();
        await overview(2, 'incidents');
        await capture(page, '31-member-period', false, page.getByRole('checkbox', { name: 'Incidents', exact: true }));
        await expect(page.getByRole('button', { name: /Edit start time.*From.*To/ })).toBeVisible();
        await openInstance('one');
        await processes.click();
        await overview(2, 'incidents');
        await expect(page.getByRole('button', { name: /Edit start time.*From.*To/ })).toBeVisible();
        await home.click();
        await page.getByRole('button', { name: /payment.*View model/ }).click();
        await overview(2, 'incident activity');
        // A 1440 × 900 viewport at 200% zoom exposes 720 × 450 CSS pixels.
        await page.setViewportSize({ width: 720, height: 450 });
        await expect(model).toBeInViewport({ ratio: 1 });
        expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBe(0);
        await page.setViewportSize({ width: 390, height: 844 });
        await expect(model).toBeInViewport({ ratio: 1 });
        expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBe(0);
        await expect(page.locator('[data-element-id="done"]').first()).toBeInViewport({ ratio: 1 });
        await capture(page, 'live-model', true);
        await page.setViewportSize({ width: 1440, height: 900 });
        await home.click();
        await resume.click();
        await expect(page).toHaveURL(/\/starbase\/editor\/intake$/);
        await expect(page.locator('[data-element-id="payment"].selected')).toBeVisible();
        await expect(page.getByRole('dialog')).toHaveCount(0);
        await expect(page.getByRole('link', { name: /Back to (comparison|instance)/ })).toHaveCount(0);
        await capture(page, '11-resume-editor');
        await home.click();
        await page.getByRole('button', { name: /Shipping rules.*Rule 3.*Open/ }).click();
        await expect(page.locator('[data-element-id="freeFrom"]').first()).toBeVisible();
        await capture(page, '12-resume-decision');
        await home.click();
        await page.locator('.eg-work-links').getByText('Engines', { exact: true }).click();
        await expect(page.getByText('Order processing', { exact: true }).first()).toBeVisible();
        await expect(page.getByRole('button', { name: /add.*engine/i })).toHaveCount(0);
        await capture(page, '07-assigned-engines');
      } else {
        await expect(page.getByRole('button', { name: 'New project' })).toBeEnabled();
        await expect(page.getByRole('region', { name: 'Engine overview' })).toHaveCount(0);
        await expect(page.locator('body')).not.toContainText(/engine|mission control|time period|instances/i);
        await expect(page.getByRole('button', { name: /Order fulfillment/ })).toBeVisible();
        await expect(page.locator('.eg-work-grid > .eg-work-panel')).toHaveCount(1);
        await capture(page, '01-modeler-dashboard');
        await expect(page.getByRole('button', { name: /Quick switch/ })).toHaveCount(0);
        const navigation = page.getByRole('navigation', { name: 'Main navigation' });
        await navigation.getByText('Voyager', { exact: true }).click();
        await expect(navigation.getByText('Starbase', { exact: true })).toBeVisible();
        await expect(navigation.getByText(/Engines|Mission Control/)).toHaveCount(0);
        await capture(page, '09-modeler-navigation');
        await page.keyboard.press('Escape');
        await page.setViewportSize({ width: 390, height: 844 });
        await expect(page.locator('body')).not.toContainText(/engine|mission control|time period|instances/i);
        await expect(page.getByRole('button', { name: 'Logout' })).toBeInViewport({ ratio: 1 });
        await capture(page, 'modeler-dashboard', true);
        await page.getByRole('button', { name: 'Open global navigation' }).click();
        await expect(page.locator('body')).not.toContainText(/engines|mission control/i);
        await page.getByRole('button', { name: 'Close global navigation' }).click();
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.getByRole('button', { name: 'View all projects (2)' }).click();
        await expect(page.getByText('Order fulfillment', { exact: true }).first()).toBeVisible();
        await expect(page.getByRole('button', { name: /new project/i })).toBeEnabled();
        await capture(page, '02-modeler-projects');
        await page.getByRole('button', { name: 'Options' }).first().click();
        await expect(page.getByText('Engine access', { exact: true })).toHaveCount(0);
        await page.goto('/starbase/editor/intake');
        await expect(page.locator('[data-element-id="payment"]').first()).toBeVisible();
        await home.click();
        const resume = page.getByRole('button', { name: /Order intake.*Order fulfillment.*BPMN.*Resume/ });
        await expect(resume).toBeVisible();
        await expect(page.locator('body')).not.toContainText(/engine|mission control|deployment/i);
        await expect(projectRows).toHaveCount(2);
        const [filesPanel, projectsPanel] = await page.locator('.eg-work-grid > .eg-work-panel').evaluateAll(panels =>
          panels.map(panel => panel.getBoundingClientRect()));
        expect(filesPanel.right).toBeLessThan(projectsPanel.left);
        expect(filesPanel.height).toBe(projectsPanel.height);
        await capture(page, '13-modeler-resume');
        for (const [width, height] of [[720, 450], [390, 844]]) {
          await page.setViewportSize({ width, height });
          expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBe(0);
          const [files, list] = await page.locator('.eg-work-grid > .eg-work-panel').evaluateAll(panels =>
            panels.map(panel => panel.getBoundingClientRect()));
          expect(files.bottom).toBeLessThan(list.top);
          await expect(projectRows.last()).toBeInViewport({ ratio: 1 });
        }
        await capture(page, 'modeler-resume', true);
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.route('**/git-api/project-connection?projectId=project-1', route =>
          route.fulfill({ json: { connected: false } }));
        await page.route('**/starbase-api/projects/project-1/members', route =>
          route.fulfill({ json: { members: [], pendingInvites: [] } }));
        await page.route('**/starbase-api/projects/project-1/contents', route =>
          route.fulfill({ json: { folders: [], breadcrumb: [], files: [
            'Request intake', 'Check eligibility', 'Route request', 'Confirm service', 'Close request',
          ].map((name, index) => ({ id: 'request-' + index, type: 'bpmn', name, projectId: 'project-1',
            createdAt: projects[1].createdAt, updatedAt: projects[1].createdAt + (index + 1) * 3600, folderId: null })) } }));
        const projectErrors: string[] = [];
        page.on('response', response => {
          if (response.url().includes('project-1') && !response.ok()) {
            projectErrors.push(response.status() + ' ' + response.url());
          }
        });
        const connection = page.waitForResponse('**/git-api/project-connection?projectId=project-1');
        await projectRows.last().press('Enter');
        expect((await connection).ok()).toBe(true);
        await expect(page).toHaveURL(/starbase\/project\/project-1$/);
        await expect(page.getByText('Request intake', { exact: true }).first()).toBeVisible();
        await capture(page, '33-project-detail');
        await home.click();
        await expect(projectRows.first()).toHaveAccessibleName('Service requests 5 files');
        await expect(resume).toBeVisible();
        expect(projectErrors).toEqual([]);
        await capture(page, '34-project-visit');
        await resume.click();
        await expect(page.locator('[data-element-id="payment"]').first()).toBeVisible();
        await expect(page.getByText('Linked to deployed process', { exact: true })).toHaveCount(0);
        await capture(page, '35-modeler-editor');
        await home.click();
        await expect(projectRows.first()).toHaveAccessibleName('Order fulfillment 7 files');
        await expect(page.locator('body')).not.toContainText(/engine|mission control|deployment/i);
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
