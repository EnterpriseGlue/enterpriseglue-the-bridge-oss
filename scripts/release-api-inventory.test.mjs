import assert from 'node:assert/strict'
import test from 'node:test'
import { apiInventory, endpointChanges, inventoryPath, parseInventory, serializeInventory } from './release-api-inventory.mjs'
import { validatePathCoverage } from './release-notes.mjs'

function spec() {
  const shape = { $ref: '#/components/schemas/Filter' }
  const parameters = ['page', 'limit'].map(name => ({ in: 'query', name, schema: { type: 'integer' } }))
  return {
    info: { version: '1.0.0' },
    components: {
      schemas: { Filter: { type: 'object', properties: { title: { type: 'string' }, parent: shape } } },
      securitySchemes: { Token: { type: 'apiKey', in: 'header', name: 'X-Token' } },
    },
    security: [{ Token: [] }],
    paths: {
      '/instances': {
        parameters,
        post: {
          servers: [{ url: '/' }, { url: '/t/{tenantSlug}/' }],
          requestBody: { content: { 'application/json': { schema: shape } } },
          responses: { 200: { description: 'Success' } },
        },
        get: { responses: { 200: { content: { 'application/json': { schema: shape } } } } },
      },
    },
  }
}

test('release versions, annotations, parameter order and examples do not create WAF changes', () => {
  const doc = spec()
  const original = serializeInventory(doc)
  doc.info.version = '1.0.1'
  doc.paths['/instances'].parameters.reverse()
  doc.paths['/instances'].post.responses[200].description = 'Updated'
  doc.components.schemas.Filter.example = { title: 'Sample' }
  doc.components.schemas.Filter.title = 'Updated'
  assert.equal(serializeInventory(doc), original)
  assert.deepEqual(parseInventory(original), apiInventory(doc))
})

test('a shared field change follows references to consumers, including tenant routes and response bodies', () => {
  const doc = spec()
  const before = apiInventory(doc)
  doc.components.schemas.Filter.properties.title.maxLength = 100
  assert.deepEqual(endpointChanges(before, apiInventory(doc)), [
    { route: 'GET /instances', kind: 'Changed', changed: ['response'] },
    { route: 'POST /instances', kind: 'Changed', changed: ['request'] },
    { route: 'POST /t/{tenantSlug}/instances', kind: 'Changed', changed: ['request'] },
  ])
})

test('query parameters, content types, access controls and changed methods are visible to operators', () => {
  const doc = spec()
  const before = apiInventory(doc)
  const item = doc.paths['/instances']
  item.parameters[0].required = true
  item.post.requestBody.content['text/plain'] = { schema: { type: 'string' } }
  item.post['x-enterpriseglue-authz'] = { permission: 'engine:instance:view' }
  item.put = item.get
  delete item.get
  assert.deepEqual(endpointChanges(before, apiInventory(doc)), [
    { route: 'GET /instances', kind: 'Removed' },
    { route: 'POST /instances', kind: 'Changed', changed: ['request', 'access'] },
    { route: 'POST /t/{tenantSlug}/instances', kind: 'Changed', changed: ['request', 'access'] },
    { route: 'PUT /instances', kind: 'Added' },
  ])
  const after = apiInventory(doc)
  doc.components.securitySchemes.Token.name = 'X-Access'
  assert.deepEqual(endpointChanges(after, apiInventory(doc)).map(entry => entry.changed), [['access'], ['access'], ['access']])
})

test('invalid inventories, unresolved references and release-note exemptions cannot silently skip endpoint checks', () => {
  const doc = spec()
  const source = serializeInventory(doc)
  assert.throws(() => parseInventory('{}'), /Empty API inventory/)
  assert.throws(() => parseInventory(source.replace('GET /instances', 'GET `markdown`')), /Invalid API inventory/)
  assert.throws(() => parseInventory('{"GET /instances":["bad"]}'), /Invalid API inventory/)
  delete doc.components.schemas.Filter
  assert.throws(() => serializeInventory(doc), /Unknown API reference/)
  assert.throws(() => validatePathCoverage([inventoryPath], [], { exempt: true }), /high-risk/)
  assert.throws(() => validatePathCoverage([inventoryPath], [{ api: { compatibility: 'none' } }]), /api.compatibility/)
})
