import { AsyncLocalStorage } from 'node:async_hooks'
import { createHash, randomUUID } from 'node:crypto'

export const INLINE_BASE64 = 32 * 1024
export const MAX_BASE64 = 512 * 1024
export const MAX_VARIABLE_WIRE_BYTES = 16 * 1024 * 1024

export const dataUriPrefix = /^data:[a-z0-9.+/-]{0,100};base64,/i

type Selection = {
  ref?: string
  identify: (digest: string) => string
  // A scoped history query may fan out to several engine responses.
  budget?: { wire: number; retained: number }
}
export const variableRead = new AsyncLocalStorage<Selection>()

// Only internal instances can stand in for skipped bytes. Never serialize
// their fingerprint, the sample, or the selected encoded value as row data.
export class BinaryPart {
  constructor(readonly length: number, readonly sample: string, readonly size: number | null,
    readonly ref: string, readonly selected?: string) {}
  toJSON() { return null }
}

const alphabet = /^[A-Za-z0-9+/]+$/
export function decodedSize(length: number, tail: string): number | null {
  if (length === 0) return 0
  if (length % 4 !== 0 || !/^[A-Za-z0-9+/]{2,4}={0,2}$/.test(tail)) return null
  if (Buffer.from(tail, 'base64').toString('base64') !== tail) return null
  return length / 4 * 3 - (tail.endsWith('==') ? 2 : tail.endsWith('=') ? 1 : 0)
}

// Engine lists can inline every serialized value. Skip long unescaped Base64
// strings before assembling the JSON body. Preserve every other byte, including
// UTF-8 split across chunks. Validate their positions after JSON parsing.
export class VariableStream {
  private readonly prefix = randomUUID()
  private readonly parts = new Map<string, BinaryPart>()
  private depth = 0
  private literal = ''
  private valueNext = false
  private invalid = false
  private quoted = false
  private escaped = false
  private candidate = false
  private count = 0
  private pending = ''
  private sample = ''
  private hash = createHash('sha256')
  private chunks: string[] = []
  private retained = 0

  constructor(private readonly selection: Selection, private readonly max: number, private readonly rowDepth = 2) {}

  private keep(s: string) {
    this.retained += s.length
    const budget = this.selection.budget
    if (budget) budget.retained += s.length
    if ((budget?.retained ?? this.retained) > this.max) throw new RangeError()
    if (s) this.chunks.push(s)
    if (this.chunks.length > 4096) {
      // Compact only the newest segments, never the entire accumulated body.
      const last = this.chunks.splice(-4096).join('')
      this.chunks.push(last)
    }
  }

  private part(s: string, end: boolean) {
    if (!this.candidate) { this.keep(s); return }
    // A final quantum may contain padding split over two network chunks.
    if (!end && !this.count && this.pending.length + s.length <= INLINE_BASE64) {
      this.pending += s
      return
    }
    let all = this.pending + s
    if (this.count === 0 && end && all.length <= INLINE_BASE64) {
      this.keep(all)
      this.pending = ''
      return
    }
    if (!this.count) {
      const prefix = dataUriPrefix.exec(all)?.[0]
      if (prefix) {
        this.hash.update(prefix)
        all = all.slice(prefix.length)
      }
    }
    const cut = Math.max(0, all.length - 4)
    const body = all.slice(0, cut)
    this.pending = all.slice(cut)
    if ((body && !alphabet.test(body)) || (end && !/^[A-Za-z0-9+/=]*$/.test(this.pending))) {
      if (!this.count && !alphabet.test(all.slice(0, INLINE_BASE64))) {
        this.keep(all)
        this.pending = ''
        this.candidate = false
        return
      }
      // A damaged tail must not discard all the other variables.
      if (/[\x00-\x1f]/.test(all)) throw new SyntaxError()
      this.invalid = true
    }
    if (!this.count) this.sample = Buffer.from(all.slice(0, 24), 'latin1').toString('latin1')
    this.hash.update(body, 'latin1')
    this.count += body.length
    if (this.selection.ref && this.count <= MAX_BASE64) this.selected += body
    if (!end) return

    const length = this.count + this.pending.length
    const ref = this.selection.identify(this.parts.size + ':' + this.hash.update(this.pending, 'latin1').digest('hex'))
    const key = this.prefix + this.parts.size
    const size = this.invalid ? null : decodedSize(length, this.pending)
    const value = ref === this.selection.ref && length <= MAX_BASE64 ? this.selected + this.pending : undefined
    this.parts.set(key, new BinaryPart(length, this.sample, size, ref, value))
    this.keep(key)
    this.count = 0
    this.invalid = false
    this.selected = this.pending = ''
    this.hash = createHash('sha256')
  }
  private selected = ''

  push(bytes: Uint8Array) {
    const s = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('latin1')
    let start = 0
    for (let i = 0; i < s.length; i++) {
      const c = s[i]
      if (this.escaped) { this.escaped = false; continue }
      if (c === '\\' && this.quoted) {
        this.escaped = true
        if (this.count) throw new SyntaxError()
        if (this.pending) this.keep(this.pending)
        this.pending = ''
        this.candidate = false
      }
      if (c !== '"') {
        if (this.quoted) {
          if (this.literal.length < 6) this.literal += c
        } else if (c === ':') this.valueNext = this.literal === 'value'
        else if (c === '{' || c === '[') { this.depth++; this.valueNext = false }
        else if (c === '}' || c === ']') { this.depth--; this.valueNext = false }
        else if (c === ',') this.valueNext = false
        continue
      }
      if (this.quoted) {
        this.part(s.slice(start, i), true)
        start = i
      } else {
        this.keep(s.slice(start, i + 1))
        this.candidate = this.depth === this.rowDepth && this.valueNext
        this.valueNext = false
        this.literal = ''
        start = i + 1
      }
      this.quoted = !this.quoted
    }
    if (this.quoted) this.part(s.slice(start), false)
    else this.keep(s.slice(start))
  }

  finish() {
    if (this.escaped || this.quoted) throw new SyntaxError()
    const result = Buffer.from(this.chunks.join(''), 'latin1')
    this.chunks = []
    return result
  }

  restore(data: unknown, shape: 'map' | 'item' | 'list') {
    if (!this.parts.size) return
    const entries = shape === 'map' && data && typeof data === 'object' ? Object.values(data)
      : shape === 'list' && Array.isArray(data) ? data : [data]
    for (const row of entries) {
      const part = this.parts.get(row?.value)
      if (!part) continue
      const type = row.variableType || row.type
      if (!['Bytes', 'File', 'Object', 'String'].includes(type) ||
          (type === 'Object' && ['application/json', 'application/xml'].includes(row.valueInfo?.serializationDataFormat))) {
        throw new SyntaxError()
      }
      this.parts.delete(row.value)
      row.value = part
    }
    if (this.parts.size) throw new SyntaxError()
  }
}
