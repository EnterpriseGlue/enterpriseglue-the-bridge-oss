import type { DataSource, QueryRunner } from 'typeorm';
import {
  applySchemaEpochRuntimeTablePrivileges,
  inspectSchemaEpochRuntimeRole,
  verifyJournalCatalogue,
  readSchemaEpochRuntimeDirectTablePrivileges,
  readSchemaEpochRuntimeEffectiveTablePrivileges,
} from './postgres-runtime-grants.js';
import {
  assertReleaseEffectCohortTableShape,
  expectedReleaseEffectCohortTable,
} from './release-effect-cohort-schema.js';

const ROLE_PATTERN = /^[a-z_][a-z0-9_]{0,62}$/;
const EXPECTED_PRIVILEGES = ['INSERT', 'SELECT', 'UPDATE'];

/** Grant only the exact DML needed by the 0131 cohort protocol. This does not
 * invoke the generic grant refresh, alter default privileges, or touch any
 * pre-existing table. */
export async function grantSchemaEpochReleaseEffectCohortRuntimePrivileges(
  dataSource: DataSource,
  queryRunner: QueryRunner,
  runtimeRole: string,
): Promise<void> {
  const { schema, tableName } = await verifyRuntimeRoleAndTable(dataSource, queryRunner, runtimeRole);
  await applySchemaEpochRuntimeTablePrivileges(queryRunner, schema, tableName, runtimeRole);
  await verifySchemaEpochReleaseEffectCohortRuntimePrivileges(dataSource, queryRunner, runtimeRole);
}

async function verifyRuntimeRoleAndTable(
  dataSource: DataSource,
  queryRunner: QueryRunner,
  runtimeRole: string,
): Promise<{ schema: string; tableName: string }> {
  if (!ROLE_PATTERN.test(runtimeRole)) throw new Error('Schema-epoch runtime role is invalid');
  const schema = String(
    (dataSource.options as typeof dataSource.options & { schema?: string }).schema || 'public',
  );
  const metadata = dataSource.getMetadata('ReleaseEffectCohort');
  if (
    (metadata.schema || schema) !== schema
    || (queryRunner.connection.options.type !== 'postgres' && !await queryRunner.hasTable(metadata.tablePath))
  ) {
    throw new Error('Schema-epoch release-effect cohort table is not the exact owner-schema relation');
  }
  await assertReleaseEffectCohortTableShape(
    queryRunner,
    expectedReleaseEffectCohortTable(queryRunner, metadata.tablePath),
  );

  const roles = await inspectSchemaEpochRuntimeRole(queryRunner, runtimeRole, schema);
  if (roles.length !== 1 || roles[0].safe !== true || roles[0].schema_usage !== true) {
    throw new Error('Schema-epoch runtime role must be restricted, nonowning, membership-free, and have schema USAGE');
  }

  return {
    schema,
    tableName: metadata.tableName,
  };
}

/** Read-only preflight for the exact configured role and 0131 table grant. */
export async function verifySchemaEpochReleaseEffectCohortRuntimePrivileges(
  dataSource: DataSource,
  queryRunner: QueryRunner,
  runtimeRole: string,
): Promise<void> {
  await verifyRuntimeRoleAndTable(dataSource, queryRunner, runtimeRole);
  const schema = String(
    (dataSource.options as typeof dataSource.options & { schema?: string }).schema || 'public',
  );
  const metadata = dataSource.getMetadata('ReleaseEffectCohort');

  // information_schema.role_table_grants deliberately hides grants from a
  // membership-free preflight login that is neither grantor nor grantee. Read
  // the relation ACL itself so that a distinct, restricted verifier observes
  // the exact direct grant without acquiring membership in the runtime role.
  const grants = await readSchemaEpochRuntimeDirectTablePrivileges(
    queryRunner,
    runtimeRole,
    schema,
    metadata.tableName,
  );
  if (JSON.stringify(grants.map((row) => row.privilege_type)) !== JSON.stringify(EXPECTED_PRIVILEGES)) {
    throw new Error('Schema-epoch runtime role did not receive the exact release-effect cohort privileges');
  }
  const effective = await readSchemaEpochRuntimeEffectiveTablePrivileges(
    queryRunner,
    runtimeRole,
    schema,
    metadata.tableName,
  );
  if (
    effective.length !== 1
    || effective[0].select_ok !== true
    || effective[0].insert_ok !== true
    || effective[0].update_ok !== true
    || effective[0].delete_ok !== false
    || effective[0].truncate_ok !== false
    || effective[0].references_ok !== false
    || effective[0].trigger_ok !== false
    || effective[0].public_grant !== false
    || effective[0].column_grant !== false
  ) throw new Error('Schema-epoch runtime role has unexpected effective release-effect cohort privileges');
}

// Journal authorization is independent of the mutable cohort table. The
// runtime inserts two immutable rows per operation, never edits a prior row.
export async function checkReleaseJournalAccess(
  ds: DataSource, runner: QueryRunner, role: string, grant: boolean,
): Promise<void> {
  const { schema } = await verifyRuntimeRoleAndTable(ds, runner, role);
  const meta = ds.getMetadata('ReleaseEffectEntry');
  const table = 'release_effect_journal';
  if ((meta.schema || schema) !== schema || meta.tableName !== table) throw Error('Wrong release journal');
  await verifyJournalCatalogue(runner, schema);
  if (grant) await applySchemaEpochRuntimeTablePrivileges(runner, schema, table, role, ['SELECT', 'INSERT']);
  const direct = await readSchemaEpochRuntimeDirectTablePrivileges(runner, role, schema, table);
  const effective = await readSchemaEpochRuntimeEffectiveTablePrivileges(runner, role, schema, table);
  const [rights] = effective;
  if (direct.map(row => row.privilege_type).join(',') !== 'INSERT,SELECT' || effective.length !== 1 ||
      !rights || rights.insert_ok !== true || rights.select_ok !== true ||
      [rights.update_ok, rights.delete_ok, rights.truncate_ok, rights.references_ok, rights.trigger_ok,
       rights.public_grant, rights.column_grant].some(value => value !== false)) {
    throw Error('The managed release journal requires append-only access');
  }
}
