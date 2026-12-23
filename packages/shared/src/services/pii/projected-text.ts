// In-memory provenance from a decoder. Never infer it from a field name,
// type declaration, wire metadata or a timestamp-shaped user string.
// Bind to one owner, key and exact value so copies and edits fail closed.
const classes = new WeakMap<object, string>();
const clocks = new WeakMap<object, Map<string, string>>();

export function recordJavaClass(metadata: { className?: string }) {
  if (metadata.className) classes.set(metadata, metadata.className);
}

export function isJavaClass(owner: object, key: string, text: unknown): boolean {
  return key === 'className' && typeof text === 'string' && classes.get(owner) === text;
}

export function recordClock(owner: object, key: string, text: string) {
  let fields = clocks.get(owner);
  if (!fields) {
    fields = new Map();
    clocks.set(owner, fields);
  }
  fields.set(key, text);
}

export function isClock(owner: object, key: string, text: string): boolean {
  return clocks.get(owner)?.get(key) === text;
}
