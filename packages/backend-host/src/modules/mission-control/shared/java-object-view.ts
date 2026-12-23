import { MAX_BASE64 } from '@enterpriseglue/shared/services/variable-binary-stream.js';
import { recordClock, recordJavaClass } from '@enterpriseglue/shared/services/pii/projected-text.js';
import { readJavaTime } from './java-time-view.js';
import { sqlTemporal, standardValue } from './java-standard-values.js';
import type { JavaPreview, JavaOmissionReason } from '@enterpriseglue/shared/schemas/mission-control/java-preview.js';
import { Buffer } from 'node:buffer';

// A data-only subset of the Java Object Serialization Stream Protocol.
// Never load classes, call readObject/readResolve or ask the engine to do so.
// https://docs.oracle.com/en/java/javase/17/docs/specs/serialization/protocol.html
const TC = {
  NULL: 0x70, REFERENCE: 0x71, CLASSDESC: 0x72, OBJECT: 0x73, STRING: 0x74,
  ARRAY: 0x75, CLASS: 0x76, LONG_BLOCK: 0x7a, BLOCKDATA: 0x77, END: 0x78, LONGSTRING: 0x7c, ENUM: 0x7e,
};
const MAX_DEPTH = 32;
const MAX_ITEMS = 10_000;

const UNAVAILABLE = 'Java object preview unavailable';

type Fields = Record<string, unknown>;
type Descriptor = {
  name: string;
  flags: number;
  fields: Array<{ type: string; name: string; declared: string }>;
  parent: Descriptor | null;
};
type Handle = { descriptor: Descriptor } | { value: unknown; javaClass?: string };

// Internal sentinel only. A real null or similarly named object field is
// never mistaken for a value we could not read.
class Omitted {
  constructor(readonly reason: JavaOmissionReason) {}
}

// Retain the origin across reference handles, maps and erased Object fields
// until expansion. Only the plain text reaches the API.
class DecodedClock {
  constructor(readonly text: string) {}
}

class UnsupportedLayout extends Error {
  constructor(readonly diagnostic: JavaOmissionReason) { super('Unsupported Java layout'); }
}

function check(condition: unknown): asserts condition {
  if (!condition) throw new Error('Unsupported Java object stream');
}

class LimitError extends Error {}
function limit(ok: boolean) {
  if (!ok) throw new LimitError();
}

const primitives: Record<string, string> = {
  Z: 'boolean', B: 'byte', C: 'char', S: 'short', I: 'int', J: 'long', F: 'float', D: 'double',
};

function declaredType(signature: string): string {
  limit(signature.length <= 1024);
  const dimensions = signature.lastIndexOf('[') + 1;
  check(dimensions <= 255 && signature.startsWith('['.repeat(dimensions)));
  const base = signature.slice(dimensions);
  const name = base.length === 1 ? primitives[base]
    : base.startsWith('L') && base.endsWith(';') ? base.slice(1, -1).split('/').join('.') : undefined;
  check(name && /^[\p{L}_$][\p{L}\p{N}_$.]*$/u.test(name));
  return name + '[]'.repeat(dimensions);
}

function put(record: Fields, key: unknown, value: unknown) {
  check(typeof key === 'string' && key.length <= 512 && key !== '__proto__');
  check(!Object.prototype.hasOwnProperty.call(record, key));
  record[key] = value;
}

class StreamReader {
  private cursor = 0;
  // Back-references end exactly at the handle. Descriptor references,
  // invalid indexes and truncated data still fail the complete preview.
  private readonly handles: Array<Handle | undefined> = [];
  private remaining = MAX_ITEMS;
  private readonly bytes: Buffer;

  private readonly declarations = new WeakMap<object, Map<string, string>>();
  private className?: string;
  private lastClass?: string;
  private utcProjection = false;

  constructor(encoded: string) {
    limit(encoded.length <= MAX_BASE64);
    if (!encoded.startsWith('rO0AB')) throw new RangeError();
    this.bytes = Buffer.from(encoded, 'base64');
    if (this.bytes.toString('base64') !== encoded) throw new RangeError();
  }

  read() {
    check(this.take(4).readUInt32BE() === 0xaced0005);
    const value = this.content(0);
    check(this.cursor === this.bytes.length);
    return value;
  }

