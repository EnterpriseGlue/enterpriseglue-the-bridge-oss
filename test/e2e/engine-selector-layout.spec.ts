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
      await page.route(/\/mission-control-api\/(?:history\/variable-instances|process-instances\/(?:one|two|order-10|order-11)\/(?:history\/activity-instances|jobs|failed-external-tasks))\?/, route =>
        route.fulfill({ json: [] }));
      await page.route('**/mission-control-api/process-instances/*/variables?*', route => route.fulfill({ json: {} }));
      await page.route('**/mission-control-api/process-instances/*/activity-instances?*', route =>
        route.fulfill({ json: { childActivityInstances: [], childTransitionInstances: [] } }));
      await page.route('**/mission-control-api/process-definitions/edit-target?*', route =>
        route.fulfill({ json: { canShowEditButton: false, canEdit: false } }));
      await page.route('**/starbase-api/projects/project-0/engine-deployments/latest', route => route.fulfill({ json: [{
        engineId: 'orders', engineName: 'Order processing', fileId: file.id, fileName: file.name, fileType: file.type,
        engineDeploymentId: 'deployment', artifacts: [{ kind: 'process', id: 'definition', key: 'orders', version: 12 }],
        deployedAt: file.updatedAt - 3600000, environmentTag: null, fileUpdatedAt: null, fileContentHash: 'a'.repeat(64),
        fileGitCommitId: null, fileGitCommitMessage: null, resourceName: 'orders.bpmn', artifactVersions: { orders: 12 },
        gitDeploymentId: null, gitCommitSha: null, gitCommitMessage: null, camundaDeploymentId: null,
        camundaDeploymentName: null, camundaDeploymentTime: null,
      }] }));
      await page.route('**/api/starbase/bridge/mission-control/evaluate', route => route.fulfill({ json: {
        allowed: true, reasonCode: 'allowed', reason: 'Allowed', missingActions: [], projectId: file.projectId,
        fileId: file.id, engineId: 'orders', targetId: 'target',
        lineage: { definitionId: 'definition', definitionKey: 'orders', kind: 'process' },
      } }));
      await page.route('**/mission-control-api/process-definitions/definition/xml*', route =>
        route.fulfill({ json: { bpmn20Xml: xml.replace('Verify payment', 'Take payment') } }));
      await page.route('**/mission-control-api/process-definitions?*', route => route.fulfill({ json: [
        { id: 'definition', key: 'orders', name: 'Order intake', version: 12 },
      ] }));
      await page.route(/\/mission-control-api\/(?:history\/)?process-instances\/(one|two|order-10|order-11)\?/, route => {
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
      const other = ['Check address', 'Verify stock', 'Confirm delivery', 'Issue invoice', 'Validate tax', 'Calculate discount',
        'Reserve stock', 'Send receipt', 'Authorize refund', 'Allocate courier', 'Update balance', 'Notify customer'];
      const groups = large ? [top, ...other.map((activity, index) => ({ id: (index + 1).toString(16).padStart(64, '0'),
        process: ['shipping', 'fulfillment', 'orders'][index % 3], version: 12, definitionId: 'definition', activity, affected: 1,
        oldest: oldest - (index + 1) * 3600000 }))] : [top];
      await page.route('**/mission-control-api/incident-groups?*', route => {
        const q = new URL(route.request().url()).searchParams;
        expect(q.get('engineId')).toBe('orders');
        if (q.has('startedAfter')) {
          expect(Date.parse(q.get('startedBefore')!) - Date.parse(q.get('startedAfter')!)).toBe(7 * 86_400_000);
        }
        const first = Number(q.get('firstResult'));
        const end = first + Number(q.get('maxResults'));
        const filtered = groups.filter(g => (!q.has('groupId') || q.get('groupId') === g.id)
          && g.process.includes(q.get('process') || '') && g.activity.includes(q.get('activity') || '')
          && (!q.has('version') || g.version === Number(q.get('version')))
          && (Date.now() - g.oldest >= Number(q.get('minAgeMinutes')) * 60000));
        if (q.get('order') === 'oldest') filtered.sort((a, b) => a.oldest - b.oldest);
        const items = q.has('groupId') ? filtered : filtered.slice(first, end);
        const members = q.has('groupId') ? Array.from({ length: filtered[0]?.affected ?? 0 }, (_, index) => ({
          id: ['one', 'two'][index] ?? 'order-' + (index + 1), oldest: oldest + index * 60000,
        })).slice(first, end) : undefined;
        return route.fulfill({ json: { items, members, total: filtered.length, affected: filtered.reduce((n, g) => n + g.affected, 0) } });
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
        if (query.has('startedAfter')) {
          const end = Date.parse(query.get('startedBefore')!);
          const days = (end - Date.parse(query.get('startedAfter')!)) / 86_400_000;

          const items = Array.from({ length: days === 7 ? 80 : 100 }, (_, i) => ({
            id: 'instance-' + i, state: i < 19 ? 'ACTIVE' : i === 19 ? 'SUSPENDED' : i < 26 ? 'CANCELED' : 'COMPLETED',
            hasIncident: i < 2, startTime: new Date(end - 3_600_000).toISOString(),
            endTime: i < 20 ? null : new Date(end - 2_880_000).toISOString(),
          }));
          if (query.has('firstResult') && query.has('active')) {
            expect(query.get('withIncidents')).toBe('true');
            expect(query.get('suspended')).toBe('true');
            expect(query.get('canceled')).toBe('true');
            expect(query.get('completed')).toBe('true');
            expect(end - Date.parse(query.get('startedAfter')!)).toBe(86_400_000 - 1);
            return route.fulfill({ json: { items: items.slice(0, 8), total: 8 } });
          }
          if (query.has('firstResult')) {
            expect(query.get('completed')).toBe('true');
            expect(query.has('active')).toBe(false);
            const first = Number(query.get('firstResult'));
            const completed = items.filter(i => i.state === 'COMPLETED').map(i => ({ ...i, processDefinitionKey: 'orders', version: 12 }));
            return route.fulfill({ json: { items: completed.slice(first, first + 10), total: completed.length } });
          }
          return route.fulfill({ json: { items, total: items.length } });
        }
        expect(query.has('startedAfter')).toBe(false);
        if (large && query.has('firstResult') && query.get('maxResults') === '10' && query.has('active')) {
          const items = Array.from({ length: 10 }, (_, i) => ({
            id: ['one', 'two'][i] ?? 'order-' + (i + 1), processDefinitionKey: 'orders', version: 12,
            state: 'ACTIVE', hasIncident: i !== 2 && i !== 6, startTime: new Date(oldest - i * 60000).toISOString(),
          }));
          return route.fulfill({ json: { items, total: 37 } });
        }
        return route.fulfill({ json: query.has('active') ? { items: [{ id: 'one', state: 'ACTIVE' }], total: 37 } : {
          items: ['one', 'two'].map(id => ({ id, state: 'ACTIVE', processDefinitionKey: 'Order intake', version: 12, hasIncident: true })), total: 2,
        } });
      });
      await page.route('**/mission-control-api/process-instances/*/incidents*', route => route.fulfill({ json: [
        { id: 'payment-timeout', activityId: 'payment', incidentTimestamp: new Date(Date.now() - 42 * 60000).toISOString() },
      ] }));
      const engineRequests: string[] = [];
      page.on('request', request => {
        const path = new URL(request.url()).pathname;
        if (/\/(engines-api|mission-control-api|engine-access|engine-deployments)\b/.test(path)) engineRequests.push(path);
      });
      await page.goto('/');
      await expect(page.getByText('File types · 12 files')).toBeVisible();
      await expect(page.getByText('Saved for later')).toHaveCount(0);
      await expect(page.getByRole('button', { name: /Order fulfillment/ })).toBeVisible();
      await expect(page.getByRole('button', { name: /add engine/i })).toHaveCount(0);
      if (member) {
        await expect(page.getByRole('button', { name: '37 Running now' })).toBeVisible();
        await expect(page.getByRole('heading', { name: 'Order processing', exact: true })).toBeVisible();
        await expect(page.getByText('Production', { exact: true })).toBeVisible();
        if (large) {
          const sheet = page.locator('.eg-result-sheet');
          const next = page.getByRole('button', { name: 'Next page' });
          const activity = page.locator('.eg-dashboard-controls');
          await expect(activity.locator('.eg-work-row')).toHaveCount(3);
          await expect(activity.locator('.eg-work-row').first()).toContainText('23 affected');
          await capture(page, '20-priorities');
          await page.getByRole('button', { name: '35 With incidents' }).click();
          const deployed = page.getByRole('region', { name: 'Deployed process model' });
          await expect(deployed.locator('[data-element-id="payment"].highlight-selected')).toBeVisible();
          await expect(sheet.getByText('23 affected instances')).toBeVisible();
          await expect(sheet.getByText('payment · With incidents')).toBeVisible();
          await capture(page, '15-live-model');
          await page.getByRole('link', { name: 'Dashboard', exact: true }).last().click();
          await page.getByRole('button', { name: 'View all incidents' }).click();
          await expect(sheet.getByText('13 incident groups')).toBeVisible();
          await expect(sheet.locator('.eg-work-row')).toHaveCount(10);
          await capture(page, '21-all-incidents');
          await next.click();
          await expect(sheet.getByText('11–13 of 13')).toBeVisible();
          await capture(page, '22-second-page');
          await sheet.getByRole('button', { name: /Notify customer/ }).click();
          await expect(sheet.getByText('Notify customer · With incidents')).toBeVisible();
          await sheet.getByText('Back to incidents').click();
          await expect(sheet.getByText('11–13 of 13')).toBeVisible();
          await page.getByLabel('Process key', { exact: true }).fill('orders');
          await sheet.getByLabel('Version', { exact: true }).fill('12');
          await sheet.getByLabel('Sort by').selectOption('oldest');
          await sheet.getByText('Apply', { exact: true }).click();
          await expect(sheet.getByText('5 incident groups')).toBeVisible();
          await expect(sheet.locator('.eg-work-row').first()).toContainText('Notify customer');
          const filtered = page.url();
          await capture(page, '23-filtered');
          await page.setViewportSize({ width: 390, height: 844 });
          await expect(sheet).toBeInViewport();
          expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBe(0);
          await capture(page, '23-filtered', true);
          await page.setViewportSize({ width: 1440, height: 900 });
          await sheet.getByRole('button', { name: /payment.*23 affected/ }).click();
          await expect(sheet.getByText('1–10 of 23')).toBeVisible();
          await next.click();
          await expect(sheet.getByText('11–20 of 23')).toBeVisible();
          await page.getByRole('button', { name: 'Previous page' }).click();
          await expect(sheet.getByText('1–10 of 23')).toBeVisible();
          await capture(page, '24-group');
          const diagram = sheet.getByRole('link', { name: 'Explore process' });
          await expect(diagram).toHaveAttribute('href', /process=orders&version=12&node=payment&engineId=orders/);
          await diagram.click();
          await expect(page.locator('[data-element-id="payment"]').first()).toBeVisible();
          await capture(page, '28-diagram');
          await page.goBack();
          await expect(sheet.getByText('1–10 of 23')).toBeVisible();
          await sheet.getByRole('button', { name: /orders.*one.*Open/ }).click();
          const nav = page.getByRole('navigation', { name: 'Incident investigation' });
          await expect(nav.getByText('1 of 23')).toBeVisible();
          await expect(page.locator('[data-element-id="payment"]').first()).toBeVisible();
          await expect(page.getByText(/NaNm/)).toHaveCount(0);
          await capture(page, '25-instance');
          await nav.getByText('Next instance').click();
          await expect(nav.getByText('2 of 23')).toBeVisible();
          await capture(page, '26-next');
          await nav.getByText('Back to model').click();
          await sheet.getByRole('button', { name: /orders.*order-10.*Open/ }).click();
          await expect(nav.getByText('10 of 23')).toBeVisible();
          await nav.getByText('Next instance').click();
          await expect(nav.getByText('11 of 23')).toBeVisible();
          await nav.getByText('Previous', { exact: true }).click();
          await expect(nav.getByText('10 of 23')).toBeVisible();
          await nav.getByText('Back to model').click();
          await sheet.getByText('Back to incidents').click();
          await expect(page).toHaveURL(filtered);
          await expect(sheet.getByText('5 incident groups')).toBeVisible();
          await page.getByRole('link', { name: 'Dashboard', exact: true }).last().click();
          await page.getByRole('button', { name: '37 Running now' }).click();
          await expect(sheet.getByText('1–10 of 37')).toBeVisible();
          await capture(page, '29-running');
          await sheet.getByRole('button', { name: /orders.*two.*Open/ }).click();
          await nav.getByText('Back to results').click();
          await expect(sheet.getByText('1–10 of 37')).toBeVisible();
          await page.getByRole('link', { name: 'Dashboard', exact: true }).last().click();
          await expect(page.getByRole('region', { name: 'Engine overview' })).toBeVisible();
          await page.getByRole('button', { name: 'View successful instances' }).click();
          await expect(sheet.getByText('1–10 of 54')).toBeVisible();
          await capture(page, '27-history');
          await next.click();
          await expect(sheet.getByText('11–20 of 54')).toBeVisible();
          await page.goBack();
          await expect(sheet.getByText('1–10 of 54')).toBeVisible();
          await sheet.getByText('Clear filters').click();
          await expect(page.getByRole('navigation', { name: 'Process views' })).toBeVisible();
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
        const jump = page.getByRole('dialog', { name: 'Quick switch' });
        await expect(jump.getByRole('button', { name: /Processes/ })).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(jump).toBeHidden();
        await page.getByRole('button', { name: /payment.*View model/ }).click();
        await page.locator('.eg-result-sheet').getByRole('button', { name: /orders.*one.*Open/ }).click();
        const queue = page.getByRole('navigation', { name: 'Incident investigation' });
        await expect(queue.getByText('1 of 2')).toBeVisible();
        await queue.getByRole('button', { name: 'Next instance' }).click();
        await expect(page).toHaveURL(/instances\/two\?engineId=orders/);
        await expect(queue.getByText('2 of 2')).toBeVisible();
        await queue.getByRole('button', { name: 'Dashboard' }).click();
        await page.getByRole('button', { name: /payment.*View model/ }).click();
        await expect(page.getByRole('button', { name: /orders.*two.*Resume/ })).toBeVisible();
        await page.goto('/starbase/editor/shipping');
        await page.locator('[data-element-id="freeFrom"]').first().click();
        await page.goto('/starbase/editor/intake');
        await page.locator('[data-element-id="payment"]').first().click();
        await page.getByRole('button', { name: /Quick switch/ }).click();
        await jump.getByRole('button', { name: /Dashboard/ }).click();
        await expect(page.getByRole('button', { name: /Order intake.*Verify payment.*Resume/ })).toBeVisible();
        await expect(page.getByRole('button', { name: /Shipping rules.*Rule 3.*Open/ })).toBeVisible();
        const compare = page.getByRole('button', { name: /Changed since deployment v12/ });
        await expect(compare).toBeVisible();
        await capture(page, '10-continue-working');
        expect([...new Set(periods)]).toEqual([7]);
        const metrics = page.getByRole('region', { name: 'Engine overview' });
        await expect(metrics).toBeVisible();
        await page.setViewportSize({ width: 390, height: 844 });
        await expect(page.getByRole('button', { name: 'Logout' })).toBeInViewport({ ratio: 1 });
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
        await page.getByRole('button', { name: '90 days' }).click();
        await expect(page.getByRole('button', { name: 'Retry metrics' })).toBeVisible();
        await expect(metrics.getByRole('button', { name: 'View all 100 instances started' })).toHaveCount(0);
        await expect(page.getByRole('button', { name: '37 Running now' })).toBeVisible();
        expect([...new Set(periods)]).toEqual([7, 30, 90]);
        await page.setViewportSize({ width: 1440, height: 900 });
        await metrics.getByRole('button', { name: '7 days' }).click();
        await metrics.getByRole('button', { name: /8 starts from/ }).click();
        await expect(page.locator('.eg-result-sheet').getByText('1–8 of 8')).toBeVisible();
        await expect(page).toHaveURL(/state=all&from=.*&to=/);
        await page.goBack();
        await metrics.getByRole('button', { name: 'With incidents 2' }).click();
        const model = page.getByRole('region', { name: 'Deployed process model' });
        await expect(model.locator('[data-element-id="payment"].highlight-selected')).toBeVisible();
        await expect(page.getByText('2 affected instances')).toBeVisible();
        await expect(page).toHaveURL(/from=.*&to=.*&.*group=/);
        const timed = page.url();
        await capture(page, '16-timed-model');
        await page.setViewportSize({ width: 390, height: 844 });
        await expect(model).toBeInViewport();
        await expect(model.locator('[data-element-id="payment"].highlight-selected')).toBeInViewport({ ratio: 1 });
        expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBe(0);
        await expect(model.locator('[data-element-id="done"]').first()).toBeInViewport({ ratio: 1 });
        await capture(page, 'timed-model', true);
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.getByRole('button', { name: /orders.*one.*Open/ }).click();
        await queue.getByText('Back to model').click();
        await expect(page).toHaveURL(timed);
        await page.getByText('Clear time filter').click();
        await expect(page).not.toHaveURL(/from=/);
        await expect(model).toBeVisible();
        await page.getByRole('link', { name: 'Dashboard', exact: true }).last().click();
        await compare.click();
        await expect(page.getByText('Take payment → Verify payment')).toBeVisible();
        await capture(page, '11-comparison');
        await page.getByRole('button', { name: 'Open in Starbase' }).click();
        await expect(page.locator('[data-element-id="payment"].selected')).toBeVisible();
        await page.getByRole('link', { name: 'Back to comparison' }).click();
        await expect(page.getByText('Take payment → Verify payment')).toBeVisible();
        await page.keyboard.press('Escape');
        await page.keyboard.press('Control+k');
        await expect(jump.getByRole('button', { name: /Order intake/ })).toBeVisible();
        await capture(page, '12-quick-switch');
        await page.keyboard.press('Escape');
        await page.goto('/engines');
        await expect(page.getByText('Order processing', { exact: true }).first()).toBeVisible();
        await expect(page.getByRole('button', { name: /add.*engine/i })).toHaveCount(0);
        await capture(page, '07-assigned-engines');
      } else {
        await expect(page.getByRole('button', { name: 'New project' })).toBeEnabled();
        await expect(page.getByRole('region', { name: 'Engine overview' })).toHaveCount(0);
        await expect(page.locator('body')).not.toContainText(/engine|mission control|time period|instances/i);
        await expect(page.getByRole('button', { name: /Order fulfillment/ })).toBeVisible();
        await capture(page, '01-modeler-dashboard');
        await page.getByRole('button', { name: /Quick switch/ }).click();
        const jump = page.getByRole('dialog', { name: 'Quick switch' });
        await expect(jump.getByRole('button', { name: /Projects/ })).toBeVisible();
        await expect(jump).not.toContainText(/engine|mission control/i);
        await page.keyboard.press('Escape');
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
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.goto('/starbase');
        await expect(page.getByText('Order fulfillment', { exact: true }).first()).toBeVisible();
        await expect(page.getByRole('button', { name: /new project/i })).toBeEnabled();
        await capture(page, '02-modeler-projects');
        await page.getByRole('button', { name: 'Options' }).first().click();
        await expect(page.getByText('Engine access', { exact: true })).toHaveCount(0);
        await page.goto('/starbase/editor/intake');
        await expect(page.locator('[data-element-id="payment"]').first()).toBeVisible();
        await page.getByRole('button', { name: /Quick switch/ }).click();
        await jump.getByRole('button', { name: /Dashboard/ }).click();
        await expect(page.getByRole('button', { name: /Order intake.*Resume/ })).toBeVisible();
        await expect(page.locator('body')).not.toContainText(/engine|mission control|deployment/i);
        await capture(page, '13-modeler-resume');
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
