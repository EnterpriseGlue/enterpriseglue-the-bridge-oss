import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { appendFileSync, readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { readPublishedDistribution } from './release-publication-toolchain-receipt.mjs'
import { bundleSha256, postgres, rehearseUpgrade } from './release-upgrade-postgres.mjs'
import { evaluateRepositoryLifecycle, loadRepositoryLifecycle } from '../plugins/enterpriseglue-dev-workflows/scripts/check-repository-lifecycle.mjs'

const repository = 'EnterpriseGlue/enterpriseglue-the-bridge-oss'
const stableTag = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/
const backend = /^ghcr\.io\/enterpriseglue\/enterpriseglue-the-bridge-oss-backend@sha256:[a-f0-9]{64}$/

function validateImage({ releaseTag, sourceRevision, subject }) {
  assert.match(releaseTag, stableTag)
  assert.match(sourceRevision, /^[a-f0-9]{40}$/)
  assert.match(subject, backend)
}

function older(left, right) {
  const from = left.slice(1).split('.').map(BigInt)
  const to = right.slice(1).split('.').map(BigInt)
  const index = from.findIndex((value, i) => value !== to[i])
  return index >= 0 && from[index] < to[index]
}

function validatePair(previous, candidate) {
  validateImage(previous)
  validateImage(candidate)
  assert.match(previous.distributionDigest, /^sha256:[a-f0-9]{64}$/)
  assert.ok(older(previous.releaseTag, candidate.releaseTag), 'Expected an older published stable release')
  assert.notEqual(previous.sourceRevision, candidate.sourceRevision)
  assert.notEqual(previous.subject, candidate.subject)
}

function evidence(previous, candidate) {
  return {
    schemaVersion: 'enterpriseglue-release-upgrade/v1', previous, candidate, postgres, bundleSha256,
    previousApplied: true, upgradeReady: true, restartReady: true, receiptPreserved: true, providerPreserved: true,
  }
}

export function verifyUpgrade(receipt, { readingReceipt = false } = {}) {
  const { upgrade, sourceRevision, releaseTag, subjects } = receipt
  // Reconciliation reads historical signed receipts with today's tooling.
  // Neither creating a receipt nor authorizing publication uses this exception.
  if (readingReceipt && !Object.hasOwn(receipt, 'upgrade') && older(releaseTag, 'v0.48.2')) return
  assert.ok(upgrade?.previous, 'Missing previous-release upgrade evidence')
  const candidate = { sourceRevision, releaseTag, subject: subjects.backend.subject }
  validatePair(upgrade.previous, candidate)
  const expected = evidence(upgrade.previous, candidate)
  if (readingReceipt) {
    // Historical runs retain the fixture and database digests they actually used.
    assert.match(upgrade.bundleSha256, /^[a-f0-9]{64}$/)
    assert.match(upgrade.postgres, /^postgres:[a-z0-9.-]+@sha256:[a-f0-9]{64}$/)
    expected.bundleSha256 = upgrade.bundleSha256
    expected.postgres = upgrade.postgres
  }
  assert.deepEqual(upgrade, expected, 'Incomplete or mismatched upgrade evidence')
}

function github(endpoint) {
  const projection = endpoint.startsWith('commits/') ? '{sha}' : '{tag_name,draft,prerelease,published_at}'
  return JSON.parse(execFileSync('gh', ['api', `repos/${repository}/${endpoint}`, '--jq', projection],
    { encoding: 'utf8', timeout: 30_000 }))
}

function stableRelease(release) {
  assert.ok(release.draft === false && release.prerelease === false && Date.parse(release.published_at),
    'A published stable GitHub release is required')
  assert.match(release.tag_name, stableTag)
  return release.tag_name
}

export async function publishedBaseline({ api = github, distribution = readPublishedDistribution, authorization } = {}) {
  let releaseTag = stableRelease(api('releases/latest'))
  // On a retry after GitHub publication, the authorized target can itself be
  // latest. Never substitute it for its predecessor or accept a different SHA.
  if (authorization && releaseTag === authorization.releaseTag) {
    assert.equal(api(`commits/${releaseTag}`).sha, authorization.sourceRef)
    assert.match(authorization.previousTag, stableTag)
    releaseTag = stableRelease(api(`releases/tags/${authorization.previousTag}`))
    assert.equal(releaseTag, authorization.previousTag)
  }
  const sourceRevision = api(`commits/${releaseTag}`).sha
  const published = await distribution(releaseTag)
  assert.ok(published, 'Missing signed distribution for ' + releaseTag)
  const { digest: distributionDigest, lock } = published
  assert.equal(lock.schemaVersion, 'enterpriseglue-distribution-lock/v1')
  assert.equal(lock.version, releaseTag.slice(1))
  assert.equal(lock.sourceRevision, sourceRevision, 'Published distribution and Git tag disagree')
  const previous = { releaseTag, sourceRevision, subject: lock.application.backend.subject, distributionDigest }
  validateImage(previous)
  return previous
}

function pull(image) {
  execFileSync('docker', ['pull', '--quiet', image], { timeout: 240_000, stdio: 'inherit' })
}

function prepareImages(previous, candidate) {
  for (const { subject, sourceRevision, releaseTag } of [previous, candidate]) {
    pull(subject)
    const labels = JSON.parse(execFileSync('docker', ['image', 'inspect', '--format', '{{json .Config.Labels}}', subject]))
    assert.equal(labels['org.opencontainers.image.revision'], sourceRevision)
    assert.equal(labels['org.opencontainers.image.version'], releaseTag)
  }
  pull(postgres)
}

export async function qualify(previous, candidate, { prepare = prepareImages, rehearse = rehearseUpgrade } = {}) {
  validatePair(previous, candidate)
  prepare(previous, candidate)
  await rehearse(previous.subject, candidate.subject)
  return evidence(previous, candidate)
}

export function checkPublication(receipt, authorization, previous) {
  verifyUpgrade(receipt)
  assert.equal(authorization.previousTag, previous.releaseTag, 'Approved release baseline changed')
  assert.equal(authorization.releaseTag, receipt.releaseTag)
  assert.equal(authorization.sourceRef, receipt.sourceRevision)
  assert.deepEqual(receipt.upgrade.previous, previous, 'Published release changed since upgrade verification')
}

async function main() {
  assert.equal(process.env.GITHUB_REPOSITORY, repository)
  const policy = evaluateRepositoryLifecycle(repository, { operation: 'release', registry: loadRepositoryLifecycle() })
  assert.equal(policy.allowed, true, policy.reason)
  const [command, receiptPath, authorizationPath] = process.argv.slice(2)
  if (command === 'qualify') {
    const { SOURCE_REF: sourceRevision, RELEASE_TAG: releaseTag, BACKEND_REF: subject } = process.env
    const result = await qualify(await publishedBaseline(), { sourceRevision, releaseTag, subject })
    appendFileSync(process.env.GITHUB_OUTPUT, `upgrade=${JSON.stringify(result)}\n`)
  } else if (command === 'canary') {
    const { GITHUB_SHA: sourceRevision, BACKEND_REF: subject } = process.env
    assert.match(sourceRevision, /^[a-f0-9]{40}$/)
    assert.match(subject, /^ghcr\.io\/enterpriseglue\/enterpriseglue-release-canary-backend@sha256:[a-f0-9]{64}$/)
    const previous = await publishedBaseline()
    prepareImages(previous, { sourceRevision, subject, releaseTag: 'canary-' + sourceRevision })
    await rehearseUpgrade(previous.subject, subject)
    // Scratch images can exercise the upgrade but cannot produce release evidence.
    console.log(`Upgrade from ${previous.releaseTag} to the scratch backend passed`)
  } else if (command === 'recheck') {
    const authorization = JSON.parse(readFileSync(authorizationPath))
    checkPublication(JSON.parse(readFileSync(receiptPath)), authorization, await publishedBaseline({ authorization }))
  } else throw new Error('Expected qualify, canary or recheck')
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => { console.error('[release-upgrade]', error.message); process.exitCode = 1 })
}
