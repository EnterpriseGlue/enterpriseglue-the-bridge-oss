import { accountFixture } from './account-entry-fixture'
import { expect, test, type Page, type Route } from '@playwright/test'

const alpha = {
  tenantId: 'org-northwind', tenantSlug: 'northwind', tenantName: 'Northwind',
  tenantStatus: 'active', role: 'member',
}
const bravo = {
  tenantId: 'org-westmere', tenantSlug: 'westmere', tenantName: 'Westmere',
  tenantStatus: 'active', role: 'admin',
}
const json = (route: Route, body: unknown, status = 200) => route.fulfill({ status, json: body })

async function installAccount(page: Page, memberships: Array<typeof alpha & { lastUsed?: boolean; verifiedDomain?: boolean }>, operator = false, current?: typeof alpha, runtime = false) {
  await accountFixture(page)
  let authenticated = Boolean(current)
  let selected = current
  let documentRequests = 0
  const switches: string[] = []
  page.on('request', (request) => { if (request.isNavigationRequest() && request.frame() === page.mainFrame()) documentRequests += 1 })
  await page.context().addInitScript(({ orgNames }) => {
    const hostWindow = window as Window & { __ENTERPRISEGLUE_FRONTEND_PLUGIN__?: unknown }
    const plugin = {
      routes: [] as unknown[],
      init(host: { runtime: { react: typeof import('react') }; hooks: { useNavigate: () => (path: string, options: object) => void } }) {
        const h = host.runtime.react.createElement
        function RequestStatus() {
          const navigate = host.hooks.useNavigate()
          return h('section', null, h('h1', null, 'Create your organization'),
            h('button', { onClick: () => navigate('/organizations/select', {
              replace: true, state: { destination: '/t/northwind/' },
            }) }, 'Open Northwind'))
        }
        plugin.routes = [{
          path: 'cloud/onboarding', authz: { actionId: 'platform.tenants.self_create' },
          element: h(RequestStatus),
        }, {
          path: 'cloud/organizations/requests', authz: { actionId: 'platform.tenants.manage' },
          element: h('h1', null, 'Review organization request'),
        }, {
          path: 'cloud/organizations', authz: { actionId: 'platform.tenants.read' },
          element: h('section', null, h('h1', null, 'Cloud organizations'), orgNames.map((name) => h('p', { key: name }, name))),
        }]
      },
    }
    hostWindow.__ENTERPRISEGLUE_FRONTEND_PLUGIN__ = plugin
  }, { orgNames: [alpha.tenantName, bravo.tenantName] })
  await page.context().route('**/*', async (route) => {
    const url = new URL(route.request().url())
    const path = url.pathname.replace(/^\/t\/[^/]+(?=\/(?:api|engines-api|starbase-api))/, '')
    if (path === '/api/tenancy/capabilities') return json(route, {
      mode: 'pooled', rootTenantAliasesEnabled: false, tenantScopedLoginRequired: true,
      databaseIsolation: 'postgres_rls', customDomainsEnabled: true, organizationDiscoveryEnabled: true,
      signedPlacementAssertionsEnabled: true,
    })
    if (path === '/api/plugins/v1/frontend') return json(route, {
      apiVersion: 'frontend-bootstrap.plugin.enterpriseglue.io/v1', revision: 1, issues: [], plugins: [],
    })
    if (path === '/.well-known/enterpriseglue/runtime-config.json') return json(route, {})
    if (path === '/api/auth/branding') return json(route, {})
    if (path === '/api/auth/work-domain-organizations') return json(route, [])
    if (path === '/api/auth/cloud-signup/providers') return json(route, [{ id: 'google', displayName: 'Google', protocol: 'oidc' }])
    if (path === '/api/auth/cloud-signup/providers/google/start') {
      authenticated = true
      selected = undefined
      return route.fulfill({
        status: 200, contentType: 'text/html',
        body: '<!doctype html><script>location.replace("/login")</script>',
      })
    }
    if (path === '/api/auth/me' || path === '/api/authz/me/permissions') {
      const tenantHint = route.request().headers()['x-tenant-slug'];
      if (authenticated && selected && tenantHint && selected.tenantSlug !== tenantHint) {
        return json(route, { error: 'Session tenant does not match the requested organization' }, 403);
      }
    }
    if (path === '/api/auth/me') {
      return authenticated ? json(route, {
        id: 'workspace-account', email: 'ada@example.test', firstName: 'Ada', lastName: 'Lovelace',
        platformRole: operator ? 'admin' : 'user', authProvider: 'oidc', isActive: true, isEmailVerified: true,
        accountAccess: { platformAdministrator: operator, passkeyEnrollment: false },
        mustResetPassword: false, createdAt: 1_700_000_000_000,
        session: { principal: { type: 'user', id: 'workspace-account' }, tenant: {
          id: selected?.tenantId ?? null,
          ...(current && selected ? { slug: selected.tenantSlug } : {}),
        } },
      }) : json(route, { error: 'Not authenticated' }, 401)
    }
    if (path === '/api/auth/refresh') return json(route, { error: 'No refresh session' }, 401)
    if (path === '/api/authz/me/permissions') return json(route, {
      userId: 'workspace-account', tenantId: selected?.tenantId ?? null,
      platform: ['platform:dashboard:view', 'platform:tenants:self-create', 'project:create',
        ...(operator ? ['platform:tenants:view', 'platform:settings:manage'] : []),
        ...(operator && selected ? ['platform:tenants:manage'] : [])],
      projects: [], engines: runtime ? [{ resourceId: 'engine-a', permissions: ['engine:instance:view'] }] : [], tenant: null, authorizationVersion: 'browser-workspace-fixture', generatedAt: Date.now(),
    })
    if (path === '/api/auth/my-tenants') return authenticated
      ? json(route, memberships)
      : json(route, { error: 'Not authenticated' }, 401)
    if (path === '/api/auth/switch-tenant') {
      const { tenantSlug } = route.request().postDataJSON()
      const authorized = memberships.find((org) => org.tenantSlug === tenantSlug && org.tenantStatus === 'active')
      if (!authenticated || !authorized) return json(route, { error: 'Membership required' }, 403)
      switches.push(tenantSlug)
      selected = authorized
      return json(route, { tenantId: selected.tenantId, tenantSlug: selected.tenantSlug })
    }
    if (path === '/api/dashboard/context') return json(route, {
      canViewActiveUsers: false, canViewProcessData: false, canViewMetrics: false, runtimeScopedEngineIds: [],
    })
    if (path === '/api/dashboard/stats') return json(route, { totalProjects: 0, totalFiles: 0, fileTypes: {} })
    if (path === '/api/admin/setup-status') return json(route, { isConfigured: true })
    if (/^\/(?:api|engines-api|starbase-api)\//.test(path)) return json(route, [])
    return route.continue()
  })
  return { documentRequests: () => documentRequests, switches }
}

async function signIn(page: Page, path = '/login') {
  await page.goto(path)
  await page.getByRole('button', { name: 'Continue with Google' }).click()
}

const header = (page: Page) => page.getByRole('banner', { name: 'EnterpriseGlue application header' })
const picker = (page: Page) => page.getByRole('heading', { name: 'Choose an organization' })
const dashboard = (page: Page) => page.getByRole('heading', { name: 'Dashboard', exact: true })
const account = (page: Page) => header(page).getByRole('button', { name: 'Account menu' })

test.describe('Cloud organization selection @organization-selection @identity-lifecycle', () => {
  test('checks and copies release details only inside the signed-in account menu', async ({ page }) => {
    await installAccount(page, [alpha], false, alpha)
    await page.setViewportSize({ width: 390, height: 740 })
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', {
        value: { writeText: async (value: string) => { sessionStorage.setItem('test-version-copy', value) } },
      })
    })
    let checks = 0
    await page.route('**/api/auth/me/version', route => {
      checks += 1
      return json(route, { version: checks === 1 ? '9.8.7' : null })
    })
    await page.goto('/t/northwind/')
    await expect(account(page)).toBeVisible()
    expect(checks).toBe(0)
    await account(page).click()
    const panel = page.getByRole('region', { name: 'Account settings' })
    const summary = panel.getByRole('button', { name: /^(EnterpriseGlue|Frontend|Backend|Version unavailable)/ })
    await expect(panel.getByText('v9.8.7', { exact: true })).toBeAttached()
    const frontend = (await panel.locator('dl > div').filter({ hasText: 'Frontend' }).locator('dd').textContent())?.trim() ?? ''
    expect(frontend).toMatch(/^(v\d+\.\d+\.\d+|Development|Unavailable)$/)
    const differs = frontend.startsWith('v') && frontend !== 'v9.8.7'
    await expect(summary).toHaveAttribute('aria-expanded', String(differs))
    if (differs) await expect(panel.getByRole('status')).toContainText('Save your work')
    else await summary.press('Enter')
    await panel.getByRole('button', { name: 'Copy version info' }).click()
    await expect(panel.getByText('Copied', { exact: true })).toBeVisible()
    expect(await page.evaluate(() => sessionStorage.getItem('test-version-copy')))
      .toBe(`EnterpriseGlue\nFrontend ${frontend}\nBackend v9.8.7`)
    await page.keyboard.press('Escape')
    await expect(account(page)).toBeFocused()
    await account(page).click()
    await expect(panel.locator('dl > div').filter({ hasText: 'Backend' }).locator('dd')).toHaveText('Unavailable')
    await expect(panel.getByRole('status')).toHaveCount(0)
    expect(checks).toBe(2)
  })

  test('opens the self-hosted finder directly when Cloud account creation is unavailable', async ({ page }) => {
    await installAccount(page, [alpha])
    await page.route('**/api/auth/cloud-signup/providers', route => json(route, { error: 'Cloud signup unavailable' }, 404))
    await page.goto('/login')
    await expect(page.getByRole('heading', { name: 'Login', exact: true })).toBeVisible()
    await expect(page.getByRole('textbox', { name: 'Email address' })).toBeFocused()
    await page.getByRole('button', { name: 'Use an organization name instead' }).click()
    await expect(page.getByLabel('Organization name')).toBeFocused()
    await expect(page.getByRole('link', { name: 'Continue with email' })).toHaveCount(0)
  })

  test('keeps visible sign-in text in the same typeface when Carbon fonts arrive late', async ({ page }) => {
    await installAccount(page, [alpha, bravo])
    const plexFont = /\/IBMPlexSans-[^/]+\.woff2(?:\?.*)?$/
    let releaseFonts = () => {}
    const fontGate = new Promise<void>((resolve) => { releaseFonts = resolve })
    await page.route(plexFont, async (route) => {
      await fontGate
      await route.continue()
    })

    const heading = page.getByRole('heading', { name: 'Continue to EnterpriseGlue' })
    const loadedPlexWeights = () => page.evaluate(() => Array.from(document.fonts)
      .filter((face) => /^IBM Plex Sans( Medium)?$/.test(face.family.replace(/["']/g, '')) && face.status === 'loaded')
      .map((face) => face.weight).sort())
    const textWidth = () => heading.evaluate((node) => {
      const range = document.createRange()
      range.selectNodeContents(node)
      return range.getBoundingClientRect().width
    })
    try {
      const fontRequested = page.waitForRequest(plexFont)
      await page.goto('/login', { waitUntil: 'domcontentloaded' })
      const firstFont = await fontRequested
      await expect(heading).toBeVisible()
      expect(await loadedPlexWeights()).toEqual([])
      const initialWidth = await textWidth()

      releaseFonts()
      // A browser may cancel a pending request for a font the app discarded.
      await firstFont.response()
      await page.evaluate(async () => { await document.fonts.ready })
      expect(await textWidth()).toBe(initialWidth)
      await page.getByRole('button', { name: 'Continue with Google' }).click()
      await expect(picker(page)).toBeVisible()
      expect(await loadedPlexWeights()).toEqual([])
      await page.getByRole('option', { name: /Northwind/ }).click()
      await expect(dashboard(page)).toBeVisible()
      expect(await loadedPlexWeights()).toEqual([])
    } finally {
      releaseFonts()
    }
  })

  test('uses IBM Plex from the first render when the bundled typeface is ready', async ({ page }) => {
    await installAccount(page, [])
    let releaseTenancy = () => {}
    const tenancyGate = new Promise<void>((resolve) => { releaseTenancy = resolve })
    await page.route('**/api/tenancy/capabilities', async (route) => {
      await tenancyGate
      await route.fallback()
    })

    try {
      await page.goto('/login', { waitUntil: 'domcontentloaded' })
      await page.waitForFunction(() => Array.from(document.fonts).filter((face) =>
        face.family.replace(/["']/g, '') === 'IBM Plex Sans' && face.status === 'loaded').length >= 3)
      releaseTenancy()
      const heading = page.getByRole('heading', { name: 'Continue to EnterpriseGlue' })
      await expect(heading).toBeVisible()
      await page.evaluate(async () => { await document.fonts.ready })
      const readyFaces = await page.evaluate(() => Array.from(document.fonts)
        .filter((face) => /^IBM Plex/.test(face.family.replace(/["']/g, '')))
        .map(({ weight, status }) => ({ weight, status }))
        .sort((left, right) => left.weight.localeCompare(right.weight)))
      expect(readyFaces.map((face) => face.weight)).toEqual(['300', '400', '500', '600'])
      expect(readyFaces.find((face) => face.weight === '500')?.status).toBe('unloaded')
      expect(readyFaces.filter((face) => ['400', '600'].includes(face.weight)).every((face) => face.status === 'loaded')).toBe(true)
    } finally {
      releaseTenancy()
    }
  })

  test('opens a verified administrator workspace without waiting on platform setup', async ({ page }) => {
    await installAccount(page, [alpha, bravo], true, alpha)
    const setupRequests: string[] = []
    await page.route('**/api/admin/setup-status', (route) => {
      setupRequests.push(route.request().url())
      return json(route, { isConfigured: false })
    })

    await page.goto('/t/northwind/')
    await expect(dashboard(page)).toBeVisible()
    await page.reload()
    await expect(dashboard(page)).toBeVisible()
    expect(setupRequests).toEqual([])
  })

  test('renders dashboard sections as each request finishes while plugins load', async ({ page }) => {
    await installAccount(page, [alpha, bravo], false, alpha, true)
    const releasePermissions = Promise.withResolvers<void>()
    const releaseCapabilities = Promise.withResolvers<void>()
    const releasePlugins = Promise.withResolvers<void>()
    const releaseStats = Promise.withResolvers<void>()
    const releaseEngines = Promise.withResolvers<void>()
    const releaseInstances = Promise.withResolvers<void>()
    const permissionRequest = Promise.withResolvers<void>()
    const capabilitiesRequest = Promise.withResolvers<void>()
    const pluginRequest = Promise.withResolvers<void>()
    const statsRequest = Promise.withResolvers<void>()
    const engineRequest = Promise.withResolvers<void>()
    const instanceRequest = Promise.withResolvers<void>()
    const pluginId = 'io.example.reporting'
    const pluginVersion = '0.1.0'
    const routeId = `${pluginId}.home`
    const navId = `${pluginId}.nav`
    const entryUrl = `/_enterpriseglue/plugins/${pluginId}/${pluginVersion}/frontend/index.js`
    const relativePath = 'plugins/reporting'
    const dashboardReads: string[] = []
    page.on('request', request => {
      const path = new URL(request.url()).pathname
      if (path.includes('/api/dashboard/') || path.endsWith('/engines-api/engines')) dashboardReads.push(path)
    })
    await page.route('**/api/authz/me/permissions', async route => {
      permissionRequest.resolve()
      await releasePermissions.promise
      await route.fallback()
    })
    await page.route('**/api/tenancy/capabilities', async route => {
      capabilitiesRequest.resolve()
      await releaseCapabilities.promise
      await route.fallback()
    })
    await page.route('**/api/plugins/v1/frontend', async route => {
      pluginRequest.resolve()
      await releasePlugins.promise
      await json(route, {
        apiVersion: 'frontend-bootstrap.plugin.enterpriseglue.io/v1', revision: 1, issues: [],
        plugins: [{
          pluginId, version: pluginVersion, entryUrl, displayName: 'Reporting',
          manifest: {
            apiVersion: 'plugin.enterpriseglue.io/v1', kind: 'EnterpriseGluePlugin',
            metadata: { id: pluginId, version: pluginVersion, displayName: 'Reporting', publisher: 'io.example' },
            compatibility: { host: '^0.4.0', sdk: '^0.1.0', frontendProtocol: 1, requiredSlots: [] },
            deployment: { frontend: {
              entry: 'frontend/index.js', sha256: 'a'.repeat(64),
              shared: { react: '19.2.6', reactDom: '19.2.6', router: '7.18.1', carbonReact: '1.107.0', pluginSdk: '0.1.0' },
            } },
            scope: { installation: 'deployment', enablement: 'tenant' },
            permissions: { required: [], optional: [] }, network: { egressPolicy: 'none' },
            entitlement: { provider: 'none' }, dependencies: [], conflicts: [],
            events: { subscriptions: [] }, jobs: { fixedSchedules: [] },
            contributions: [
              { id: routeId, kind: 'route', scope: 'tenant', relativePath },
              { id: navId, kind: 'navigation', routeId, section: 'main', destination: 'voyager' },
            ],
          },
        }],
      })
    })
    await page.route(url => url.pathname === `/t/northwind${entryUrl}`, route => route.fulfill({
      contentType: 'application/javascript',
      body: `export default {
        apiVersion: 'frontend.plugin.enterpriseglue.io/v1', pluginId: '${pluginId}', version: '${pluginVersion}',
        activate: (host) => ({
          routes: [{
            id: '${routeId}', scope: 'tenant', relativePath: '${relativePath}',
            component: () => host.shared.react.createElement('h1', null, 'Reporting workspace'),
          }],
          navigation: [{
            id: '${navId}', label: 'Reporting', routeId: '${routeId}', section: 'main', destination: 'voyager',
          }],
        }),
      }`,
    }))
    await page.route('**/engines-api/engines', async route => {
      engineRequest.resolve()
      await releaseEngines.promise
      await json(route, [{ id: 'engine-a', name: 'Workspace engine' }])
    })
    await page.route('**/api/dashboard/context', route => json(route, {
      canViewActiveUsers: false, canViewProcessData: true, canViewMetrics: true, runtimeScopedEngineIds: [],
    }))
    await page.route('**/starbase-api/projects', route => json(route, [
      { id: 'a', name: 'Invoice processing', filesCount: 2, createdAt: 3 },
      { id: 'b', name: 'Shipping', filesCount: 1, createdAt: 2 },
      { id: 'c', name: 'Returns', filesCount: 1, createdAt: 1 },
    ]))
    await page.route('**/api/dashboard/stats', async route => {
      statsRequest.resolve()
      await releaseStats.promise
      await json(route, { totalProjects: 3, totalFiles: 4, fileTypes: { bpmn: 4, dmn: 0, form: 0 } })
    })
    await page.route(url => url.pathname.endsWith('/mission-control-api/process-overview'),
      route => json(route, { startedAfter: '2026-01-01T00:00:00.000Z', startedBefore: '2026-01-08T00:00:00.000Z',
        starts: [0, 0, 0, 0, 0, 0, 1], active: 1, completed: 0, canceled: 0, suspended: 0, incidents: 0, measured: 0, averageMs: null }))
    await page.route(url => url.pathname.endsWith('/mission-control-api/incident-groups'),
      route => json(route, { items: [], total: 0, affected: 0 }))
    await page.route(url => url.pathname.endsWith('/mission-control-api/process-instances'), async route => {
      instanceRequest.resolve()
      await releaseInstances.promise
      await json(route, new URL(route.request().url()).searchParams.has('active') ? { items: [{ id: 'instance-a', state: 'ACTIVE' }], total: 1 } : { items: [], total: 0 })
    })

    const card = (label: string) => page.locator('.eg-dashboard-kpi')
      .filter({ has: page.getByText(label, { exact: true }) })
    try {
      await page.goto('/t/northwind/')
      await Promise.all([permissionRequest.promise, capabilitiesRequest.promise])
      expect(dashboardReads).toEqual([])
      releasePermissions.resolve()
      // Both requests can start while the router and both responses are pending.
      await Promise.all([statsRequest.promise, engineRequest.promise])
      expect(dashboardReads).toHaveLength(2)
      releaseCapabilities.resolve()
      await pluginRequest.promise
      await expect(dashboard(page)).toBeVisible()
      await expect(page.getByLabel('Loading projects')).toHaveAttribute('aria-busy', 'true')
      await expect(card('Engines')).toHaveAttribute('aria-busy', 'true')

      releaseStats.resolve()
      await expect(page.getByRole('button', { name: 'View all projects (3)' })).toBeVisible()
      await expect(page.getByRole('button', { name: 'Invoice processing 2 files' })).toBeVisible()
      await expect(page.locator('.eg-project-row')).toHaveCount(3)
      await expect(page.getByLabel('Loading projects')).toHaveCount(0)
      await expect(card('Engines')).toHaveAttribute('aria-busy', 'true')
      await expect(page.getByLabel('Loading engine activity')).toHaveAttribute('aria-busy', 'true')

      releaseEngines.resolve()
      await instanceRequest.promise
      await expect(card('Engines').getByText('1', { exact: true })).toBeVisible()
      await expect(page.getByLabel('Loading engine activity')).toHaveAttribute('aria-busy', 'true')

      releaseInstances.resolve()
      await expect(page.getByRole('button', { name: '1 Running now' })).toBeVisible()
      const engineHeading = page.getByRole('heading', { name: 'Workspace engine', exact: true })
      await expect(engineHeading).toBeVisible()
      expect(dashboardReads.filter(path => path.endsWith('/api/dashboard/stats'))).toHaveLength(1)
      expect(dashboardReads.filter(path => path.endsWith('/engines-api/engines'))).toHaveLength(1)
      expect(dashboardReads.every(path => path.startsWith('/t/northwind/'))).toBe(true)
      const voyager = header(page).getByRole('link', { name: 'Voyager', exact: true })
      await voyager.click()
      await expect(header(page).getByRole('link', { name: 'Reporting', exact: true })).toHaveCount(0)
      releasePlugins.resolve()
      await header(page).getByRole('link', { name: 'Reporting', exact: true }).click()
      await expect(page.getByRole('heading', { name: 'Reporting workspace' })).toBeVisible()
    } finally {
      releasePermissions.resolve()
      releaseCapabilities.resolve()
      releasePlugins.resolve()
      releaseStats.resolve()
      releaseEngines.resolve()
      releaseInstances.resolve()
    }
  })

  test('refreshes only the skip link when switching organizations by keyboard', async ({ page }) => {
    const session = await installAccount(page, [alpha, bravo], false, alpha)
    await page.goto('/t/northwind/?view=summary#previous')
    await expect(dashboard(page)).toBeVisible()
    const loads = session.documentRequests()
    const skip = header(page).getByRole('link', { name: 'Skip to main content' })
    const main = page.locator('main#main-content')
    await header(page).evaluate((element) => element.setAttribute('data-shell', 'persistent'))

    const useSkipLink = async (target: string) => {
      await expect(skip).toHaveJSProperty('href', new URL(target, page.url()).href)
      await skip.focus()
      await page.keyboard.press('Enter')
      await expect(main).toBeFocused()
      await expect(page).toHaveURL(target)
      expect(session.documentRequests()).toBe(loads)
    }

    await useSkipLink('/t/northwind/?view=summary#main-content')
    for (const destination of [bravo, alpha]) {
      // A persistent fragment-only anchor can retain the prior resolved URL in assistive technology.
      await skip.evaluate((element) => element.setAttribute('data-before-switch', 'true'))
      await account(page).focus()
      await page.keyboard.press('Enter')
      await page.getByRole('button', { name: 'Switch organization' }).press('Enter')
      await page.getByRole('option', { name: new RegExp(destination.tenantName) }).press('Enter')
      const target = `/t/${destination.tenantSlug}/`
      await expect(page).toHaveURL(target)
      await expect(dashboard(page)).toBeVisible()
      await expect(header(page)).toHaveAttribute('data-shell', 'persistent')
      await expect(skip).not.toHaveAttribute('data-before-switch', 'true')
      await useSkipLink(target + '#main-content')
    }
    expect(session.switches).toEqual(['westmere', 'northwind'])
  })

  test('keeps another tab from reversing an explicit organization switch', async ({ page, context }) => {
    const fixture = await installAccount(page, [alpha, bravo], false, alpha)
    const selectionHintReads: string[] = []
    page.on('request', (request) => {
      const url = new URL(request.url())
      if (url.pathname.endsWith('/api/auth/my-tenants') && url.searchParams.get('includeSelectionHints') === 'true') {
        selectionHintReads.push(url.pathname)
      }
    })
    const previous = await context.newPage()
    await previous.goto('/t/northwind/')
    await expect(dashboard(previous)).toBeVisible()
    await page.goto('/t/northwind/')
    await expect(dashboard(page)).toBeVisible()
    await account(page).click()
    await page.getByRole('button', { name: 'Switch organization' }).click()
    await page.getByRole('option', { name: /Westmere/ }).click()

    await expect(page).toHaveURL(/\/t\/westmere\/$/)
    await expect(dashboard(page)).toBeVisible()
    await expect(picker(previous)).toBeVisible()
    expect(selectionHintReads).toEqual([])
    await expect(previous.getByText('Your organization changed in another tab. Choose an organization to continue.')).toBeVisible()
    await expect(dashboard(previous)).toHaveCount(0)
    expect(fixture.switches).toEqual(['westmere'])
    await page.reload()
    await expect(page).toHaveURL(/\/t\/westmere\/$/)
    await expect(dashboard(page)).toBeVisible()
    expect(fixture.switches).toEqual(['westmere'])
  })

  test('opens a verified workspace on reload while membership lookup is delayed', async ({ page }) => {
    await installAccount(page, [alpha, bravo], false, alpha)
    const membershipRequested = Promise.withResolvers<void>()
    const releaseMembership = Promise.withResolvers<void>()
    await page.route('**/api/auth/my-tenants', async (route) => {
      membershipRequested.resolve()
      await releaseMembership.promise
      await route.fallback()
    })

    try {
      await page.goto('/t/northwind/')
      await membershipRequested.promise
      await expect(dashboard(page)).toBeVisible()
      await expect(header(page).getByRole('link', { name: 'EnterpriseGlue', exact: true })).toHaveAttribute('href', '/t/northwind/')
    } finally {
      releaseMembership.resolve()
    }

    await account(page).click()
    await expect(page.getByRole('button', { name: 'Switch organization' })).toBeVisible()
  })

  test('opens a single membership directly and omits switching', async ({ page }) => {
    await installAccount(page, [alpha])
    await signIn(page)
    await expect(page).toHaveURL(/\/t\/northwind\/$/)
    await expect(dashboard(page)).toBeVisible()
    await expect(picker(page)).toHaveCount(0)
    await expect(header(page).getByText(alpha.tenantName, { exact: true })).toHaveCount(0)
    await account(page).click()
    await expect(page.getByRole('region', { name: 'Account settings' }).getByText(alpha.tenantName, { exact: true })).toBeVisible()
    await expect(page.getByRole('link', { name: 'My organizations' })).toHaveAttribute('href', '/cloud/onboarding?view=organizations')
    await expect(page.getByRole('link', { name: 'Request another organization' })).toHaveAttribute('href', '/cloud/onboarding?new=1')
    await expect(page.getByRole('button', { name: 'Switch organization' })).toHaveCount(0)
  })

  test('orders and focuses the last-used membership and switches without reloading', async ({ page }) => {
    const session = await installAccount(page, [alpha, { ...bravo, lastUsed: true }])
    await signIn(page)
    await expect(page).toHaveURL(/\/organizations\/select$/)
    await expect(picker(page)).toBeVisible()
    const links = page.getByRole('listbox', { name: 'Your organizations' }).getByRole('option', { disabled: false })
    await expect(links.first()).toContainText(bravo.tenantName)
    await expect(links.first()).toBeFocused()
    const count = session.documentRequests()
    await account(page).click()
    await page.getByRole('button', { name: 'Profile and sign-in methods' }).click()
    const profile = page.getByRole('dialog', { name: 'My profile' })
    await expect(profile.getByLabel('First name')).toBeVisible()
    await profile.getByRole('button', { name: 'Cancel' }).click()
    await links.first().focus()
    await page.keyboard.press('Enter')
    await expect(dashboard(page)).toBeVisible()
    await expect(page).toHaveURL(/\/t\/westmere\/$/)
    expect(session.documentRequests()).toBe(count)
    await account(page).click()
    await page.getByRole('button', { name: 'Switch organization' }).click()
    await page.getByRole('option', { name: /Northwind/ }).click()
    await expect(page).toHaveURL(/\/t\/northwind\/$/)
    await expect(dashboard(page)).toBeVisible()
    expect(session.documentRequests()).toBe(count)
  })

  test('returns to an accessible deep link including its query and anchor', async ({ page }) => {
    await installAccount(page, [alpha, bravo])
    await signIn(page, '/t/westmere/?view=summary#main-content')
    await expect(page).toHaveURL(/\/t\/westmere\/\?view=summary#main-content$/)
    await expect(dashboard(page)).toBeVisible()
    await expect(picker(page)).toHaveCount(0)
  })

  test('shows an access error and a safe choice when a deep-linked organization is not a membership', async ({ page }) => {
    await installAccount(page, [alpha, bravo])
    await signIn(page, '/t/other-organization/')
    await expect(page).toHaveURL(/\/organizations\/select$/)
    await expect(page.getByText('You don’t have access to that organization')).toBeVisible()
    await expect(picker(page)).toBeVisible()
    await expect(page.getByRole('link', { name: /other-organization/ })).toHaveCount(0)
  })

  test('keeps an inaccessible deep link visible when there are no memberships', async ({ page }) => {
    const session = await installAccount(page, [])
    await signIn(page, '/t/other-organization/starbase/project/not-mine')
    await expect(picker(page)).toBeVisible()
    await expect(page.getByText('You don’t have access to that organization')).toBeVisible()
    await expect(page.getByText(/Ask a member of the team for an invitation/)).toBeVisible()
    expect(session.switches).toEqual([])
  })

  test('uses the single authorized domain match and rechecks membership before opening it', async ({ page }) => {
    const memberships: typeof alpha[] = []
    const session = await installAccount(page, memberships)
    const releaseMembership = Promise.withResolvers<void>()
    const refreshedOptions = Promise.withResolvers<void>()
    await page.route('**/api/auth/my-tenants*', async route => {
      if (memberships.length) await releaseMembership.promise
      await route.fallback()
    })
    const joins: unknown[] = []
    await page.route('**/api/auth/work-domain-organizations', route => {
      if (route.request().method() === 'POST') {
        joins.push(route.request().postDataJSON())
        memberships.push(alpha)
        return json(route, { state: 'accepted' })
      }
      if (memberships.length) refreshedOptions.resolve()
      return json(route, memberships.length ? [] : [
        { tenantSlug: alpha.tenantSlug, name: alpha.tenantName, autoAcceptMembers: true, pending: false },
      ])
    })
    await signIn(page)
    await refreshedOptions.promise
    try {
      await expect(page.getByRole('status', {name:'Finding your organization'})).toBeVisible()
      await expect(page.getByRole('heading', { name: 'Create your organization' })).toHaveCount(0)
    } finally { releaseMembership.resolve() }
    await expect(dashboard(page)).toBeVisible()
    await expect(page).toHaveURL(/\/t\/northwind\/$/)
    expect(joins).toEqual([{ tenantSlug: 'northwind', automatic: true }])
    expect(session.switches).toEqual(['northwind'])
  })

  test('offers multiple matching teams without choosing or joining one implicitly', async ({ page }) => {
    const session = await installAccount(page, [])
    const joins: unknown[] = []
    await page.route('**/api/auth/work-domain-organizations', route => {
      if (route.request().method() === 'POST') joins.push(route.request().postDataJSON())
      return json(route, [alpha, bravo].map(team => ({
        tenantSlug: team.tenantSlug, name: team.tenantName, autoAcceptMembers: team === alpha, pending: false,
      })))
    })
    await signIn(page)
    await expect(page.getByRole('button', { name: 'Join Northwind' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Request to join Westmere' })).toBeVisible()
    expect(joins).toEqual([])
    expect(session.switches).toEqual([])
  })

  test('opens a newly approved organization while the empty membership list is still cached', async ({ page }) => {
    const memberships: typeof alpha[] = []
    const session = await installAccount(page, memberships)
    await signIn(page)
    await expect(page).toHaveURL(/\/cloud\/onboarding$/)
    const initialLoads = session.documentRequests()
    memberships.push(alpha)
    await page.getByRole('button', { name: 'Open Northwind' }).click()
    await expect(dashboard(page)).toBeVisible()
    await expect(page).toHaveURL(/\/t\/northwind\/$/)
    expect(session.switches).toEqual(['northwind'])
    expect(session.documentRequests()).toBe(initialLoads)
  })

  test('sends an account with zero memberships to onboarding', async ({ page }) => {
    await installAccount(page, [])
    await signIn(page)
    await expect(page).toHaveURL(/\/cloud\/onboarding$/)
    await expect(page.getByRole('heading', { name: 'Create your organization' })).toBeVisible()
    await expect(picker(page)).toHaveCount(0)
  })

  test('opens the only membership matched to a verified work domain', async ({ page }) => {
    await installAccount(page, [alpha, { ...bravo, verifiedDomain: true }])
    await signIn(page)
    await expect(page).toHaveURL(/\/t\/westmere\/$/)
    await expect(dashboard(page)).toBeVisible()
    await expect(picker(page)).toHaveCount(0)
  })

  test('asks the user to choose when two memberships match the same verified domain', async ({page}) => {
    const session = await installAccount(page, [{...alpha, verifiedDomain:true}, {...bravo, verifiedDomain:true}])
    await signIn(page)
    await expect(picker(page)).toBeVisible()
    expect(session.switches).toEqual([])
  })

  test('shows provisioning and suspended memberships without actionable links', async ({ page }) => {
    await installAccount(page, [
      alpha,
      { ...bravo, tenantStatus: 'provisioning' },
      { ...bravo, tenantId: 'org-tideland', tenantSlug: 'tideland', tenantName: 'Tideland', tenantStatus: 'suspended' },
    ])
    await signIn(page)
    const list = page.getByRole('listbox', { name: 'Your organizations' })
    await expect(list.getByText('Setting up')).toBeVisible()
    await expect(list.getByText('Suspended')).toBeVisible()
    await expect(list.getByRole('option', { disabled: false })).toHaveCount(1)
    await expect(list.getByRole('option', { disabled: false })).toContainText(alpha.tenantName)
  })

  for (const operator of [true, false]) {
    test(`returns a signed-in ${operator ? 'operator' : 'member'} to the exact review link after workspace selection`, async ({ page }) => {
      const session = await installAccount(page, [alpha, bravo], operator)
      const review = '/cloud/organizations/requests?request=12345678-1234-4abc-8def-123456789abc&decision=decline'
      await signIn(page, review)
      await expect(picker(page)).toBeVisible()
      await page.getByRole('option', { name: /Westmere/ }).click()
      await expect(page).toHaveURL(url => url.pathname + url.search === review)
      await expect(page.getByRole('heading', { name: operator ? 'Review organization request' : 'Not authorized' })).toBeVisible()
      expect(session.switches).toEqual(['westmere'])
    })
  }

  test('keeps an operator’s tenant choices membership-only and preserves the Cloud organizations route', async ({ page }) => {
    await installAccount(page, [alpha], true)
    await signIn(page)
    await expect(dashboard(page)).toBeVisible()
    await account(page).click()
    await expect(page.getByRole('button', { name: 'Switch organization' })).toHaveCount(0)
    await expect(header(page).getByText(bravo.tenantName)).toHaveCount(0)
    await page.goto('/cloud/organizations')
    await expect(page.getByRole('heading', { name: 'Cloud organizations' })).toBeVisible()
    await expect(page.getByText(alpha.tenantName, { exact: true })).toBeVisible()
    await expect(page.getByText(bravo.tenantName, { exact: true })).toBeVisible()
  })

  test('keeps the header geometry and theme stable through the entry flow', async ({ page }) => {
    const session = await installAccount(page, [alpha, bravo])
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/login')
    await expect(header(page)).toBeVisible()
    const headerStyles = () => header(page).evaluate((element) => {
      const { x, y, width, height } = element.getBoundingClientRect()
      const brand = element.querySelector('.cds--header__name')
      return { x, y, width, height, background: getComputedStyle(element).backgroundColor, brandLeft: brand?.getBoundingClientRect().left }
    })
    const loginStyles = await headerStyles()
    const darkShell = page.locator('.eg-login-shell--process')
    await expect(darkShell).toHaveCSS('background-color', 'rgb(8, 9, 13)')
    await page.getByRole('button', { name: 'Continue with Google' }).click()
    await expect(picker(page)).toBeVisible()
    await expect(darkShell).toHaveCSS('background-color', 'rgb(8, 9, 13)')
    expect(await headerStyles()).toEqual(loginStyles)
    const count = session.documentRequests()
    await header(page).evaluate((element) => { element.setAttribute('data-header-instance', 'persistent') })
    await page.getByRole('option', { name: /Northwind/ }).click()
    await expect(dashboard(page)).toBeVisible()
    expect(await headerStyles()).toEqual(loginStyles)
    await expect(header(page)).toHaveAttribute('data-header-instance', 'persistent')
    await expect(darkShell).toHaveCount(0)
    expect(session.documentRequests()).toBe(count)
  })

  test('leaves space below the header on desktop and narrow screens', async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await installAccount(page, [alpha, bravo])
    await signIn(page)
    await expect(picker(page)).toBeVisible()
    await page.goto('/organizations/select/')
    await expect(page.getByRole('option', { name: /Northwind/ })).toBeVisible()
    await expect(page.getByRole('main')).toHaveCount(1)
    await expect(page.locator('.eg-login-shell--process')).toHaveCSS('background-color', 'rgb(8, 9, 13)')

    for (const { width, height, minimumGap } of [
      { width: 1440, height: 900, minimumGap: 64 },
      { width: 320, height: 640, minimumGap: 32 },
    ]) {
      await page.setViewportSize({ width, height })
      const headerBounds = (await header(page).boundingBox())!
      const headingBounds = (await picker(page).boundingBox())!
      const gap = headingBounds.y - (headerBounds.y + headerBounds.height)
      const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth)
      expect.soft(gap, `header gap at ${width}px`).toBeGreaterThanOrEqual(minimumGap)
      expect.soft(scrollWidth, `page width at ${width}px`).toBeLessThanOrEqual(width)
      await testInfo.attach(`organization-picker-${width}`, {
        body: await page.screenshot(), contentType: 'image/png',
      })
    }
  })

  test('shows real membership labels throughout the cloud account journey', async ({ page }) => {
    await installAccount(page, [alpha, bravo])
    await signIn(page)
    await expect(picker(page)).toBeVisible()
    await expect(page.getByRole('listbox', { name: 'Your organizations' }).getByRole('option', { disabled: false })).toHaveCount(2)
    await expect(page.locator('body')).not.toContainText(/eg-e2e-|EnterpriseGlue Staging [AB]/i)
    await page.getByRole('option', { name: /Northwind/ }).click()
    await expect(dashboard(page)).toBeVisible()
    await account(page).click()
    await page.getByRole('button', { name: 'Switch organization' }).click()
    await expect(page.getByRole('region', { name: 'Account settings' })).not.toContainText(/eg-e2e-|EnterpriseGlue Staging [AB]/i)
  })
})
