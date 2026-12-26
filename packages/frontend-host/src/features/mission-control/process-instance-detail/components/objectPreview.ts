import type { JavaPreview, JavaOmissionReason } from '@enterpriseglue/shared/schemas/mission-control/java-preview.js'

export interface PreviewVariable {
  type?: string | null
  value?: unknown
  valueRedacted?: boolean
  javaPreview?: JavaPreview
  binaryPreview?: import('../../shared/api/variableView.js').LoadableBinary
  valueInfo?: unknown
}

function formatOf(variable: PreviewVariable) {
  const format = (variable.valueInfo as { serializationDataFormat?: unknown })?.serializationDataFormat
  return typeof format === 'string' ? format : undefined
}

export function isJava(variable: PreviewVariable) {
  return variable.type === 'Object' && (!!variable.javaPreview || formatOf(variable) === 'application/x-java-serialized-object')
}

export const omissionLabels: Record<JavaOmissionReason, string> = {
  cycle: 'Circular reference',
  custom: 'Custom serialization',
  'map-key': 'Unsupported map key',
  comparator: 'Custom sort order',
  layout: 'Unsupported layout',
}

export function isPartial(variable: PreviewVariable) {
  return variable.javaPreview?.status === 'available' && !!variable.javaPreview.omitted?.length
}

export function previewProblem(variable: PreviewVariable) {
  if (!isJava(variable)) return null
  if (variable.javaPreview?.status === 'unavailable') {
    if (variable.javaPreview.diagnostic) {
      return omissionLabels[variable.javaPreview.diagnostic] + '. Inspect the full value in the process application.'
    }
    return {
      invalid: 'The stored data is incomplete or invalid. Check the serializer in the process application.',
      limit: 'The value exceeds the preview size or depth limit. Inspect it in the process application.',
      unsupported: 'This Java layout cannot be displayed safely. Inspect the value in the process application.',
    }[variable.javaPreview.reason]
  }
  if (!variable.javaPreview && typeof variable.value === 'string' &&
    (variable.value.startsWith('rO0AB') || variable.value === 'Java object preview unavailable')) {
    return 'The engine did not provide readable fields. Check the object format in the process application.'
  }
  return null
}

export function objectPreview(variable: PreviewVariable) {
  if (variable.valueRedacted) return null
  const java = isJava(variable)
  const format = formatOf(variable)
  const json = variable.type?.toLowerCase() === 'json' || (variable.type === 'Object' &&
    (format === 'application/json' || (!format && variable.value !== null && typeof variable.value === 'object')))
  if (!java && !json) return null
  let value = variable.value
  // Json is already decoded by the engine client. A JSON scalar that looks
  // like an array or number must remain a string.
  if (json && variable.type === 'Object' && typeof value === 'string') {
    try { value = JSON.parse(value) } catch { /* an already decoded JSON string */ }
  }
  const metadata = variable.javaPreview?.status === 'available' ? variable.javaPreview : undefined
  return { java, format, metadata, value, problem: previewProblem(variable) }
}

export type Preview = NonNullable<ReturnType<typeof objectPreview>>

export function jsonType(value: unknown) {
  if (Array.isArray(value)) return 'Array'
  if (value === null) return 'Null'
  const type = typeof value
  return type[0].toUpperCase() + type.slice(1)
}

export function summary(value: unknown): string {
  if (value && typeof value === 'object') {
    const count = Object.keys(value).length
    return `${count} ${Array.isArray(value) ? 'item' : 'field'}${count === 1 ? '' : 's'}`
  }
  return value === '' ? '""' : String(value)
}

export const shortType = (type?: string) => type?.split(/[.$]/).pop() || type

export interface FieldRow {
  id: string
  name: string
  type?: string
  json: string
  value: string
  depth: number
  children: boolean
  omitted?: boolean
}

export function fieldRows(preview: Preview, search: string, expanded: Set<string>, all: boolean) {
  const rows: FieldRow[] = []
  const types = new Map(preview.metadata?.fields.map(({ path, type }) => [JSON.stringify(path), type]))
  const omissions = new Map(preview.metadata?.omitted?.map(({ path, reason }) => [JSON.stringify(path), reason]))
  const needle = search.trim().toLowerCase()
  function visit(value: unknown, path: string[], name: string): boolean {
    const id = JSON.stringify(path)
    const type = path.length ? types.get(id) : preview.metadata?.className
    const children = !!value && typeof value === 'object' && Object.keys(value).length > 0
    const reason = omissions.get(id)
    const row = {
      id, name, type, value: reason ? omissionLabels[reason] : summary(value),
      json: reason ? '—' : jsonType(value), omitted: !!reason,
      depth: Math.max(0, path.length - 1), children,
    }
    rows.push(row)
    let match = !needle || [name, row.value, type].some(text => text?.toLowerCase().includes(needle))
    if (children && (needle || (all !== expanded.has(id)))) {
      for (const [key, child] of Object.entries(value as object)) {
        const found = visit(child, [...path, key], Array.isArray(value) ? `[${key}]` : key)
        match = match || found
      }
    }
    if (!match) rows.pop()
    return match
  }
  if (preview.value && typeof preview.value === 'object') {
    for (const [name, value] of Object.entries(preview.value)) {
      visit(value, [name], Array.isArray(preview.value) ? `[${name}]` : name)
    }
  } else visit(preview.value, [], 'Value')
  return rows
}
