import type { Request, RequestHandler } from 'express'
import { createHash } from 'node:crypto'
import { AppError } from '@enterpriseglue/shared/middleware/errorHandler.js'
import { blindIndex } from '@enterpriseglue/shared/services/encryption.js'
import { BinaryPart, dataUriPrefix, decodedSize, INLINE_BASE64, MAX_BASE64, variableRead } from '@enterpriseglue/shared/services/variable-binary-stream.js'
import type { BinaryPreview } from '@enterpriseglue/shared/schemas/mission-control/java-preview.js'
import { isClock, recordClock } from '@enterpriseglue/shared/services/pii/projected-text.js'
import { decodeJavaBatch } from './java-decoder.js'

type Row = Record<string, unknown>
const javaFormat = 'application/x-java-serialized-object'
const preference = /^java-object-view=fields(?:, java-object-ref=([a-p]{64}))?$/
export function prefersJavaFields(req: Request) {
  return req.method === 'GET' && preference.test(typeof req.headers.prefer === 'string' ? req.headers.prefer : '')
}

// A ref selects a current stream, never an authorization grant. Bind it to
// this actor, tenant, engine and route and never pass it to the engine.
function selection(req: Request) {
  const ref = preference.exec(typeof req.headers.prefer === 'string' ? req.headers.prefer : '')?.[1]
  const binding = JSON.stringify([req.tenant?.tenantId, req.user?.userId,
    (req as Request & { engineId?: string }).engineId, req.path,
    req.query?.processInstanceId, req.query?.variableInstanceId])
  return {
    ref,
    budget: { wire: 0, retained: 0 },
    identify: (digest: string) => blindIndex('variable-preview', binding + digest)
      .replace(/[0-9a-f]/g, c => String.fromCharCode(97 + parseInt(c, 16))),
  }
}

let reading = 0
export const variablePreviewRead: RequestHandler = (req, res, next) => {
  res.setHeader('Cache-Control', 'no-store')
  if (!prefersJavaFields(req)) {
    if (/java-object-(?:ref|view)\s*=/i.test(String(req.headers.prefer ?? ''))) {
      return next(new AppError('VARIABLE_PREVIEW_PREFERENCE', 'Invalid variable preview preference.', 400))
    }
    return next()
  }
  if (reading >= 16) {
    res.setHeader('Retry-After', '1')
    return next(new AppError('VARIABLE_PREVIEW_BUSY', 'Variable reader is busy. Try again shortly.', 503))
  }
  reading++
  let released = false
  const release = () => { if (!released) { released = true; reading-- } }
  res.once('finish', release)
  res.once('close', release)
  variableRead.run(selection(req), next)
}

function kindOf(text: string): BinaryPreview['kind'] | undefined {
  if (text.startsWith('JVBERi0')) return 'PDF'
  if (text.startsWith('iVBORw0KGgo')) return 'PNG'
  if (text.startsWith('/9j/')) return 'JPEG'
  if (/^R0lGOD[dl]h/.test(text)) return 'GIF'
  if (text.startsWith('UklGR') && Buffer.from(text.slice(0, 16), 'base64').toString('latin1', 8, 12) === 'WEBP') return 'WebP'
  if (text.startsWith('rO0AB')) return 'Java'
}

