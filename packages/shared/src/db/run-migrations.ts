import { In, IsNull, MigrationExecutor, QueryRunner, Table, TableColumn, TableIndex } from 'typeorm';
import type { DataSource } from 'typeorm';
import { getDataSource, adapter } from './data-source.js';
import { EnvironmentTag } from '../infrastructure/persistence/entities/EnvironmentTag.js';
import { PlatformSettings } from '../infrastructure/persistence/entities/PlatformSettings.js';
import { User } from '../infrastructure/persistence/entities/User.js';
import { Tenant } from '../infrastructure/persistence/entities/Tenant.js';
import { TenantLoginPolicy } from '../infrastructure/persistence/entities/TenantLoginPolicy.js';
import { EmailTemplate } from '../infrastructure/persistence/entities/EmailTemplate.js';
import { permissionService } from '../services/platform-admin/permissions.js';
import { RefreshToken } from '../infrastructure/persistence/entities/RefreshToken.js';
import { GitProvider } from '../infrastructure/persistence/entities/GitProvider.js';
import { GitCredential } from '../infrastructure/persistence/entities/GitCredential.js';
import { File } from '../infrastructure/persistence/entities/File.js';
import { WorkingFile } from '../infrastructure/persistence/entities/WorkingFile.js';
import { FileSnapshot } from '../infrastructure/persistence/entities/FileSnapshot.js';
import { Invitation } from '../infrastructure/persistence/entities/Invitation.js';
import { AuthzMigrationState } from '../infrastructure/persistence/entities/AuthzMigrationState.js';
import { generateId } from '../utils/id.js';
import { ensureSpannerTypeOrmMigrationLedgerV1 } from './spanner-migration-ledger.js';
import { AddPostgresTenantRls1700000000126 } from './migrations/1700000000126-add-postgres-tenant-rls.js';
import { postgresCatalogTableExists, verifyPostgresTenantRls, verifyPostgresTenantRlsForPolicyProfile, verifyPostgresTenantRlsRole, assertRestrictedPostgresRuntimeRole } from './postgres-tenant-rls.js';
import type { PostgresTenantPolicyProfile } from './postgres-tenant-rls.js';
import { databaseConfig as config } from '../config/database.js';
import { refreshPostgresRuntimeGrants } from './postgres-runtime-grants.js';
import { withPostgresMigrationContext } from './postgres-migration-context.js';
import {
  grantSchemaEpochReleaseEffectCohortRuntimePrivileges,
  verifySchemaEpochReleaseEffectCohortRuntimePrivileges,
} from './schema-epoch-runtime-grant.js';
import {
  grantSchemaEpochCloudPasskeyRuntimePrivileges,
  verifySchemaEpochCloudPasskeyRuntimePrivileges,
} from './schema-epoch-cloud-passkey-grant.js';
import { getPlatformDatabaseCapability } from '../services/platform-database-context.js';
import {
  assertReleaseEffectCohortTableShape,
  expectedReleaseEffectCohortTable,
} from './release-effect-cohort-schema.js';
import { runWithTenantDatabaseContext } from '../services/tenant-database-context.js';
import {
  bindDataSourceToSchemaEpoch,
  assertSchemaEpochInvocation,
  isSchemaEpochManifestApplicable,
  loadBundledSchemaEpochManifest,
  verifyExecutedSchemaEpoch,
  verifyOwnerMigrationStartingEpoch,
  type AcceptedDatabaseEpoch,
} from './schema-epoch.js';

/**
 * Ensure schema exists using TypeORM QueryRunner APIs (no raw SQL)
 */
async function ensureSchemaExistsWithRunner(queryRunner: QueryRunner, schemaName: string): Promise<void> {
  const hasSchema = await queryRunner.hasSchema(schemaName);
  if (!hasSchema) {
    await queryRunner.createSchema(schemaName, true);
  }
}

export async function ensureSchemaExists(schemaName: string): Promise<void> {
  const dataSource = await getDataSource();
  const queryRunner = dataSource.createQueryRunner();

  try {
    await ensureSchemaExistsWithRunner(queryRunner, schemaName);
  } finally {
    await queryRunner.release();
  }
}

const quoteIdentifier = (value: string): string => `"${value.replace(/"/g, '""')}"`;

function buildTableRef(schema: string | undefined, name: string): string {
  const normalizedName = String(name);
  const source = normalizedName.includes('.')
    ? normalizedName
    : (schema ? `${schema}.${normalizedName}` : normalizedName);

  return source
    .split('.')
    .filter((part) => part.length > 0)
    .map((part) => quoteIdentifier(part))
    .join('.');
}

function normalizeNullableText(value: string | null | undefined): string | null {
  if (value === null || typeof value === 'undefined') {
    return null;
  }

  const normalized = String(value);
  return normalized.length > 0 ? normalized : null;
}

export const LEGACY_LOCAL_ROLE_ASSIGNMENT_PROJECTION_KEY = 'legacy-local-role-assignment-projection-v1';

/**
 * Projects retained local collaboration rows into canonical assignments once.
 *
 * This runs after migrations and RBAC foundation seeding because migration
 * query runners intentionally do not register the application entity metadata
 * required by the permission service. The marker and assignments share one
 * transaction so a failed projection is retried on the next startup.
 */
export async function projectLegacyLocalRoleAssignmentsOnce(
  dataSource: DataSource,
  now: number = Date.now()
) {
  return dataSource.transaction(async (manager) => {
    const projectionStateRepo = manager.getRepository(AuthzMigrationState);
    const completed = await projectionStateRepo.findOneBy({ key: LEGACY_LOCAL_ROLE_ASSIGNMENT_PROJECTION_KEY });
    if (completed) {
      return null;
    }

    if (config.tenancyMode === 'pooled' && getPlatformDatabaseCapability()?.kind !== 'migration-execution') {
      throw new Error('Pooled legacy role projection requires the owner migration job before runtime startup');
    }

    const result = await permissionService.syncLegacyRoleAssignments({ now }, manager);
    await projectionStateRepo.upsert({
      id: generateId(),
      key: LEGACY_LOCAL_ROLE_ASSIGNMENT_PROJECTION_KEY,
      completedAt: now,
      details: JSON.stringify(result),
    }, { conflictPaths: ['key'], skipUpdateIfNoValuesChanged: true });
    return result;
  });
}

