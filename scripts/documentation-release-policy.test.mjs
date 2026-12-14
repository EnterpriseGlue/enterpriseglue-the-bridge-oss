import assert from 'node:assert/strict'
import test from 'node:test'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { validateDocumentationImpact } from './lib/documentation-release-policy.mjs'
import { requestDocumentationUpdate } from './request-documentation-update.mjs'

const sha = 'a'.repeat(40)
const notes = '# Existing canonical release notes\n'
const fixture = ({mismatch = false} = {}) => {
  let dispatches = 0
  return { get dispatches() {return dispatches}, execute(command, args) {
    assert.equal(command, 'gh')
    if (args.includes('POST')) { dispatches++; throw Error('A read-only receipt cannot make requests to other workflows') }
    assert.ok(args[1].startsWith('repos/EnterpriseGlue/enterpriseglue-the-bridge-oss/'))
    if (args[1].includes('/releases/') && !args[1].includes('/contents/')) return JSON.stringify({draft:false,prerelease:false,published_at:'2026-10-22',tag_name:'v0.33.0',body:mismatch?'different':notes})
    if (args[1].includes('/commits/')) return JSON.stringify({sha})
    return JSON.stringify({encoding:'base64',content:Buffer.from(notes).toString('base64')})
  } }
}
test('documentation impact requires an owner and explicit affected pages or a no-impact reason', () => {
  validateDocumentationImpact({impact:'required',owner:'identity-maintainers',pages:['configure-sso']})
  validateDocumentationImpact({impact:'none',owner:'release-maintainers',pages:[],reason:'No customer task or runtime contract changes.'})
  for(const value of [undefined,{impact:'required',owner:'unassigned',pages:['sso']},{impact:'required',owner:'owner',pages:[]},{impact:'none',owner:'owner',pages:[]}]) assert.throws(()=>validateDocumentationImpact(value))
})
test('receipts pin canonical Markdown without private credentials or cross-repository writes', async () => {
  for (const tag of [undefined, 'v0.33.0']) {
    const f=fixture()
    assert.deepEqual(await requestDocumentationUpdate({tag,execute:f.execute,env:{}}),{
      release_tag:'v0.33.0',source_commit:sha,notes_sha256:createHash('sha256').update(notes).digest('hex')})
    assert.equal(f.dispatches,0)
  }
  const workflow=readFileSync(new URL('../.github/workflows/documentation-release-handoff.yml',import.meta.url),'utf8')
  assert.doesNotMatch(workflow,/secrets\.|actions: write|dispatches/)
})
test('unpublished inputs, changed notes and invalid tags cannot produce a receipt',async()=>{
  const f=fixture({mismatch:true})
  await assert.rejects(requestDocumentationUpdate({execute:f.execute}),/canonical Markdown/)
  await assert.rejects(requestDocumentationUpdate({tag:'main',execute:f.execute}))
  await assert.rejects(requestDocumentationUpdate({execute:()=>JSON.stringify({draft:true})}))
  assert.equal(f.dispatches,0)
})
test('OSS authorization, recovery and aggregate jobs do not depend on customer documentation', () => {
  for(const name of ['release-please.yml','release-publication-reconcile.yml']) {
    const source=readFileSync(new URL('../.github/workflows/'+name,import.meta.url),'utf8')
    assert.ok(!source.includes('DOCUMENTATION_'));assert.ok(!source.includes('documentation_run_id'))
  }
  const approval=readFileSync(new URL('./release-publication-approval.mjs',import.meta.url),'utf8')
  assert.ok(!approval.includes('documentationEvidence'))
  const ci=readFileSync(new URL('../.github/workflows/ci.yml',import.meta.url),'utf8')
  assert.ok(!ci.includes('documentation-release-handoff'))
})
