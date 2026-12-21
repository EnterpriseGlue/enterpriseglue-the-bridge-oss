import { Buffer } from 'node:buffer';

// A data-only subset of the Java Object Serialization Stream Protocol.
// Never load classes, call readObject/readResolve or ask the engine to do so.
// https://docs.oracle.com/en/java/javase/17/docs/specs/serialization/protocol.html
const TC = {
  NULL: 0x70, REFERENCE: 0x71, CLASSDESC: 0x72, OBJECT: 0x73, STRING: 0x74,
  ARRAY: 0x75, BLOCKDATA: 0x77, END: 0x78, LONGSTRING: 0x7c, ENUM: 0x7e,
};
const MAX_DEPTH = 32;
const MAX_ITEMS = 10_000;
const MAX_ENCODED = 512 * 1024;
const UNAVAILABLE = 'Java object preview unavailable';

type Fields = Record<string, unknown>;
type Descriptor = {
  name: string;
  flags: number;
  fields: Array<{ type: string; name: string }>;
  parent: Descriptor | null;
};
type Handle = { descriptor: Descriptor } | { value: unknown };

function check(condition: unknown): asserts condition {
  if (!condition) throw new Error('Unsupported Java object stream');
}

function put(record: Fields, key: unknown, value: unknown) {
  check(typeof key === 'string' && key.length <= 512 && key !== '__proto__');
  check(!Object.prototype.hasOwnProperty.call(record, key));
  record[key] = value;
}

class StreamReader {
  private cursor = 0;
  // A reserved but unfinished handle cannot be referenced. Cycles have no JSON representation.
  private readonly handles: Array<Handle | undefined> = [];
  private remaining = MAX_ITEMS;
  private readonly bytes: Buffer;

  constructor(encoded: string) {
    check(encoded.length <= MAX_ENCODED && encoded.startsWith('rO0AB'));
    this.bytes = Buffer.from(encoded, 'base64');
    check(this.bytes.toString('base64') === encoded);
  }

  read() {
    check(this.take(4).readUInt32BE() === 0xaced0005);
    const value = this.content(0);
    check(this.cursor === this.bytes.length);
    return value;
  }

