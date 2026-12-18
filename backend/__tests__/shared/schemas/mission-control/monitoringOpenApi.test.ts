import { readFileSync } from 'node:fs'
import { AcknowledgeAlert } from '@enterpriseglue/shared/schemas/mission-control/monitoring.js'
import { describe, expect, it } from 'vitest'
import { scanBackendAuthzRoutes } from '@enterpriseglue/shared/authz/backend-route-scanner.js'
import { useOpenApiFixture } from '../../../../test/utils/openapi-fixture.js'

describe('monitoring source and OpenAPI parity', () => {
  const getDocument = useOpenApiFixture()
  const filePath = 'packages/backend-host/src/modules/mission-control/monitoring/routes.ts'
  const content = readFileSync(new URL('../../../../../' + filePath, import.meta.url), 'utf8')
  const routes = scanBackendAuthzRoutes([{ filePath, content }]).routes
  const mounts = readFileSync(new URL('../../../../../packages/backend-host/src/routes/index.ts', import.meta.url), 'utf8')

  it('publishes both authenticated mounts and declares reviewed writes',()=>{
    const document = getDocument()
    expect(routes).toHaveLength(2)
    expect(mounts).toContain('router.use(monitoringRoute)')
    expect(mounts).toContain("app.use('/t/:tenantSlug', createTenantScopedRouter(")
    expect(mounts).toContain('app.use(createTenantScopedRouter(')
    for (const route of routes) {
      expect(route.authenticated).toBe(true)
      const write=route.method==='POST'
      expect(route.normalizedRoute).toBe('/mission-control-api/monitoring'+(write?'/acknowledge':''))
      for (const prefix of ['','/t/{tenantSlug}']) {
        const op=document.paths[prefix+route.normalizedRoute][route.method.toLowerCase()]
        expect(op['x-enterpriseglue-authz'].actionId).toBe('engine.runtime.monitoring.'+(write?'acknowledge':'read'))
        expect(op.security).toEqual([{BearerAuth:[]},{AccessTokenCookie:[]}])
        expect(op.responses[200].headers['Cache-Control'].schema.example).toBe('no-store')
        expect(op.responses[200].content['application/json'].schema.required).toContain('alerts')
        expect((op.parameters??[]).map((p:any)=>p.name).sort()).toEqual([...(write?[]:['engineId']),...(prefix?['tenantSlug']:[])])
        if(write)expect(op.requestBody.content['application/json'].schema.required).toContain('revision')
        for(const code of [400,401,403,404,409])expect(op.responses[code]).toBeDefined()
      }
    }
  })
  it('only accepts the reviewed scope, explicit confirmation and a handoff note',()=>{
    const body={engineId:'a',revision:'a'.repeat(64),alertId:'d518d2d4-c601-4ab4-8ea6-65b563c76e89',reason:'Review',confirmed:true}
    expect(AcknowledgeAlert.parse(body)).toEqual(body)
    for(const invalid of [{reason:''},{confirmed:false},{reason:'a\nb'},{engineUrl:'https://example.org'},{revision:'old'}]){
      expect(AcknowledgeAlert.safeParse({...body,...invalid}).success).toBe(false)
    }
  })
})
