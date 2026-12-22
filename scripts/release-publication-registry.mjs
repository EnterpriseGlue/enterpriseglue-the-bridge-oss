// One write, then read the exact tag until it exposes the manifest ORAS pushed.
// This file must also run standalone from the protected workflow revision.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'

export function resolveTag(reference, timeout = 30_000) {
  const result = spawnSync('oras', ['resolve', reference], { encoding: 'utf8', timeout })
  if (result.error) throw result.error
  if (result.status !== 0) {
    const missing = `Error response from registry: failed to resolve digest: ${reference}: not found`
    if (result.status === 1 && !result.stdout && result.stderr.trim() === missing) return null
    throw new Error(`Cannot resolve ${reference}. ${result.stderr.trim() || result.signal || result.status}`)
  }
  const digest = result.stdout.trim()
  if (!/^sha256:[a-f0-9]{64}$/.test(digest)) throw new Error(`Invalid registry digest for ${reference}`)
  return digest
}

export async function confirmUpload(reference, manifest, { resolve = resolveTag, pause = sleep, now = Date.now } = {}) {
  const bytes = readFileSync(manifest)
  if (JSON.parse(bytes).schemaVersion !== 2) throw new Error('Invalid exported OCI manifest')
  const expected = 'sha256:' + createHash('sha256').update(bytes).digest('hex')
  const deadline = now() + 30_000
  for (const delay of [0, 1000, 2000, 4000, 8000]) {
    if (now() + delay >= deadline) break
    if (delay) await pause(delay)
    const remaining = deadline - now()
    if (remaining <= 0) break
    const observed = resolve(reference, remaining)
    if (observed === null) continue
    if (observed !== expected) throw new Error(`Conflicting digest for ${reference}. Expected ${expected}, got ${observed}`)
    return expected
  }
  throw new Error(`Uploaded tag ${reference} still missing. Inspect ${expected} before any further write.`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , mode, reference, manifest] = process.argv
  if (mode === 'lookup' && reference && !manifest) {
    console.log(resolveTag(reference) ?? '')
  } else if (mode === 'confirm' && reference && manifest) {
    console.log(await confirmUpload(reference, manifest))
  } else {
    throw new Error('Expected lookup <tag> or confirm <tag> <exported-manifest>')
  }
}
