import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { createReceipt, verifyReceipt } from './release-candidate-receipt.mjs'
import { checkPublication, publishedBaseline, qualify } from './release-upgrade.mjs'
import { bundleSha256, postgres, rehearseUpgrade, verifyState } from './release-upgrade-postgres.mjs'

const sourceRevision = '1'.repeat(40)
const releaseTag = 'v0.48.2'
const digest = `sha256:${'a'.repeat(64)}`
const image = 'ghcr.io/enterpriseglue/enterpriseglue-the-bridge-oss-backend@sha256:'
const previous = {
  releaseTag: 'v0.19.9', sourceRevision: '2'.repeat(40),
  subject: image + 'b'.repeat(64), distributionDigest: 'sha256:' + 'c'.repeat(64),
}
const candidate = { releaseTag, sourceRevision, subject: image + 'a'.repeat(64) }
const authorization = { releaseTag, sourceRef: sourceRevision, previousTag: previous.releaseTag }
const upgrade = await qualify(previous, candidate, {
  prepare() {},
  async rehearse(from, to) { assert.deepEqual([from, to], [previous.subject, candidate.subject]) },
})
const subjectArgs = {
  backend: candidate.subject,
  upgrade: JSON.stringify(upgrade),
  frontend: `ghcr.io/enterpriseglue/frontend@${digest}`,
  managedShardBootstrap: `ghcr.io/enterpriseglue/managed-shard-bootstrap@${digest}`,
  pluginInstaller: `ghcr.io/enterpriseglue/plugin-installer@${digest}`,
  pluginManager: `ghcr.io/enterpriseglue/plugin-manager@${digest}`,
  hostChart: `ghcr.io/enterpriseglue/host-chart@${digest}`,
  runtimeChart: `ghcr.io/enterpriseglue/runtime-chart@${digest}`,
  installerRbacChart: `ghcr.io/enterpriseglue/rbac-chart@${digest}`,
  managerChart: `ghcr.io/enterpriseglue/manager-chart@${digest}`,
}

async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'eg-release-candidate-'))
  const artifacts = path.join(root, 'artifacts')
  await mkdir(path.join(artifacts, 'charts'), { recursive: true })
  await mkdir(path.join(artifacts, 'packages', 'plugin'), { recursive: true })
  await mkdir(path.join(artifacts, 'packages', 'host'), { recursive: true })
  await mkdir(path.join(artifacts, 'metadata'), { recursive: true })
  const files = [
    'charts/enterpriseglue-host-0.1.2.tgz',
    'charts/enterpriseglue-plugin-installer-rbac-0.2.6.tgz',
    'charts/enterpriseglue-plugin-manager-0.1.6.tgz',
    'charts/enterpriseglue-plugin-runtime-0.2.6.tgz',
    'packages/plugin/enterpriseglue-enterprise-plugin-api-0.4.0.tgz',
    'packages/plugin/enterpriseglue-plugin-installer-0.2.6.tgz',
    'packages/plugin/enterpriseglue-plugin-manager-0.1.6.tgz',
    'packages/plugin/enterpriseglue-plugin-runtime-0.2.3.tgz',
    'packages/plugin/enterpriseglue-plugin-sdk-0.5.1.tgz',
    'packages/host/enterpriseglue-shared-0.15.3.tgz',
    'packages/host/enterpriseglue-backend-host-0.13.4.tgz',
    'packages/host/enterpriseglue-frontend-host-0.15.4.tgz',
  ]
  await Promise.all(files.map((file) => writeFile(path.join(artifacts, file), `payload:${file}`)))
  await writeFile(
    path.join(artifacts, 'metadata/schema-epoch-manifest.json'),
    await readFile(new URL('../packages/shared/src/schema-epoch-manifest.json', import.meta.url)),
  )
  await writeFile(
    path.join(artifacts, 'metadata/managed-shard-bootstrap-manifest.json'),
    await readFile(new URL('../infra/database/managed-shard-bootstrap-manifest.json', import.meta.url)),
  )
  return { root, artifacts, output: path.join(root, 'release-candidate.json') }
}

