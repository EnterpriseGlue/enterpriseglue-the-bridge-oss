import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { scanBackendAuthzRoutes } from '@enterpriseglue/shared/authz/backend-route-scanner.js'
import { useOpenApiFixture } from '../../../../test/utils/openapi-fixture.js'

describe('Jobs runtime and OpenAPI parity', () => {
  const getDocument = useOpenApiFixture()
  it('publishes the action and tenant alias of every reviewed route', () => {
    const document = getDocument()
    const filePath = 'packages/backend-host/src/modules/mission-control/shared/job-management.ts'
    const content = readFileSync(new URL('../../../../../' + filePath, import.meta.url), 'utf8')
    const routes = scanBackendAuthzRoutes([{ filePath, content }]).routes
    expect(routes).toHaveLength(8)
    for (const [suffix, action] of [
      ['', 'engine.runtime.jobs.read'],
      ['retry', 'engine.runtime.jobs.retries.update'],
      ['suspension', 'engine.runtime.jobs.suspension.update'],
      ['execute', 'engine.runtime.jobs.execute'],
      ['due-date', 'engine.runtime.jobs.due-date.update'],
      ['definition-retry', 'engine.runtime.job-definitions.retries.update'],
      ['definition-suspension', 'engine.runtime.job-definitions.suspension.update'],
      ['priority', 'engine.runtime.job-definitions.priority.update'],
    ]) {
      const path = '/mission-control-api/job-management' + (suffix ? '/{id}/' + suffix : '')
      const method = suffix ? 'POST' : 'GET'
      expect(routes).toContainEqual(expect.objectContaining({ method, authenticated:true, normalizedRoute:path }))
      for (const prefix of ['', '/t/{tenantSlug}']) {
        const op = document.paths[prefix + path][method.toLowerCase()]
        expect(op['x-enterpriseglue-authz'].actionId).toBe(action)
        expect(op.responses[200].headers['Cache-Control'].schema.example).toBe('no-store')
        expect(op.security).toEqual([{ BearerAuth: [] }, { AccessTokenCookie: [] }])
        expect(op.parameters.map((p: {name: string}) => p.name)).toEqual(expect.arrayContaining([
          ...(prefix ? ['tenantSlug'] : []), ...(suffix ? ['id'] : ['engineId','view','maxResults','group']),
        ]))
        for (const status of [400,401,403,404,409,502]) expect(op.responses[status]).toBeDefined()
        if (suffix) expect(op.requestBody.required).toBe(true)
      }
    }
  })
})