function buildVersioningIdentityKey(projectId: string, folderId: string | null | undefined, name: string, type: string): string {
  return `${projectId}:${normalizeNullableText(folderId) ?? ''}:${name}:${type}`;
}

function findSchemaObjectConflicts(sourceNames: string[], targetNames: string[]): string[] {
  const targetNameSet = new Set(targetNames);
  return sourceNames.filter((name) => targetNameSet.has(name)).sort((left, right) => left.localeCompare(right));
}

function formatSchemaObjectConflicts(kind: string, names: string[]): string | null {
  if (names.length === 0) {
    return null;
  }
  return `${kind}: ${names.join(', ')}`;
}

async function listSchemaTables(queryRunner: QueryRunner, schemaName: string): Promise<string[]> {
  const rows: Array<{ table_name: string }> = await queryRunner.query(
    "SELECT table_name FROM information_schema.tables WHERE table_schema = $1 AND table_type = 'BASE TABLE'",
    [schemaName]
  );
  return rows.map((row) => row.table_name);
}

async function listSchemaSequences(queryRunner: QueryRunner, schemaName: string): Promise<string[]> {
  const rows: Array<{ sequence_name: string }> = await queryRunner.query(
    "SELECT c.relname AS sequence_name " +
      "FROM pg_class c " +
      "JOIN pg_namespace n ON n.oid = c.relnamespace " +
      "LEFT JOIN pg_depend d ON d.objid = c.oid AND d.classid = 'pg_class'::regclass " +
      "  AND d.refclassid = 'pg_class'::regclass AND d.deptype IN ('a', 'i') " +
      "LEFT JOIN pg_class t ON t.oid = d.refobjid AND t.relkind IN ('r', 'p') " +
      "WHERE c.relkind = 'S' AND n.nspname = $1 AND t.oid IS NULL",
    [schemaName]
  );
  return rows.map((row) => row.sequence_name);
}

async function listSchemaEnums(queryRunner: QueryRunner, schemaName: string): Promise<string[]> {
  const rows: Array<{ type_name: string }> = await queryRunner.query(
    "SELECT t.typname AS type_name FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace WHERE n.nspname = $1 AND t.typtype = 'e'",
    [schemaName]
  );
  return rows.map((row) => row.type_name);
}

async function autoMigratePostgresSchema(queryRunner: QueryRunner, schemaName: string): Promise<void> {
  const sourceSchema = 'main';
  const targetSchema = schemaName;

  if (!targetSchema || targetSchema === sourceSchema || targetSchema === 'public') {
    return;
  }

  await ensureSchemaExistsWithRunner(queryRunner, targetSchema);

  const sourceTables = await listSchemaTables(queryRunner, sourceSchema);
  const sourceEnums = await listSchemaEnums(queryRunner, sourceSchema);
  const sourceSequences = await listSchemaSequences(queryRunner, sourceSchema);

  if (sourceTables.length === 0 && sourceEnums.length === 0 && sourceSequences.length === 0) {
    return;
  }

  const targetTables = await listSchemaTables(queryRunner, targetSchema);
  const targetEnums = await listSchemaEnums(queryRunner, targetSchema);
  const targetSequences = await listSchemaSequences(queryRunner, targetSchema);

  const tableConflicts = findSchemaObjectConflicts(sourceTables, targetTables);
  const enumConflicts = findSchemaObjectConflicts(sourceEnums, targetEnums);
  const sequenceConflicts = findSchemaObjectConflicts(sourceSequences, targetSequences);
  const conflictSummary = [
    formatSchemaObjectConflicts('tables', tableConflicts),
    formatSchemaObjectConflicts('enum types', enumConflicts),
    formatSchemaObjectConflicts('sequences', sequenceConflicts),
  ]
    .filter((value): value is string => Boolean(value))
    .join('; ');

  if (conflictSummary) {
    throw new Error(
      `Detected conflicting objects in both "${sourceSchema}" and "${targetSchema}" schemas (${conflictSummary}). ` +
      'Manual cleanup is required before automatic migration can run.'
    );
  }

  if (targetTables.length > 0 || targetEnums.length > 0 || targetSequences.length > 0) {
    console.log(
      `  ℹ️  Detected mixed schema state between "${sourceSchema}" and "${targetSchema}". ` +
        'Moving remaining objects to the configured schema.'
    );
  }

  console.log(
    `  🔁 Migrating ${sourceTables.length} table(s), ${sourceEnums.length} enum type(s), and ${sourceSequences.length} sequence(s) ` +
      `from "${sourceSchema}" to "${targetSchema}"...`
  );

  await queryRunner.startTransaction();
  try {
    for (const typeName of sourceEnums) {
      await queryRunner.query(
        `ALTER TYPE ${quoteIdentifier(sourceSchema)}.${quoteIdentifier(typeName)} SET SCHEMA ${quoteIdentifier(targetSchema)}`
      );
    }

    for (const sequenceName of sourceSequences) {
      await queryRunner.query(
        `ALTER SEQUENCE ${quoteIdentifier(sourceSchema)}.${quoteIdentifier(sequenceName)} SET SCHEMA ${quoteIdentifier(targetSchema)}`
      );
    }

    for (const tableName of sourceTables) {
      await queryRunner.query(
        `ALTER TABLE ${quoteIdentifier(sourceSchema)}.${quoteIdentifier(tableName)} SET SCHEMA ${quoteIdentifier(targetSchema)}`
      );
    }

    await queryRunner.commitTransaction();
    console.log(`  ✅ Schema migration completed to "${targetSchema}".`);
  } catch (error) {
    await queryRunner.rollbackTransaction();
    throw error;
  }
}