  // Expand after measuring the graph. Every occurrence of a shared value
  // needs its own path, including omissions in a repeated collection.
  preview(value: unknown, budget: number): { value: unknown; javaPreview: JavaPreview } {
    const fields: Array<{ path: string[]; type: string }> = [];
    const omitted: Array<{ path: string[]; reason: JavaOmissionReason }> = [];
    let readable = false;
    const charge = (path: string[], length: number) => {
      budget -= length + path.reduce((sum, part) => sum + part.length + 3, 0);
      limit(budget >= 0);
    };
    const visit = (item: unknown, path: string[]): unknown => {
      if (item instanceof Omitted) {
        charge(path, 32);
        omitted.push({ path, reason: item.reason });
        return null;
      }
      if (item instanceof DecodedClock) {
        readable = true;
        return item.text;
      }
      if (!item || typeof item !== 'object') {
        readable = true;
        return item;
      }
      const types = this.declarations.get(item);
      const result = Array.isArray(item) ? [] : Object.create(null);
      if (!Object.keys(item).length) readable = true;
      for (const [key, child] of Object.entries(item)) {
        const next = [...path, key];
        const type = types?.get(key);
        if (type) {
          charge(next, type.length);
          fields.push({ path: next, type });
        }
        result[key] = visit(child, next);
        if (child instanceof DecodedClock) recordClock(result, key, child.text);
      }
      return result;
    };
    const projected = visit(value, []);
    if (!readable && omitted.length) throw new UnsupportedLayout(omitted[0].reason);
    return { value: projected, javaPreview: {
      status: 'available', ...(this.className ? { className: this.className } : {}), fields,
      ...(omitted.length ? { omitted } : {}),
      ...(this.utcProjection ? { utcProjection: true } : {}),
    } };
  }

  private take(size: number) {
    const start = this.cursor;
    this.cursor += size;
    if (size < 0 || this.cursor > this.bytes.length) throw new RangeError();
    return this.bytes.subarray(start, this.cursor);
  }

  private byte() { return this.take(1)[0]; }
  private int() { return this.take(4).readInt32BE(); }

  // Java modified UTF-8 encodes NUL as C0 80 and surrogate pairs as two code units.
  private utf(size = this.take(2).readUInt16BE()): string {
    const data = this.take(size);
    let result = '';
    for (let i = 0; i < size; i++) {
      const first = data[i];
      let code = first;
      if (first >= 0x80) {
        check(first >= 0xc0 && first < 0xf0);
        const second = data[++i];
        check((second & 0xc0) === 0x80);
        if (first < 0xe0) {
          code = ((first & 31) << 6) | (second & 63);
          check(code === 0 || code >= 0x80);
        } else {
          const third = data[++i];
          check((third & 0xc0) === 0x80);
          code = ((first & 15) << 12) | ((second & 63) << 6) | (third & 63);
          check(code >= 0x800);
        }
      } else check(first !== 0);
      result += String.fromCharCode(code);
    }
    return result;
  }

  private reference() {
    const handle = this.handles[this.int() - 0x7e0000];
    check(handle);
    return handle;
  }

  private descriptor(depth = 0): Descriptor | null {
    limit(depth < MAX_DEPTH);
    const tag = this.byte();
    if (tag === TC.NULL) return null;
    if (tag === TC.REFERENCE) {
      const handle = this.reference();
      check('descriptor' in handle);
      return handle.descriptor;
    }
    check(tag === TC.CLASSDESC);
    const index = this.handles.push(undefined) - 1;
    const name = this.utf();
    check(name.length <= 1024);
    this.take(8); // serialVersionUID
    const flags = this.byte();
    // Externalizable without block framing cannot be safely skipped.
    if (flags !== 2 && flags !== 3 && flags !== 0x12 && flags !== 12) throw new UnsupportedLayout('layout');
    const fields = [];
    const count = this.take(2).readUInt16BE();
    limit(count <= 512);
    if (flags === 12) check(count === 0);
    for (let i = 0; i < count; i++) {
      const type = String.fromCharCode(this.byte());
      const field = this.utf();
      const signature = type === 'L' || type === '[' ? this.stringToken(this.byte()) : type;
      check(signature.startsWith(type));
      fields.push({ type, name: field, declared: declaredType(signature) });
    }
    check(this.byte() === TC.END); // no class annotations or proxies
    const descriptor = { name, flags, fields, parent: this.descriptor(depth + 1) };
    this.handles[index] = { descriptor };
    return descriptor;
  }

