import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import test from 'node:test'
import { readPublicationApi } from './release-publication-approval.mjs'
import './release-publication-record.test.mjs'
import './release-publication-frontend-guard.test.mjs'
import { detailedNotesMarker, resolveReleasePublication, validateReleasePublicationApproval, isPublicationRepairPath } from './lib/release-publication-policy.mjs'

const sha = 'a'.repeat(40)
const repository = 'EnterpriseGlue/enterpriseglue-the-bridge-oss'
const approvedInputs = { publish_release: true, source_ref: sha, release_tag: 'v0.30.0', release_pr: '900', required_prs: '[551,554]' }
const publicationContext = { eventName: 'workflow_dispatch', ref: 'refs/heads/main', sha,
  commitMessage: 'chore(main)!: release 0.30.0', manifestVersion: '0.30.0', latestTag: 'v0.29.3', inputs: approvedInputs }

test('the publisher static-contract checker is a narrow publication-control repair path, without admitting scanner or payload changes',()=>{
  assert.equal(isPublicationRepairPath('scripts/check-plugin-toolchain-release-policy.mjs'),true)
  assert.equal(isPublicationRepairPath('scripts/frontend-dependency-boundary.test.mjs'),true)
  for(const path of ['scripts/check-plugin-toolchain-release-policy.mjs.backup','scripts/frontend-dependency-boundary.mjs','scripts/check-plugin-platform-production-images.sh','backend/Dockerfile.prod','frontend/src/main.tsx','pnpm-lock.yaml','.trivyignore','packages/backend-host/package.json'])assert.equal(isPublicationRepairPath(path),false,path)
})

test('closed-PR history retains every page and pending-release field without retrieving PR bodies', () => {
  const pending = { number: 900, merged_at: '2026-10-09', merge_commit_sha: sha, head: { ref: 'release-please--branches--main' },
    labels: [{ name: 'autorelease: pending' }] }
  const pages = [Array.from({length: 100}, (_, number) => ({number, merged_at: null, head: {}, labels: []})), [pending]]
  let requests = 0
  const result = readPublicationApi(`repos/${repository}/pulls?state=closed&per_page=100`, { execute(command, args) {
    assert.equal(command, 'gh')
    assert.ok(!args.includes('--paginate') && !args.includes('--slurp'), 'Each projected response is bounded independently.')
    assert.equal(args[args.indexOf('--jq') + 1],
      'map({number, merged_at, merge_commit_sha, head: {ref: .head.ref}, labels: [.labels[] | {name}]})')
    assert.ok(args.at(-1).endsWith(`&page=${requests + 1}`))
    return JSON.stringify(pages[requests++])
  } })
  assert.deepEqual(result, pages)
  assert.equal(requests, 2)
})

test('publication metadata larger than the default subprocess buffer is read completely', () => {
  const body = 'x'.repeat(2 * 1024 * 1024)
  const pages = readPublicationApi(`repos/${repository}/issues/900/comments`, { execute(command, args, options) {
    assert.equal(command, 'gh')
    assert.ok(args.includes('--slurp'))
    return execFileSync(process.execPath, ['-e', 'process.stdout.write(JSON.stringify([[{body:"x".repeat(2*1024*1024)}]]))'], options)
  } })
  assert.equal(pages[0][0].body, body)
})

test('publisher observation reads a bounded recent-run page without downloading complete workflow history', () => {
  const page={workflow_runs:[{id:1,status:'completed'}]}
  const result=readPublicationApi(`repos/${repository}/actions/workflows/docker-images.yml/runs?per_page=100`,{
    paginate:false,execute(command,args){assert.equal(command,'gh');assert.ok(!args.includes('--paginate'));return JSON.stringify(page)},
  })
  assert.deepEqual(result,[page])
})

