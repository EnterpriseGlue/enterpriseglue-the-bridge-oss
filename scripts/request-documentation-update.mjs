import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { appendFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'

const repository = 'EnterpriseGlue/enterpriseglue-the-bridge-oss'
export async function requestDocumentationUpdate({ tag, env = process.env, execute = execFileSync } = {}) {
  const read = path => JSON.parse(execute('gh', ['api', `repos/${repository}/${path}`], {
    encoding: 'utf8', timeout: 30000, maxBuffer: 2 * 1024 * 1024, env: { ...env, GH_TOKEN: env.GH_TOKEN } }))
  if (tag) assert.match(tag, /^v\d+\.\d+\.\d+$/)
  const release = read(tag ? `releases/tags/${tag}` : 'releases/latest')
  assert.equal(release.draft, false); assert.equal(release.prerelease, false); assert.ok(release.published_at)
  tag = release.tag_name; assert.match(tag, /^v\d+\.\d+\.\d+$/)
  const source = read(`commits/${tag}`).sha; assert.match(source, /^[0-9a-f]{40}$/)
  const file = read(`contents/docs/releases/${tag}.md?ref=${source}`)
  assert.equal(file.encoding, 'base64')
  const notes = Buffer.from(file.content, 'base64').toString('utf8')
  assert.equal(release.body.trim(), notes.trim(), 'GitHub release notes must match the existing canonical Markdown before documentation intake.')
  return { release_tag: tag, source_commit: source,
    notes_sha256: createHash('sha256').update(notes).digest('hex') }
}

if (import.meta.url === pathToFileURL(resolve(process.argv[1] || '')).href) {
  const receipt = await requestDocumentationUpdate({tag: process.env.DOCUMENTATION_RELEASE_TAG || undefined})
  const json = JSON.stringify(receipt, null, 2)
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, 'Verified public release metadata for documentation consumers.\n\n```json\n' + json + '\n```\n')
  }
  console.log(json)
}
