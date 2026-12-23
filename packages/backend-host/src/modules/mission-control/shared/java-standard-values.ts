// Format only fields that are present in the stream. Never resolve a supplied
// locale, time zone, URI or application class against the host environment.
type Fields = Record<string, unknown>;

function valid(test: unknown): asserts test {
  if (!test) throw new RangeError('Invalid Java value');
}

export function sqlTemporal(name: string, instant: string, nanos: unknown) {
  // The SQL Date and Time descriptors do not contain the producer's zone.
  if (name === 'java.sql.Date') return instant.split('T')[0];
  if (name === 'java.sql.Time') return instant.split('T')[1].replace(/\.000Z$/, '').replace(/Z$/, '');
  valid(typeof nanos === 'number' && Number.isInteger(nanos) && nanos >= 0 && nanos < 1e9);
  return instant.split('.')[0] + '.' + String(nanos).padStart(9, '0') + 'Z';
}

function xmlCalendar(f: Fields) {
  // DatatypeConstants.FIELD_UNDEFINED denotes an absent component, not zero.
  const absent = -2147483648;
  const part = (n: unknown, min: number, max: number) => {
    valid(typeof n === 'number' && Number.isInteger(n) && n >= min && n <= max);
    return String(n).padStart(2, '0');
  };
  valid(f.eon == null && typeof f.year === 'number' && f.year !== 0);
  const year = f.year === absent ? '' : (f.year < 0 ? '-' : '') + String(Math.abs(f.year)).padStart(4, '0');
  const month = f.month === absent ? '' : part(f.month, 1, 12);
  const day = f.day === absent ? '' : part(f.day, 1, 31);
  valid(!year || month || !day);
  let text = year;
  if (month) text += (year ? '-' : '--') + month;
  if (day) text += (month ? '-' : '---') + day;
  if (f.hour !== absent) {
    valid(!text || (year && month && day));
    text += (text ? 'T' : '') + part(f.hour, 0, 24) + ':' + part(f.minute, 0, 59) + ':' + part(f.second, 0, 60);
    if (f.fractionalSecond != null) {
      valid(typeof f.fractionalSecond === 'string' && /^0(?:\.\d+)?$/.test(f.fractionalSecond));
      text += f.fractionalSecond.slice(1);
    }
  } else valid(f.minute === absent && f.second === absent && f.fractionalSecond == null);
  valid(text);
  if (f.timezone !== absent) {
    valid(typeof f.timezone === 'number' && Math.abs(f.timezone) <= 840);
    const minutes = Math.abs(f.timezone);
    text += minutes === 0 ? 'Z' : (f.timezone < 0 ? '-' : '+')
      + part(Math.floor(minutes / 60), 0, 14) + ':' + part(minutes % 60, 0, 59);
  }
  return text;
}

export function standardValue(name: string, fields: Fields): unknown {
  switch (name) {
    case 'java.util.Collections$EmptyList':
    case 'java.util.Collections$EmptySet': return [];
    case 'java.util.Collections$EmptyMap': return Object.create(null);
    case 'java.util.Collections$SingletonList':
    case 'java.util.Collections$SingletonSet':
      valid(Object.prototype.hasOwnProperty.call(fields, 'element'));
      return [fields.element];
    case 'java.util.Arrays$ArrayList':
      valid(Array.isArray(fields.a));
      return fields.a;
    case 'java.util.Collections$UnmodifiableCollection':
    case 'java.util.Collections$UnmodifiableList':
    case 'java.util.Collections$UnmodifiableSet':
    case 'java.util.Collections$UnmodifiableSortedSet':
    case 'java.util.Collections$UnmodifiableNavigableSet':
    case 'java.util.Collections$SynchronizedCollection':
    case 'java.util.Collections$SynchronizedList':
    case 'java.util.Collections$SynchronizedSet':
    case 'java.util.Collections$SynchronizedSortedSet':
    case 'java.util.Collections$SynchronizedNavigableSet':
      valid(fields.c != null);
      return fields.c;
    case 'java.util.Collections$UnmodifiableMap':
    case 'java.util.Collections$UnmodifiableSortedMap':
    case 'java.util.Collections$UnmodifiableNavigableMap':
    case 'java.util.Collections$SynchronizedMap':
    case 'java.util.Collections$SynchronizedSortedMap':
    case 'java.util.Collections$SynchronizedNavigableMap':
      valid(fields.m != null);
      return fields.m;
    case 'java.util.EnumSet$SerializationProxy':
      valid(Array.isArray(fields.elements) && fields.elements.every(e => typeof e === 'string'));
      return fields.elements;
    case 'java.util.concurrent.atomic.AtomicInteger':
    case 'java.util.concurrent.atomic.AtomicLong':
    case 'java.util.concurrent.atomic.AtomicReference':
      valid(Object.prototype.hasOwnProperty.call(fields, 'value'));
      return fields.value;
    case 'java.util.concurrent.atomic.AtomicBoolean':
      valid(fields.value === 0 || fields.value === 1);
      return !!fields.value;
    case 'java.util.Currency':
      valid(typeof fields.currencyCode === 'string');
      return fields.currencyCode;
    case 'com.sun.org.apache.xerces.internal.jaxp.datatype.XMLGregorianCalendarImpl':
      return xmlCalendar(fields);
    default: return undefined;
  }
}