test('failed or malformed publication API responses fail closed with endpoint diagnostics', () => {
  const endpoint = `repos/${repository}/pulls/900`
  for (const execute of [() => 'truncated JSON', () => { throw Object.assign(new Error('private response'), { code: 'ENOBUFS' }) }]) {
    assert.throws(() => readPublicationApi(endpoint, { execute }), error => {
      assert.ok(error.message.includes(endpoint))
      assert.ok(!error.message.includes('private response'))
      return true
    })
  }
})

test('missing or malformed closed-PR pages cannot silently become an empty history', () => {
  const endpoint = `repos/${repository}/pulls?state=closed&per_page=100`
  for (const response of ['', '\n', '{}\n', 'null\n']) {
    assert.throws(() => readPublicationApi(endpoint, { execute: () => response }), /Could not read publication metadata/)
  }
  assert.deepEqual(readPublicationApi(endpoint, { execute: () => '[]\n' }), [[]])
})

for (const eventName of ['push', 'schedule', 'workflow_run', 'pull_request']) {
  test(`${eventName} cannot publish even when the main commit is a release merge`, () => {
    const held = resolveReleasePublication({ ...publicationContext, eventName, inputs: {} })
    assert.equal(held.shouldPublish, false)
    assert.equal(held.shouldPrepare, false)
    assert.equal(held.mode, 'await-publication')
    assert.throws(() => resolveReleasePublication({ ...publicationContext, eventName }), /Automatic events cannot authorize/)
  })
}

test('ordinary merged code updates one pending release PR without publishing', () => {
  const result = resolveReleasePublication({ ...publicationContext, eventName: 'push', manifestVersion: '0.29.3',
    commitMessage: 'fix(runtime): restore upgrades', inputs: {} })
  assert.equal(result.shouldPrepare, true)
  assert.equal(result.shouldPublish, false)
})

test('manual preparation is non-publishing by default and cannot silently accept publication identities', () => {
  assert.equal(resolveReleasePublication({ ...publicationContext, inputs: { publish_release: false } }).shouldPublish, false)
  assert.throws(() => resolveReleasePublication({ ...publicationContext, inputs: { ...approvedInputs, publish_release: false } }), /Publication identity requires/)
  assert.throws(() => resolveReleasePublication({ ...publicationContext, inputs: { ...approvedInputs, publish_release: 'yes' } }), /must be a boolean/)
})

test('an explicit dispatch binds one release identity and a multi-PR batch', () => {
  const result = resolveReleasePublication(publicationContext)
  assert.equal(result.shouldPublish, true)
  assert.equal(result.shouldPrepare, false)
  assert.deepEqual(result.requiredPRs, [551, 554])
  assert.equal(result.sourceRef, sha)
})

test('every approved publication requires the Oracle Thick-mode image', () => {
  assert.equal(resolveReleasePublication(publicationContext).publishOracleImage, true)
  for (const publish_oracle_image of [true, 'true', '']) {
    const inputs = { ...approvedInputs, publish_oracle_image }
    assert.equal(resolveReleasePublication({ ...publicationContext, inputs }).publishOracleImage, true)
  }
  for (const publish_oracle_image of [false, 'false']) {
    const inputs = { ...approvedInputs, publish_oracle_image }
    assert.throws(() => resolveReleasePublication({ ...publicationContext, inputs }), /Oracle Thick-mode publication is required/)
  }
  assert.throws(() => resolveReleasePublication({ ...publicationContext, inputs: { ...approvedInputs, publish_oracle_image: 'yes' } }),
    /publish_oracle_image must be a boolean/)
})