  private stringToken(tag: number): string {
    if (tag === TC.REFERENCE) {
      const handle = this.reference();
      check('value' in handle && typeof handle.value === 'string');
      return handle.value;
    }
    check(tag === TC.STRING || tag === TC.LONGSTRING);
    const value = tag === TC.STRING ? this.utf() : this.utf(Number(this.take(8).readBigUInt64BE()));
    this.handles.push({ value });
    return value;
  }

  private field(type: string, depth: number): unknown {
    if (type === 'L' || type === '[') return this.content(depth);
    limit(--this.remaining >= 0);
    switch (type) {
      case 'Z': return this.byte() !== 0;
      case 'B': return this.take(1).readInt8();
      case 'C': return String.fromCharCode(this.take(2).readUInt16BE());
      case 'S': return this.take(2).readInt16BE();
      case 'I': return this.int();
      case 'J': {
        const value = this.take(8).readBigInt64BE();
        return Number.isSafeInteger(Number(value)) ? Number(value) : String(value);
      }
      case 'D': case 'F': {
        const value = type === 'D' ? this.take(8).readDoubleBE() : this.take(4).readFloatBE();
        check(Number.isFinite(value));
        return value;
      }
      default: throw new Error('Unknown field type');
    }
  }

  private sequence(count: number, type: string, depth: number) {
    check(count >= 0);
    limit(count <= this.remaining);
    return Array.from({ length: count }, () => this.field(type, depth));
  }

  private content(depth: number): unknown {
    limit(depth < MAX_DEPTH && --this.remaining >= 0);
    const tag = this.byte();
    this.lastClass = undefined;
    if (tag === TC.NULL) return null;
    if (tag === TC.REFERENCE) {
      const handle = this.reference();
      check('value' in handle);
      this.lastClass = handle.javaClass;
      return handle.value;
    }
    if (tag === TC.STRING || tag === TC.LONGSTRING) return this.stringToken(tag);
    check(tag === TC.ARRAY || tag === TC.OBJECT || tag === TC.ENUM || tag === TC.CLASS);
    const desc = this.descriptor();
    check(desc);
    if (depth === 0) this.className = declaredType(desc.name.startsWith('[') ? desc.name : 'L' + desc.name + ';');
    const index = this.handles.push({ value: new Omitted('cycle') }) - 1;
    let value;
    if (tag === TC.CLASS) {
      // EnumMap and EnumSet store the enum class alongside the members.
      // Consume the type token without resolving a Java class.
      value = new Omitted('layout');
    } else if (tag === TC.ARRAY) {
      check(desc.name.startsWith('['));
      value = this.sequence(this.int(), desc.name[1], depth + 1);
    } else if (tag === TC.ENUM) {
      check(desc.flags === 0x12);
      value = this.stringToken(this.byte());
    } else {
      value = this.object(desc, depth + 1);
    }
    this.lastClass = desc.name;
    this.handles[index] = { value, javaClass: desc.name };
    return value;
  }

