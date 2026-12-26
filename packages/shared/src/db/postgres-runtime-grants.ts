import type { QueryRunner } from 'typeorm';

const identifier = (value: string): string => `"${value.replace(/"/g, '""')}"`;

/** PostgreSQL ACLs have no portable TypeORM API; keep this SQL at the DB boundary. */
async function quarantinedPostgresSQL<T = unknown[]>(runner: QueryRunner, sql: string, parameters?: unknown[]): Promise<T> {
  return runner.query(sql, parameters);
}

export interface SchemaEpochRuntimeRoleInspection {
  safe: boolean;
  schema_usage: boolean;
}

export interface SchemaEpochRuntimeEffectivePrivileges {
  select_ok: boolean;
  insert_ok: boolean;
  update_ok: boolean;
  delete_ok: boolean;
  truncate_ok: boolean;
  references_ok: boolean;
  trigger_ok: boolean;
  public_grant: boolean;
  column_grant: boolean;
}

/** Exact PostgreSQL catalog boundary used by the signed 0131 owner transition.
 * Callers supply values, never SQL fragments. */
export function inspectSchemaEpochRuntimeRole(
  runner: QueryRunner,
  runtimeRole: string,
  schema: string,
): Promise<SchemaEpochRuntimeRoleInspection[]> {
  return quarantinedPostgresSQL(runner, `SELECT
    NOT (r.rolsuper OR r.rolbypassrls OR r.rolcreaterole OR r.rolcreatedb OR r.rolreplication)
      AND r.rolcanlogin
      AND r.rolname<>current_user
      AND NOT EXISTS (SELECT 1 FROM pg_auth_members WHERE member=r.oid)
      AND NOT EXISTS (SELECT 1 FROM pg_shdepend d WHERE d.refclassid='pg_authid'::regclass AND d.refobjid=r.oid AND d.deptype='o')
      AND NOT has_schema_privilege(r.oid,$2,'CREATE')
      AND NOT has_database_privilege(r.oid,current_database(),'CREATE') AS safe,
    has_schema_privilege(r.rolname, $2, 'USAGE') AS schema_usage
    FROM pg_roles r WHERE r.rolname=$1`, [runtimeRole, schema]);
}

export async function applySchemaEpochRuntimeTablePrivileges(
  runner: QueryRunner,
  schema: string,
  tableName: string,
  runtimeRole: string,
  privileges: readonly ('SELECT' | 'INSERT' | 'UPDATE' | 'DELETE')[] = ['SELECT', 'INSERT', 'UPDATE'],
): Promise<void> {
  if (privileges.length === 0 || new Set(privileges).size !== privileges.length
    || privileges.some((privilege) => !['SELECT', 'INSERT', 'UPDATE', 'DELETE'].includes(privilege))) {
    throw new Error('Schema-epoch runtime table privileges must be exact, nonempty, and unique');
  }
  const table = `${identifier(schema)}.${identifier(tableName)}`;
  const role = identifier(runtimeRole);
  await quarantinedPostgresSQL(runner, `REVOKE ALL PRIVILEGES ON TABLE ${table} FROM ${role}`);
  await quarantinedPostgresSQL(runner, `GRANT ${privileges.join(', ')} ON TABLE ${table} TO ${role}`);
}

export function readSchemaEpochRuntimeDirectTablePrivileges(
  runner: QueryRunner,
  runtimeRole: string,
  schema: string,
  tableName: string,
): Promise<Array<{ privilege_type: string }>> {
  return quarantinedPostgresSQL(
    runner,
    `SELECT upper(acl.privilege_type) AS privilege_type
      FROM pg_class c
      JOIN pg_namespace n ON n.oid=c.relnamespace
      CROSS JOIN LATERAL aclexplode(COALESCE(c.relacl, acldefault('r', c.relowner))) acl
      JOIN pg_roles grantee ON grantee.oid=acl.grantee
      WHERE grantee.rolname=$1 AND n.nspname=$2 AND c.relname=$3
      ORDER BY privilege_type`,
    [runtimeRole, schema, tableName],
  );
}

/** Catalog-only shape probe: the preflight login has no business-table SELECT. */
export function readSchemaEpochRuntimeTableColumns(
  runner: QueryRunner,
  schema: string,
  tableName: string,
): Promise<Array<{ name: string }>> {
  return quarantinedPostgresSQL(runner, `SELECT a.attname AS name
    FROM pg_class c
    JOIN pg_namespace n ON n.oid=c.relnamespace
    JOIN pg_attribute a ON a.attrelid=c.oid
    WHERE n.nspname=$1 AND c.relname=$2 AND c.relkind IN ('r','p')
      AND a.attnum>0 AND NOT a.attisdropped
    ORDER BY a.attname`, [schema, tableName]);
}