test('the Oracle GitHub dispatch default grants no publication authority on its own', () => {
  const inputs = { publish_release: 'false', publish_oracle_image: 'true' }
  const preparation = resolveReleasePublication({ ...publicationContext, inputs, manifestVersion: '0.29.3', commitMessage: 'fix: prepare release' })
  assert.equal(preparation.shouldPrepare, true)
  assert.equal(preparation.shouldPublish, false)
  assert.notEqual(preparation.publishOracleImage, true)

  const replacement = resolveReleasePublication({ ...publicationContext, inputs: {
    ...inputs, prepare_replacement: 'true', source_ref: sha, release_tag: 'v0.30.0', release_pr: '900',
  } })
  assert.equal(replacement.prepareReplacement, true)
  assert.equal(replacement.shouldPublish, false)
  assert.notEqual(replacement.publishOracleImage, true)

  assert.throws(() => resolveReleasePublication({ ...publicationContext, eventName: 'push',
    inputs: { ...approvedInputs, publish_oracle_image: 'true' } }),
    /Automatic events cannot authorize/)
})

test('unsigned identity recovery requires an explicit publication and a closed original run number',()=>{
  assert.equal(resolveReleasePublication({...publicationContext,inputs:{...approvedInputs,identity_signature_recovery_run:'123'}}).shouldPublish,true)
  for(const value of ['-1','0','123/zip','1\n2','x'.repeat(100)])
    assert.throws(()=>resolveReleasePublication({...publicationContext,inputs:{...approvedInputs,identity_signature_recovery_run:value}}))
  assert.throws(()=>resolveReleasePublication({...publicationContext,inputs:{identity_signature_recovery_run:'123'}}))
})

test('an unpublished reserved version can prepare a replacement only through an explicit protected dispatch', () => {
  const inputs={publish_release:false,prepare_replacement:true,source_ref:sha,release_tag:'v0.30.0',release_pr:'900'}
  const result=resolveReleasePublication({...publicationContext,commitMessage:'fix: patch candidate content',inputs})
  assert.equal(result.shouldPublish,false)
  assert.equal(result.shouldPrepare,true)
  assert.equal(result.mode,'prepare-replacement')
  assert.equal(result.releaseTag,'v0.30.0')
  assert.throws(()=>resolveReleasePublication({...publicationContext,eventName:'push',inputs}),/Only an explicit dispatch/)
  assert.throws(()=>resolveReleasePublication({...publicationContext,latestTag:'v0.30.0',inputs}),/has not been published/)
  assert.throws(()=>resolveReleasePublication({...publicationContext,inputs:{...inputs,publish_release:true}}),/separate operations/)
  assert.throws(()=>resolveReleasePublication({...publicationContext,inputs:{...inputs,source_ref:'b'.repeat(40)}}),/current protected source/)
})

for (const [name, change, error] of [
  ['source drift', { source_ref: 'b'.repeat(40) }, /Approved source_ref/],
  ['wrong tag', { release_tag: 'v0.31.0' }, /must agree/],
  ['missing release PR', { release_pr: '' }, /PR number/],
  ['empty batch', { required_prs: '[]' }, /non-empty/],
  ['duplicate PR', { required_prs: '[551,551]' }, /unique/],
  ['release PR in code batch', { required_prs: '[900]' }, /exclude/],
  ['invalid batch JSON', { required_prs: '551,554' }, /JSON array/],
]) {
  test(`publication rejects ${name}`, () => assert.throws(() => resolveReleasePublication({ ...publicationContext,
    inputs: { ...approvedInputs, ...change } }), error))
}

test('publication rejects an unprotected branch and an ordinary code commit', () => {
  assert.throws(() => resolveReleasePublication({ ...publicationContext, ref: 'refs/heads/fix/example' }), /protected main/)
  assert.throws(() => resolveReleasePublication({ ...publicationContext, commitMessage: 'fix: ordinary code' }), /must agree/)
})

function approvalFixture() {
  const releaseDocument = '---\ndoc_class: technical\n---\n\n# EnterpriseGlue v0.30.0 Release Notes\n\nBoth fixes and upgrade instructions.\n'
  const base = { ref: 'main', repo: { full_name: repository } }
  return { approval: resolveReleasePublication(publicationContext), repository,
    releasePR: { number: 900, state: 'closed', merged: true, merge_commit_sha: sha,
      title: 'chore(main): release 0.30.0', base, head: { ref: 'release-please--branches--main', repo: { full_name: repository } } },
    codePRs: [551, 554].map(number => ({ number, state: 'closed', merged: true, base, merge_commit_sha: 'b'.repeat(40) })),
    includedPRs: new Set([551, 554]), releaseDocument,
    managedComments: [`${detailedNotesMarker}\n\n${releaseDocument}`] }
}

