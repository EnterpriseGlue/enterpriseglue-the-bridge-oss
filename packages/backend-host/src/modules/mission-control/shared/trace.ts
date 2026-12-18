// Never expose exception messages, SQL, file paths or customer stack frames.
export function sanitizedTrace(raw: unknown, mode: 'summary' | 'full' = 'summary') {
  if (typeof raw !== 'string' || !raw.trim()) return null
  const frames = raw.slice(0, 32000).split('\n').flatMap(line => {
    const frame = /^\s*at ((?:org\.(?:camunda|operaton)\.bpm|java\.util\.concurrent)\.[\w.$]+)\(/.exec(line)
    return frame ? [frame[1].slice(0, 180)] : []
  })
  return ['Exception details redacted', ...(mode === 'full' ? frames : frames.slice(0, 8))]
}