  private object(desc: Descriptor, depth: number): unknown {
    const hierarchy: Descriptor[] = [];
    for (let d: Descriptor | null = desc; d; d = d.parent) {
      check(hierarchy.length < MAX_DEPTH);
      hierarchy.unshift(d);
    }
    const fields: Fields = Object.create(null);
    const types = new Map<string, string>();
    let custom: unknown;
    let base: string | undefined;
    const extras: Fields = Object.create(null);
    const extraTypes = new Map<string, string>();
    const fieldClasses = new Map<string, string | undefined>();
    for (const d of hierarchy) {
      if (d.flags === 12) check(hierarchy.length === 1);
      // Unknown writeObject methods can omit the default fields. Stop before
      // consuming any of those bytes or treating them as object handles.
      if (d.flags === 3 && !d.name.startsWith('java.') && d.fields.length) throw new UnsupportedLayout('custom');
      const extending = base !== undefined && !d.name.startsWith('java.');
      for (const field of d.fields) {
        put(extending ? extras : fields, field.name, this.field(field.type, depth));
        if (field.type === 'L') fieldClasses.set(field.name, this.lastClass);
        (extending ? extraTypes : types).set(field.name, field.declared);
      }
      if (d.flags === 3 || d.flags === 12) {
        // JDK 25 also frames the synchronized subclass's default fields.
        if (base && (base === 'java.util.Collections$SynchronizedCollection' || base === 'java.util.Collections$SynchronizedMap')
          && d.name.startsWith('java.util.Collections$Synchronized')) {
          check(this.byte() === TC.END);
        } else {
          if (base) throw new UnsupportedLayout('custom');
          custom = this.customData(d.name, fields, depth, d.fields.length);
          check(this.byte() === TC.END);
          base = d.name;
        }
      }
      if (base === 'java.util.Date' && ['java.sql.Timestamp', 'java.sql.Date', 'java.sql.Time'].includes(d.name)) {
        check(typeof custom === 'string');
        if (d.name !== 'java.sql.Timestamp') this.utcProjection = true;
        const text = sqlTemporal(d.name, custom, fields.nanos);
        custom = d.name === 'java.sql.Timestamp' ? new DecodedClock(text) : text;
      }
      if (d.name === 'java.util.Properties' && fields.defaults != null) {
        custom = { entries: custom, defaults: fields.defaults };
      }
    }
    const normalized = standardValue(desc.name, fields);
    if (desc.name === 'com.sun.org.apache.xerces.internal.jaxp.datatype.XMLGregorianCalendarImpl'
      && typeof normalized === 'string') return new DecodedClock(normalized);
    if (normalized !== undefined) return normalized;
    if (desc.name === 'java.util.Collections$SingletonMap') {
      return this.entries([{ key: fields.k, type: fieldClasses.get('k'), value: fields.v }]);
    }
    if (custom !== undefined) {
      if (!Object.keys(extras).length) return custom;
      // Preserve subclass state separately from collection entries.
      this.declarations.set(extras, extraTypes);
      return { items: custom, fields: extras };
    }
    if (/^java\.lang\.(Integer|Long|Double|Float|Short|Byte|Boolean|Character)$/.test(desc.name)) {
      check(Object.prototype.hasOwnProperty.call(fields, 'value'));
      return fields.value;
    }
    if (desc.name === 'java.util.UUID') {
      const hex = (n: unknown) => {
        check(typeof n === 'number' || typeof n === 'string');
        return BigInt.asUintN(64, BigInt(n)).toString(16).padStart(16, '0');
      };
      return (hex(fields.mostSigBits) + hex(fields.leastSigBits))
        .replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
    }
    this.declarations.set(fields, types);
    return fields;
  }

