import { describe, expect, it, vi } from 'vitest';
import { getMetadataArgsStorage } from 'typeorm';
import '@enterpriseglue/shared/infrastructure/persistence/entities/index.js';
import { oracleClobStagingNames, widenOracleColumnToClob } from '@enterpriseglue/shared/db/migrations/support/portable-columns.js';
import { WidenOracleLargeTextColumns1700000000137 } from '@enterpriseglue/shared/db/migrations/oracle/1700000000137-widen-oracle-large-text-columns.js';
import { ORACLE_LARGE_TEXT_COLUMNS } from '@enterpriseglue/shared/infrastructure/persistence/oracleLargeTextColumns.js';

type LiveColumn = { name: string; type: string; isNullable: boolean; default?: string | null };

/** In-memory Oracle table whose DDL mocks mutate the live column set. */
function fixture(
  initial: LiveColumn[],
  options: { type?: string; tables?: Record<string, LiveColumn[]>; nullColumns?: string[] } = {},
) {
  const tables: Record<string, LiveColumn[]> = options.tables ?? { 'APP.T': initial };
  const calls: string[] = [];
  const find = (table: string) => tables[table];
  const runner: any = {
    connection: {
      options: { type: options.type ?? 'oracle' },
      driver: { escape: (identifier: string) => `"${identifier}"` },
      getMetadata: vi.fn(),
    },
    getTable: vi.fn(async (name: string) => {
      const columns = find(name);
      if (!columns) return undefined;
      return {
        findColumnByName: (column: string) => {
          const found = columns.find((candidate) => candidate.name === column);
          return found ? { ...found, clone: () => ({ ...found }) } : undefined;
        },
      };
    }),
    addColumn: vi.fn(async (name: string, column: any) => {
      calls.push('addColumn');
      find(name).push({ name: column.name, type: column.type, isNullable: column.isNullable, default: column.default });
    }),
    query: vi.fn(async (sql: string) => {
      if (sql.startsWith('SELECT')) {
        calls.push('probe');
        const probed = /WHERE "([^"]+)" IS NULL/.exec(sql)?.[1];
        return probed && options.nullColumns?.includes(probed) ? [{ present: 1 }] : [];
      }
      calls.push(sql.startsWith('UPDATE') ? 'update' : sql.includes('MODIFY') ? 'modify' : 'query');
      return undefined;
    }),
    dropColumn: vi.fn(async (name: string, column: string) => {
      calls.push('dropColumn');
      tables[name] = find(name).filter((candidate) => candidate.name !== column);
    }),
    renameColumn: vi.fn(async (name: string, from: string, to: string) => {
      calls.push('renameColumn');
      const column = find(name).find((candidate) => candidate.name === from)!;
      column.name = to;
    }),
    changeColumn: vi.fn(async () => { calls.push('changeColumn'); }),
  };
  // MODIFY ... NOT NULL/NULL updates live nullability so a rerun is observable.
  const baseQuery = runner.query;
  runner.query = vi.fn(async (sql: string) => {
    const result = await baseQuery(sql);
    const match = /MODIFY \("([^"]+)" (NOT NULL|NULL)\)/.exec(sql);
    if (match) {
      const column = find('APP.T').find((candidate) => candidate.name === match[1]);
      if (column) column.isNullable = match[2] === 'NULL';
    }
    return result;
  });
  return { runner, calls, tables };
}

