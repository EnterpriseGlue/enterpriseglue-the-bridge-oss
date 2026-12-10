---
doc_class: technical
audience: [developer, maintainer, operator]
publication: github
lifecycle: as-built
---

# Oracle migration portability

Historical migration replay must resolve PostgreSQL column spellings against the
connected database and preserve rows when changing an existing column. This
reference describes the migration helpers, their capacity limits, and the
recovery contract for Oracle evidence widening.

## Bootstrap and historical replay

`run-migrations.ts` distinguishes a fresh schema from an existing schema that
needs historical migrations. A fresh schema can use the current baseline without
executing every historical DDL statement. A successful fresh install therefore
does not prove that historical replay works.

For example, migration 016 creates `sso_assignment_mappings`, which has no current
entity and may be absent from a partially populated database. Its former raw
`text` and `bigint` declarations cause Oracle `ORA-00902`. Oracle before 23 also
requires numeric storage for booleans. These are migration DDL defects; changing
`DATABASE_TYPE` or another environment variable cannot repair them.

The legacy epoch now constructs its tables and added columns through
`portableTable()` and `portableColumn()` in
`packages/shared/src/db/migrations/support/portable-columns.ts`. Migrations
096–103 retain their existing local dialect helpers. Migrations 114–123 already
use the plugin migration schema normalizer.

## Column types and capacity

The shared constructors project legacy column definitions as follows:

| Input | PostgreSQL | Oracle | MySQL | SQL Server | Spanner |
| --- | --- | --- | --- | --- | --- |
| `text`, indexed or primary/unique | `text` | `varchar2(191)` | `varchar(191)` | `nvarchar(191)` | `string(191)` |
| Other `text` | `text` | `varchar2(4000)` | `varchar(4000)` | `nvarchar(4000)` | `string(4096)` |
| `bigint` | `bigint` | `number(19,0)` | `bigint` | `bigint` | `int64` |
| `boolean` | `boolean` | `number(1,0)` | `boolean` | `bit` | `bool` |
| `integer` / `int` | unchanged | unchanged | unchanged | unchanged | `int64` |

`portableTable()` collects index and unique-constraint participants before
normalizing columns. `portableColumn()` accepts an explicit `indexed` context
when a separately added column participates in an index. Primary and unique
columns are bounded automatically.

A default value does **not** make a column an index key. In particular, defaults
such as `'{}'` and `'[]'` on SSO claims, groups, roles, and audit documents must
retain document capacity rather than the 191-character key bound.

The document mapping above is bounded on four databases. It does not represent
unlimited JSON or snapshot storage. Migrations that require larger documents must
choose their established large-document types explicitly, as migrations 098 and
100 do for native-grant evidence. New migrations must also account for adapter
limits on index width, defaults, and total row size.

### Oracle large-text entity columns

The table above describes migration constructors. Entity columns follow
`OracleAdapter.normalizeColumnsForOracle()`, which a fresh Oracle schema uses
through `synchronize()`. Ordinary entity `text` columns become `varchar2(4000)`
(4000 **bytes**), or `varchar2(191)` when they are keys. Columns that hold
documents become `clob` instead. Examples include BPMN/DMN XML (`files.xml`,
`versions.xml`, `working_files.content`, `file_snapshots.content`), engine
deployment responses, batch payloads, Git manifests, email templates, JSON
documents for SSO, SCIM, lineage and receipts, audit details, and error output.

The single source of truth is `ORACLE_LARGE_TEXT_COLUMNS` in
`packages/shared/src/infrastructure/persistence/oracleLargeTextColumns.ts`. Keys
are entity class names and values are property names. When you add an entity
column that can exceed 4000 bytes, add it to this list. Oracle cannot index a
CLOB. The adapter therefore refuses to start when a listed column is primary,
unique or indexed. A literal default such as `'{}'` stays valid on a CLOB.
Do not use CLOB columns in SQL `=`/`<>` comparisons, `IN`, `DISTINCT`,
`GROUP BY`, `ORDER BY` or `UNION`; these statements fail with `ORA-00932`.
Compare the values in application code instead. `LIKE` and `IS NULL` work on
CLOB.

Plugin `event_json`, `projection_json`, `response_json` and `value_json` keep
their existing `isPluginLargeTextColumn()` policy.

Oracle `integer` is already valid. Mapping every historical integer to
`number(10,0)` would unnecessarily narrow its range. Boolean defaults are mapped
with their column type so numeric-boolean dialects receive numeric defaults.

## Preserve existing definitions during nullability changes

Constructors for **new** columns must not normalize a live column merely to
change its nullability. `setExistingColumnNullability()` reads and clones the live
`TableColumn`, changes only `isNullable`, and keeps its type, length, and other
attributes. `requireExistingColumn()` uses the same path to make a column
required.

This matters on Oracle and MySQL: TypeORM can implement a type or length change
by dropping and re-adding a column. On populated tables, that can either discard
values or fail while adding a required column. Migration 013 uses the helper for
legacy invitation aliases, 046 for role-assignment aliases, and 058 for deployment
project references. Canonical-key and principal-shape migrations use it when
tightening constraints.

For Oracle LOBs, the helper emits a nullability-only statement:

```sql
ALTER TABLE "table_name" MODIFY ("column_name" NOT NULL)
```