  // Only accept known JDK custom layouts. Guessing where arbitrary optional
  // class data ends could silently associate a value with the wrong field.
  private customData(name: string, fields: Fields, depth: number, fieldCount: number): unknown {
    // The JDK writes BigInteger and BigDecimal through default fields plus
    // an end marker. Preserve exact decimal text, including trailing zeros.
    if (name === 'java.math.BigInteger') {
      const { magnitude, signum } = fields;
      check(typeof signum === 'number' && [-1, 0, 1].includes(signum));
      check(Array.isArray(magnitude) && magnitude.length <= 512);
      check(magnitude.every(n => Number.isInteger(n) && n >= -128 && n <= 127));
      const hex = Buffer.from(magnitude).toString('hex') || '0';
      return String(BigInt('0x' + hex) * BigInt(signum));
    }
    if (name === 'java.math.BigDecimal') {
      const { intVal, scale } = fields;
      check(typeof scale === 'number' && Number.isInteger(scale) && Math.abs(scale) <= 512);
      check(typeof intVal === 'string' && intVal.length <= 1300 && /^-?\d+$/.test(intVal));
      if (scale <= 0) return intVal + '0'.repeat(-scale);
      const digits = intVal.replace(/^-/, '').padStart(scale + 1, '0');
      return (intVal.startsWith('-') ? '-' : '') + digits.slice(0, -scale) + '.' + digits.slice(-scale);
    }
    if (name === 'java.util.Locale') {
      const { language, script, country, variant, extensions } = fields;
      return [language || 'und', script, country, variant, extensions].filter(Boolean).join('-');
    }
    if (name === 'java.net.URI') {
      check(typeof fields.string === 'string');
      return fields.string;
    }
    if (name === 'java.util.Vector') {
      const { elementCount, elementData } = fields;
      check(Array.isArray(elementData) && typeof elementCount === 'number'
        && elementCount >= 0 && elementCount <= elementData.length);
      return elementData.slice(0, elementCount);
    }
    if (name === 'java.util.BitSet') {
      check(Array.isArray(fields.bits));
      const indexes: number[] = [];
      for (const [index, word] of fields.bits.entries()) {
        check(typeof word === 'number' || typeof word === 'string');
        const bits = BigInt.asUintN(64, BigInt(word));
        for (let bit = 0; bit < 64; bit++) {
          if (bits & (1n << BigInt(bit))) {
            limit(--this.remaining >= 0);
            indexes.push(index * 64 + bit);
          }
        }
      }
      return indexes;
    }
    if (name === 'java.util.Collections$SynchronizedCollection') return fields.c;
    if (name === 'java.util.Collections$SynchronizedMap') return fields.m;
    if (name === 'java.util.SimpleTimeZone') {
      const rules = this.block();
      check(rules.length >= 4 && rules.readInt32BE() === rules.length - 4);
      check(Array.isArray(this.content(depth)));
      return fields.ID;
    }
    if (name === 'java.util.Calendar') {
      this.content(depth); // Optional full zone rules follow the compatibility zone.
      check(fields.isTimeSet === true && typeof fields.zone === 'string');
      return { instant: new Date(Number(fields.time)).toISOString(), zone: fields.zone };
    }
    if (name === 'java.util.concurrent.ConcurrentHashMap') {
      const pairs = [];
      for (;;) {
        const key = this.content(depth);
        const type = this.lastClass;
        const value = this.content(depth);
        if (key === null && value === null) break;
        check(key !== null && value !== null);
        pairs.push({ key, type, value });
      }
      return this.entries(pairs);
    }
    if (name === 'java.lang.StringBuilder') {
      const count = this.block();
      check(count.length === 4);
      const chars = this.content(depth);
      const size = count.readInt32BE();
      check(Array.isArray(chars) && size >= 0 && size <= chars.length && chars.every(c => typeof c === 'string'));
      return chars.slice(0, size).join('');
    }
    if (name === 'java.util.Date') {
      const block = this.block();
      check(block.length === 8);
      return new Date(Number(block.readBigInt64BE())).toISOString();
    }
    if (name === 'java.time.Ser') {
      const result = readJavaTime(this.block());
      if (depth === 1) this.className = result.type;
      return /^java\.time\.(Instant|LocalTime|LocalDateTime|ZonedDateTime|OffsetTime|OffsetDateTime)$/.test(result.type)
        ? new DecodedClock(result.value) : result.value;
    }
    const map = ['java.util.HashMap', 'java.util.TreeMap', 'java.util.Hashtable', 'java.util.EnumMap'].includes(name);
    const set = name === 'java.util.HashSet' || name === 'java.util.TreeSet';
    const immutable = name === 'java.util.CollSer';
    const list = ['java.util.ArrayList', 'java.util.LinkedList', 'java.util.ArrayDeque',
      'java.util.concurrent.CopyOnWriteArrayList'].includes(name);
    if (!map && !set && !immutable && !list) {
      // Only a fieldless, block-framed primitive payload can be skipped.
      // Never scan for END bytes or assume defaultWriteObject was called.
      if (fieldCount) throw new UnsupportedLayout('custom');
      while (this.bytes[this.cursor] !== TC.END) {
        limit(--this.remaining >= 0);
        const next = this.bytes[this.cursor];
        if (next !== TC.BLOCKDATA && next !== TC.LONG_BLOCK) throw new UnsupportedLayout('custom');
        this.block();
      }
      return new Omitted('custom');
    }
    const comparator = name === 'java.util.TreeSet' ? this.content(depth)
      : name === 'java.util.TreeMap' ? fields.comparator : null;
    const block = this.block();
    check(block.length === (name === 'java.util.HashMap' || name === 'java.util.Hashtable' ? 8 : name === 'java.util.HashSet' ? 12 : 4));
    const count = block.readInt32BE(block.length - 4);
    if (name === 'java.util.ArrayList') check(count === fields.size);
    if (immutable) check(typeof fields.tag === 'number' && [1, 2, 3, 4].includes(fields.tag));
    if (comparator !== null) {
      this.sequence(map ? count * 2 : count, 'L', depth);
      return new Omitted('comparator');
    }
    if (!map && !(immutable && fields.tag === 3)) return this.sequence(count, 'L', depth);
    const size = map ? count : count / 2;
    check(Number.isInteger(size) && size >= 0);
    limit(size * 2 <= this.remaining);
    const pairs = [];
    for (let i = 0; i < size; i++) {
      const key = this.content(depth);
      const type = this.lastClass;
      pairs.push({ key, type, value: this.content(depth) });
    }
    return this.entries(pairs);
  }