test('creates and verifies an exact immutable candidate receipt', async () => {
  const { artifacts, output } = await fixture()
  const args = {
    'source-ref': sourceRevision,
    'release-tag': releaseTag,
    artifacts,
    output,
    ...subjectArgs,
  }
  const created = await createReceipt(args)
  assert.deepEqual(created.upgrade, upgrade)
  checkPublication(created, authorization, previous)
  assert.equal(created.schemaVersion, 'enterpriseglue-release-candidate/v1')
  assert.equal(created.publicationPerformed, false)
  assert.equal(created.artifacts.length, 14)
  assert.equal(created.schemaEpoch.applicationStartupMode, 'verify-only')
  assert.equal(created.schemaEpoch.preflightMode, 'verify-runtime-grant')
  assert.equal(created.schemaEpoch.ownerMigrationMode, 'apply-through-executable')
  assert.deepEqual(created.schemaEpoch.ownerMigrationFrom, {
    through: 1700000000131,
    count: 133,
    sha256: '12d8f4fe707e5f8a320f187979c5546c6b17198477a182c99c4ae3d8448417e1',
    postgresPolicyProfile: 'dual-context-compatibility/v1',
  })
  assert.deepEqual(created.schemaEpoch.ownerMigrationIntermediate, {
    through: 1700000000132,
    count: 134,
    sha256: 'fccc489d5df1c1e98795901b973f632dec2b8f3b71067910f96b6264859e870a',
    postgresPolicyProfile: 'explicit-context/v1',
    name: 'EnforceExplicitPostgresContext1700000000132',
    timestamp: 1700000000132,
  })
  assert.equal(created.schemaEpoch.ownerRuntimeGrant, 'configured-role-release-effects-and-identity/v2')
  assert.equal(created.schemaEpoch.freshDatabase, 'requires-separate-signed-bootstrap')
  assert.equal(created.schemaEpoch.emptyMigrationLedger, 'requires-separate-signed-recovery')
  assert.match(created.schemaEpoch.executableImplementationSha256, /^[0-9a-f]{64}$/)
  assert.equal(created.schemaEpoch.executableImplementationPurpose, 'owner-transition-1700000000131-to-1700000000139-release-effect-journal/v1')
  assert.equal(created.schemaEpoch.releaseEffectInventoryVersion, 'release-effect-inventory.enterpriseglue.io/v1')
  assert.equal(created.schemaEpoch.releaseEffectInventorySha256, 'c35183c2dee4ec8477948fdcd00d8b0b5e10de051d6e5ce9001950e2dac36087')
  assert.deepEqual(created.schemaEpoch.acceptedDatabaseEpochs.map(({ id, through, postgresPolicyProfile }) => ({
    id, through, postgresPolicyProfile,
  })), [
    { id: 'pre-enforcement', through: 1700000000131, postgresPolicyProfile: 'dual-context-compatibility/v1' },
    { id: 'post-enforcement', through: 1700000000132, postgresPolicyProfile: 'explicit-context/v1' },
    { id: 'cloud-email-passkeys', through: 1700000000133, postgresPolicyProfile: 'explicit-context/v1' },
    { id: 'tenant-sso-connections', through: 1700000000134, postgresPolicyProfile: 'explicit-context/v1' },
    { id: 'platform-group-ownership', through: 1700000000135, postgresPolicyProfile: 'explicit-context/v1' },
    { id: 'domain-membership', through: 1700000000136, postgresPolicyProfile: 'explicit-context/v1' },
    { id: 'engine-connection-policy', through: 1700000000138, postgresPolicyProfile: 'explicit-context/v1' },
    { id: 'release-effect-journal', through: 1700000000139, postgresPolicyProfile: 'explicit-context/v1' },
  ])
  assert.deepEqual(created.schemaEpoch.plannedMigration, {
    name: 'AddCloudEmailPasskeys1700000000133', timestamp: 1700000000133,
  })
  assert.equal(created.managedShardBootstrap.enabledByDefault, false)
  assert.equal(created.managedShardBootstrap.id, 'postgres-v0.24.2-exact-0130/v1')
  assert.equal(created.managedShardBootstrap.predecessor.migrationInventory.through, 1700000000130)
  assert.equal(created.managedShardBootstrap.predecessor.migrationInventory.sha256, 'e525e9f9fe8d66498aeea6beb03d6257274de3a38a7b48819de6edccf02ecb16')
  assert.equal(created.managedShardBootstrap.predecessor.postgresPolicyProfile, 'legacy-tenant-context/v1')
  assert.equal(created.managedShardBootstrap.execution.synchronize, 'forbidden')
  assert.deepEqual(await verifyReceipt({
    receipt: output,
    artifacts,
    'source-ref': sourceRevision,
    'release-tag': releaseTag,
  }), created)
})

