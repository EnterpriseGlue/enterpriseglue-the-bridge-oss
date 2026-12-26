import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DataSource, getMetadataArgsStorage } from 'typeorm';
import type { Pool } from 'pg';
import {
  postgresCatalogTableExists,
  verifyPostgresTenantRlsForPolicyProfile,
} from '@enterpriseglue/shared/db/postgres-tenant-rls.js';
import { applyDualContextPostgresTenantPolicies } from '@enterpriseglue/shared/db/postgres-tenant-policy.js';
import {
  grantSchemaEpochReleaseEffectCohortRuntimePrivileges, checkReleaseJournalAccess,
  verifySchemaEpochReleaseEffectCohortRuntimePrivileges,
} from '@enterpriseglue/shared/db/schema-epoch-runtime-grant.js';
import { EnforceExplicitPostgresContext1700000000132 } from '@enterpriseglue/shared/db/migrations/1700000000132-enforce-explicit-postgres-context.js';
import { AddCloudEmailPasskeys1700000000133 } from '@enterpriseglue/shared/db/migrations/1700000000133-add-cloud-email-passkeys.js';
import {
  grantSchemaEpochCloudPasskeyRuntimePrivileges,
  verifySchemaEpochCloudPasskeyRuntimePrivileges,
} from '@enterpriseglue/shared/db/schema-epoch-cloud-passkey-grant.js';
import { CloudEmailSignup } from '@enterpriseglue/shared/infrastructure/persistence/entities/CloudEmailSignup.js';
import { CloudPasskey } from '@enterpriseglue/shared/infrastructure/persistence/entities/CloudPasskey.js';
import { CloudPasskeyChallenge } from '@enterpriseglue/shared/infrastructure/persistence/entities/CloudPasskeyChallenge.js';

import { TenantDiscoveryDomain } from '@enterpriseglue/shared/infrastructure/persistence/entities/TenantDiscoveryDomain.js';
import { TenantDomainMembership } from '@enterpriseglue/shared/infrastructure/persistence/entities/TenantDomainMembership.js';
import { AddDomainMembership1700000000136 } from '@enterpriseglue/shared/db/migrations/1700000000136-add-domain-membership.js';

import { ReleaseEffectEntry, ReleaseEffectCohort } from '@enterpriseglue/shared/infrastructure/persistence/entities/PluginPlatform.js';
import { AddReleaseEffectJournal1700000000139 } from '@enterpriseglue/shared/db/migrations/1700000000139-add-release-effect-journal.js';
import { releaseEffectInventorySha256 } from '@enterpriseglue/shared/services/platform-admin/ReleaseEffectSettlementService.js';
import { ReleaseEffectJournal, readJournal } from '@enterpriseglue/shared/services/platform-admin/ReleaseEffectJournal.js';

const accountEntities = [ReleaseEffectEntry, ReleaseEffectCohort, CloudEmailSignup, CloudPasskey, CloudPasskeyChallenge, TenantDiscoveryDomain, TenantDomainMembership];

const env = (name: string, fallback: string) =>
  process.env[`MIGRATION_TEST_${name}`] || process.env[name] || fallback;
const schema = `epoch_bridge_${Date.now()}`;
const tablePath = `${schema}.projects`;
const quoteIdentifier = (value: string) => `"${value.replace(/"/g, '""')}"`;
const tableRef = `${quoteIdentifier(schema)}.${quoteIdentifier('projects')}`;
const cohortTablePath = `${schema}.release_effect_cohorts`;
const cohortTableRef = `${quoteIdentifier(schema)}.${quoteIdentifier('release_effect_cohorts')}`;
const runtimeRole = `epoch_runtime_${Date.now()}`;
const preflightRole = `epoch_preflight_${Date.now()}`;
const preflightPassword = 'epoch_preflight_membership_free_password';
const legacyPredicate = "COALESCE(NULLIF(current_setting('enterpriseglue.tenancy_mode', true), ''), 'single') <> 'pooled' OR tenant_id = NULLIF(current_setting('enterpriseglue.tenant_id', true), '')";

let pool: Pool;
let ownerDataSource: DataSource;
let preflightDataSource: DataSource;
const originalSchemas: Array<{ table: { schema?: string }; schema?: string }> = [];

