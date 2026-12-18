import { readFileSync } from 'node:fs'
import { HistoryCleanupResponse } from '@enterpriseglue/shared/schemas/mission-control/history-cleanup.js'
import { describe, expect, it } from 'vitest'
import { scanBackendAuthzRoutes } from '@enterpriseglue/shared/authz/backend-route-scanner.js'
import { useOpenApiFixture } from '../../../../test/utils/openapi-fixture.js'

describe('history cleanup source and OpenAPI parity', () => {
  const getDocument = useOpenApiFixture()
  const filePath = 'packages/backend-host/src/modules/mission-control/shared/history-cleanup.ts'
  const content = readFileSync(new URL('../../../../../' + filePath, import.meta.url), 'utf8')
  const routes = scanBackendAuthzRoutes([{ filePath, content }]).routes
  const mounts = readFileSync(new URL('../../../../../packages/backend-host/src/routes/index.ts', import.meta.url), 'utf8')

  it('keeps the published example aligned with the response', () => {
    const example = JSON.parse(readFileSync(new URL('../../../../../docs/examples/mission-control-history-cleanup.json', import.meta.url), 'utf8'))
    expect(HistoryCleanupResponse.parse(example)).toEqual(example)
  })

  it('mounts all authenticated operations in both tenant contexts', () => {
    const document = getDocument()
    expect(routes).toHaveLength(5)
    expect(routes[0]).toMatchObject({ method: 'GET', authenticated: true, normalizedRoute: '/mission-control-api/history-cleanup' })
    for (const action of ['run', 'retry', 'retention', 'failure']) {
      const path = '/mission-control-api/history-cleanup/' + action
      const method = action === 'failure' ? 'GET' : 'POST'
      expect(routes).toContainEqual(expect.objectContaining({ method, authenticated: true, normalizedRoute: path }))
      for (const prefix of ['', '/t/{tenantSlug}']) {
        const op = document.paths[prefix + path][method.toLowerCase()]
        expect(op['x-enterpriseglue-authz'].actionId).toBe('engine.runtime.history-cleanup.' + action)
        expect(op.responses[409]).toBeDefined()
        if (method === 'POST') expect(op.requestBody.required).toBe(true)
      }
    }
    expect(mounts).toContain('router.use(historyCleanupRoute)')
    expect(mounts).toContain("app.use('/t/:tenantSlug', createTenantScopedRouter(")
    expect(mounts).toContain('app.use(createTenantScopedRouter(')
    for (const prefix of ['', '/t/{tenantSlug}']) {
      const op = document.paths[prefix + routes[0].normalizedRoute].get
      expect(op['x-enterpriseglue-authz'].actionId).toBe('engine.runtime.history-cleanup.read')
      expect(op.security).toEqual([{ BearerAuth: [] }, { AccessTokenCookie: [] }])
      expect(op.parameters.map((param: any) => param.name).sort()).toEqual(
        ['engineId', 'period', 'category', 'page', 'inventory', ...(prefix ? ['tenantSlug'] : [])].sort())
      expect(op.responses[200].headers['Cache-Control'].schema.example).toBe('no-store')
      expect(op.responses[200].content['application/json'].schema.required).toEqual(
        expect.arrayContaining(['engineId', 'window', 'jobs', 'report', 'metrics']))
      for (const status of [400, 401, 403, 404, 502]) expect(op.responses[status]).toBeDefined()
    }
  })
})