async function ensureCriticalVersioningSchemaIntegrity(
  queryRunner: QueryRunner,
  repair = true,
): Promise<void> {
  const integrityActions: string[] = [];

  const workingFilesTable = await queryRunner.getTable('working_files');
  const fileSnapshotsTable = await queryRunner.getTable('file_snapshots');

  if (!workingFilesTable || !fileSnapshotsTable) {
    throw new Error('Critical versioning tables are missing after migration startup');
  }

  if (!workingFilesTable.columns.some((column) => column.name === 'main_file_id')) {
    if (!repair) {
      throw new Error('Critical versioning schema integrity check failed: working_files.main_file_id missing');
    }
    integrityActions.push('added working_files.main_file_id');
    await queryRunner.addColumn(workingFilesTable, new TableColumn({
      name: 'main_file_id',
      type: 'text',
      isNullable: true,
    }));
  }

  if (!fileSnapshotsTable.columns.some((column) => column.name === 'main_file_id')) {
    if (!repair) {
      throw new Error('Critical versioning schema integrity check failed: file_snapshots.main_file_id missing');
    }
    integrityActions.push('added file_snapshots.main_file_id');
    await queryRunner.addColumn(fileSnapshotsTable, new TableColumn({
      name: 'main_file_id',
      type: 'text',
      isNullable: true,
    }));
  }

  const refreshedWorkingFilesTable = await queryRunner.getTable('working_files');
  const refreshedFileSnapshotsTable = await queryRunner.getTable('file_snapshots');

  if (!refreshedWorkingFilesTable || !refreshedFileSnapshotsTable) {
    throw new Error('Critical versioning tables could not be reloaded after schema repair');
  }

  if (!refreshedWorkingFilesTable.indices.some((index) => index.name === 'working_files_main_file_idx')) {
    if (!repair) {
      throw new Error('Critical versioning schema integrity check failed: working_files_main_file_idx missing');
    }
    integrityActions.push('created working_files_main_file_idx');
    await queryRunner.createIndex(refreshedWorkingFilesTable, new TableIndex({
      name: 'working_files_main_file_idx',
      columnNames: ['main_file_id'],
    }));
  }

  if (!refreshedFileSnapshotsTable.indices.some((index) => index.name === 'file_snapshots_main_file_idx')) {
    if (!repair) {
      throw new Error('Critical versioning schema integrity check failed: file_snapshots_main_file_idx missing');
    }
    integrityActions.push('created file_snapshots_main_file_idx');
    await queryRunner.createIndex(refreshedFileSnapshotsTable, new TableIndex({
      name: 'file_snapshots_main_file_idx',
      columnNames: ['main_file_id'],
    }));
  }

  const manager = queryRunner.manager;
  const fileRepo = manager.getRepository(File);
  const workingFileRepo = manager.getRepository(WorkingFile);
  const fileSnapshotRepo = manager.getRepository(FileSnapshot);

  const workingFilesMissingMainFileId = await workingFileRepo.find({
    where: { mainFileId: IsNull() },
    select: ['id', 'projectId', 'folderId', 'name', 'type'],
  });

  if (repair && workingFilesMissingMainFileId.length > 0) {
    const projectIds = [...new Set(workingFilesMissingMainFileId.map((file) => String(file.projectId)).filter((value) => value.length > 0))];
    const mainFiles = projectIds.length > 0
      ? await fileRepo.find({
          where: { projectId: In(projectIds) },
          select: ['id', 'projectId', 'folderId', 'name', 'type'],
        })
      : [];

    const fileIdByKey = new Map<string, string>();
    for (const mainFile of mainFiles) {
      fileIdByKey.set(
        buildVersioningIdentityKey(String(mainFile.projectId), mainFile.folderId, String(mainFile.name), String(mainFile.type)),
        String(mainFile.id)
      );
    }

    let repairedWorkingFiles = 0;
    for (const workingFile of workingFilesMissingMainFileId) {
      const resolvedMainFileId = fileIdByKey.get(
        buildVersioningIdentityKey(String(workingFile.projectId), workingFile.folderId, String(workingFile.name), String(workingFile.type))
      );
      if (!resolvedMainFileId) {
        continue;
      }

      await workingFileRepo.update({ id: String(workingFile.id) }, { mainFileId: resolvedMainFileId });
      repairedWorkingFiles += 1;
    }

    if (repairedWorkingFiles > 0) {
      integrityActions.push(`backfilled ${repairedWorkingFiles} working_files.main_file_id value(s)`);
    }
  }

  const fileSnapshotsMissingMainFileId = await fileSnapshotRepo.find({
    where: { mainFileId: IsNull() },
    select: ['id', 'workingFileId'],
  });

  if (repair && fileSnapshotsMissingMainFileId.length > 0) {
    const workingFileIds = [...new Set(fileSnapshotsMissingMainFileId.map((snapshot) => String(snapshot.workingFileId)).filter((value) => value.length > 0))];
    const workingFiles = workingFileIds.length > 0
      ? await workingFileRepo.find({
          where: { id: In(workingFileIds) },
          select: ['id', 'mainFileId'],
        })
      : [];

    const mainFileIdByWorkingFileId = new Map<string, string>();
    for (const workingFile of workingFiles) {
      if (!workingFile.mainFileId) {
        continue;
      }
      mainFileIdByWorkingFileId.set(String(workingFile.id), String(workingFile.mainFileId));
    }

    let repairedSnapshots = 0;
    for (const snapshot of fileSnapshotsMissingMainFileId) {
      const resolvedMainFileId = mainFileIdByWorkingFileId.get(String(snapshot.workingFileId));
      if (!resolvedMainFileId) {
        continue;
      }

      await fileSnapshotRepo.update({ id: String(snapshot.id) }, { mainFileId: resolvedMainFileId });
      repairedSnapshots += 1;
    }

    if (repairedSnapshots > 0) {
      integrityActions.push(`backfilled ${repairedSnapshots} file_snapshots.main_file_id value(s)`);
    }
  }

  const verifiedWorkingFilesTable = await queryRunner.getTable('working_files');
  const verifiedFileSnapshotsTable = await queryRunner.getTable('file_snapshots');
  const integrityIssues: string[] = [];

  if (!verifiedWorkingFilesTable?.columns.some((column) => column.name === 'main_file_id')) {
    integrityIssues.push('working_files.main_file_id missing');
  }
  if (!verifiedFileSnapshotsTable?.columns.some((column) => column.name === 'main_file_id')) {
    integrityIssues.push('file_snapshots.main_file_id missing');
  }
  if (!verifiedWorkingFilesTable?.indices.some((index) => index.name === 'working_files_main_file_idx')) {
    integrityIssues.push('working_files_main_file_idx missing');
  }
  if (!verifiedFileSnapshotsTable?.indices.some((index) => index.name === 'file_snapshots_main_file_idx')) {
    integrityIssues.push('file_snapshots_main_file_idx missing');
  }

  if (integrityIssues.length > 0) {
    throw new Error(`Critical versioning schema integrity check failed: ${integrityIssues.join(', ')}`);
  }

  if (integrityActions.length > 0) {
    console.warn(`  ⚠️  Reconciled critical versioning schema drift (${integrityActions.join('; ')})`);
  }
}