const tenantTables = [
  { tableName: 'projects', columns: ['tenant_id'] },
  { tableName: 'users', columns: ['tenant_id'] },
  { tableName: 'authz_group_memberships', columns: ['tenant_id'] },
  { tableName: 'audit_logs', columns: ['tenant_id'] },
];

function runner() {
  return {
    connection: {
      options: { type: 'postgres', schema },
      driver: { escape: quoteIdentifier },
      entityMetadatas: tenantTables.map(({ tableName, columns }) => ({
        tableName,
        tablePath: `${schema}.${tableName}`,
        schema,
        columns: columns.map((databaseName) => ({ databaseName })),
      })),
    },
    hasTable: async (value: string) => tenantTables.some(({ tableName }) => value === `${schema}.${tableName}`),
    query: async (sql: string, parameters?: unknown[]) => (await pool.query(sql, parameters)).rows,
  } as any;
}

function preflightPolicyRunner() {
  const ownerRunner = runner();
  return {
    connection: ownerRunner.connection,
    query: (sql: string, parameters?: unknown[]) => preflightDataSource.query(sql, parameters),
  } as any;
}

describe('PostgreSQL schema-epoch bridge policy readiness', () => {
  beforeAll(async () => {
    for (const entity of accountEntities) {
      const table = getMetadataArgsStorage().tables.find((entry) => entry.target === entity);
      if (!table) throw new Error(`Missing signed metadata for ${entity.name}`);
      originalSchemas.push({ table, schema: table.schema });
      table.schema = schema;
    }
    const pgModule = await import('pg');
    const PoolConstructor = (pgModule.default?.Pool || pgModule.Pool) as typeof import('pg').Pool;
    pool = new PoolConstructor({
      host: env('POSTGRES_HOST', 'localhost'),
      port: Number(env('POSTGRES_PORT', '5432')),
      user: env('POSTGRES_USER', 'postgres'),
      password: env('POSTGRES_PASSWORD', 'postgres'),
      database: env('POSTGRES_DATABASE', 'postgres'),
      ssl: env('POSTGRES_SSL', 'false') === 'true' ? { rejectUnauthorized: false } : false,
    });
    await pool.query(`CREATE SCHEMA ${quoteIdentifier(schema)}`);
    await pool.query(`CREATE TABLE ${tableRef} (id text PRIMARY KEY, tenant_id text NOT NULL)`);
    await pool.query(`CREATE TABLE ${quoteIdentifier(schema)}.users (id text PRIMARY KEY, tenant_id text, is_active boolean NOT NULL)`);
    await pool.query(`CREATE TABLE ${quoteIdentifier(schema)}.authz_group_memberships (
      id text PRIMARY KEY, tenant_id text, group_id text NOT NULL, user_id text NOT NULL,
      expires_at bigint, source text NOT NULL, source_ref text, created_by_id text,
      created_at bigint NOT NULL, updated_at bigint NOT NULL
    )`);
    await pool.query(`CREATE TABLE ${quoteIdentifier(schema)}.audit_logs (id text PRIMARY KEY, tenant_id text, action text NOT NULL)`);
    await pool.query(`CREATE TABLE ${cohortTableRef} (
      id text PRIMARY KEY,
      release_id text NOT NULL,
      cohort_epoch bigint NOT NULL,
      state text NOT NULL,
      revision bigint NOT NULL DEFAULT 1,
      inventory_version text NOT NULL,
      inventory_sha256 text NOT NULL,
      opened_at bigint NOT NULL,
      closed_at bigint,
      settled_at bigint,
      updated_at bigint NOT NULL
    )`);
    await pool.query(`CREATE UNIQUE INDEX idx_release_effect_cohort_identity ON ${cohortTableRef} (release_id)`);
    await pool.query(`CREATE ROLE ${quoteIdentifier(runtimeRole)} LOGIN`);
    await pool.query(`CREATE ROLE ${quoteIdentifier(preflightRole)} LOGIN PASSWORD '${preflightPassword}'`);
    await pool.query(`GRANT USAGE ON SCHEMA ${quoteIdentifier(schema)} TO ${quoteIdentifier(runtimeRole)}`);
    await pool.query(`GRANT USAGE ON SCHEMA ${quoteIdentifier(schema)} TO ${quoteIdentifier(preflightRole)}`);
    await pool.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA ${quoteIdentifier(schema)} TO ${quoteIdentifier(runtimeRole)}`);
    await pool.query(`INSERT INTO ${tableRef} VALUES ('project-a', 'tenant-a'), ('project-b', 'tenant-b')`);
    await pool.query(`INSERT INTO ${quoteIdentifier(schema)}.users VALUES ('administrator', NULL, true)`);
    await pool.query(`INSERT INTO ${quoteIdentifier(schema)}.authz_group_memberships
      VALUES ('membership', NULL, 'system.group.platform_administrators', 'administrator', NULL, 'system', 'bootstrap', NULL, 1, 1)`);
    for (const { tableName } of tenantTables) {
      const ref = `${quoteIdentifier(schema)}.${quoteIdentifier(tableName)}`;
      await pool.query(`ALTER TABLE ${ref} ENABLE ROW LEVEL SECURITY`);
      await pool.query(`ALTER TABLE ${ref} FORCE ROW LEVEL SECURITY`);
      await pool.query(`CREATE POLICY eg_tenant_isolation ON ${ref} USING (${legacyPredicate}) WITH CHECK (${legacyPredicate})`);
    }
    const baseOptions = {
      type: 'postgres' as const,
      host: env('POSTGRES_HOST', 'localhost'),
      port: Number(env('POSTGRES_PORT', '5432')),
      database: env('POSTGRES_DATABASE', 'postgres'),
      schema,
      synchronize: false,
      entities: accountEntities,
      ssl: env('POSTGRES_SSL', 'false') === 'true' ? { rejectUnauthorized: false } : false,
    };
    ownerDataSource = await new DataSource({
      ...baseOptions,
      username: env('POSTGRES_USER', 'postgres'),
      password: env('POSTGRES_PASSWORD', 'postgres'),
    }).initialize();
    preflightDataSource = await new DataSource({
      ...baseOptions,
      username: preflightRole,
      password: preflightPassword,
    }).initialize();
  });

  afterAll(async () => {
    for (const { table, schema: originalSchema } of originalSchemas) table.schema = originalSchema;
    if (!pool) return;
    if (preflightDataSource?.isInitialized) await preflightDataSource.destroy();
    if (ownerDataSource?.isInitialized) await ownerDataSource.destroy();
    await pool.query(`DROP SCHEMA IF EXISTS ${quoteIdentifier(schema)} CASCADE`);
    await pool.query(`DROP ROLE IF EXISTS ${quoteIdentifier(runtimeRole)}`);
    await pool.query(`DROP ROLE IF EXISTS ${quoteIdentifier(preflightRole)}`);
    await pool.end();
  });

  it('moves exact legacy through dual compatibility to strict explicit policies without broadening roles', async () => {
    await expect(
      verifyPostgresTenantRlsForPolicyProfile(runner(), 'legacy-tenant-context/v1'),
    ).resolves.toEqual({ expected: 3, enforced: 3 });
    await expect(
      verifyPostgresTenantRlsForPolicyProfile(runner(), 'explicit-context/v1'),
    ).resolves.toEqual({ expected: 3, enforced: 0 });

    await applyDualContextPostgresTenantPolicies(runner());
    await expect(
      verifyPostgresTenantRlsForPolicyProfile(runner(), 'dual-context-compatibility/v1'),
    ).resolves.toEqual({ expected: 3, enforced: 3 });
    await expect(
      verifyPostgresTenantRlsForPolicyProfile(runner(), 'legacy-tenant-context/v1'),
    ).resolves.toEqual({ expected: 3, enforced: 0 });
    await expect(
      verifyPostgresTenantRlsForPolicyProfile(runner(), 'explicit-context/v1'),
    ).resolves.toEqual({ expected: 3, enforced: 0 });

    const client = await pool.connect();
    try {
      await client.query(`SET ROLE ${quoteIdentifier(runtimeRole)}`);
      await client.query("SELECT set_config('enterpriseglue.tenancy_mode','pooled',false)");
      await client.query("SELECT set_config('enterpriseglue.tenant_id','tenant-a',false)");
      expect((await client.query(`SELECT id FROM ${tableRef} ORDER BY id`)).rows).toEqual([{ id: 'project-a' }]);

      await client.query("SELECT set_config('enterpriseglue.platform_capability',$1,false)", [JSON.stringify({
        kind: 'authenticated-account', userId: 'administrator',
      })]);
      expect((await client.query(
        `SELECT id FROM ${quoteIdentifier(schema)}.authz_group_memberships WHERE id='membership'`,
      )).rows).toEqual([{ id: 'membership' }]);

      await client.query("SELECT set_config('enterpriseglue.platform_capability',$1,false)", [JSON.stringify({
        kind: 'audit-append', rowId: 'audit-entry',
      })]);
      await expect(client.query(
        `INSERT INTO ${quoteIdentifier(schema)}.audit_logs (id, tenant_id, action) VALUES ('audit-entry', NULL, 'login')`,
      )).resolves.toBeDefined();
    } finally {
      await client.query('RESET ROLE');
      client.release();
    }

    await new EnforceExplicitPostgresContext1700000000132().up(runner());
    await expect(
      verifyPostgresTenantRlsForPolicyProfile(runner(), 'explicit-context/v1'),
    ).resolves.toEqual({ expected: 3, enforced: 3 });
    await expect(
      verifyPostgresTenantRlsForPolicyProfile(runner(), 'dual-context-compatibility/v1'),
    ).resolves.toEqual({ expected: 3, enforced: 0 });
  });

  it('gives the configured restricted runtime exactly the 0131 cohort DML privileges', async () => {
    const dataSource = {
      options: { schema },
      getMetadata: () => ({
        tablePath: cohortTablePath,
        tableName: 'release_effect_cohorts',
        schema,
      }),
    } as any;
    const queryRunner = ownerDataSource.createQueryRunner();
    await queryRunner.connect();
    await grantSchemaEpochReleaseEffectCohortRuntimePrivileges(dataSource, queryRunner, runtimeRole);
    await queryRunner.release();
    const preflightQueryRunner = preflightDataSource.createQueryRunner();
    await preflightQueryRunner.connect();
    await expect(
      verifySchemaEpochReleaseEffectCohortRuntimePrivileges(dataSource, preflightQueryRunner, runtimeRole),
    ).resolves.toBeUndefined();
    await preflightQueryRunner.release();
    const memberships = await pool.query(
      `SELECT count(*)::int AS count FROM pg_auth_members m
       JOIN pg_roles member ON member.oid=m.member
       WHERE member.rolname=$1`,
      [preflightRole],
    );
    expect(memberships.rows).toEqual([{ count: 0 }]);
    const result = await pool.query(`SELECT
      has_table_privilege($1, $2, 'SELECT') AS select_ok,
      has_table_privilege($1, $2, 'INSERT') AS insert_ok,
      has_table_privilege($1, $2, 'UPDATE') AS update_ok,
      has_table_privilege($1, $2, 'DELETE') AS delete_ok`, [runtimeRole, cohortTablePath]);
    expect(result.rows).toEqual([{ select_ok: true, insert_ok: true, update_ok: true, delete_ok: false }]);

    await pool.query(`GRANT CREATE ON SCHEMA ${quoteIdentifier(schema)} TO ${quoteIdentifier(runtimeRole)}`);
    const unsafeRunner = ownerDataSource.createQueryRunner();
    await unsafeRunner.connect();
    await expect(
      grantSchemaEpochReleaseEffectCohortRuntimePrivileges(dataSource, unsafeRunner, runtimeRole),
    ).rejects.toThrow(/restricted, nonowning/);
    await unsafeRunner.release();
    await pool.query(`REVOKE CREATE ON SCHEMA ${quoteIdentifier(schema)} FROM ${quoteIdentifier(runtimeRole)}`);
  });

  it('verifies RLS through catalogs without granting the preflight login business-table access', async () => {
    const informationSchemaVisibility = await preflightDataSource.query(
      `SELECT count(*)::int AS count FROM information_schema.tables
       WHERE table_schema=$1 AND table_name=$2`,
      [schema, 'projects'],
    );
    expect(informationSchemaVisibility).toEqual([{ count: 0 }]);
    const privileges = await pool.query(
      `SELECT
        has_table_privilege($1, $2, 'SELECT') AS select_ok,
        has_table_privilege($1, $2, 'INSERT') AS insert_ok,
        has_table_privilege($1, $2, 'UPDATE') AS update_ok,
        has_table_privilege($1, $2, 'DELETE') AS delete_ok,
        has_table_privilege($1, $2, 'TRUNCATE') AS truncate_ok,
        has_table_privilege($1, $2, 'REFERENCES') AS references_ok,
        has_table_privilege($1, $2, 'TRIGGER') AS trigger_ok`,
      [preflightRole, tablePath],
    );
    expect(privileges.rows).toEqual([{
      select_ok: false,
      insert_ok: false,
      update_ok: false,
      delete_ok: false,
      truncate_ok: false,
      references_ok: false,
      trigger_ok: false,
    }]);
    await expect(preflightDataSource.query(`SELECT * FROM ${tableRef}`)).rejects.toMatchObject({ code: '42501' });
    await expect(postgresCatalogTableExists(preflightPolicyRunner(), {
      tableName: 'projects', tablePath, schema,
    })).resolves.toBe(true);
    await expect(postgresCatalogTableExists(preflightPolicyRunner(), {
      tableName: 'refresh_tokens', tablePath: `${schema}.refresh_tokens`, schema,
    })).resolves.toBe(false);
    await expect(verifyPostgresTenantRlsForPolicyProfile(
      preflightPolicyRunner(),
      'explicit-context/v1',
      postgresCatalogTableExists,
    )).resolves.toEqual({ expected: 3, enforced: 3 });
  });

  it('applies the signed account migrations and grants only the required account DML to the restricted runtime role', async () => {
    const ownerRunner = ownerDataSource.createQueryRunner();
    await ownerRunner.connect();
    try {
      await ownerRunner.query(`CREATE TABLE ${quoteIdentifier(schema)}.tenant_discovery_domains (id text PRIMARY KEY, tenant_id text NOT NULL, domain text NOT NULL)`);
      await new AddCloudEmailPasskeys1700000000133().up(ownerRunner);
      await new AddDomainMembership1700000000136().up(ownerRunner);
      await grantSchemaEpochCloudPasskeyRuntimePrivileges(ownerDataSource, ownerRunner, runtimeRole);
    } finally {
      await ownerRunner.release();
    }
    const preflightRunner = preflightDataSource.createQueryRunner();
    await preflightRunner.connect();
    try {
      await expect(verifySchemaEpochCloudPasskeyRuntimePrivileges(
        ownerDataSource, preflightRunner, runtimeRole,
      )).resolves.toBeUndefined();
    } finally {
      await preflightRunner.release();
    }
    for (const [table, expected] of [
      ['tenant_domain_memberships', [true, true, true, false]],
      ['cloud_email_signups', [true, true, true, true]],
      ['cloud_passkeys', [true, true, true, false]],
      ['cloud_passkey_challenges', [true, true, false, true]],
    ] as const) {
      const actual = await pool.query(`SELECT
        has_table_privilege($1, $2, 'SELECT') AS select_ok,
        has_table_privilege($1, $2, 'INSERT') AS insert_ok,
        has_table_privilege($1, $2, 'UPDATE') AS update_ok,
        has_table_privilege($1, $2, 'DELETE') AS delete_ok,
        has_table_privilege($1, $2, 'TRUNCATE') AS truncate_ok`,
      [runtimeRole, `${schema}.${table}`]);
      expect(Object.values(actual.rows[0])).toEqual([...expected, false]);
    }

    const passkeys = `${quoteIdentifier(schema)}.${quoteIdentifier('cloud_passkeys')}`;
    await pool.query(`GRANT DELETE ON TABLE ${passkeys} TO ${quoteIdentifier(runtimeRole)}`);
    const unsafeRunner = preflightDataSource.createQueryRunner();
    await unsafeRunner.connect();
    try {
      await expect(verifySchemaEpochCloudPasskeyRuntimePrivileges(
        ownerDataSource, unsafeRunner, runtimeRole,
      )).rejects.toThrow(/incorrect direct cloud_passkeys privileges/);
    } finally {
      await unsafeRunner.release();
    }
    await pool.query(`REVOKE DELETE ON TABLE ${passkeys} FROM ${quoteIdentifier(runtimeRole)}`);

    await pool.query(`GRANT SELECT ON TABLE ${passkeys} TO PUBLIC`);
    const publicRunner = preflightDataSource.createQueryRunner();
    await publicRunner.connect();
    try {
      await expect(verifySchemaEpochCloudPasskeyRuntimePrivileges(
        ownerDataSource, publicRunner, runtimeRole,
      )).rejects.toThrow(/unexpected effective cloud_passkeys privileges/);
    } finally {
      await publicRunner.release();
    }
    await pool.query(`REVOKE SELECT ON TABLE ${passkeys} FROM PUBLIC`);
  });
  it('adds immutable evidence once and serializes competing admissions under the runtime role', async () => {
    const owner = ownerDataSource.createQueryRunner();
    const observer = preflightDataSource.createQueryRunner();
    const migration = new AddReleaseEffectJournal1700000000139();
    const ref = quoteIdentifier(schema) + '.release_effect_journal';
    const role = quoteIdentifier(runtimeRole);
    const binding = { releaseId: 'sha256:' + '8'.repeat(64), cohortEpoch: 8, managedPooledCloud: true };
    const runtime = new DataSource({ ...ownerDataSource.options, username: runtimeRole,
      password: 'local_fixture_runtime' } as typeof ownerDataSource.options);
    try {
      await migration.up(owner);
      await expect(migration.up(owner)).rejects.toThrow('already exists');
      await expect(migration.down(owner)).rejects.toThrow('retained');
      await grantSchemaEpochReleaseEffectCohortRuntimePrivileges(ownerDataSource, owner, runtimeRole);
      await checkReleaseJournalAccess(ownerDataSource, owner, runtimeRole, true);
      await checkReleaseJournalAccess(preflightDataSource, observer, runtimeRole, false);
      await owner.query('ALTER ROLE ' + role + " PASSWORD 'local_fixture_runtime'");
      await runtime.initialize();
      const cohorts = runtime.getRepository(ReleaseEffectCohort);
      await cohorts.insert({
        id: 'release-8', releaseId: binding.releaseId, cohortEpoch: 8, state: 'open', revision: 1,
        inventoryVersion: 'release-effect-inventory.enterpriseglue.io/v1', inventorySha256: releaseEffectInventorySha256(),
        openedAt: 1, updatedAt: 1, closedAt: null, settledAt: null,
      });
      const journal = new ReleaseEffectJournal(async () => runtime, () => binding);
      let sent = 0;
      const send = () => journal.run('email_delivery', async () => { sent++; return 'delivered'; },
        value => value, 'single-operation');
      const attempts = await Promise.allSettled([send(), send()]);
      expect(attempts.filter(x => x.status === 'fulfilled')).toHaveLength(1);
      expect(sent).toBe(1);
      const other = { ...binding, cohortEpoch: 9, releaseId: 'sha256:' + 'b'.repeat(64) };
      expect(other.releaseId).not.toEqual(binding.releaseId);
      await cohorts.insert({ ...await cohorts.findOneByOrFail({ id: 'release-8' }),
        id: 'release-9', releaseId: other.releaseId, cohortEpoch: other.cohortEpoch });
      const successor = new ReleaseEffectJournal(async () => runtime, () => other);
      await expect(successor.begin('email_delivery', 'single-operation')).rejects.toThrow('already admitted');
      const competing = await Promise.allSettled([journal, successor].map(j =>
        j.run('email_delivery', async () => { sent++; throw Error('lost'); }, () => undefined, 'across-releases')));
      expect(competing.every(attempt => attempt.status === 'rejected')).toBe(true);
      expect(sent).toBe(2);
      for (const j of [journal, successor]) {
        await expect(j.begin('email_delivery', 'across-releases')).rejects.toThrow('already admitted');
      }
      expect(await successor.confirmed('email_delivery', 'single-operation')).toBe(true);
      expect(await successor.confirmed('email_delivery', 'across-releases')).toBe(false);
      // A restarted worker must match both the notice and its original attempt,
      // including when another release races to dispatch the same notice.
      const claimNotice = (j: ReleaseEffectJournal, key: string, attempt: string) =>
        j.begin('email_delivery', key, attempt);
      const claims = await Promise.allSettled([claimNotice(journal, 'notice-a', 'attempt-1'),
        claimNotice(successor, 'notice-a', 'attempt-2')]);
      expect(claims.filter(c => c.status === 'fulfilled')).toHaveLength(1);
      const index = claims.findIndex(c => c.status === 'fulfilled');
      const winner = claims[index];
      if (winner.status !== 'fulfilled' || !winner.value) throw Error('missing notice claim');
      const original = 'attempt-' + (index + 1);
      const unused = 'attempt-' + (2 - index);
      await expect(claimNotice(successor, 'notice-b', original)).rejects.toThrow('already admitted');
      expect(await successor.confirmed('email_delivery', original)).toBe(false);
      await winner.value.confirm('provider-accepted');
      const restarted = new ReleaseEffectJournal(async () => runtime, () => other);
      expect(await restarted.confirmed('email_delivery', 'notice-a')).toBe(true);
      expect(await restarted.confirmed('email_delivery', original)).toBe(true);
      expect(await restarted.confirmed('email_delivery', unused)).toBe(false);
      // A conflict on the second key must have rolled the first key back.
      const independentNotice = await claimNotice(restarted, 'notice-b', unused);
      await independentNotice!.confirm('second-receipt');
      const scope = ['tenant-a', 'private-repository', 'branch'];
      let remoteWrites = 0;
      const dispatch = (client: ReleaseEffectJournal) => client.runInline('git_remote_mutation', scope,
        async () => { remoteWrites++; throw Error('provider response lost'); }, () => undefined);
      const attemptsAcrossCohorts = await Promise.allSettled([dispatch(journal), dispatch(successor)]);
      expect(attemptsAcrossCohorts.every(result => result.status === 'rejected')).toBe(true);
      await expect(dispatch(new ReleaseEffectJournal(async () => runtime, () => other))).rejects.toThrow('requires reconciliation');
      expect(remoteWrites).toBe(1);
      const independent = await Promise.all(Array.from({ length: 5 }, (_, i) =>
        journal.runInline('git_remote_mutation', ['tenant-b', i], async () => i, value => String(value))));
      expect(independent).toEqual([0,1,2,3,4]);
      const lost = await journal.begin('engine_api_mutation', 'second-operation');
      await cohorts.update({ id: 'release-8' }, { state: 'closing', revision: 2 });
      await expect(journal.begin('git_remote_mutation', 'second-operation')).rejects.toThrow(/admission_closed/);
      const snapshot = () => runtime.transaction('REPEATABLE READ',
        manager => readJournal(manager, binding.releaseId, 8));
      expect((await snapshot()).outstanding.engine_api_mutation).toBe(1);
      await lost!.confirm('remote-ack');
      expect((await snapshot()).outstanding.engine_api_mutation).toBe(0);
      await expect(runtime.query('DELETE FROM ' + ref)).rejects.toThrow(/permission denied/);
      await expect(runtime.query('UPDATE ' + ref + ' SET phase = phase')).rejects.toThrow(/permission denied/);
      await expect(observer.query('SELECT * FROM ' + ref)).rejects.toThrow(/permission denied/);
      await owner.query('GRANT UPDATE(phase) ON ' + ref + ' TO ' + role);
      await expect(checkReleaseJournalAccess(preflightDataSource, observer, runtimeRole, false))
        .rejects.toThrow('append-only');
      await owner.query('REVOKE UPDATE(phase) ON ' + ref + ' FROM ' + role);
      await owner.query('ALTER TABLE ' + ref + ' ENABLE ROW LEVEL SECURITY');
      await expect(checkReleaseJournalAccess(preflightDataSource, observer, runtimeRole, false))
        .rejects.toThrow('catalogue mismatch');
    } finally {
      if (runtime.isInitialized) await runtime.destroy();
      await observer.release();
      await owner.release();
    }
  });
});