describe('widenOracleColumnToClob', () => {
  it('widens VARCHAR2 through a staging CLOB in order, copying the default', async () => {
    const { runner, calls, tables } = fixture([{ name: 'doc', type: 'varchar2', isNullable: false, default: "'{}'" }]);
    await widenOracleColumnToClob(runner, 'APP.T', 'doc', false);

    expect(calls).toEqual(['addColumn', 'update', 'dropColumn', 'renameColumn', 'modify']);
    const added = runner.addColumn.mock.calls[0][1];
    expect(added).toMatchObject({ name: 'doc_clob', type: 'clob', isNullable: true, default: "'{}'" });
    expect(runner.query.mock.calls[0][0]).toBe('UPDATE "APP"."T" SET "doc_clob" = "doc"');
    expect(runner.dropColumn).toHaveBeenCalledWith('APP.T', 'doc');
    expect(runner.renameColumn).toHaveBeenCalledWith('APP.T', 'doc_clob', 'doc');
    expect(runner.query.mock.calls[1][0]).toBe('ALTER TABLE "APP"."T" MODIFY ("doc" NOT NULL)');
    expect(runner.changeColumn).not.toHaveBeenCalled();
    expect(tables['APP.T']).toEqual([expect.objectContaining({ name: 'doc', type: 'clob', isNullable: false })]);
  });

  it('omits the default on the staging column when the original has none', async () => {
    const { runner } = fixture([{ name: 'doc', type: 'varchar2', isNullable: true, default: null }]);
    await widenOracleColumnToClob(runner, 'APP.T', 'doc', true);
    expect(runner.addColumn.mock.calls[0][1].default).toBeUndefined();
    // nullable staging column is already nullable: no MODIFY needed
    expect(runner.query).toHaveBeenCalledTimes(1);
    expect(runner.changeColumn).not.toHaveBeenCalled();
  });

  it('does nothing to an already-CLOB column with matching nullability', async () => {
    const { runner, calls } = fixture([{ name: 'doc', type: 'CLOB', isNullable: true }]);
    await widenOracleColumnToClob(runner, 'APP.T', 'doc', true);
    expect(calls).toEqual([]);
  });

  it('only restores nullability on an already-CLOB column', async () => {
    const { runner, calls } = fixture([{ name: 'doc', type: 'clob', isNullable: true }]);
    await widenOracleColumnToClob(runner, 'APP.T', 'doc', false);
    expect(calls).toEqual(['modify']);
    expect(runner.changeColumn).not.toHaveBeenCalled();
  });

  it('resumes with only the staging column: rename and nullability only', async () => {
    const { runner, calls } = fixture([{ name: 'doc_clob', type: 'clob', isNullable: true }]);
    await widenOracleColumnToClob(runner, 'APP.T', 'doc', false);
    expect(calls).toEqual(['renameColumn', 'modify']);
    expect(runner.addColumn).not.toHaveBeenCalled();
    expect(runner.dropColumn).not.toHaveBeenCalled();
  });

  it('resumes with both columns: no second addColumn, recopies and finishes', async () => {
    const { runner, calls } = fixture([
      { name: 'doc', type: 'varchar2', isNullable: false },
      { name: 'doc_clob', type: 'clob', isNullable: true },
    ]);
    await widenOracleColumnToClob(runner, 'APP.T', 'doc', false);
    expect(runner.addColumn).not.toHaveBeenCalled();
    expect(calls).toEqual(['update', 'dropColumn', 'renameColumn', 'modify']);
  });

  it('is a no-op when neither column nor staging exists', async () => {
    const { runner, calls } = fixture([{ name: 'other', type: 'varchar2', isNullable: true }]);
    await widenOracleColumnToClob(runner, 'APP.T', 'doc', true);
    expect(calls).toEqual([]);
  });

  it('bounds staging names to 30 bytes for long columns', async () => {
    const name = 'runtime_resource_set_ids_json';
    const { runner } = fixture([{ name, type: 'varchar2', isNullable: false }]);
    await widenOracleColumnToClob(runner, 'APP.T', name, false);
    const staging = runner.addColumn.mock.calls[0][1].name as string;
    expect(staging.length).toBeLessThanOrEqual(30);
    expect(oracleClobStagingNames(name)).toEqual([staging, `${name}_clob`]);
    expect(oracleClobStagingNames('xml')).toEqual(['xml_clob']);
  });

  it('resumes from a legacy long _clob staging column', async () => {
    const name = 'encrypted_detailed_snapshot';
    const { runner, calls } = fixture([{ name: `${name}_clob`, type: 'clob', isNullable: true }]);
    await widenOracleColumnToClob(runner, 'APP.T', name, true);
    expect(calls).toEqual(['renameColumn']);
    expect(runner.renameColumn).toHaveBeenCalledWith('APP.T', `${name}_clob`, name);
  });
});