async function recordFreshMigrationBaseline(
  dataSource: DataSource,
  queryRunner: QueryRunner,
  dbType: ReturnType<typeof adapter.getDatabaseType>,
): Promise<void> {
  if (dbType !== 'spanner') {
    await dataSource.runMigrations({ fake: true });
    return;
  }

  // The Spanner migration ledger derives its generated primary key from the
  // complete migration name. Record the baseline through the native mutation API
  // without writing that generated column explicitly.
  const migrationsTableName = dataSource.options.migrationsTableName || 'migrations';
  if (!(await queryRunner.hasTable(migrationsTableName))) {
    await queryRunner.createTable(new Table({
      name: migrationsTableName,
      columns: [
        { name: 'id', type: 'int64', isPrimary: true },
        { name: 'timestamp', type: 'int64' },
        { name: 'name', type: 'string', length: 'max' },
      ],
    }));
  }

  const migrations = dataSource.migrations
    .map((migration) => {
      const name = migration.name || migration.constructor.name;
      const timestamp = Number(name.slice(-13));
      if (!Number.isSafeInteger(timestamp)) {
        throw new Error(`Spanner migration "${name}" does not end with a safe 13-digit timestamp`);
      }
      return { name, timestamp };
    })
    .sort((left, right) => left.timestamp - right.timestamp)
    .map((migration) => ({
      timestamp: migration.timestamp,
      name: migration.name,
    }));

  const spannerDatabase = (dataSource.driver as any).instanceDatabase;
  if (!spannerDatabase) {
    throw new Error('Spanner database handle is unavailable while recording the migration baseline');
  }
  await spannerDatabase.table(migrationsTableName).insert(migrations);
}

// v0.20.0 production images copied the migration TypeScript sources outside
// the compiled runtime tree. A fresh database was therefore synchronized to
// the current entity model, but its TypeORM migration ledger stayed empty.
// Keep this recovery deliberately pinned to that exact migration inventory so
// a future release cannot mistake a genuinely old schema for a v0.20.0 one.
const V020_PUBLISHED_IMAGE_MIGRATION_COUNT = 132;
const V020_PUBLISHED_IMAGE_LAST_MIGRATION = 1700000000130;

function hasV020PublishedImageMigrationInventory(dataSource: DataSource): boolean {
  const timestamps = (dataSource.migrations ?? [])
    .map((migration) => {
      const name = migration.name || migration.constructor.name;
      return Number(name.slice(-13));
    })
    .filter(Number.isSafeInteger);

  return timestamps.length === V020_PUBLISHED_IMAGE_MIGRATION_COUNT
    && Math.max(...timestamps) === V020_PUBLISHED_IMAGE_LAST_MIGRATION;
}

async function hasEmptyMigrationLedger(dataSource: DataSource, queryRunner: QueryRunner): Promise<boolean> {
  const executedMigrations = await new MigrationExecutor(dataSource, queryRunner).getExecutedMigrations();
  return executedMigrations.length === 0;
}

async function matchesCurrentEntityColumnShape(dataSource: DataSource, queryRunner: QueryRunner): Promise<boolean> {
  if (!dataSource.entityMetadatas.length) {
    return false;
  }

  for (const metadata of dataSource.entityMetadatas) {
    const table = await queryRunner.getTable(metadata.tablePath);
    if (!table) {
      return false;
    }

    const actualColumns = new Set(table.columns.map((column) => column.name));
    if (metadata.columns.some((column) => !actualColumns.has(column.databaseName))) {
      return false;
    }
  }

  return true;
}

async function recoverV020PublishedImageMigrationLedger(
  dataSource: DataSource,
  queryRunner: QueryRunner,
  dbType: ReturnType<typeof adapter.getDatabaseType>,
): Promise<boolean> {
  if (!hasV020PublishedImageMigrationInventory(dataSource)) {
    return false;
  }
  if (!(await hasEmptyMigrationLedger(dataSource, queryRunner))) {
    return false;
  }
  if (!(await matchesCurrentEntityColumnShape(dataSource, queryRunner))) {
    return false;
  }

  await recordFreshMigrationBaseline(dataSource, queryRunner, dbType);
  console.log('  ✅ Recovered the v0.20.0 published-image migration baseline');
  return true;
}

/**
 * Run database migrations using TypeORM
 * Database-agnostic implementation supporting PostgreSQL, Oracle, MySQL, SQL Server, Spanner
 */
export interface RunMigrationsOptions {
  /**
   * `apply` retains the historical bootstrap/migration behavior. `verify`
   * performs the same readiness and integrity checks without DDL so an API or
   * worker identity can run without migration authority.
   */
  mode?: 'apply' | 'verify';
}

async function verifySchemaEpochPolicy(
  queryRunner: QueryRunner,
  policyProfile: PostgresTenantPolicyProfile,
): Promise<void> {
  const rls = await verifyPostgresTenantRlsForPolicyProfile(queryRunner, policyProfile);
  if (rls.expected === 0 || rls.enforced !== rls.expected) {
    throw new Error(
      `Pooled tenancy requires the exact ${policyProfile} PostgreSQL RLS profile ` +
      `(expected ${rls.expected}, found ${rls.enforced}).`,
    );
  }
}

/** Execute the signed 0131 through 0135 transition without bootstrap or baseline
 * paths. Only the 0135 data repair leases owner access to the two group tables;
 * every stage's exact ledger and policy are verified before the next stage. */