test('the complete merged batch and exact generated managed document are accepted', () => {
  const fixture = approvalFixture()
  assert.equal(validateReleasePublicationApproval(fixture), fixture.approval)
})

for (const [name, mutate, error] of [
  ['unmerged code PR', f => { f.codePRs[0].merged = false }, /not merged/],
  ['missing required PR', f => { f.includedPRs.delete(554) }, /absent/],
  ['release source drift', f => { f.releasePR.merge_commit_sha = 'c'.repeat(40) }, /merge identity/],
  ['foreign release PR', f => { f.releasePR.head.repo.full_name = 'other/repository' }, /repository-owned/],
  ['wrong release version', f => { f.releasePR.title = 'chore(main): release 0.31.0' }, /approved version/],
  ['stale release comment', f => { f.managedComments[0] += '\nStale extra text.' }, /match.*exactly/],
  ['duplicate managed comments', f => { f.managedComments.push(f.managedComments[0]) }, /match.*exactly/],
  ['wrong document version', f => { f.releaseDocument = f.releaseDocument.replace('v0.30.0', 'v0.31.0') }, /document/],
]) {
  test(`batch approval rejects ${name}`, () => {
    const fixture = approvalFixture()
    mutate(fixture)
    assert.throws(() => validateReleasePublicationApproval(fixture), error)
  })
}

function githubScript(file, stepName) {
  const source = readFileSync(new URL(`../.github/workflows/${file}`, import.meta.url), 'utf8')
  const start = source.indexOf(`      - name: ${stepName}\n`)
  assert.ok(start >= 0, stepName)
  const next = source.indexOf('\n      - name:', start + 1)
  const step = source.slice(start, next < 0 ? undefined : next)
  const scriptStart = step.indexOf('          script: |\n')
  assert.ok(scriptStart >= 0)
  return step.slice(scriptStart + '          script: |\n'.length).split('\n')
    .filter(line => line.startsWith('            ') || line === '').map(line => line.slice(12)).join('\n')
}

async function eligibility(file, stepName, pull) {
  const outputs = {}
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor
  await new AsyncFunction('context', 'core', 'process', githubScript(file, stepName))(
    { payload: { repository: { id: 1 }, pull_request: {
      state: 'open', ...pull, head: { repo: { id: 1 }, ...pull.head },
    } } }, { setOutput: (key, value) => { outputs[key] = value }, notice() {} },
    { env: { AI_AUTOPILOT_ENABLED: 'true', RELEASE_AUTOPILOT_ENABLED: 'true', ALLOWED_AUTHOR: 'haryselman' } },
  )
  return outputs.should_enable
}

test('actual autopilot and label workflows reject release PRs even with legacy flags enabled', async () => {
  const release = { number: 900, draft: false, user: { login: 'haryselman' }, head: { ref: 'release-please--branches--main' },
    title: 'chore(main): release 0.30.0', labels: [{ name: 'auto-merge' }, { name: 'release:fix' }] }
  assert.equal(await eligibility('release-autopilot-reusable.yml', 'Evaluate autopilot eligibility', release), 'false')
  assert.equal(await eligibility('auto-merge-label.yml', 'Check auto-merge label', release), 'false')
  const renamed = { ...release, head: { ref: 'other-name' }, labels: [...release.labels, { name: 'autorelease: pending' }] }
  assert.equal(await eligibility('release-autopilot-reusable.yml', 'Evaluate autopilot eligibility', renamed), 'false')
  assert.equal(await eligibility('auto-merge-label.yml', 'Check auto-merge label', renamed), 'false')
})