test('only the published stable release and its matching signed distribution qualify', async () => {
  const release = { tag_name: previous.releaseTag, published_at: '2026-01-01T12:00:00Z', draft: false, prerelease: false }
  const lock = {
    schemaVersion: 'enterpriseglue-distribution-lock/v1', version: previous.releaseTag.slice(1),
    sourceRevision: previous.sourceRevision, application: { backend: { subject: previous.subject } },
  }
  const api = endpoint => {
    if (endpoint === 'releases/latest') return release
    assert.equal(endpoint, 'commits/' + previous.releaseTag)
    return { sha: previous.sourceRevision }
  }
  const distribution = async tag => {
    assert.equal(tag, previous.releaseTag)
    return { digest: previous.distributionDigest, lock }
  }
  assert.deepEqual(await publishedBaseline({ api, distribution }), previous)
  for (const invalid of [{ draft: true }, { prerelease: true }, { tag_name: 'latest' }, { published_at: null }]) {
    await assert.rejects(publishedBaseline({ api: () => ({ ...release, ...invalid }), distribution }))
  }
  await assert.rejects(publishedBaseline({ api, distribution: async () => null }), /Missing signed distribution/)
  await assert.rejects(publishedBaseline({ api, distribution: async () => ({ lock: { ...lock, sourceRevision } }) }), /disagree/)
  const retryApi = endpoint => ({
    'releases/latest': { ...release, tag_name: releaseTag },
    ['commits/' + releaseTag]: { sha: sourceRevision },
    ['releases/tags/' + previous.releaseTag]: release,
    ['commits/' + previous.releaseTag]: { sha: previous.sourceRevision },
  })[endpoint]
  assert.deepEqual(await publishedBaseline({ api: retryApi, distribution, authorization }), previous)
  await assert.rejects(publishedBaseline({ api: retryApi, distribution, authorization: { ...authorization, sourceRef: '3'.repeat(40) } }))
})

test('the drill switches images on the original database and cleans up after a failed second start', async () => {
  const starts = []
  const removed = []
  const execute = (command, args) => {
    assert.equal(command, 'docker')
    if (args[0] === 'run' && args.at(-1) === postgres) {
      assert.equal(args[args.indexOf('--network') + 1], 'none')
      return 'db'
    }
    if (args[0] === 'run') {
      assert.equal(args[args.indexOf('--network') + 1], 'container:db')
      assert.match(args[args.indexOf('--mount') + 1], /release-upgrade-bundle\.json,target=.+,readonly$/)
      assert.ok(args.includes('EG_CONFIG_EXPECTED_SHA256=' + bundleSha256))
      starts.push(args.at(-1))
      return 'api' + starts.length
    }
    if (args[0] === 'rm') removed.push(args.at(-1))
    if (args[0] !== 'exec') return ''
    if (args[2] === 'pg_isready') return 'accepting connections'
    if (args[2] === '/usr/bin/node') return JSON.stringify({
      mode: 'apply', status: 'applied', hash: bundleSha256, secretPreflight: 'passed', reconciliation: 'completed', issueCode: null,
    })
    assert.equal(args[2], 'psql')
    return JSON.stringify({ runs: starts.length === 3 ? 2 : 1, providers: 1, receipt: ['id', 'hash', 1], provider: ['id', {}, 1] })
  }
  await assert.rejects(rehearseUpgrade(previous.subject, candidate.subject, execute), /Expected one bundle application/)
  assert.deepEqual(starts, [previous.subject, candidate.subject, candidate.subject])
  assert.deepEqual(removed, ['api1', 'api2', 'api3', 'db'])
})

test('a failed upgrade or restarted backend cannot emit evidence', async () => {
  const checks = { prepare() {}, rehearse: async () => { throw new Error('restart failed') } }
  await assert.rejects(qualify(previous, candidate, checks), /restart failed/)
  for (const releaseTag of ['v0.48.2', 'v0.49.0', 'v0.48.1-rc.1']) {
    await assert.rejects(qualify({ ...previous, releaseTag }, candidate, checks), assert.AssertionError)
  }
  const original = { runs: 1, providers: 1, receipt: ['id', 'hash', 1], provider: ['id', {}, 1] }
  verifyState(structuredClone(original), original)
  for (const change of [{ runs: 2 }, { providers: 0 }, { receipt: null }, { receipt: ['other', 'hash', 1] },
    { provider: ['id', {}, 2] }, { provider: ['id', { requireSignedResponse: true }, 1] }]) {
    assert.throws(() => verifyState({ ...original, ...change }, original))
  }
})