async function runBoundedSchemaEpochOwnerMigration(
  dataSource: DataSource,
  manifest: ReturnType<typeof loadBundledSchemaEpochManifest>,
  runtimeRole: string | undefined,
): Promise<void> {
  bindDataSourceToSchemaEpoch(dataSource, manifest);

  const startingRunner = dataSource.createQueryRunner();
  let startingEpoch: Awaited<ReturnType<typeof verifyOwnerMigrationStartingEpoch>>;
  try {
    startingEpoch = await verifyOwnerMigrationStartingEpoch(dataSource, startingRunner, manifest);
    const profile = startingEpoch === 'owner-source'
      ? manifest.roles.ownerMigration.from.postgresPolicyProfile
      : manifest.acceptedDatabaseEpochs.find((epoch) => epoch.id === startingEpoch)!.postgresPolicyProfile;
    await verifySchemaEpochPolicy(startingRunner, profile);
  } finally {
    await startingRunner.release();
  }

  const executableMigrations = [...dataSource.migrations];
  if (startingEpoch === 'owner-source') {
    dataSource.migrations.splice(0, dataSource.migrations.length,
      ...executableMigrations.filter((migration) => Number(migration.name!.slice(-13)) <= manifest.roles.ownerMigration.intermediate.through));
    try {
      if (!(await dataSource.showMigrations())) {
        throw new Error('Signed owner transition expected migration 1700000000132 to be pending');
      }
      await dataSource.runMigrations({ transaction: 'all' });
    } finally {
      dataSource.migrations.splice(0, dataSource.migrations.length, ...executableMigrations);
    }
    const intermediateRunner = dataSource.createQueryRunner();
    try {
      const intermediate = await verifyExecutedSchemaEpoch(dataSource, intermediateRunner, manifest);
      if (intermediate.id !== 'post-enforcement') {
        throw new Error('Signed owner transition did not reach the exact 0132 intermediate ledger');
      }
      await verifySchemaEpochPolicy(intermediateRunner, intermediate.postgresPolicyProfile);
    } finally {
      await intermediateRunner.release();
    }
  } else if (startingEpoch === 'pre-enforcement') {
    throw new Error('Signed 0131 owner source must be classified as the exact owner-source ledger');
  }

  let reachedThrough=startingEpoch==='owner-source'
    ? manifest.roles.ownerMigration.intermediate.through
    : manifest.acceptedDatabaseEpochs.find(epoch=>epoch.id===startingEpoch)!.through;
  for (const target of manifest.acceptedDatabaseEpochs.slice(2)) {
    if(reachedThrough>=target.through)continue;
    dataSource.migrations.splice(0,dataSource.migrations.length,...executableMigrations.filter(migration=>Number(migration.name!.slice(-13))<=target.through));
    try {
      if(!await dataSource.showMigrations())throw new Error(`Signed owner transition expected migration ${target.through}`);
      const migrate = () => dataSource.runMigrations({transaction:'all'});
      if (target.id === 'platform-group-ownership') {
        await withPostgresMigrationContext(dataSource, 'apply', migrate, {
          tables: new Set(['authz_groups', 'authz_group_memberships']),
        });
      } else {
        await migrate();
      }
    }finally{dataSource.migrations.splice(0,dataSource.migrations.length,...executableMigrations);}
    const stage=dataSource.createQueryRunner();
    try {
      const reached=await verifyExecutedSchemaEpoch(dataSource,stage,manifest);
      if(reached.id!==target.id)throw new Error(`Signed owner transition did not reach ${target.id}`);
      await verifySchemaEpochPolicy(stage,reached.postgresPolicyProfile);
      reachedThrough=reached.through;
    }finally{await stage.release();}
  }

  const verifiedRunner = dataSource.createQueryRunner();
  try {
    const accepted = await verifyExecutedSchemaEpoch(dataSource, verifiedRunner, manifest);
    if (accepted.id !== 'domain-membership') {
      throw new Error('Signed owner transition did not reach the exact 0136 domain membership ledger');
    }
    const cohortMetadata = dataSource.getMetadata('ReleaseEffectCohort');
    await assertReleaseEffectCohortTableShape(
      verifiedRunner,
      expectedReleaseEffectCohortTable(verifiedRunner, cohortMetadata.tablePath),
    );
    await verifySchemaEpochPolicy(verifiedRunner, accepted.postgresPolicyProfile);
    if (runtimeRole !== undefined) {
      await grantSchemaEpochReleaseEffectCohortRuntimePrivileges(dataSource, verifiedRunner, runtimeRole);
      await grantSchemaEpochCloudPasskeyRuntimePrivileges(dataSource, verifiedRunner, runtimeRole);
    }
    console.log(
      `  ✅ Verified immutable database schema epoch ${accepted.id} ` +
      `(through ${accepted.through})`,
    );
  } finally {
    await verifiedRunner.release();
  }
  console.log('✅ Bounded schema-epoch owner migration complete');
}

