import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

export const inventoryPath = 'scripts/release-api-inventory.json'
const methods = ['get', 'put', 'post', 'delete', 'patch', 'options', 'head', 'trace']
const sections = ['request', 'access', 'response']
const annotations = new Set(['description', 'summary', 'example', 'examples', 'externalDocs', 'title'])
const namedMaps = new Set(['properties', 'headers', 'variables', 'mapping', 'encoding', 'content', 'schemes', 'scopes'])

// Follow shared schemas and parameters so changing a component affects every consumer.
// Keep wire names such as a JSON property named "description" or "$ref".
function contract(doc, value, field = '', refs = new Set()) {
  if (Array.isArray(value)) {
    const items = value.map(item => contract(doc, item, field === 'security' ? 'schemes' : '', refs))
    if (['required', 'enum', 'parameters', 'security'].includes(field)) {
      return items.sort((a, b) => compare(JSON.stringify(a), JSON.stringify(b)))
    }
    return items
  }
  if (!value || typeof value !== 'object') return value
  const named = namedMaps.has(field)
  const ref = value.$ref
  if (!named && typeof ref === 'string') {
    if (refs.has(ref)) return { $ref: ref }
    if (!ref.startsWith('#/')) throw new Error('Unsupported external API reference ' + ref)
    const target = ref.slice(2).split('/').reduce((part, key) =>
      part?.[key.replaceAll('~1', '/').replaceAll('~0', '~')], doc)
    if (!target) throw new Error('Unknown API reference ' + ref)
    return contract(doc, target, '', new Set([...refs, ref]))
  }
  return Object.fromEntries(Object.keys(value).sort()
    .filter(key => named || !annotations.has(key))
    .map(key => [key, contract(doc, value[key], named ? '' : key, refs)]))
}

function compare(a, b) {
  return a < b ? -1 : a > b ? 1 : 0
}

export function apiInventory(document) {
  // Compare JSON as delivered by Swagger (no undefined fields or class instances).
  const doc = JSON.parse(JSON.stringify(document))
  const digest = value => createHash('sha256').update(JSON.stringify(contract(doc, value))).digest('base64url')
  const rows = new Map()
  for (const [path, item] of Object.entries(doc.paths)) {
    for (const method of methods) {
      const op = item[method]
      if (!op) continue
      const security = op.security ?? doc.security ?? []
      const schemes = Object.fromEntries(security.flatMap(rule => Object.keys(rule))
        .map(name => [name, doc.components?.securitySchemes?.[name]]))
      const fingerprints = [
        digest({ parameters: [...(item.parameters ?? []), ...(op.parameters ?? [])], body: op.requestBody, deprecated: op.deprecated }),
        digest({ security, schemes, authz: op['x-enterpriseglue-authz'], exemption: op['x-enterpriseglue-authz-exemption']?.kind }),
        digest(op.responses),
      ]
      // Some routes declare tenant mounts with operation-level server URLs.
      const servers = op.servers ?? item.servers ?? doc.servers
      for (const server of servers?.length ? servers : [{ url: '/' }]) {
        const prefix = server.url.replace(/^https?:\/\/[^/]+/, '').replace(/\/$/, '')
        const key = method.toUpperCase() + ' ' + prefix + path
        if (rows.has(key) && rows.get(key).join() !== fingerprints.join()) throw new Error('Conflicting API operations for ' + key)
        rows.set(key, fingerprints)
      }
    }
  }
  return Object.fromEntries([...rows].sort(([a], [b]) => compare(a, b)))
}

export function parseInventory(source) {
  const rows = JSON.parse(source)
  if (!rows || Array.isArray(rows) || !Object.keys(rows).length) throw new Error('Empty API inventory')
  for (const [route, digests] of Object.entries(rows)) {
    const [method, path] = route.split(' ')
    if (!methods.includes(method.toLowerCase()) || route !== method.toUpperCase() + ' ' + path ||
        !/^\/[A-Za-z0-9._~{}:/-]*$/.test(path) || !Array.isArray(digests) ||
        digests.length !== sections.length || !digests.every(hash => typeof hash === 'string' && /^[\w-]{43}$/.test(hash))) {
      throw new Error('Invalid API inventory entry for ' + route)
    }
  }
  return rows
}

export function serializeInventory(document) {
  const lines = Object.entries(apiInventory(document)).map(([key, hashes]) =>
    '  ' + JSON.stringify(key) + ': ' + JSON.stringify(hashes))
  const text = '{\n' + lines.join(',\n') + '\n}\n'
  parseInventory(text)
  return text
}

export function endpointChanges(before, after) {
  const changes = []
  for (const route of [...new Set([...Object.keys(before), ...Object.keys(after)])].sort()) {
    if (!before[route]) changes.push({ route, kind: 'Added' })
    else if (!after[route]) changes.push({ route, kind: 'Removed' })
    else {
      const changed = sections.filter((_, i) => before[route][i] !== after[route][i])
      if (changed.length) changes.push({ route, kind: 'Changed', changed })
    }
  }
  return changes
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { generateOpenApi } = await import('../packages/shared/dist/schemas/openapi.js')
  const expected = serializeInventory(generateOpenApi())
  if (process.argv[2] === '--write') writeFileSync(inventoryPath, expected)
  else if (readFileSync(inventoryPath, 'utf8') !== expected) throw new Error('Run pnpm run release-notes:refresh-api')
  console.log('Verified ' + Object.keys(JSON.parse(expected)).length + ' OpenAPI operations')
}