test('missing, skipped, stale or substituted upgrade evidence blocks signing and publication', async () => {
  const { artifacts, output } = await fixture()
  const args = { artifacts, output, 'source-ref': sourceRevision, 'release-tag': releaseTag, ...subjectArgs }
  await assert.rejects(createReceipt({ ...args, upgrade: '' }), /Missing --upgrade/)
  const receipt = await createReceipt(args)
  for (const invalid of [undefined, { ...upgrade, restartReady: false }, { ...upgrade, bundleSha256: 'invalid' },
    { ...upgrade, candidate: { ...candidate, subject: image + 'd'.repeat(64) } },
    { ...upgrade, candidate: { ...candidate, sourceRevision: 'f'.repeat(40) } },
    { ...upgrade, previous: { ...previous, subject: 'backend:latest' } }]) {
    await writeFile(output, JSON.stringify({ ...receipt, upgrade: invalid }))
    await assert.rejects(verifyReceipt({ receipt: output, artifacts }))
    await assert.rejects(createReceipt({ ...args, upgrade: JSON.stringify(invalid) }))
  }
  assert.throws(() => checkPublication(receipt, { ...authorization, previousTag: 'v0.19.8' }, previous), /baseline changed/)
  assert.throws(() => checkPublication(receipt, authorization, { ...previous, subject: image + 'e'.repeat(64) }), /release changed/)
  const archived = { ...receipt, upgrade: { ...upgrade, bundleSha256: '0'.repeat(64) } }
  await writeFile(output, JSON.stringify(archived))
  assert.deepEqual(await verifyReceipt({ receipt: output, artifacts }), archived)
  assert.throws(() => checkPublication(archived, authorization, previous), /mismatched upgrade/)
  const legacy = { ...receipt, releaseTag: 'v0.48.1' }
  delete legacy.upgrade
  await writeFile(output, JSON.stringify(legacy))
  assert.deepEqual(await verifyReceipt({ receipt: output, artifacts }), legacy)
  assert.throws(() => checkPublication(legacy, authorization, previous), /Missing previous-release/)
})

test('rejects changed candidate bytes', async () => {
  const { artifacts, output } = await fixture()
  await createReceipt({
    'source-ref': sourceRevision,
    'release-tag': releaseTag,
    artifacts,
    output,
    ...subjectArgs,
  })
  await writeFile(path.join(artifacts, 'packages/plugin/enterpriseglue-plugin-sdk-0.5.1.tgz'), 'changed')
  await assert.rejects(
    verifyReceipt({ receipt: output, artifacts }),
    /checksums or inventory/,
  )
})

test('rejects a schema-epoch receipt projection that differs from the inventoried manifest', async () => {
  const { artifacts, output } = await fixture()
  await createReceipt({
    'source-ref': sourceRevision,
    'release-tag': releaseTag,
    artifacts,
    output,
    ...subjectArgs,
  })
  const receipt = JSON.parse(await readFile(output, 'utf8'))
  receipt.schemaEpoch.acceptedDatabaseEpochs[0].postgresPolicyProfile = 'explicit-context/v1'
  await writeFile(output, JSON.stringify(receipt))
  await assert.rejects(verifyReceipt({ receipt: output, artifacts }), /does not match/)
})

test('rejects a managed-shard bootstrap projection that differs from its inventoried manifest', async () => {
  const { artifacts, output } = await fixture()
  await createReceipt({
    'source-ref': sourceRevision,
    'release-tag': releaseTag,
    artifacts,
    output,
    ...subjectArgs,
  })
  const receipt = JSON.parse(await readFile(output, 'utf8'))
  receipt.managedShardBootstrap.execution.synchronize = 'allowed'
  await writeFile(output, JSON.stringify(receipt))
  await assert.rejects(verifyReceipt({ receipt: output, artifacts }), /managed-shard bootstrap receipt does not match/)
})

test('rejects a mutable or off-namespace subject', async () => {
  const { artifacts, output } = await fixture()
  await assert.rejects(createReceipt({
    'source-ref': sourceRevision,
    'release-tag': releaseTag,
    artifacts,
    output,
    ...subjectArgs,
    backend: 'docker.io/enterpriseglue/backend:latest',
  }), /immutable EnterpriseGlue GHCR digest/)
  await assert.rejects(readFile(output, 'utf8'))
})