describe('WidenOracleLargeTextColumns1700000000137', () => {
  const column = (databaseName: string, isNullable: boolean) => ({ databaseName, isNullable });
  const metadataFor = (columns: Record<string, ReturnType<typeof column>>, tablePath = 'APP.T') => ({
    tablePath,
    findColumnWithPropertyName: (property: string) => columns[property],
  });

  function migrationFixture(
    live: LiveColumn[],
    metadata: Record<string, any> | ((entity: string) => any),
    options: { type?: string; tables?: Record<string, LiveColumn[]> } = {},
  ) {
    const fx = fixture(live, options);
    fx.runner.connection.getMetadata = vi.fn((entity: string) => {
      const value = typeof metadata === 'function' ? metadata(entity) : metadata[entity];
      if (!value) throw new Error(`No metadata for ${entity}`);
      return value;
    });
    return fx;
  }

  it('widens a live VARCHAR2 column keeping its live nullability', async () => {
    const { runner, calls, tables } = migrationFixture(
      [{ name: 'xml', type: 'varchar2', isNullable: false }],
      (entity) => (entity === 'File' ? metadataFor({ xml: column('xml', true) }) : undefined),
    );
    await new WidenOracleLargeTextColumns1700000000137().up(runner);
    expect(calls).toEqual(['addColumn', 'update', 'dropColumn', 'renameColumn', 'modify']);
    expect(runner.changeColumn).not.toHaveBeenCalled();
    expect(tables['APP.T']).toEqual([expect.objectContaining({ name: 'xml', type: 'clob', isNullable: false })]);
  });

  it('uses entity nullability when resuming from the staging column', async () => {
    const { runner, calls, tables } = migrationFixture(
      [{ name: 'xml_clob', type: 'clob', isNullable: true }],
      (entity) => (entity === 'File' ? metadataFor({ xml: column('xml', false) }) : undefined),
    );
    await new WidenOracleLargeTextColumns1700000000137().up(runner);
    expect(calls).toEqual(['probe', 'renameColumn', 'modify']);
    expect(runner.query.mock.calls[0][0]).toBe('SELECT 1 AS "present" FROM "APP"."T" WHERE "xml_clob" IS NULL FETCH FIRST 1 ROWS ONLY');
    expect(tables['APP.T']).toEqual([expect.objectContaining({ name: 'xml', isNullable: false })]);
  });

  it('keeps a resumed column nullable when it holds NULL rows', async () => {
    const { runner, calls, tables } = migrationFixture(
      [{ name: 'xml_clob', type: 'clob', isNullable: true }],
      (entity) => (entity === 'File' ? metadataFor({ xml: column('xml', false) }) : undefined),
      { nullColumns: ['xml_clob'] },
    );
    await new WidenOracleLargeTextColumns1700000000137().up(runner);
    expect(calls).toEqual(['probe', 'renameColumn']);
    expect(tables['APP.T']).toEqual([expect.objectContaining({ name: 'xml', isNullable: true })]);
  });

  it('does not tighten an already-CLOB nullable column that holds NULL rows', async () => {
    const { runner, calls } = migrationFixture(
      [{ name: 'xml', type: 'clob', isNullable: true }],
      (entity) => (entity === 'File' ? metadataFor({ xml: column('xml', false) }) : undefined),
      { nullColumns: ['xml'] },
    );
    await new WidenOracleLargeTextColumns1700000000137().up(runner);
    expect(calls).toEqual(['probe']);
  });

  it('restores NOT NULL on an already-CLOB column without NULL rows', async () => {
    const { runner, calls, tables } = migrationFixture(
      [{ name: 'xml', type: 'clob', isNullable: true }],
      (entity) => (entity === 'File' ? metadataFor({ xml: column('xml', false) }) : undefined),
    );
    await new WidenOracleLargeTextColumns1700000000137().up(runner);
    expect(calls).toEqual(['probe', 'modify']);
    expect(tables['APP.T']).toEqual([expect.objectContaining({ name: 'xml', isNullable: false })]);
  });

  it('never loosens an existing NOT NULL CLOB column', async () => {
    const { runner, calls } = migrationFixture(
      [{ name: 'xml', type: 'clob', isNullable: false }],
      (entity) => (entity === 'File' ? metadataFor({ xml: column('xml', true) }) : undefined),
    );
    await new WidenOracleLargeTextColumns1700000000137().up(runner);
    expect(calls).toEqual([]);
  });

  it('issues no DDL for an already-CLOB column with matching entity nullability', async () => {
    const { runner, calls } = migrationFixture(
      [{ name: 'xml', type: 'clob', isNullable: true }],
      (entity) => (entity === 'File' ? metadataFor({ xml: column('xml', true) }) : undefined),
    );
    await new WidenOracleLargeTextColumns1700000000137().up(runner);
    expect(calls).toEqual([]);
  });

  it('skips a missing table, a missing column and an unmapped property', async () => {
    const missingTable = migrationFixture(
      [],
      (entity) => (entity === 'File' ? metadataFor({ xml: column('xml', true) }, 'APP.MISSING') : undefined),
      { tables: {} },
    );
    await new WidenOracleLargeTextColumns1700000000137().up(missingTable.runner);
    expect(missingTable.calls).toEqual([]);

    const missingColumn = migrationFixture(
      [{ name: 'other', type: 'varchar2', isNullable: true }],
      (entity) => (entity === 'File' ? metadataFor({ xml: column('xml', true) }) : undefined),
    );
    await new WidenOracleLargeTextColumns1700000000137().up(missingColumn.runner);
    expect(missingColumn.calls).toEqual([]);

    const unmapped = migrationFixture(
      [{ name: 'xml', type: 'varchar2', isNullable: true }],
      (entity) => (entity === 'File' ? metadataFor({}) : undefined),
    );
    await new WidenOracleLargeTextColumns1700000000137().up(unmapped.runner);
    expect(unmapped.calls).toEqual([]);
  });

  it('skips entities that are not registered', async () => {
    const { runner, calls } = migrationFixture([{ name: 'xml', type: 'varchar2', isNullable: true }], () => undefined);
    await expect(new WidenOracleLargeTextColumns1700000000137().up(runner)).resolves.toBeUndefined();
    expect(runner.getTable).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
  });

  it('rejects non-Oracle connections', async () => {
    const { runner } = migrationFixture([], {}, { type: 'postgres' });
    await expect(new WidenOracleLargeTextColumns1700000000137().up(runner)).rejects.toThrow('requires the Oracle adapter');
    expect(runner.getTable).not.toHaveBeenCalled();
  });

  it('refuses automatic reversal', async () => {
    await expect(new WidenOracleLargeTextColumns1700000000137().down()).rejects.toThrow('cannot be automatically reversed');
  });
});

