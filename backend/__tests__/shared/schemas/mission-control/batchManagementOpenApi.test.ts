import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { scanBackendAuthzRoutes } from '@enterpriseglue/shared/authz/backend-route-scanner.js'
import { useOpenApiFixture } from '../../../../test/utils/openapi-fixture.js'
import { BatchChange, BatchPreview, CreateBatch, operationKeys, creationRoutes } from '@enterpriseglue/shared/schemas/mission-control/batch-management.js'

describe('Batch management authorization and native review contracts',()=>{
  const getDocument = useOpenApiFixture()
  const filePath='packages/backend-host/src/modules/mission-control/batches/management-routes.ts'
  const content=readFileSync(new URL('../../../../../'+filePath,import.meta.url),'utf8')
  const routes=scanBackendAuthzRoutes([{filePath,content}]).routes
  const mounts=readFileSync(new URL('../../../../../packages/backend-host/src/routes/index.ts',import.meta.url),'utf8')
  it('covers every registration at both host mounts',()=>{
    const document = getDocument()
    expect(mounts).toContain('router.use(batchManagementRoute)')
    expect(mounts).toContain("app.use('/t/:tenantSlug', createTenantScopedRouter(")
    expect(mounts).toContain('app.use(createTenantScopedRouter(')
    expect(routes).toHaveLength(16)
    for(const route of routes){
      expect(route.authenticated).toBe(true)
      for(const prefix of ['', '/t/{tenantSlug}']){
        const op=document.paths[prefix+route.normalizedRoute][route.method.toLowerCase()]
        expect(op['x-enterpriseglue-authz'].actionId).toMatch(/^engine\.runtime\./)
        expect(op.security).toEqual([{BearerAuth:[]},{AccessTokenCookie:[]}])
        expect(op.responses[200].content['application/json'].schema).toBeTruthy()
        expect(op.responses[200].headers['Cache-Control']).toBeTruthy()
        for(const code of [400,401,403,409,502])expect(op.responses[code]).toBeDefined()
        if(route.method==='POST')expect(op.requestBody.required).toBe(true)
        else expect(op.parameters.find((p:{name:string})=>p.name==='engineId').required).toBe(true)
        if(prefix)expect(op.parameters.find((p:{name:string})=>p.name==='tenantSlug').required).toBe(true)
      }
    }
  })
  it('exposes the explicit asynchronous retry count on both mounts',()=>{
    const document = getDocument()
    const input={engineId:'engine',batchId:'batch',expectedFailures:501,retries:1,all:true,reason:'Recover',
      acknowledge:false,confirmed:true,revision:'a'.repeat(64)}
    expect(BatchChange.parse(input)).toEqual(input)
    expect(BatchChange.safeParse({...input,expectedFailures:0}).success).toBe(false)
    for(const prefix of ['', '/t/{tenantSlug}']){
      const operation=document.paths[prefix+'/mission-control-api/batch-management/retry'].post
      const schema=operation.requestBody.content['application/json'].schema
      const resolved=schema.$ref ? document.components.schemas[schema.$ref.split('/').pop()] : schema
      expect(resolved.properties.expectedFailures).toBeDefined()
    }
  })
  it('validates the technical preview example',()=>{
    const example = JSON.parse(readFileSync(new URL('../../../../../docs/examples/mission-control-batch-preview.json',import.meta.url),'utf8'))
    expect(BatchPreview.parse(example)).toEqual(example)
    expect(CreateBatch.safeParse(example).success).toBe(false)
  })
  it('uses a registered POST for every operation and refuses unreviewed or arbitrary payloads',()=>{
    expect(operationKeys).toHaveLength(12)
    for(const operation of operationKeys){
      expect(routes.some(r=>r.method==='POST'&&r.normalizedRoute==='/mission-control-api/batch-management/'+creationRoutes[operation])).toBe(true)
      const p={engineId:'engine',operation,options:{},filters:{}}
      expect(BatchPreview.safeParse(p).success).toBe(true)
      expect(CreateBatch.safeParse(p).success).toBe(false)
      expect(BatchPreview.safeParse({...p,options:{path:'/other'}}).success).toBe(false)
      expect(BatchPreview.safeParse({...p,selected:['..']}).success).toBe(false)
      for (const filter of ['ids','business','keys','values']) {
        expect(BatchPreview.safeParse({...p,filters:{[filter]:[]}}).success).toBe(false)
      }
    }
  })
})