  private take(size: number) {
    const start = this.cursor;
    this.cursor += size;
    check(size >= 0 && this.cursor <= this.bytes.length);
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
    check(depth < MAX_DEPTH);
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
    // Serializable, writeObject, enum, or the JDK's block-framed time proxy.
    check(flags === 2 || flags === 3 || flags === 0x12 || (flags === 12 && name === 'java.time.Ser'));
    const fields = [];
    const count = this.take(2).readUInt16BE();
    check(count <= 512);
    for (let i = 0; i < count; i++) {
      const type = String.fromCharCode(this.byte());
      fields.push({ type, name: this.utf() });
      if (type === 'L' || type === '[') this.stringToken(this.byte());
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
    check(--this.remaining >= 0);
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
    check(count >= 0 && count <= this.remaining);
    return Array.from({ length: count }, () => this.field(type, depth));
  }

  private content(depth: number): unknown {
    check(depth < MAX_DEPTH && --this.remaining >= 0);
    const tag = this.byte();
    if (tag === TC.NULL) return null;
    if (tag === TC.REFERENCE) {
      const handle = this.reference();
      check('value' in handle);
      return handle.value;
    }
    if (tag === TC.STRING || tag === TC.LONGSTRING) return this.stringToken(tag);
    check(tag === TC.ARRAY || tag === TC.OBJECT || tag === TC.ENUM);
    const desc = this.descriptor();
    check(desc);
    const index = this.handles.push(undefined) - 1;
    let value;
    if (tag === TC.ARRAY) {
      check(desc.name.startsWith('['));
      value = this.sequence(this.int(), desc.name[1], depth + 1);
    } else if (tag === TC.ENUM) {
      check(desc.flags === 0x12);
      value = this.stringToken(this.byte());
    } else {
      value = this.object(desc, depth + 1);
    }
    this.handles[index] = { value };
    return value;
  }

  private object(desc: Descriptor, depth: number): unknown {
    const hierarchy: Descriptor[] = [];
    for (let d: Descriptor | null = desc; d; d = d.parent) {
      check(hierarchy.length < MAX_DEPTH);
      hierarchy.unshift(d);
    }
    const fields: Fields = Object.create(null);
    let custom: unknown;
    for (const d of hierarchy) {
      for (const field of d.fields) put(fields, field.name, this.field(field.type, depth));
      if (d.flags === 3 || d.flags === 12) {
        check(custom === undefined);
        custom = this.customData(d.name, fields, depth);
        check(this.byte() === TC.END);
      }
    }
    if (custom !== undefined) return custom;
    if (desc.name === 'java.util.Arrays$ArrayList') {
      check(Array.isArray(fields.a));
      return fields.a;
    }
    if (/^java\.lang\.(Integer|Long|Double|Float|Short|Byte|Boolean|Character)$/.test(desc.name)) {
      check(Object.prototype.hasOwnProperty.call(fields, 'value'));
      return fields.value;
    }
    return fields;
  }

  // Only accept known JDK custom layouts. Guessing where arbitrary optional
  // class data ends could silently associate a value with the wrong field.
  private customData(name: string, fields: Fields, depth: number): unknown {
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
    check(this.byte() === TC.BLOCKDATA);
    const block = this.take(this.byte());
    if (name === 'java.util.Date') {
      check(block.length === 8);
      return new Date(Number(block.readBigInt64BE())).toISOString();
    }
    if (name === 'java.time.Ser') {
      check(block[0] === 3 && block.length === 7); // LocalDate
      const year = block.readInt32BE(1);
      check(year >= 0 && year <= 9999);
      return [String(year).padStart(4, '0'), String(block[5]).padStart(2, '0'), String(block[6]).padStart(2, '0')].join('-');
    }
    const map = name === 'java.util.HashMap';
    const set = name === 'java.util.HashSet';
    const immutable = name === 'java.util.CollSer';
    check(map || set || immutable || name === 'java.util.ArrayList' || name === 'java.util.LinkedList');
    check(block.length === (map ? 8 : set ? 12 : 4));
    const count = block.readInt32BE(block.length - 4);
    if (name === 'java.util.ArrayList') check(count === fields.size);
    if (immutable) check(typeof fields.tag === 'number' && [1, 2, 3, 4].includes(fields.tag));
    const items = this.sequence(map ? count * 2 : count, 'L', depth);
    if (!map && !(immutable && fields.tag === 3)) return items;
    check(items.length % 2 === 0);
    const entries: Fields = Object.create(null);
    for (let i = 0; i < items.length; i += 2) put(entries, items[i], items[i + 1]);
    return entries;
  }
}

// Charge repeated references every time they would be visited by redaction
// and JSON.stringify. A small input graph can otherwise expand exponentially.
type Cost = { items: number; text: number; depth: number };

function measure(value: unknown, seen: WeakMap<object, Cost>, depth = 0): Cost {
  check(depth <= MAX_DEPTH);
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
    const variable = input as Record<string, unknown>;
    const info = variable.valueInfo as Record<string, unknown> | undefined;
    if (variable.valueRedacted === true) return { ...variable, value: null };
    if (variable.type !== 'Object' || info?.serializationDataFormat !== 'application/x-java-serialized-object'
      || typeof variable.value !== 'string') return input;
    try {
      const value = new StreamReader(variable.value).read();
      const cost = measure(value, new WeakMap());
      check(cost.depth <= MAX_DEPTH && cost.items <= budget.items && cost.text <= budget.text);
      budget.items -= cost.items;
      budget.text -= cost.text;
      return { ...variable, value };
    } catch {
      return { ...variable, value: UNAVAILABLE };
    }
  };
}