async function runMigrationsForInvocation(
  options: RunMigrationsOptions,
  invocation: 'application-startup' | 'owner-migration' | 'schema-epoch-preflight',
) {
  const mode = options.mode ?? 'apply';
  console.log(mode === 'apply'
    ? '🔄 Running database migrations...'
    : '🔎 Verifying database migration readiness...');
  
  const dbType = adapter.getDatabaseType();
  const schemaName = adapter.getSchemaName();
  const schemaEpochManifest = loadBundledSchemaEpochManifest();
  const schemaEpochApplies = isSchemaEpochManifestApplicable(schemaEpochManifest, {
    databaseType: dbType,
    tenancyMode: config.tenancyMode,
  });
  if (schemaEpochApplies) assertSchemaEpochInvocation(schemaEpochManifest, invocation, mode);
  const boundedSchemaEpochOwner = schemaEpochApplies && invocation === 'owner-migration';
  const schemaEpochPreflight = schemaEpochApplies && invocation === 'schema-epoch-preflight';
  const runtimeRole = process.env.EG_POSTGRES_RUNTIME_ROLE;
  if (schemaEpochPreflight && runtimeRole === undefined) {
    throw new Error('Schema-epoch preflight requires the configured PostgreSQL runtime role');
  }
  if (runtimeRole !== undefined && (dbType !== 'postgres' || (mode !== 'apply' && !schemaEpochPreflight))) {
    throw new Error('EG_POSTGRES_RUNTIME_ROLE is supported only by PostgreSQL apply-mode migration jobs');
  }
  
  // Ensure schema exists BEFORE DataSource init (migrations need the schema)
  if (mode === 'apply' && !boundedSchemaEpochOwner && schemaName && schemaName !== 'public') {
    try {
      await ensureSchemaExists(schemaName);
      console.log(`  ✅ Schema "${schemaName}" ensured`);
    } catch (error: any) {
      if (dbType === 'oracle') {
        console.log(`  ℹ️  Oracle schema "${schemaName}" should be created by DBA`);
      } else {
        console.log(`  Note: Schema creation: ${error.message}`);
      }
    }
  }

  try {
    // Initialize TypeORM DataSource (runs pending migrations if any)
    const dataSource = await getDataSource();
    if (boundedSchemaEpochOwner) {
      return await runBoundedSchemaEpochOwnerMigration(dataSource, schemaEpochManifest, runtimeRole);
    }
    return await withPostgresMigrationContext(dataSource, mode, async () => {
    if (schemaEpochApplies) bindDataSourceToSchemaEpoch(dataSource, schemaEpochManifest);
    let acceptedDatabaseEpoch: AcceptedDatabaseEpoch | null = null;
    let initializedFreshSchema = false;
    if (dbType === 'spanner' && mode === 'apply') {
      await ensureSpannerTypeOrmMigrationLedgerV1(dataSource);
    }

    const queryRunner = dataSource.createQueryRunner();
    try {
      if (mode === 'apply' && !boundedSchemaEpochOwner && dbType === 'postgres' && schemaName) {
        try {
          await autoMigratePostgresSchema(queryRunner, schemaName);
        } catch (error) {
          console.error('❌ Schema auto-migration failed. Aborting startup.');
          throw error;
        }
      }

      const coreBootstrapEntities = [
        User,
        RefreshToken,
        EnvironmentTag,
        PlatformSettings,
        EmailTemplate,
        GitProvider,
        GitCredential,
        Invitation,
        Tenant,
        TenantLoginPolicy,
      ];

      const missingTables: string[] = [];
      for (const entity of coreBootstrapEntities) {
        const metadata = dataSource.getMetadata(entity);
        // The separately credentialed schema-epoch preflight is intentionally
        // denied business-table access. PostgreSQL information_schema (and
        // therefore TypeORM hasTable) hides those relations from that login,
        // so this one path uses the parameterized pg_catalog probe.
        const hasTable = schemaEpochPreflight
          ? await postgresCatalogTableExists(queryRunner, metadata)
          : await queryRunner.hasTable(metadata.tablePath);
        if (!hasTable) {
          missingTables.push(metadata.tablePath);
        }
      }

      if (missingTables.length > 0 && mode === 'verify') {
        throw new Error(
          `Database schema is not ready; migration identity must create ${missingTables.join(', ')}`,
        );
      }

      // Only application and ordinary owner invocations can inspect or repair
      // business rows. Schema-epoch preflight continues with its signed ledger,
      // catalog-backed policy, cohort-shape and runtime-grant checks below.
      if (!schemaEpochPreflight) {
        let hadCanonicalTableBeforeBootstrap =
          missingTables.length < coreBootstrapEntities.length;
        if (
          !hadCanonicalTableBeforeBootstrap
          && dataSource.entityMetadatas?.length
        ) {
          const coreTablePaths = new Set(
            coreBootstrapEntities.map((entity) => dataSource.getMetadata(entity).tablePath),
          );
          for (const metadata of dataSource.entityMetadatas) {
            if (
              !coreTablePaths.has(metadata.tablePath)
              && await queryRunner.hasTable(metadata.tablePath)
            ) {
              hadCanonicalTableBeforeBootstrap = true;
              break;
            }
          }
        }

        if (missingTables.length > 0) {
          console.log(
            `  ℹ️  Database bootstrap required (missing ${missingTables.length} core table(s): ${missingTables.join(', ')}). Running TypeORM synchronize().`
          );
          await dataSource.synchronize();
          if (!hadCanonicalTableBeforeBootstrap) {
            // A fully empty database was created directly from the current
            // entity model. Historical migrations are already represented in
            // that schema and must be recorded without replaying legacy-only
            // transformations against it.
            await recordFreshMigrationBaseline(dataSource, queryRunner, dbType);
            initializedFreshSchema = true;
            console.log('  ✅ Fresh current schema recorded at the latest migration baseline');
          }
        }

        if (
          mode === 'apply'
          && !initializedFreshSchema
          && await recoverV020PublishedImageMigrationLedger(dataSource, queryRunner, dbType)
        ) {
          initializedFreshSchema = true;
        }
      }

    } finally {
      await queryRunner.release();
    }

    // Run pending migrations
    if (!initializedFreshSchema) {
      const pendingMigrations = await dataSource.showMigrations();
      if (pendingMigrations) {
        if (mode === 'verify') {
          throw new Error('Database has pending migrations; run the migration job before application rollout.');
        }
        console.log('  Running pending migrations...');
        await dataSource.runMigrations({
          transaction: dbType === 'spanner' ? 'none' : 'all',
        });
      }
    }

    if (schemaEpochApplies) {
      const epochRunner = dataSource.createQueryRunner();
      try {
        acceptedDatabaseEpoch = await verifyExecutedSchemaEpoch(dataSource, epochRunner, schemaEpochManifest);
      } finally {
        await epochRunner.release();
      }
      console.log(
        `  ✅ Verified immutable database schema epoch ${acceptedDatabaseEpoch.id} ` +
        `(through ${acceptedDatabaseEpoch.through})`,
      );
    }

    const integrityRunner = dataSource.createQueryRunner();
    try {
      if (dbType === 'postgres') {
        if (mode === 'apply') {
          await new AddPostgresTenantRls1700000000126().up(integrityRunner);
        }
        if (config.tenancyMode === 'pooled') {
          if (mode === 'verify') await assertRestrictedPostgresRuntimeRole(integrityRunner);
          if (schemaEpochApplies) {
            const cohortMetadata = dataSource.getMetadata('ReleaseEffectCohort');
            await assertReleaseEffectCohortTableShape(
              integrityRunner,
              expectedReleaseEffectCohortTable(integrityRunner, cohortMetadata.tablePath),
            );
          }
          const rls = acceptedDatabaseEpoch
            ? await verifyPostgresTenantRlsForPolicyProfile(
              integrityRunner,
              acceptedDatabaseEpoch.postgresPolicyProfile,
              schemaEpochPreflight ? postgresCatalogTableExists : undefined,
            )
            : await verifyPostgresTenantRls(integrityRunner);
          if (rls.expected === 0 || rls.enforced !== rls.expected) {
            throw new Error(`Pooled tenancy requires enforced PostgreSQL RLS policies (expected ${rls.expected}, found ${rls.enforced}).`);
          }
          const role = await verifyPostgresTenantRlsRole(integrityRunner);
          if (role.superuser || role.bypassRls) {
            throw new Error(
              `Pooled tenancy requires a restricted PostgreSQL application role; ${role.role} must not be superuser or have BYPASSRLS.`,
            );
          }
        }
        if (schemaEpochPreflight && runtimeRole !== undefined) {
          await verifySchemaEpochReleaseEffectCohortRuntimePrivileges(dataSource, integrityRunner, runtimeRole);
          await verifySchemaEpochCloudPasskeyRuntimePrivileges(dataSource, integrityRunner, runtimeRole);
        }
      }
      if (!schemaEpochPreflight) {
        await ensureCriticalVersioningSchemaIntegrity(integrityRunner, mode === 'apply');
      }
      if (runtimeRole !== undefined && mode === 'apply') await refreshPostgresRuntimeGrants(integrityRunner, runtimeRole);
    } finally {
      await integrityRunner.release();
    }
    if (
      dbType === 'postgres'
      && config.tenancyMode === 'pooled'
      && mode === 'apply'
    ) {
      await permissionService.seedRbacFoundation(dataSource);
      await projectLegacyLocalRoleAssignmentsOnce(dataSource);
    }
    
    console.log(mode === 'apply'
      ? '✅ Database migrations complete'
      : '✅ Database migration readiness verified');
    });
  } catch (error: any) {
    console.error('❌ Migration failed:', error.message);
    throw error;
  }
}

