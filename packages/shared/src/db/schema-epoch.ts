import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { MigrationExecutor } from 'typeorm';
import type { DataSource, MigrationInterface, QueryRunner } from 'typeorm';
import { z } from 'zod';

const MigrationInventorySchema = z.object({
  through: z.number().int().nonnegative(),
  count: z.number().int().positive(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
}).strict();

const OwnerSourceMigrationInventorySchema = MigrationInventorySchema.extend({
  postgresPolicyProfile: z.literal('dual-context-compatibility/v1'),
}).strict();

const OwnerIntermediateMigrationInventorySchema = MigrationInventorySchema.extend({
  postgresPolicyProfile: z.literal('explicit-context/v1'),
  name: z.literal('EnforceExplicitPostgresContext1700000000132'),
  timestamp: z.literal(1700000000132),
}).strict();

const DatabaseEpochSchema = MigrationInventorySchema.extend({
  id: z.enum(['pre-enforcement', 'post-enforcement']),
  postgresPolicyProfile: z.enum([
    'dual-context-compatibility/v1',
    'explicit-context/v1',
  ]),
}).strict();

const FutureDatabaseEpochSchema = MigrationInventorySchema.extend({
  id: z.literal('cloud-email-passkeys'),
  sha256: z.literal('fda1b411123ad655519308b8842178ce96d4e997bb8a7bd5f52648cf16875e9d'),
  postgresPolicyProfile: z.literal('explicit-context/v1'),
}).strict();

const SsoDatabaseEpochSchema = MigrationInventorySchema.extend({
  id: z.literal('tenant-sso-connections'),
  postgresPolicyProfile: z.literal('explicit-context/v1'),
}).strict();

const PlatformGroupDatabaseEpochSchema = MigrationInventorySchema.extend({
  id: z.literal('platform-group-ownership'),
  postgresPolicyProfile: z.literal('explicit-context/v1'),
}).strict();

const PlannedMigrationSchema = z.object({
  name: z.literal('AddCloudEmailPasskeys1700000000133'),
  timestamp: z.literal(1700000000133),
}).strict();

const ImplementationInventorySchema = z.object({
  algorithm: z.literal('sha256-source-v1'),
  purpose: z.literal('owner-transition-1700000000131-to-1700000000139-release-effect-journal/v1'),
  count: z.number().int().positive(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
}).strict();

const ReleaseEffectInventorySchema = z.object({
  version: z.literal('release-effect-inventory.enterpriseglue.io/v1'),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
}).strict();

const SchemaEpochManifestSchema = z.object({
  schemaVersion: z.literal('enterpriseglue-schema-epoch/v8'),
  id: z.literal('postgres-release-effect-journal-v8'),
  target: z.object({
    databaseType: z.literal('postgres'),
    tenancyMode: z.literal('pooled'),
  }).strict(),
  roles: z.object({
    applicationStartup: z.object({
      mode: z.literal('verify-only'),
    }).strict(),
    preflight: z.object({
      mode: z.literal('verify-runtime-grant'),
    }).strict(),
    ownerMigration: z.object({
      mode: z.literal('apply-through-executable'),
      from: OwnerSourceMigrationInventorySchema,
      intermediate: OwnerIntermediateMigrationInventorySchema,
      through: z.number().int().nonnegative(),
      runtimeGrant: z.literal('configured-role-release-effects-and-identity/v2'),
    }).strict(),
  }).strict(),
  runtimeCapability: z.literal('postgres-explicit-context/v1'),
  upgradeContract: z.object({
    minimumDatabaseEpoch: OwnerSourceMigrationInventorySchema,
    freshDatabase: z.literal('requires-separate-signed-bootstrap'),
    emptyMigrationLedger: z.literal('requires-separate-signed-recovery'),
  }).strict(),
  executableMigrationInventory: MigrationInventorySchema,
  executableImplementationInventory: ImplementationInventorySchema,
  releaseEffectInventory: ReleaseEffectInventorySchema,
  acceptedDatabaseEpochs: z.tuple([DatabaseEpochSchema, DatabaseEpochSchema, FutureDatabaseEpochSchema, SsoDatabaseEpochSchema, PlatformGroupDatabaseEpochSchema, MigrationInventorySchema.extend({ id: z.literal('domain-membership'), postgresPolicyProfile: z.literal('explicit-context/v1') }).strict(), MigrationInventorySchema.extend({ id: z.literal('engine-connection-policy'), postgresPolicyProfile: z.literal('explicit-context/v1') }).strict(), MigrationInventorySchema.extend({ id: z.literal('release-effect-journal'), postgresPolicyProfile: z.literal('explicit-context/v1') }).strict()]),
  plannedMigration: PlannedMigrationSchema,
}).strict();

export type SchemaEpochManifest = z.infer<typeof SchemaEpochManifestSchema>;
export type AcceptedDatabaseEpoch = SchemaEpochManifest['acceptedDatabaseEpochs'][number];

export interface MigrationIdentity {
  name: string;
  timestamp: number;
}

function migrationIdentity(migration: MigrationInterface | { name?: string; timestamp?: number }): MigrationIdentity {
  const name = typeof migration.name === 'string' && migration.name.length > 0
    ? migration.name
    : migration.constructor.name;
  const timestamp = typeof (migration as { timestamp?: number }).timestamp === 'number'
    ? Number((migration as { timestamp?: number }).timestamp)
    : Number(name.slice(-13));
  if (!/^[A-Za-z][A-Za-z0-9_]*\d{13}$/.test(name) || !Number.isSafeInteger(timestamp)) {
    throw new Error(`Schema-epoch inventory contains invalid migration identity ${name || '<unnamed>'}`);
  }
  return { name, timestamp };
}

export function canonicalMigrationInventory(
  migrations: ReadonlyArray<MigrationInterface | { name?: string; timestamp?: number }>,
  through = Number.MAX_SAFE_INTEGER,
): MigrationIdentity[] {
  return migrations
    .map(migrationIdentity)
    .filter((migration) => migration.timestamp <= through)
    .sort((left, right) => left.timestamp - right.timestamp || left.name.localeCompare(right.name));
}

export function migrationInventorySha256(inventory: readonly MigrationIdentity[]): string {
  return createHash('sha256').update(JSON.stringify(inventory)).digest('hex');
}

function assertInventory(
  description: string,
  inventory: readonly MigrationIdentity[],
  expected: z.infer<typeof MigrationInventorySchema>,
): void {
  const last = inventory[inventory.length - 1];
  const digest = migrationInventorySha256(inventory);
  if (inventory.length !== expected.count || last?.timestamp !== expected.through || digest !== expected.sha256) {
    throw new Error(
      `${description} differs from the immutable schema-epoch manifest ` +
      `(through=${last?.timestamp ?? 'none'}, count=${inventory.length}, sha256=${digest})`,
    );
  }
}

export function parseSchemaEpochManifest(value: unknown): SchemaEpochManifest {
  const manifest = SchemaEpochManifestSchema.parse(value);
  const [pre, post, future, sso, platformGroups, membership, connections, journal] = manifest.acceptedDatabaseEpochs;
  if (
    pre.id !== 'pre-enforcement'
    || pre.postgresPolicyProfile !== 'dual-context-compatibility/v1'
    || post.id !== 'post-enforcement'
    || post.postgresPolicyProfile !== 'explicit-context/v1'
    || future.id !== 'cloud-email-passkeys'
    || future.postgresPolicyProfile !== 'explicit-context/v1'
    || manifest.executableMigrationInventory.through !== journal.through
    || manifest.executableMigrationInventory.count !== journal.count
    || manifest.executableMigrationInventory.sha256 !== journal.sha256
    || manifest.roles.ownerMigration.through !== manifest.executableMigrationInventory.through
    || manifest.roles.ownerMigration.from.through !== pre.through
    || manifest.roles.ownerMigration.from.count !== pre.count
    || manifest.roles.ownerMigration.from.sha256 !== pre.sha256
    || manifest.roles.ownerMigration.from.postgresPolicyProfile !== pre.postgresPolicyProfile
    || manifest.roles.ownerMigration.intermediate.through !== post.through
    || manifest.roles.ownerMigration.intermediate.count !== post.count
    || manifest.roles.ownerMigration.intermediate.sha256 !== post.sha256
    || manifest.roles.ownerMigration.intermediate.postgresPolicyProfile !== post.postgresPolicyProfile
    || manifest.roles.ownerMigration.intermediate.timestamp !== post.through
    || manifest.roles.ownerMigration.from.through + 8 !== manifest.executableMigrationInventory.through
    || manifest.roles.ownerMigration.from.count + 7 !== manifest.executableMigrationInventory.count
    || manifest.upgradeContract.minimumDatabaseEpoch.through !== manifest.roles.ownerMigration.from.through
    || manifest.upgradeContract.minimumDatabaseEpoch.count !== manifest.roles.ownerMigration.from.count
    || manifest.upgradeContract.minimumDatabaseEpoch.sha256 !== manifest.roles.ownerMigration.from.sha256
    || manifest.upgradeContract.minimumDatabaseEpoch.postgresPolicyProfile !== manifest.roles.ownerMigration.from.postgresPolicyProfile
    || post.through !== pre.through + 1
    || post.count !== pre.count + 1
    || future.through !== post.through + 1
    || future.count !== post.count + 1
    || manifest.plannedMigration.timestamp !== future.through
    || sso.through !== future.through + 1
    || sso.count !== future.count + 1
    || platformGroups.through !== sso.through + 1
    || membership.through !== platformGroups.through + 1
    || membership.count !== platformGroups.count + 1
    // Migration 0137 belongs exclusively to self-hosted gateway settings.
    || connections.through !== membership.through + 2
    || connections.count !== membership.count + 1
    || journal.through !== connections.through + 1
    || journal.count !== connections.count + 1
    || platformGroups.count !== sso.count + 1
  ) {
    throw new Error('Schema-epoch manifest does not describe the bounded release journal owner transition');
  }
  return manifest;
}

export function loadBundledSchemaEpochManifest(): SchemaEpochManifest {
  const manifestUrl = new URL('../schema-epoch-manifest.json', import.meta.url);
  return parseSchemaEpochManifest(JSON.parse(readFileSync(manifestUrl, 'utf8')));
}

export function isSchemaEpochManifestApplicable(
  manifest: SchemaEpochManifest,
  input: { databaseType: string; tenancyMode: string },
): boolean {
  return input.databaseType === manifest.target.databaseType
    && input.tenancyMode === manifest.target.tenancyMode;
}

export function assertSchemaEpochInvocation(
  manifest: SchemaEpochManifest,
  role: 'application-startup' | 'owner-migration' | 'schema-epoch-preflight',
  mode: 'apply' | 'verify',
): void {
  if (role === 'application-startup' && mode !== 'verify') {
    throw new Error(
      `${manifest.id} permits application startup only in verify mode; ` +
      'the separately credentialed owner migration entrypoint owns schema changes',
    );
  }
  if (role === 'owner-migration' && mode !== 'apply') {
    throw new Error(`${manifest.id} permits the owner migration entrypoint only in bounded apply mode`);
  }
  if (role === 'schema-epoch-preflight' && mode !== 'verify') {
    throw new Error(`${manifest.id} permits schema-epoch preflight only in verify mode`);
  }
}

/**
 * Bind this process to the manifest's bounded executable migration inventory.
 *
 * The application and separately credentialed owner job use the same signed
 * bytes. The owner advances through each declared ledger in order, verifying the
 * explicit-context policy after 0132; application startup is verify-only.
 */
export function bindDataSourceToSchemaEpoch(
  dataSource: DataSource,
  manifest: SchemaEpochManifest,
): void {
  const registered = canonicalMigrationInventory(dataSource.migrations);
  for (const epoch of manifest.acceptedDatabaseEpochs.slice(0, 2)) {
    assertInventory(
      `Registered migrations through ${epoch.through}`,
      registered.filter((migration) => migration.timestamp <= epoch.through),
      epoch,
    );
  }
  const intermediateMigration = registered.filter((migration) =>
    migration.timestamp > manifest.roles.ownerMigration.from.through &&
    migration.timestamp <= manifest.roles.ownerMigration.intermediate.through,
  );
  if (intermediateMigration.length !== 1 ||
      intermediateMigration[0]?.name !== manifest.roles.ownerMigration.intermediate.name ||
      intermediateMigration[0]?.timestamp !== manifest.roles.ownerMigration.intermediate.timestamp) {
    throw new Error('Runtime contains an unplanned intermediate schema-epoch migration');
  }

  const acceptedMaximum = manifest.acceptedDatabaseEpochs[manifest.acceptedDatabaseEpochs.length - 1].through;
  if (registered.some((migration) => migration.timestamp > acceptedMaximum)) {
    throw new Error('Runtime contains migrations beyond the immutable schema-epoch manifest');
  }

  // Every registered migration must be represented by the exact executable
  // inventory. Additive epochs do not authorize an arbitrary later migration.
  assertInventory('Registered executable migration inventory', registered, manifest.executableMigrationInventory);

  const executableNames = new Set(
    canonicalMigrationInventory(dataSource.migrations, manifest.executableMigrationInventory.through)
      .map((migration) => migration.name),
  );
  const executableMigrations = dataSource.migrations.filter((migration) =>
    executableNames.has(migrationIdentity(migration).name),
  );
  assertInventory(
    'Executable migration inventory',
    canonicalMigrationInventory(executableMigrations),
    manifest.executableMigrationInventory,
  );
  dataSource.migrations.splice(0, dataSource.migrations.length, ...executableMigrations);
}

export async function verifyExecutedSchemaEpoch(
  dataSource: DataSource,
  queryRunner: QueryRunner,
  manifest: SchemaEpochManifest,
): Promise<AcceptedDatabaseEpoch> {
  const executed = await new MigrationExecutor(dataSource, queryRunner).getExecutedMigrations();
  return resolveAcceptedDatabaseEpoch(manifest, executed);
}

/** Refuse an owner transition unless its starting ledger is the exact 0131
 * bridge or an already accepted later epoch. This runs before pending
 * migration, synchronize, repair or projection work. */
export async function verifyOwnerMigrationStartingEpoch(
  dataSource: DataSource,
  queryRunner: QueryRunner,
  manifest: SchemaEpochManifest,
): Promise<'owner-source' | AcceptedDatabaseEpoch['id']> {
  const executed = await new MigrationExecutor(dataSource, queryRunner).getExecutedMigrations();
  return resolveOwnerMigrationStartingEpoch(manifest, executed);
}

export function resolveOwnerMigrationStartingEpoch(
  manifest: SchemaEpochManifest,
  executed: ReadonlyArray<MigrationInterface | { name?: string; timestamp?: number }>,
): 'owner-source' | AcceptedDatabaseEpoch['id'] {
  const inventory = canonicalMigrationInventory(executed);
  const digest = migrationInventorySha256(inventory);
  const source = manifest.roles.ownerMigration.from;
  if (
    source.count === inventory.length
    && source.through === inventory[inventory.length - 1]?.timestamp
    && source.sha256 === digest
  ) return 'owner-source';
  const accepted = manifest.acceptedDatabaseEpochs.find((epoch) =>
    epoch.count === inventory.length
    && epoch.through === inventory[inventory.length - 1]?.timestamp
    && epoch.sha256 === digest,
  );
  if (accepted) return accepted.id;
  throw new Error(
    `Owner migration starting epoch is not accepted by ${manifest.id} ` +
    `(through=${inventory[inventory.length - 1]?.timestamp ?? 'none'}, count=${inventory.length}, sha256=${digest})`,
  );
}

export function resolveAcceptedDatabaseEpoch(
  manifest: SchemaEpochManifest,
  executed: ReadonlyArray<MigrationInterface | { name?: string; timestamp?: number }>,
): AcceptedDatabaseEpoch {
  const inventory = canonicalMigrationInventory(executed);
  const digest = migrationInventorySha256(inventory);
  const matched = manifest.acceptedDatabaseEpochs.find((epoch) =>
    epoch.count === inventory.length
    && epoch.through === inventory[inventory.length - 1]?.timestamp
    && epoch.sha256 === digest,
  );
  if (!matched) {
    throw new Error(
      `Database schema epoch is not accepted by ${manifest.id} ` +
      `(through=${inventory[inventory.length - 1]?.timestamp ?? 'none'}, count=${inventory.length}, sha256=${digest})`,
    );
  }
  return matched;
}