test('authorized code PR auto-merge remains available', async () => {
  const code = { number: 901, draft: false, user: { login: 'haryselman' }, head: { ref: 'fix/example' },
    title: 'fix: example', labels: [{ name: 'auto-merge' }, { name: 'release:fix' }] }
  assert.equal(await eligibility('release-autopilot-reusable.yml', 'Evaluate autopilot eligibility', code), 'true')
  assert.equal(await eligibility('auto-merge-label.yml', 'Check auto-merge label', code), 'true')
})

test('both merge paths reject drafts, forks, missing origins and Dependabot lookalikes', async () => {
  const change = { number: 902, draft: false, user: { login: 'dependabot[bot]' }, head: { ref: 'deps' },
    title: 'build: bump aquasecurity/setup-trivy', labels: [{ name: 'auto-merge' }, { name: 'release:internal' }] }
  for (const [file, step] of [
    ['release-autopilot-reusable.yml', 'Evaluate autopilot eligibility'],
    ['auto-merge-label.yml', 'Check auto-merge label'],
  ]) {
    assert.equal(await eligibility(file, step, change), 'true')
    for (const override of [
      { draft: true }, { state: 'closed' }, { head: { ref: 'deps', repo: { id: 2 } } },
      { head: { ref: 'deps', repo: null } }, { user: { login: 'dependabot-helper' } },
    ]) {
      assert.equal(await eligibility(file, step, { ...change, ...override }), 'false', file)
    }
  }
})

test('actual publication verification accepts only the approved tag source', async () => {
  const script = githubScript('release-please.yml', 'Verify release exists for merged release commit')
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor
  const execute = async tagSha => new AsyncFunction('context', 'core', 'process', 'github', script)(
    { repo: { owner: 'EnterpriseGlue', repo: 'enterpriseglue-the-bridge-oss' } },
    { notice() {}, setFailed(message) { throw new Error(message) } },
    { env: { APPROVED_SOURCE_REF: sha, APPROVED_RELEASE_TAG: 'v0.30.0' } },
    { rest: { git: { async getRef(input) { assert.equal(input.ref, 'tags/v0.30.0'); return { data: { object: { type: 'commit', sha: tagSha } } } } },
      repos: { async getReleaseByTag(input) { assert.equal(input.tag, 'v0.30.0'); return { data: {} } } } } },
  )
  await execute(sha)
  await assert.rejects(execute('b'.repeat(40)), /does not identify approved source/)
})

test('Oracle handoff is gated by approved selection and successful release notes publication', () => {
  const workflow = readFileSync(new URL('../.github/workflows/release-please.yml', import.meta.url), 'utf8')
  assert.match(workflow, /publish_release:\n[^\n]+\n        type: boolean\n        default: false/)
  assert.doesNotMatch(workflow, /^      publish_oracle_image:/m)
  assert.match(workflow, /oracle_image_ready: .*steps\.publication\.outputs\.publish_oracle_image == 'true' && steps\.publish_notes\.outcome == 'success'/)
  assert.match(workflow, /oracle-image:[\s\S]*?needs: release-please\n    if: .*github\.event_name == 'workflow_dispatch'.*needs\.release-please\.outputs\.oracle_image_ready == 'true'/)
  assert.match(workflow, /oracle-image:[\s\S]*?permissions:\n      actions: write/)
  assert.doesNotMatch(workflow.slice(0, workflow.indexOf('\n  oracle-image:')), /actions: write/)
  const verified = workflow.indexOf('      - name: Verify release exists for merged release commit')
  assert.ok(verified > 0 && verified < workflow.indexOf('        id: publish_notes'))
})