export function readSchemaEpochRuntimeEffectiveTablePrivileges(
  runner: QueryRunner,
  runtimeRole: string,
  schema: string,
  tableName: string,
): Promise<SchemaEpochRuntimeEffectivePrivileges[]> {
  return quarantinedPostgresSQL(runner, `SELECT
    has_table_privilege($1, c.oid, 'SELECT') AS select_ok,
    has_table_privilege($1, c.oid, 'INSERT') AS insert_ok,
    has_table_privilege($1, c.oid, 'UPDATE') AS update_ok,
    has_table_privilege($1, c.oid, 'DELETE') AS delete_ok,
    has_table_privilege($1, c.oid, 'TRUNCATE') AS truncate_ok,
    has_table_privilege($1, c.oid, 'REFERENCES') AS references_ok,
    has_table_privilege($1, c.oid, 'TRIGGER') AS trigger_ok,
    EXISTS (
      SELECT 1
      FROM aclexplode(COALESCE(c.relacl, acldefault('r', c.relowner))) acl
      WHERE acl.grantee=0
    ) AS public_grant,
    EXISTS (
      SELECT 1 FROM pg_attribute a
      CROSS JOIN LATERAL aclexplode(a.attacl) acl
      WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped
        AND (acl.grantee=0 OR acl.grantee=$1::regrole)
    ) AS column_grant
    FROM pg_class c
    JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname=$2 AND c.relname=$3`, [runtimeRole, schema, tableName]);
}

/** Apply only after owner migrations, in a single transaction. Never creates or alters roles. */
export async function refreshPostgresRuntimeGrants(runner: QueryRunner, runtimeRole: string): Promise<void> {
  if (runner.connection.options.type !== 'postgres') throw new Error('EG_POSTGRES_RUNTIME_ROLE requires PostgreSQL');
  if (!/^[a-z_][a-z0-9_]{0,62}$/.test(runtimeRole) || runtimeRole.startsWith('pg_')) {
    throw new Error('EG_POSTGRES_RUNTIME_ROLE must be a non-system PostgreSQL role identifier');
  }
  const options = runner.connection.options as { schema?: string; migrationsTableName?: string };
  const schema = options.schema || 'public';
  const ledger = options.migrationsTableName || 'migrations';
  const role = identifier(runtimeRole);
  const schemaRef = identifier(schema);
  if (runner.isTransactionActive) throw new Error('Runtime grant refresh requires its own transaction');
  await runner.startTransaction();
  try {
    const rows = await quarantinedPostgresSQL<Array<{ safe: boolean }>>(runner, `
      SELECT NOT (r.rolsuper OR r.rolcreaterole OR r.rolcreatedb OR r.rolreplication OR r.rolbypassrls)
        AND r.rolcanlogin AND r.rolname <> current_user
        AND NOT EXISTS (SELECT 1 FROM pg_auth_members m WHERE m.member = r.oid)
        AND NOT EXISTS (SELECT 1 FROM pg_shdepend d WHERE d.refclassid = 'pg_authid'::regclass AND d.refobjid = r.oid AND d.deptype = 'o')
        AND NOT has_schema_privilege(r.oid, $2, 'CREATE')
        AND NOT has_database_privilege(r.oid, current_database(), 'CREATE') AS safe
      FROM pg_roles r WHERE r.rolname = $1`, [runtimeRole, schema]);
    if (!rows[0]?.safe) throw new Error('Runtime role must exist, allow login, and have no ownership, memberships, administrative or CREATE privileges');
    // Schema-local REVOKE cannot subtract a global default or a PUBLIC grant.
    const defaults = await quarantinedPostgresSQL<Array<{ unsafe: boolean }>>(runner, `
      SELECT EXISTS (
        SELECT 1 FROM pg_default_acl d CROSS JOIN LATERAL aclexplode(d.defaclacl) a
        WHERE d.defaclrole = current_user::regrole AND d.defaclobjtype IN ('r', 'S')
          AND (d.defaclnamespace = 0 OR d.defaclnamespace = (SELECT oid FROM pg_namespace WHERE nspname = $2))
          AND (a.grantee = 0 OR (d.defaclnamespace = 0 AND a.grantee = $1::regrole))
          AND (a.privilege_type <> 'SELECT' OR a.is_grantable)
      ) AS unsafe`, [runtimeRole, schema]);
    if (defaults[0]?.unsafe) throw new Error('Unsafe global or PUBLIC default privileges must be removed before runtime grants are refreshed');

    const relations = await quarantinedPostgresSQL<Array<{ name: string; kind: string; owned: boolean; ledger_sequence: boolean }>>(runner, `
      SELECT c.relname AS name, c.relkind AS kind, c.relowner = current_user::regrole AS owned,
        EXISTS (SELECT 1 FROM pg_depend d JOIN pg_class t ON t.oid = d.refobjid
          WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.refclassid = 'pg_class'::regclass
            AND d.deptype IN ('a', 'i') AND t.relnamespace = n.oid AND t.relname = $2) AS ledger_sequence
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = $1 AND c.relkind IN ('r', 'p', 'S') ORDER BY c.relname`, [schema, ledger]);
    if (!relations.some((relation) => relation.name === ledger && relation.kind !== 'S')) throw new Error('Migration ledger must exist before runtime grants are refreshed');
    if (relations.some((relation) => !relation.owned)) throw new Error('Migration identity must own every managed table and sequence');
    await quarantinedPostgresSQL(runner, `REVOKE ALL ON SCHEMA ${schemaRef} FROM ${role}`);
    await quarantinedPostgresSQL(runner, `GRANT USAGE ON SCHEMA ${schemaRef} TO ${role}`);
    const protectedTables: Record<string, { allowed: string; denied: string }> = {
      tenant_domain_memberships: { allowed: 'SELECT, INSERT, UPDATE', denied: 'DELETE' },
      cloud_passkeys: { allowed: 'SELECT, INSERT, UPDATE', denied: 'DELETE' },
      release_effect_journal: { allowed: 'SELECT, INSERT', denied: 'UPDATE,DELETE' },
      cloud_passkey_challenges: { allowed: 'SELECT, INSERT, DELETE', denied: 'UPDATE' },
    };
    for (const relation of relations) {
      const target = `${schemaRef}.${identifier(relation.name)}`;
      const sequence = relation.kind === 'S';
      await quarantinedPostgresSQL(runner, `REVOKE ALL ON ${sequence ? 'SEQUENCE' : 'TABLE'} ${target} FROM ${role}`);
      const tablePolicy = relation.name === ledger ? { allowed: 'SELECT', denied: 'INSERT,UPDATE,DELETE' } : Object.prototype.hasOwnProperty.call(protectedTables, relation.name) ? protectedTables[relation.name] : undefined;
      const privileges = sequence ? (relation.ledger_sequence ? 'SELECT' : 'USAGE, SELECT') : (tablePolicy?.allowed ?? 'SELECT, INSERT, UPDATE, DELETE');
      const denied = [tablePolicy?.denied, 'TRUNCATE,REFERENCES,TRIGGER'].filter(Boolean).join(',');
      await quarantinedPostgresSQL(runner, `GRANT ${privileges} ON ${sequence ? 'SEQUENCE' : 'TABLE'} ${target} TO ${role}`);
      const effective = await quarantinedPostgresSQL<Array<{ unsafe: boolean }>>(runner,
        sequence
          ? `SELECT has_sequence_privilege($1, $2, '${relation.ledger_sequence ? 'USAGE,UPDATE' : 'UPDATE'}') AS unsafe`
          : `SELECT has_table_privilege($1, $2, '${denied}')
              OR has_any_column_privilege($1, $2, '${relation.name === ledger ? 'INSERT,UPDATE,REFERENCES' : ['cloud_passkey_challenges', 'release_effect_journal'].includes(relation.name) ? 'UPDATE,REFERENCES' : 'REFERENCES'}') AS unsafe`,
        [runtimeRole, target]);
      if (effective[0]?.unsafe) throw new Error('Runtime role inherits unsafe privileges through PUBLIC');
    }
    await quarantinedPostgresSQL(runner, `ALTER DEFAULT PRIVILEGES IN SCHEMA ${schemaRef} REVOKE ALL ON TABLES FROM ${role}`);
    await quarantinedPostgresSQL(runner, `ALTER DEFAULT PRIVILEGES IN SCHEMA ${schemaRef} GRANT SELECT ON TABLES TO ${role}`);
    await quarantinedPostgresSQL(runner, `ALTER DEFAULT PRIVILEGES IN SCHEMA ${schemaRef} REVOKE ALL ON SEQUENCES FROM ${role}`);
    await quarantinedPostgresSQL(runner, `ALTER DEFAULT PRIVILEGES IN SCHEMA ${schemaRef} GRANT SELECT ON SEQUENCES TO ${role}`);
    await runner.commitTransaction();
  } catch (error) {
    await runner.rollbackTransaction();
    throw error;
  }
}

