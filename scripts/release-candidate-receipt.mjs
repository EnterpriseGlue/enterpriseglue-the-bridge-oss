#!/usr/bin/env node

import { createHash } from 'node:crypto'
import { readdir, readFile, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'

import { canonicalJson, parseManagedShardBootstrapManifest } from './managed-shard-bootstrap-contract.mjs'
import { verifyUpgrade } from './release-upgrade.mjs'

const SCHEMA_VERSION = 'enterpriseglue-release-candidate/v1'
const REQUIRED_SUBJECTS = [
  'backend',
  'frontend',
  'managedShardBootstrap',
  'pluginInstaller',
  'pluginManager',
  'hostChart',
  'runtimeChart',
  'installerRbacChart',
  'managerChart',
]
const REQUIRED_ARTIFACTS = [
  /^charts\/enterpriseglue-host-[0-9]+\.[0-9]+\.[0-9]+\.tgz$/,
  /^charts\/enterpriseglue-plugin-runtime-[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?\.tgz$/,
  /^charts\/enterpriseglue-plugin-installer-rbac-[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?\.tgz$/,
  /^charts\/enterpriseglue-plugin-manager-[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?\.tgz$/,
  /^packages\/plugin\/enterpriseglue-enterprise-plugin-api-[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?\.tgz$/,
  /^packages\/plugin\/enterpriseglue-plugin-sdk-[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?\.tgz$/,
  /^packages\/plugin\/enterpriseglue-plugin-runtime-[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?\.tgz$/,
  /^packages\/plugin\/enterpriseglue-plugin-installer-[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?\.tgz$/,
  /^packages\/plugin\/enterpriseglue-plugin-manager-[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?\.tgz$/,
  /^packages\/host\/enterpriseglue-shared-[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?\.tgz$/,
  /^packages\/host\/enterpriseglue-backend-host-[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?\.tgz$/,
  /^packages\/host\/enterpriseglue-frontend-host-[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?\.tgz$/,
  /^metadata\/schema-epoch-manifest\.json$/,
  /^metadata\/managed-shard-bootstrap-manifest\.json$/,
]
const SCHEMA_EPOCH_MANIFEST_PATH = 'metadata/schema-epoch-manifest.json'
const MANAGED_SHARD_BOOTSTRAP_MANIFEST_PATH = 'metadata/managed-shard-bootstrap-manifest.json'
const LEGACY_POLICY_PROFILE = 'legacy-tenant-context/v1'
const DUAL_POLICY_PROFILE = 'dual-context-compatibility/v1'
const EXPLICIT_POLICY_PROFILE = 'explicit-context/v1'

function fail(message) {
  throw new Error(message)
}

function parseArgs(argv) {
  const [command, ...tokens] = argv
  const args = {}
  for (let index = 0; index < tokens.length; index += 2) {
    const key = tokens[index]
    const value = tokens[index + 1]
    if (!key?.startsWith('--') || value === undefined) fail(`Invalid argument near ${key || '<end>'}`)
    args[key.slice(2)] = value
  }
  return { command, args }
}

function requireValue(args, name) {
  const value = args[name]
  if (!value) fail(`Missing --${name}`)
  return value
}

function validateIdentity(sourceRevision, releaseTag) {
  if (!/^[0-9a-f]{40}$/.test(sourceRevision)) fail('source revision must be a full lowercase Git SHA')
  if (!/^v[0-9]+\.[0-9]+\.[0-9]+$/.test(releaseTag)) fail('release tag must be vX.Y.Z')
}

function validateSubject(name, subject) {
  if (!/^ghcr\.io\/enterpriseglue\/[a-z0-9._/-]+@sha256:[0-9a-f]{64}$/.test(subject)) {
    fail(`${name} must be an immutable EnterpriseGlue GHCR digest reference`)
  }
}

async function walkFiles(root, relative = '') {
  const directory = path.join(root, relative)
  const entries = await readdir(directory, { withFileTypes: true })
  const files = []
  for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
    const entryRelative = path.posix.join(relative.split(path.sep).join(path.posix.sep), entry.name)
    if (entry.isDirectory()) files.push(...await walkFiles(root, entryRelative))
    else if (entry.isFile()) files.push(entryRelative)
  }
  return files
}

async function digestFile(file) {
  const contents = await readFile(file)
  return createHash('sha256').update(contents).digest('hex')
}

async function collectArtifacts(artifactDirectory) {
  const files = (await walkFiles(artifactDirectory))
    .filter((file) => file.endsWith('.tgz') || file === SCHEMA_EPOCH_MANIFEST_PATH || file === MANAGED_SHARD_BOOTSTRAP_MANIFEST_PATH)
    .sort()
  for (const pattern of REQUIRED_ARTIFACTS) {
    const matches = files.filter((file) => pattern.test(file))
    if (matches.length !== 1) fail(`Expected exactly one candidate artifact matching ${pattern}`)
  }
  if (files.length !== REQUIRED_ARTIFACTS.length) {
    fail(`Expected ${REQUIRED_ARTIFACTS.length} candidate artifacts, found ${files.length}`)
  }
  return Promise.all(files.map(async (file) => {
    const absolute = path.join(artifactDirectory, file)
    const metadata = await stat(absolute)
    return {
      path: file,
      sha256: await digestFile(absolute),
      size: metadata.size,
    }
  }))
}

async function readSchemaEpochManifest(artifactDirectory) {
  const manifest = JSON.parse(await readFile(path.join(artifactDirectory, SCHEMA_EPOCH_MANIFEST_PATH), 'utf8'))
  if (
    manifest?.schemaVersion !== 'enterpriseglue-schema-epoch/v8'
    || manifest?.id !== 'postgres-release-effect-journal-v8'
    || manifest?.roles?.applicationStartup?.mode !== 'verify-only'
    || manifest?.roles?.preflight?.mode !== 'verify-runtime-grant'
    || manifest?.roles?.ownerMigration?.mode !== 'apply-through-executable'
    || manifest?.roles?.ownerMigration?.from?.through !== 1700000000131
    || manifest?.roles?.ownerMigration?.from?.count !== 133
    || manifest?.roles?.ownerMigration?.from?.sha256 !== '12d8f4fe707e5f8a320f187979c5546c6b17198477a182c99c4ae3d8448417e1'
    || manifest?.roles?.ownerMigration?.from?.postgresPolicyProfile !== DUAL_POLICY_PROFILE
    || manifest?.roles?.ownerMigration?.intermediate?.through !== 1700000000132
    || manifest?.roles?.ownerMigration?.intermediate?.count !== 134
    || manifest?.roles?.ownerMigration?.intermediate?.sha256 !== 'fccc489d5df1c1e98795901b973f632dec2b8f3b71067910f96b6264859e870a'
    || manifest?.roles?.ownerMigration?.intermediate?.postgresPolicyProfile !== EXPLICIT_POLICY_PROFILE
    || manifest?.roles?.ownerMigration?.intermediate?.name !== 'EnforceExplicitPostgresContext1700000000132'
    || manifest?.roles?.ownerMigration?.intermediate?.timestamp !== 1700000000132
    || manifest?.target?.databaseType !== 'postgres'
    || manifest?.target?.tenancyMode !== 'pooled'
    || manifest?.executableMigrationInventory?.through !== 1700000000139
    || manifest?.executableMigrationInventory?.count !== 140
    || manifest?.executableMigrationInventory?.sha256 !== '4af0dc3ddc72616fb79e49f95161d172e08c83ac49152fc6131e899c3ba79502'
    || manifest?.upgradeContract?.minimumDatabaseEpoch?.through !== 1700000000131
    || manifest?.upgradeContract?.minimumDatabaseEpoch?.count !== manifest?.roles?.ownerMigration?.from?.count
    || manifest?.upgradeContract?.minimumDatabaseEpoch?.sha256 !== manifest?.roles?.ownerMigration?.from?.sha256
    || manifest?.upgradeContract?.minimumDatabaseEpoch?.postgresPolicyProfile !== DUAL_POLICY_PROFILE
    || manifest?.upgradeContract?.freshDatabase !== 'requires-separate-signed-bootstrap'
    || manifest?.upgradeContract?.emptyMigrationLedger !== 'requires-separate-signed-recovery'
    || manifest?.executableImplementationInventory?.algorithm !== 'sha256-source-v1'
    || manifest?.executableImplementationInventory?.purpose !== 'owner-transition-1700000000131-to-1700000000139-release-effect-journal/v1'
    || manifest?.roles?.ownerMigration?.runtimeGrant !== 'configured-role-release-effects-and-identity/v2'
    || manifest?.executableImplementationInventory?.count !== 33
    || !/^[0-9a-f]{64}$/.test(manifest?.executableImplementationInventory?.sha256 || '')
    || manifest?.releaseEffectInventory?.version !== 'release-effect-inventory.enterpriseglue.io/v1'
    || !/^[0-9a-f]{64}$/.test(manifest?.releaseEffectInventory?.sha256 || '')
    || manifest?.roles?.ownerMigration?.through !== manifest.executableMigrationInventory.through
    || !Array.isArray(manifest?.acceptedDatabaseEpochs)
    || manifest.acceptedDatabaseEpochs.length !== 8
    || manifest.acceptedDatabaseEpochs[0]?.through !== 1700000000131
    || manifest.acceptedDatabaseEpochs[0]?.id !== 'pre-enforcement'
    || manifest.acceptedDatabaseEpochs[0]?.postgresPolicyProfile !== DUAL_POLICY_PROFILE
    || manifest.acceptedDatabaseEpochs[0]?.sha256 !== manifest.roles.ownerMigration.from.sha256
    || manifest.acceptedDatabaseEpochs[1]?.through !== 1700000000132
    || manifest.acceptedDatabaseEpochs[1]?.id !== 'post-enforcement'
    || manifest.acceptedDatabaseEpochs[1]?.postgresPolicyProfile !== EXPLICIT_POLICY_PROFILE
    || manifest.acceptedDatabaseEpochs[1]?.sha256 !== manifest.roles.ownerMigration.intermediate.sha256
    || manifest.acceptedDatabaseEpochs[2]?.through !== 1700000000133
    || manifest.acceptedDatabaseEpochs[2]?.count !== 135
    || manifest.acceptedDatabaseEpochs[2]?.id !== 'cloud-email-passkeys'
    || manifest.acceptedDatabaseEpochs[2]?.postgresPolicyProfile !== EXPLICIT_POLICY_PROFILE
    || manifest.acceptedDatabaseEpochs[2]?.sha256 !== 'fda1b411123ad655519308b8842178ce96d4e997bb8a7bd5f52648cf16875e9d'
    || manifest.acceptedDatabaseEpochs[3]?.sha256 !== '3ff5b5798ef9942c4d30998c5496b7c03e5c55fbe3a201228a7681bcce1c18d5'
    || manifest.acceptedDatabaseEpochs[3]?.through !== 1700000000134
    || manifest.acceptedDatabaseEpochs[3]?.count !== 136
    || manifest.acceptedDatabaseEpochs[3]?.id !== 'tenant-sso-connections'
    || manifest.acceptedDatabaseEpochs[3]?.postgresPolicyProfile !== EXPLICIT_POLICY_PROFILE
    || manifest.acceptedDatabaseEpochs[7]?.sha256 !== manifest.executableMigrationInventory.sha256
    || manifest.acceptedDatabaseEpochs[7]?.id !== 'release-effect-journal'
    || manifest.acceptedDatabaseEpochs[7]?.through !== 1700000000139
    || manifest.acceptedDatabaseEpochs[7]?.count !== 140
    || manifest.acceptedDatabaseEpochs[7]?.postgresPolicyProfile !== EXPLICIT_POLICY_PROFILE
    || manifest.acceptedDatabaseEpochs[6]?.sha256 !== 'e886ccae4abadc09333c681208044b49ea6473fb9ab3c841e038504d1481cfb5'
    || manifest.acceptedDatabaseEpochs[6]?.id !== 'engine-connection-policy'
    || manifest.acceptedDatabaseEpochs[6]?.through !== 1700000000138
    || manifest.acceptedDatabaseEpochs[6]?.count !== 139
    || manifest.acceptedDatabaseEpochs[6]?.postgresPolicyProfile !== EXPLICIT_POLICY_PROFILE
    || manifest.acceptedDatabaseEpochs[5]?.sha256 !== '96a9a64fe867eea788134b30539fe1171c119a78938e2f7d5cb2d909fdbbfd90'
    || manifest.acceptedDatabaseEpochs[5]?.id !== 'domain-membership'
    || manifest.acceptedDatabaseEpochs[5]?.through !== 1700000000136
    || manifest.acceptedDatabaseEpochs[5]?.count !== 138
    || manifest.acceptedDatabaseEpochs[5]?.postgresPolicyProfile !== EXPLICIT_POLICY_PROFILE
    || manifest.acceptedDatabaseEpochs[4]?.sha256 !== 'db7b67dfb5c2a27c0cc13ab4b1b55691ded3a7db8ff1d0101d7340b585bca61c'
    || manifest.acceptedDatabaseEpochs[4]?.through !== 1700000000135
    || manifest.acceptedDatabaseEpochs[4]?.count !== 137
    || manifest.acceptedDatabaseEpochs[4]?.id !== 'platform-group-ownership'
    || manifest.acceptedDatabaseEpochs[4]?.postgresPolicyProfile !== EXPLICIT_POLICY_PROFILE
    || manifest?.plannedMigration?.name !== 'AddCloudEmailPasskeys1700000000133'
    || manifest?.plannedMigration?.timestamp !== 1700000000133
  ) fail('Candidate schema-epoch manifest is not the bounded platform group ownership owner transition')
  return manifest
}

async function readManagedShardBootstrapManifest(artifactDirectory) {
  const manifest = parseManagedShardBootstrapManifest(JSON.parse(await readFile(path.join(artifactDirectory, MANAGED_SHARD_BOOTSTRAP_MANIFEST_PATH), 'utf8')))
  const predecessorEpoch = {
    ...manifest.predecessor.migrationInventory,
    postgresPolicyProfile: manifest.predecessor.postgresPolicyProfile,
  }
  if (canonicalJson(predecessorEpoch) !== canonicalJson({
    through: 1700000000130,
    count: 132,
    sha256: 'e525e9f9fe8d66498aeea6beb03d6257274de3a38a7b48819de6edccf02ecb16',
    postgresPolicyProfile: LEGACY_POLICY_PROFILE,
  })) {
    fail('Managed-shard bootstrap output is not the immutable 0130 predecessor')
  }
  return manifest
}

const deepCopy = (value) => JSON.parse(JSON.stringify(value))

function schemaEpochProjection(manifest, artifact) {
  return {
    manifestPath: SCHEMA_EPOCH_MANIFEST_PATH,
    manifestSha256: artifact?.sha256,
    id: manifest.id,
    applicationStartupMode: manifest.roles.applicationStartup.mode,
    preflightMode: manifest.roles.preflight.mode,
    ownerMigrationMode: manifest.roles.ownerMigration.mode,
    ownerMigrationFrom: deepCopy(manifest.roles.ownerMigration.from),
    ownerMigrationIntermediate: deepCopy(manifest.roles.ownerMigration.intermediate),
    ownerRuntimeGrant: manifest.roles.ownerMigration.runtimeGrant,
    freshDatabase: manifest.upgradeContract.freshDatabase,
    emptyMigrationLedger: manifest.upgradeContract.emptyMigrationLedger,
    executableThrough: manifest.executableMigrationInventory.through,
    executableImplementationSha256: manifest.executableImplementationInventory.sha256,
    executableImplementationPurpose: manifest.executableImplementationInventory.purpose,
    releaseEffectInventoryVersion: manifest.releaseEffectInventory.version,
    releaseEffectInventorySha256: manifest.releaseEffectInventory.sha256,
    acceptedDatabaseEpochs: deepCopy(manifest.acceptedDatabaseEpochs),
    plannedMigration: deepCopy(manifest.plannedMigration),
  }
}

function managedShardBootstrapProjection(manifest, artifact) {
  return {
    manifestPath: MANAGED_SHARD_BOOTSTRAP_MANIFEST_PATH,
    manifestSha256: artifact?.sha256,
    id: manifest.id,
    enabledByDefault: manifest.enabledByDefault,
    target: deepCopy(manifest.target),
    predecessor: deepCopy(manifest.predecessor),
    execution: deepCopy(manifest.execution),
    seedProfile: manifest.postcondition.seedProfile,
    runtimeGrant: manifest.postcondition.runtimeGrant,
  }
}

function subjectsFromArgs(args) {
  return Object.fromEntries(REQUIRED_SUBJECTS.map((name) => {
    const subject = requireValue(args, name)
    validateSubject(name, subject)
    return [name, { subject }]
  }))
}

async function createReceipt(args) {
  const sourceRevision = requireValue(args, 'source-ref')
  const releaseTag = requireValue(args, 'release-tag')
  const artifactDirectory = path.resolve(requireValue(args, 'artifacts'))
  const output = path.resolve(requireValue(args, 'output'))
  validateIdentity(sourceRevision, releaseTag)

  const artifacts = await collectArtifacts(artifactDirectory)
  const schemaEpochManifest = await readSchemaEpochManifest(artifactDirectory)
  const managedShardBootstrapManifest = await readManagedShardBootstrapManifest(artifactDirectory)
  const schemaEpochArtifact = artifacts.find((artifact) => artifact.path === SCHEMA_EPOCH_MANIFEST_PATH)
  const managedShardBootstrapArtifact = artifacts.find((artifact) => artifact.path === MANAGED_SHARD_BOOTSTRAP_MANIFEST_PATH)
  if (!schemaEpochArtifact) fail('Candidate schema-epoch manifest is missing from the artifact inventory')
  if (!managedShardBootstrapArtifact) fail('Candidate managed-shard bootstrap manifest is missing from the artifact inventory')
  const subjects = subjectsFromArgs(args)
  const receipt = {
    schemaVersion: SCHEMA_VERSION,
    status: 'qualified',
    sourceRevision,
    releaseTag,
    publicationPerformed: false,
    subjects,
    upgrade: JSON.parse(requireValue(args, 'upgrade')),
    schemaEpoch: schemaEpochProjection(schemaEpochManifest, schemaEpochArtifact),
    managedShardBootstrap: managedShardBootstrapProjection(managedShardBootstrapManifest, managedShardBootstrapArtifact),
    artifacts,
  }
  verifyUpgrade(receipt)
  await writeFile(output, `${JSON.stringify(receipt, null, 2)}\n`)
  return receipt
}

async function verifyReceipt(args) {
  const receiptPath = path.resolve(requireValue(args, 'receipt'))
  const artifactDirectory = path.resolve(requireValue(args, 'artifacts'))
  const receipt = JSON.parse(await readFile(receiptPath, 'utf8'))
  if (receipt.schemaVersion !== SCHEMA_VERSION) fail(`Unsupported candidate schema ${receipt.schemaVersion}`)
  if (receipt.status !== 'qualified' || receipt.publicationPerformed !== false) {
    fail('Candidate receipt must be qualified and pre-publication')
  }
  validateIdentity(receipt.sourceRevision, receipt.releaseTag)
  if (args['source-ref'] && receipt.sourceRevision !== args['source-ref']) fail('Candidate source revision mismatch')
  if (args['release-tag'] && receipt.releaseTag !== args['release-tag']) fail('Candidate release tag mismatch')
  if (!receipt.subjects || Object.keys(receipt.subjects).sort().join(',') !== [...REQUIRED_SUBJECTS].sort().join(',')) {
    fail('Candidate receipt has an incomplete subject set')
  }
  for (const name of REQUIRED_SUBJECTS) validateSubject(name, receipt.subjects[name]?.subject)
  verifyUpgrade(receipt, { readingReceipt: true })

  const actualArtifacts = await collectArtifacts(artifactDirectory)
  if (JSON.stringify(receipt.artifacts) !== JSON.stringify(actualArtifacts)) {
    fail('Candidate artifact checksums or inventory do not match the receipt')
  }
  const schemaEpochManifest = await readSchemaEpochManifest(artifactDirectory)
  const managedShardBootstrapManifest = await readManagedShardBootstrapManifest(artifactDirectory)
  const schemaEpochArtifact = actualArtifacts.find((artifact) => artifact.path === SCHEMA_EPOCH_MANIFEST_PATH)
  const managedShardBootstrapArtifact = actualArtifacts.find((artifact) => artifact.path === MANAGED_SHARD_BOOTSTRAP_MANIFEST_PATH)
  const expectedSchemaEpoch = schemaEpochProjection(schemaEpochManifest, schemaEpochArtifact)
  if (JSON.stringify(receipt.schemaEpoch) !== JSON.stringify(expectedSchemaEpoch)) {
    fail('Candidate schema-epoch receipt does not match the immutable manifest')
  }
  const expectedManagedShardBootstrap = managedShardBootstrapProjection(managedShardBootstrapManifest, managedShardBootstrapArtifact)
  if (JSON.stringify(receipt.managedShardBootstrap) !== JSON.stringify(expectedManagedShardBootstrap)) {
    fail('Candidate managed-shard bootstrap receipt does not match the immutable manifest')
  }
  return receipt
}

async function main() {
  const { command, args } = parseArgs(process.argv.slice(2))
  let receipt
  if (command === 'create') receipt = await createReceipt(args)
  else if (command === 'verify') receipt = await verifyReceipt(args)
  else fail('usage: release-candidate-receipt.mjs <create|verify> [arguments]')
  process.stdout.write(`${JSON.stringify(receipt, null, 2)}\n`)
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((error) => {
    console.error(error.message)
    process.exitCode = 1
  })
}

export { SCHEMA_VERSION, collectArtifacts, createReceipt, verifyReceipt }
