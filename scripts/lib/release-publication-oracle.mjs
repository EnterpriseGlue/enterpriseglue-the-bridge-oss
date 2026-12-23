import assert from 'node:assert/strict'

const publisher = 'oracle-image-release.yml'
const image = 'ghcr.io/enterpriseglue/enterpriseglue-the-bridge-oss-backend-oracle'
const predicateType = 'https://enterpriseglue.ai/attestations/oracle-image-publication/v1'
const digestPattern = /^sha256:[a-f0-9]{64}$/

// Oracle is qualified after the GitHub release. Its image cannot be identified
// by the earlier candidate, so bind the signed receipt to the exact publisher.
export function observeOracle({ source, tag, repository, api, command }) {
  const title = `Oracle image / ${tag} / ${source}`
  const runs = api(`actions/workflows/${publisher}/runs?branch=main&event=workflow_dispatch&per_page=100`).workflow_runs
  const run = runs.filter(item => item.display_title === title).sort((a, b) => b.id - a.id)[0]
  if (!run) return { status: 'missing' }
  assert.equal(run.path, '.github/workflows/' + publisher)
  assert.equal(run.event, 'workflow_dispatch')
  assert.equal(run.head_branch, 'main')
  assert.equal(run.repository?.full_name, repository)
  assert.equal(run.head_repository?.full_name, repository)
  assert.match(run.head_sha, /^[0-9a-f]{40}$/)
  const info = { runId: run.id, url: run.html_url, controlRef: run.head_sha }
  if (run.status !== 'completed') return { ...info, status: 'pending' }
  if (run.conclusion !== 'success') return { ...info, status: 'failed', conclusion: run.conclusion }
  const jobs = api('actions/runs/' + run.id + '/jobs?per_page=100').jobs
  const published = jobs.filter(job => job.name === 'publish')
  assert.equal(published.length, 1)
  assert.equal(published[0].conclusion, 'success')
  const digest = command('oras', ['resolve', image + ':' + tag])
  assert.match(digest, digestPattern)
  const subject = image + '@' + digest
  const signer = [
    '--certificate-identity', 'https://github.com/' + repository + '/.github/workflows/' + publisher + '@refs/heads/main',
    '--certificate-oidc-issuer', 'https://token.actions.githubusercontent.com',
    '--certificate-github-workflow-sha', run.head_sha,
  ]
  command('cosign', ['verify', ...signer, subject])
  const attestations = command('cosign', ['verify-attestation', '--type', predicateType, ...signer, subject])
  const receipts = attestations.trim().split('\n').map(line =>
    JSON.parse(Buffer.from(JSON.parse(line).payload, 'base64').toString('utf8')))
  const receipt = receipts.find(statement => statement.predicateType === predicateType &&
    statement.subject.some(entry => entry.digest.sha256 === digest.slice(7)) &&
    statement.predicate.schemaVersion === 'enterpriseglue-oracle-image-publication/v1' &&
    statement.predicate.status === 'published' && statement.predicate.image === image &&
    statement.predicate.digest === digest && statement.predicate.releaseTag === tag &&
    statement.predicate.sourceRevision === source && statement.predicate.controlRevision === run.head_sha)?.predicate
  assert.ok(receipt, 'No signed Oracle receipt matches this release and protected publisher.')
  assert.match(receipt.qualificationRun, /^[1-9][0-9]*$/)
  const manifest = ref => JSON.parse(command('oras', ['manifest', 'fetch', ref]))
  const index = manifest(subject)
  assert.equal(index.manifests.length, 2)
  for (const arch of ['amd64', 'arm64']) {
    const platform = index.manifests.find(m => m.platform?.os === 'linux' && m.platform.architecture === arch)
    assert.ok(platform, 'Oracle image is missing linux/' + arch)
    assert.match(platform.digest, digestPattern)
    assert.match(receipt.imageIds[arch], digestPattern)
    assert.equal(manifest(image + '@' + platform.digest).config.digest, receipt.imageIds[arch])
  }
  return { ...info, status: 'verified', digest, imageIds: receipt.imageIds, qualificationRun: receipt.qualificationRun }
}