// Use the same catalog surface as the independent preflight role. A projection
// or an RLS-filtered journal could otherwise report an empty queue.
export async function verifyJournalCatalogue(runner: QueryRunner, schema: string): Promise<void> {
  const records = await quarantinedPostgresSQL<Array<{ ok: boolean }>>(runner, `
    SELECT c.relkind='r' AND c.relpersistence='p' AND NOT c.relrowsecurity AND NOT c.relforcerowsecurity
      AND c.relowner=n.nspowner AND NOT c.relhassubclass AND NOT c.relhasrules
      AND NOT EXISTS (SELECT FROM pg_trigger WHERE tgrelid=c.oid AND NOT tgisinternal)
      AND EXISTS (SELECT FROM pg_constraint k WHERE k.conrelid=c.oid AND k.contype='p'
        AND k.conkey=ARRAY[1]::smallint[] AND k.convalidated AND NOT k.condeferrable)
      AND (SELECT array_agg(a.attname || ':' || a.atttypid::regtype::text ||
             CASE WHEN a.attnotnull THEN '!' ELSE '?' END ORDER BY a.attnum)
           FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped)
        = ARRAY['id:text!','release_id:text!','cohort_epoch:bigint!','source_id:text!',
          'operation_hash:text!','phase:text!','receipt_hash:text?','recorded_at:bigint!']
      AS ok FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname=$1 AND c.relname='release_effect_journal'`, [schema]);
  if (records.length !== 1 || records[0].ok !== true) throw Error('Release journal catalogue mismatch');
}