async function runOracleHandoff({ runs = [], sourceRef = sha, response = { workflow_run_id: 456 } } = {}) {
  const requests = [], summaries = []
  const listWorkflowRuns = () => {}
  const summary = { addHeading() { return this }, addRaw(value) { summaries.push(value); return this }, async write() {} }
  const script = githubScript('release-please.yml', 'Queue Oracle publisher for the verified release')
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor
  await new AsyncFunction('context', 'core', 'process', 'github', script)(
    { repo: { owner: 'EnterpriseGlue', repo: 'enterpriseglue-the-bridge-oss' } },
    { summary, setFailed(message) { throw new Error(message) } },
    { env: { SOURCE_REF: sourceRef, RELEASE_TAG: 'v0.30.0', GITHUB_SERVER_URL: 'https://github.com' } },
    { rest: { actions: { listWorkflowRuns } },
      async paginate(method, options) {
        assert.equal(method, listWorkflowRuns)
        assert.equal(options.workflow_id, 'oracle-image-release.yml')
        assert.equal(options.branch, 'main')
        assert.equal(options.event, 'workflow_dispatch')
        return runs
      },
      async request(route, options) { requests.push({ route, options }); return { data: response } } },
  )
  return { requests, summaries }
}

test('Oracle handoff dispatches the exact tagged source and reports the queued run', async () => {
  const { requests, summaries } = await runOracleHandoff({ runs: [
    { id: 1, display_title: `Oracle image / v0.30.0 / ${'b'.repeat(40)}`, head_repository: { full_name: repository } },
    { id: 2, display_title: `Oracle image / v0.30.0 / ${sha}`, head_repository: { full_name: 'other/repository' } },
  ] })
  assert.deepEqual(requests, [{
    route: 'POST /repos/{owner}/{repo}/actions/workflows/{workflow_id}/dispatches',
    options: { owner: 'EnterpriseGlue', repo: 'enterpriseglue-the-bridge-oss', workflow_id: 'oracle-image-release.yml',
      ref: 'main', inputs: { source_ref: sha, release_tag: 'v0.30.0' }, headers: { 'X-GitHub-Api-Version': '2026-03-10' } },
  }])
  assert.match(summaries[0], /\/actions\/runs\/456\) · queued/)
})

test('Oracle handoff retries link to the existing run and surface failures without re-dispatching', async () => {
  const existing = { id: 123, display_title: `Oracle image / v0.30.0 / ${sha}`,
    head_repository: { full_name: repository }, status: 'in_progress', conclusion: null }
  const { requests, summaries } = await runOracleHandoff({ runs: [existing] })
  assert.deepEqual(requests, [])
  assert.match(summaries[0], /\/actions\/runs\/123\) · in_progress/)
  await assert.rejects(runOracleHandoff({ runs: [{ ...existing, status: 'completed', conclusion: 'failure' }] }),
    /Oracle publisher completed with failure/)
})

test('Oracle handoff rejects mutable releases and dispatch responses without a run ID', async () => {
  await assert.rejects(runOracleHandoff({ sourceRef: 'main' }), /verified release tag and source SHA/)
  await assert.rejects(runOracleHandoff({ response: {} }), /did not return an Oracle publisher run ID/)
})

test('only same-repository release branches receive the Release Please pending label', async () => {
  const script = githubScript('pr-release-labeler.yml', 'Ensure baseline release label exists')
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor
  for (const id of [1, 2]) {
    const pull = { number: 903, head: { ref: 'release-please--branches--main', repo: { id } },
      title: 'chore(main): release 0.30.0', labels: [] }
    const labels = []
    await new AsyncFunction('context', 'core', 'github', script)(
      { repo: {}, payload: { repository: { id: 1 }, pull_request: pull } }, { notice() {} },
      { paginate: async () => [], rest: {
        pulls: { get: async () => ({ data: pull }) },
        issues: { async getLabel() {}, async addLabels(input) { labels.push(...input.labels) } },
      } },
    )
    assert.deepEqual(labels, id === 1 ? ['autorelease: pending', 'release:internal'] : ['release:internal'])
  }
})