/**
 * Application/bootstrap entrypoint. The signed bridge manifest rejects apply
 * for pooled PostgreSQL even if an environment setting requests it.
 */
export async function runMigrations(options: RunMigrationsOptions = {}) {
  return runMigrationsForInvocation(options, 'application-startup');
}

/**
 * Owner-job-only entrypoint used by the chart's separately credentialed hook.
 * The bundled manifest filters TypeORM to its exact executable ceiling before
 * any pending migration is evaluated or applied.
 */
export async function runSchemaEpochOwnerMigrations() {
  return runMigrationsForInvocation({ mode: 'apply' }, 'owner-migration');
}

/** Separately credentialed, read-only preflight. It verifies both the accepted
 * epoch/policy and the exact configured runtime grant before cohort opening. */
export async function runSchemaEpochPreflight() {
  return runMigrationsForInvocation({ mode: 'verify' }, 'schema-epoch-preflight');
}

/**
 * Seed initial data required for the application
 * Uses TypeORM upsert for database-agnostic seeding
 */
export async function seedInitialData() {
  console.log('🌱 Seeding initial data...');
  const { authzGroupService } = await import('../services/platform-admin/AuthzGroupService.js');
  
  const dataSource = await getDataSource();
  const now = Date.now();
  
  // Seed default environment tags using TypeORM upsert
  try {
    const envTagRepo = dataSource.getRepository(EnvironmentTag);
    await envTagRepo.upsert([
      { id: 'env-dev', name: 'Dev', color: '#22c55e', manualDeployAllowed: true, sortOrder: 0, isDefault: true, createdAt: now, updatedAt: now },
      { id: 'env-test', name: 'Test', color: '#eab308', manualDeployAllowed: true, sortOrder: 1, isDefault: false, createdAt: now, updatedAt: now },
      { id: 'env-staging', name: 'Staging', color: '#f97316', manualDeployAllowed: false, sortOrder: 2, isDefault: false, createdAt: now, updatedAt: now },
      { id: 'env-production', name: 'Production', color: '#ef4444', manualDeployAllowed: false, sortOrder: 3, isDefault: false, createdAt: now, updatedAt: now },
    ], { conflictPaths: ['id'], skipUpdateIfNoValuesChanged: true });
    console.log('  ✅ environment_tags seeded');
  } catch (error: any) {
    console.log('  Note: environment_tags:', error.message);
  }
  
  // Seed default platform settings (insert only — never overwrite existing branding data)
  try {
    const platformSettingsRepo = dataSource.getRepository(PlatformSettings);
    const existing = await platformSettingsRepo.findOne({ where: { id: 'default' } });
    if (!existing) {
      await platformSettingsRepo.insert({ id: 'default', updatedAt: now });
    }
    console.log('  ✅ platform_settings seeded');
  } catch (error: any) {
    console.log('  Note: platform_settings:', error.message);
  }
  
  try {
    const tenantRepo = dataSource.getRepository(Tenant);
    const existingTenant = await tenantRepo.findOneBy({ id: 'tenant-default' });
    if (config.tenancyMode === 'pooled' && existingTenant && existingTenant.status !== 'active') throw new Error('Default tenant is not active');
    if (!existingTenant) {
      await tenantRepo.insert({
        id: 'tenant-default', name: 'Default', slug: 'default', status: 'active',
        placementKey: 'local', placementEpoch: 1, createdByUserId: null, createdAt: now, updatedAt: now,
      });
    }
    await runWithTenantDatabaseContext({tenantId:'tenant-default',tenantSlug:'default'}, async () => {
    const policyRepo = dataSource.getRepository(TenantLoginPolicy);
    const existingPolicy = await policyRepo.findOneBy({ tenantId: 'tenant-default' });
    if (!existingPolicy) {
      await policyRepo.insert({
        id: 'tenant-default-login-policy', tenantId: 'tenant-default', localPasswordMode: 'auto',
        providerSelectionMode: 'chooser', updatedByUserId: null, createdAt: now, updatedAt: now,
      });
    }
    });
    console.log('  ✅ native default tenant and login policy seeded');
  } catch (error: any) {
    console.log('  Note: native tenant seed:', error.message);
    if (config.tenancyMode === 'pooled') throw error;
  }
  
  // Seed default email templates
  try {
    const emailTemplateRepo = dataSource.getRepository(EmailTemplate);
    await emailTemplateRepo.upsert([
      {
        id: 'tpl-invite',
        type: 'invite',
        name: 'User Invitation',
        subject: "You've been invited to {{platformName}}",
        htmlTemplate: '<h1>Welcome to {{platformName}}</h1><p>You have been invited by {{inviterName}} to join {{platformName}}.</p><p><a href="{{inviteLink}}">Accept Invitation</a></p><p>This invitation expires in {{expiresIn}}.</p>',
        textTemplate: 'Welcome to {{platformName}}\n\nYou have been invited by {{inviterName}} to join {{platformName}}.\n\nAccept your invitation: {{inviteLink}}\n\nThis invitation expires in {{expiresIn}}.',
        variables: '["platformName", "inviterName", "inviteLink", "expiresIn"]',
        isActive: true,
        createdAt: now,
        updatedAt: now,
      },
      {
        id: 'tpl-password-reset',
        type: 'password_reset',
        name: 'Password Reset',
        subject: 'Reset your {{platformName}} password',
        htmlTemplate: '<h1>Password Reset Request</h1><p>We received a request to reset your password for {{platformName}}.</p><p><a href="{{resetLink}}">Reset Password</a></p><p>If you didn\'t request this, you can safely ignore this email.</p><p>This link expires in {{expiresIn}}.</p>',
        textTemplate: 'Password Reset Request\n\nWe received a request to reset your password for {{platformName}}.\n\nReset your password: {{resetLink}}\n\nIf you didn\'t request this, you can safely ignore this email.\n\nThis link expires in {{expiresIn}}.',
        variables: '["platformName", "resetLink", "expiresIn"]',
        isActive: true,
        createdAt: now,
        updatedAt: now,
      },
      {
        id: 'tpl-welcome',
        type: 'welcome',
        name: 'Welcome Email',
        subject: 'Welcome to {{platformName}}!',
        htmlTemplate: '<h1>Welcome to {{platformName}}!</h1><p>Hi {{userName}},</p><p>Your account has been created successfully.</p><p><a href="{{loginLink}}">Login to get started</a></p>',
        textTemplate: 'Welcome to {{platformName}}!\n\nHi {{userName}},\n\nYour account has been created successfully.\n\nLogin to get started: {{loginLink}}',
        variables: '["platformName", "userName", "loginLink"]',
        isActive: true,
        createdAt: now,
        updatedAt: now,
      },
      {
        id: 'tpl-email-verification',
        type: 'email_verification',
        name: 'Email Verification',
        subject: 'Verify your email for {{platformName}}',
        htmlTemplate: '<h1>Verify Your Email</h1><p>Hi {{userName}},</p><p>Please verify your email address by clicking the link below:</p><p><a href="{{verifyLink}}">Verify Email</a></p><p>This link expires in {{expiresIn}}.</p>',
        textTemplate: 'Verify Your Email\n\nHi {{userName}},\n\nPlease verify your email address: {{verifyLink}}\n\nThis link expires in {{expiresIn}}.',
        variables: '["platformName", "userName", "verifyLink", "expiresIn"]',
        isActive: true,
        createdAt: now,
        updatedAt: now,
      },
    ], {
      conflictPaths: ['id'],
      // Oracle's MERGE change detection compares the HTML and text CLOBs.
      skipUpdateIfNoValuesChanged: dataSource.options.type !== 'oracle',
    });
    console.log('  ✅ email_templates seeded');
  } catch (error: any) {
    console.log('  Note: email_templates:', error.message);
  }
  
  try {
    await permissionService.seedRbacFoundation(dataSource, now);
    console.log('  ✅ RBAC permission catalog and system roles seeded');
  } catch (error: any) {
    console.log('  Note: RBAC foundation:', error.message);
    if (config.tenancyMode === 'pooled') throw error;
  }

  try {
    const result = await authzGroupService.seedDefaultPlatformGroups(dataSource, now);
    console.log(`  ✅ default platform groups seeded (${result.groups} groups, ${result.assignments} role assignments)`);
  } catch (error: any) {
    console.log('  Note: default platform groups:', error.message);
    if (config.tenancyMode === 'pooled') throw error;
  }

  try {
    const result = await authzGroupService.backfillAuthenticatedUserMemberships(dataSource, now);
    console.log(`  ✅ authenticated-user memberships reconciled (${result.created} created across ${result.scanned} active users)`);
  } catch (error: any) {
    console.log('  Note: authenticated-user membership backfill:', error.message);
    if (config.tenancyMode === 'pooled') throw error;
  }

  try {
    const result = await authzGroupService.backfillLegacyPlatformAdministratorMemberships(dataSource, now);
    console.log(`  ✅ legacy platform-admin memberships reconciled (${result.created} created across ${result.scanned} active admins)`);
  } catch (error: any) {
    console.log('  Note: legacy platform-admin membership backfill:', error.message);
    if (config.tenancyMode === 'pooled') throw error;
  }

  const projectionResult = await projectLegacyLocalRoleAssignmentsOnce(dataSource, now);
  if (projectionResult) {
    console.log(`  ✅ legacy local role assignments projected once (${projectionResult.upserted} upserted, ${projectionResult.removed} removed)`);
  }

  
  console.log('✅ Initial data seeding complete');
}

/**
 * Initialize database - run migrations and seed data
 */
export async function runDatabaseInitialization(
  mode: 'apply' | 'verify',
  operations: {
    migrate: (options: { mode: 'apply' | 'verify' }) => Promise<unknown>;
    seed: () => Promise<unknown>;
  },
) {
  await operations.migrate({ mode });
  if (mode === 'apply') await operations.seed();
}

export async function initializeDatabase() {
  await runDatabaseInitialization(config.databaseStartupMode, {
    migrate: runMigrations,
    seed: seedInitialData,
  });
}