  private block() {
    const tag = this.byte();
    check(tag === TC.BLOCKDATA || tag === TC.LONG_BLOCK);
    return this.take(tag === TC.BLOCKDATA ? this.byte() : this.int());
  }

  private entries(pairs: Array<{ key: unknown; type?: string; value: unknown }>) {
    const strings: Fields = Object.create(null);
    const entries = [];
    for (const { key: rawKey, type, value } of pairs) {
      const key = rawKey instanceof DecodedClock ? rawKey.text : rawKey;
      const numeric = typeof key === 'number' || (type && ['java.lang.Long', 'java.math.BigInteger', 'java.math.BigDecimal'].includes(type));
      if (typeof key === 'string' && !numeric) {
        put(strings, key, value);
      } else if (numeric || key === null || typeof key === 'boolean') {
        const entry = { key, value };
        if (type) this.declarations.set(entry, new Map([['key', type]]));
        entries.push(entry);
      } else return new Omitted('map-key');
    }
    // Preserve key types and keep string keys in place for PII masking.
    if (!entries.length) return strings;
    return Object.keys(strings).length ? { stringEntries: strings, entries } : entries;
  }
}

// Charge repeated references every time they would be visited by redaction
// and JSON.stringify. A small input graph can otherwise expand exponentially.
type Cost = { items: number; text: number; depth: number };

function measure(value: unknown, seen: WeakMap<object, Cost>, depth = 0): Cost {
  limit(depth <= MAX_DEPTH);
  if (value instanceof DecodedClock) return { items: 1, text: value.text.length, depth: 0 };
  const cost = { items: 1, text: typeof value === 'string' ? value.length : 0, depth: 0 };
  if (!value || typeof value !== 'object') return cost;
  const previous = seen.get(value);
  if (previous) return previous;
  for (const [key, child] of Object.entries(value)) {
    const nested = measure(child, seen, depth + 1);
    cost.items += nested.items;
    cost.text += key.length + nested.text;
    cost.depth = Math.max(cost.depth, nested.depth + 1);
  }
  seen.set(value, cost);
  return cost;
}

// One budget per authorized response. A rejected stream consumes no space
// in the result and must not hide a valid sibling.
export function javaObjectView() {
  const budget = { items: 25_000, text: 1024 * 1024 };
  return (input: unknown): unknown => {
    if (!input || typeof input !== 'object') return input;
    const { javaPreview: supplied, ...variable } = input as Record<string, unknown>;
    const info = variable.valueInfo as Record<string, unknown> | undefined;
    if (variable.valueRedacted === true) {
      delete variable.valueInfo;
      return { ...variable, value: null };
    }
    if (variable.type !== 'Object' || info?.serializationDataFormat !== 'application/x-java-serialized-object'
      || typeof variable.value !== 'string') return supplied === undefined ? input : variable;
    try {
      const reader = new StreamReader(variable.value);
      const value = reader.read();
      const cost = measure(value, new WeakMap());
      limit(cost.depth <= MAX_DEPTH && cost.items <= budget.items && cost.text <= budget.text);
      const projected = reader.preview(value, budget.text - cost.text);
      const { javaPreview } = projected;
      const text = cost.text + JSON.stringify(javaPreview).length;
      limit(text <= budget.text);
      budget.items -= cost.items;
      budget.text -= text;
      const row = { ...variable, ...projected };
      if (javaPreview.status === 'available') recordJavaClass(javaPreview);
      if (value instanceof DecodedClock) recordClock(row, 'value', value.text);
      return row;
    } catch (error) {
      const reason = error instanceof LimitError ? 'limit' : error instanceof RangeError ? 'invalid' : 'unsupported';
      const diagnostic = error instanceof UnsupportedLayout ? error.diagnostic
        : reason === 'unsupported' ? 'layout' : undefined;
      return { ...variable, value: UNAVAILABLE, javaPreview: { status: 'unavailable', reason,
        ...(diagnostic ? { diagnostic } : {}) } };
    }
  };
}