function inspect(row: Row) {
  const data = row.value
  const format = (row.valueInfo as Row | undefined)?.serializationDataFormat
  const java = row.type === 'Object' && format === javaFormat
  const part = data instanceof BinaryPart ? data : undefined
  const text = typeof data === 'string' ? data : ''
  const uri = dataUriPrefix.exec(text)
  const encoded = uri ? text.slice(uri[0].length) : text
  const sample = part?.sample ?? encoded.slice(0, 24)
  const detected = kindOf(sample)
  const binary = row.type === 'File' || row.type === 'Bytes'
  if (!binary && !part && !java) {
    if (row.type !== 'String' && row.type !== 'Object') return
    if (!uri && !detected && !(encoded.length > INLINE_BASE64 && /^[a-zA-Z0-9+/]+=*$/.test(encoded))) return
  }
  const mime = (row.valueInfo as Row | undefined)?.mimeType
  const knownMime = mime === 'application/pdf' ? 'PDF' : mime === 'image/png' ? 'PNG'
    : mime === 'image/jpeg' ? 'JPEG' : mime === 'image/gif' ? 'GIF' : mime === 'image/webp' ? 'WebP' : undefined
  const kind: BinaryPreview['kind'] = java ? 'Java' : detected ?? knownMime ??
    (row.type === 'File' ? 'File' : row.type === 'Bytes' ? 'Bytes' : 'Binary')
  const length = part?.length ?? encoded.length
  const size = part ? part.size : (!encoded && data == null ? undefined
    : /^[A-Za-z0-9+/]*={0,2}$/.test(encoded) ? decodedSize(length, encoded.slice(-4)) : null)
  return { kind, length, size, java, part, encoded }
}

export function opaqueBinary(input: unknown) {
  return !!input && typeof input === 'object' && !!inspect(input as Row)
}

function metadata(row: Row, binaryPreview: BinaryPreview) {
  const result: Row = { type: row.type, value: null, binaryPreview }
  for (const key of ['id', 'name', 'variableName', 'variableInstanceId', 'processInstanceId', 'executionId',
    'activityInstanceId', 'taskId', 'tenantId', 'revision', 'time', 'createTime', 'isProcessExecution',
    'processDefinitionKey', 'processDefinitionId', 'state', 'rootProcessInstanceId']) {
    if (row[key] !== undefined) result[key] = row[key]
  }
  return result
}

// Authorization and adapter restrictions are resolved before classification.
// Only the selected large object may join a bounded worker batch.
export async function previewVariables(req: Request, rows: Row[]): Promise<Row[]> {
  const { ref, identify } = variableRead.getStore() ?? selection(req)
  const streams: string[] = []
  const targets: { index: number; info?: BinaryPreview }[] = []
  let remaining = 1024 * 1024
  let selected = false
  const result = rows.map<Row>((input, index) => {
    if (!input || typeof input !== 'object' || input.valueRedacted === true) return input
    const { javaPreview: _java, binaryPreview: _binary, ...row } = input
    const data = inspect(row)
    if (!data) return row
    const { kind, size, length, part, java } = data
    const info: BinaryPreview = { kind, status: 'metadata', ...(typeof size === 'number' ? { sizeBytes: size } : {}) }
    if (!java) return metadata(row, { ...info, status: size === null ? 'invalid' : 'metadata' })
    if (!part && typeof row.value !== 'string') return row
    if (length > MAX_BASE64) return metadata(row, { ...info, status: 'limit' })
    const encoded = part?.selected ?? data.encoded
    if (length > INLINE_BASE64) {
      if (size === null) return metadata(row, { ...info, status: 'invalid' })
      info.ref = part?.ref ?? identify(createHash('sha256').update(encoded).digest('hex'))
      if (!encoded || info.ref !== ref || selected) return metadata(row, { ...info, status: 'deferred' })
      selected = true
      info.status = 'loaded'
    } else if (ref) {
      // A detail read cannot consume its budget on unrelated small Java values.
      return metadata(row, info)
    }
    if (streams.length >= 256 || length > remaining) return metadata(row, { ...info, status: 'limit' })
    remaining -= length
    streams.push(encoded)
    targets.push({ index, info: info.ref ? info : undefined })
    return { ...row, value: null, valueInfo: { serializationDataFormat: javaFormat } }
  })
  if (!streams.length) return result
  const decoded = await decodeJavaBatch(streams)
  targets.forEach(({ index, info }, i) => {
    if (typeof decoded === 'string') {
      result[index] = metadata(result[index], { kind: 'Java', ...info, status: decoded })
      return
    }
    const { row } = decoded[i]
    const target = result[index]
    target.value = row.value
    target.javaPreview = row.javaPreview
    if (info) target.binaryPreview = info
    if (typeof row.value === 'string' && isClock(row, 'value', row.value)) recordClock(target, 'value', row.value)
  })
  return result
}
