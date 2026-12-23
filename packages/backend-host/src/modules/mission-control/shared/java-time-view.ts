import type { Buffer } from 'node:buffer';

// Block data written by java.time.Ser. Only read fixed, known JDK layouts.
// Never resolve a supplied time zone or consult the server's default zone.
export function readJavaTime(data: Buffer): { type: string; value: string } {
  let i = 0;
  const requireValid = (ok: boolean) => { if (!ok) throw new RangeError('Invalid time data'); };
  const byte = () => data.readInt8(i++);
  const int = () => { const n = data.readInt32BE(i); i += 4; return n; };
  const two = (n: number) => String(n).padStart(2, '0');
  const year = () => {
    const n = int();
    requireValid(n >= 0 && n <= 9999);
    return String(n).padStart(4, '0');
  };
  const month = () => {
    const n = byte();
    requireValid(n >= 1 && n <= 12);
    return two(n);
  };
  const date = (y = year()) => {
    const text = [y, month(), two(byte())].join('-');
    requireValid(new Date(text + 'T00:00:00Z').toISOString().startsWith(text));
    return text;
  };
  const fraction = (n: number) => {
    requireValid(n >= 0 && n < 1e9);
    return n ? '.' + String(n).padStart(9, '0').replace(/(000){1,2}$/, '') : '';
  };
  const time = () => {
    // The complement of the last nonzero component terminates compact times.
    let h = byte(), m = 0, s = 0, n = 0;
    if (h < 0) h = ~h;
    else if ((m = byte()) < 0) m = ~m;
    else if ((s = byte()) < 0) s = ~s;
    else n = int();
    requireValid(h <= 23 && m <= 59 && s <= 59);
    return two(h) + ':' + two(m) + (s || n ? ':' + two(s) + fraction(n) : '');
  };
  const offset = () => {
    const code = byte();
    const seconds = code === 127 ? int() : code * 900;
    const abs = Math.abs(seconds);
    requireValid(abs <= 64800);
    if (!abs) return 'Z';
    return (seconds < 0 ? '-' : '+') + two(Math.floor(abs / 3600)) + ':' +
      two(Math.floor(abs / 60) % 60) + (abs % 60 ? ':' + two(abs % 60) : '');
  };
  const region = () => {
    const len = data.readUInt16BE(i);
    i += 2;
    const name = data.toString('latin1', i, i + len);
    i += len;
    requireValid(/^[A-Za-z][A-Za-z0-9~/._+:-]+$/.test(name));
    return name;
  };
  const tag = byte();
  const names = ['', 'Duration', 'Instant', 'LocalDate', 'LocalTime', 'LocalDateTime',
    'ZonedDateTime', 'ZoneRegion', 'ZoneOffset', 'OffsetTime', 'OffsetDateTime',
    'Year', 'YearMonth', 'MonthDay', 'Period'];
  let value: string;
  switch (tag) {
    case 1: case 2: {
      const seconds = data.readBigInt64BE(i);
      i += 8;
      const nanos = int();
      const f = fraction(nanos);
      if (tag === 2) {
        value = new Date(Number(seconds) * 1000).toISOString().slice(0, -5) + f + 'Z';
      } else {
        const ns = seconds * 1000000000n + BigInt(nanos);
        const abs = ns < 0n ? -ns : ns;
        value = (ns < 0n ? '-PT' : 'PT') + String(abs / 1000000000n) + fraction(Number(abs % 1000000000n)) + 'S';
      }
      break;
    }
    case 3: value = date(); break;
    case 4: value = time(); break;
    case 5: value = date() + 'T' + time(); break;
    case 6: {
      const local = date() + 'T' + time();
      const zone = offset();
      value = local + zone;
      const kind = byte();
      if (kind === 7) value += '[' + region() + ']';
      else requireValid(kind === 8 && offset() === zone);
      break;
    }
    case 7: value = region(); break;
    case 8: value = offset(); break;
    case 9: value = time() + offset(); break;
    case 10: value = date() + 'T' + time() + offset(); break;
    case 11: value = year(); break;
    case 12: value = year() + '-' + month(); break;
    case 13: value = date('2000').slice(4).replace('-', '--'); break;
    case 14: value = `P${int()}Y${int()}M${int()}D`; break;
    default: throw new Error('Unsupported time layout');
  }
  requireValid(i === data.length);
  return { type: 'java.time.' + names[tag], value };
}