describe('ORACLE_LARGE_TEXT_COLUMNS policy integrity', () => {
  const storage = getMetadataArgsStorage();
  const targetName = (target: unknown) => (target as { name?: string })?.name;
  const entries = Object.entries(ORACLE_LARGE_TEXT_COLUMNS).flatMap(([entity, properties]) =>
    properties.map((property) => [entity, property] as const));

  it('lists at least the known entities', () => {
    expect(entries.length).toBeGreaterThan(50);
  });

  it.each(entries)('%s.%s is a registered, non-key text/clob column', (entity, property) => {
    expect(storage.tables.some((table) => targetName(table.target) === entity), `${entity} is not a registered entity`).toBe(true);
    const column = storage.columns.find((candidate) => targetName(candidate.target) === entity
      && candidate.propertyName === property);
    expect(column, `${entity}.${property} is not a declared column`).toBeDefined();
    // The Oracle adapter mutates global metadata, so 'clob' is acceptable after it ran.
    expect(['text', 'clob']).toContain(column!.options.type);
    expect(column!.options.primary ?? false).toBe(false);
    expect(column!.options.unique ?? false).toBe(false);

    const key = (columns: unknown) => Array.isArray(columns) && columns.includes(property);
    expect(storage.indices.some((index) => targetName(index.target) === entity && key(index.columns))).toBe(false);
    expect(storage.uniques.some((unique) => targetName(unique.target) === entity && key(unique.columns))).toBe(false);
  });
});