Restating the LOB type in that `MODIFY` can cause `ORA-22296`.

## Restart-safe Oracle evidence widening

Migration 100 changes legacy `VARCHAR2` native-grant evidence to CLOB without
using TypeORM's destructive type-change fallback:

1. Add a nullable `<column>_clob` staging column if needed.
2. Copy the original value into staging.
3. Drop the original column.
4. Rename staging to the final name.
5. Restore the canonical nullability: classifications are required; encrypted
   detailed snapshots are nullable.

Oracle DDL commits implicitly. Each step therefore checks the live schema rather
than depending on a transaction rollback. A retry after the original was dropped
finishes the rename. A retry after the rename still restores nullability even
though the final column is already CLOB. Repeating a completed widening preserves
both values and constraints.

The migration fails rather than inventing missing classification evidence if an
invalid nullable legacy table contains null classifications. Evidence widening
is intentionally one-way; automatic shrinking can destroy retained snapshots.

The procedure is implemented once as `widenOracleColumnToClob()` in
`support/portable-columns.ts`. In addition to the steps above, it creates the
staging column with the live column's `DEFAULT`, so defaults such as `'{}'`
survive the widening.

### Migration 137: Oracle large-text columns

`WidenOracleLargeTextColumns1700000000137` lives in
`packages/shared/src/db/migrations/oracle/`. Only `OracleAdapter` registers it,
so the PostgreSQL migration inventory is unchanged. For every column in
`ORACLE_LARGE_TEXT_COLUMNS`, the migration applies `widenOracleColumnToClob()`
to schemas created before the large-text policy. It keeps rows, defaults and
the live nullability of untouched VARCHAR2 columns.
It skips missing columns. For a column that is already CLOB, or one resumed from
its staging column after an interruption, it restores the entity's `NOT NULL`
only when no row holds `NULL`, and it never loosens an existing constraint.
Drifted data therefore cannot block the upgrade.

Staging names stay `<column>_clob` when that fits Oracle's 30-byte identifier
limit before 12.2. Longer names use a deterministic bounded spelling
(`oracleClobStagingNames()`), and a retry still recognizes the old `_clob`
spelling.

A fresh schema is created with CLOB columns and records this migration at the
baseline without running it. `down()` refuses to shrink CLOBs. Oracle
identity-provider checks compare configuration strings after acquiring the
provider row lock in the same transaction. Email template bootstrap still
upserts the four defaults, with CLOB comparisons disabled on Oracle.

The widening itself lives in `widenOracleLargeTextColumns()`
(`support/oracle-large-text.ts`). The application data source also runs it
before every Oracle `synchronize()`
(`db/oracle-large-text-synchronize-guard.ts`). `run-migrations.ts` calls
`synchronize()` *before* pending migrations whenever a core bootstrap table is
missing, which includes every Oracle schema created before migration 124. In
that case TypeORM would change the VARCHAR2 columns to CLOB by dropping and
re-adding them, and the stored documents would be lost. With the guard, the
columns are already CLOB when `synchronize()` runs, and migration 137 is
recorded as a no-op.

Run Oracle upgrades in a maintenance window with all application replicas,
workers, scheduled jobs, and other database writers stopped. Take a
pre-upgrade backup or restore point and use a single schema-owner process to
apply the migration. Keep writers stopped through any retry and until schema
and sign-in checks pass on the upgraded application. Oracle commits before
the drop-column DDL, so a write to the original column between the copy and
drop can be lost. Each column is copied with one `UPDATE` statement. Allow
time and undo space for large audit tables.

If you must return to an application build that predates migration 137,
restore the pre-upgrade database and deploy the previous build together.
The previous build's identity-provider queries still use SQL equality on
`configuration_json` and fail against the widened schema. Plan recovery for
any writes accepted after the maintenance window before restoring the backup.

## Compatibility and operational boundaries

Existing migration identifiers are retained. Already-recorded migrations do not
run again, and this change cannot recover values lost by a previously completed
destructive migration. Preserve backups according to the normal database upgrade
procedure.

Historical replay must not bypass the schema-epoch ownership guard. A bootstrap
that runs `synchronize()` and pre-creates `release_effect_cohorts` is still refused
by migration 131. A synthetic replay that clears the ledger or removes that
relation is a diagnostic scenario, not proof that this refused bootstrap path is
supported.

Redeploying the previous application package does not shrink CLOBs or undo
nullability changes. Schema rollback remains unsupported for this migration set.

## Verification

The regression tests cover emitted MySQL nullability DDL, SSO document capacity
on all five dialects, and interruption after Oracle commits the CLOB rename.
They also cover the Oracle large-text policy and migration 137
(`oracle-adapter.test.ts` and `oracle-large-text-migration.test.ts`):

```sh
pnpm --dir backend exec vitest run __tests__/shared/db --config vitest.config.ts --maxWorkers=1 --no-file-parallelism
pnpm run test:database-portability:unit
pnpm run test:engine-tenancy:database-matrix
pnpm run test:compiled-migration-upgrades
```

Physical database qualification, compiled PostgreSQL upgrades, and unit tests are
separate evidence. Retain run-specific logs and receipts in CI or release
artifacts, with the tested source revision, instead of committing them here.
