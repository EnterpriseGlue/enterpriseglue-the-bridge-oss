import type { EntityMetadata, QueryRunner } from 'typeorm';
import { ORACLE_LARGE_TEXT_COLUMNS } from '../../../infrastructure/persistence/oracleLargeTextColumns.js';
import {
  isOracleLobType,
  oracleClobStagingNames,
  sqlIdentifier,
  sqlTablePath,
  widenOracleColumnToClob,
} from './portable-columns.js';

function entityMetadata(runner: QueryRunner, entity: string): EntityMetadata | null {
  try {
    return runner.connection.getMetadata(entity);
  } catch {
    return null;
  }
}

async function containsNull(runner: QueryRunner, tableName: string, columnName: string): Promise<boolean> {
  const rows = await runner.query(
    `SELECT 1 AS "present" FROM ${sqlTablePath(runner, tableName)}`
    + ` WHERE ${sqlIdentifier(runner, columnName)} IS NULL FETCH FIRST 1 ROWS ONLY`,
  );
  return Array.isArray(rows) && rows.length > 0;
}

/**
 * Widens every existing `ORACLE_LARGE_TEXT_COLUMNS` column to CLOB in place,
 * keeping rows, defaults and nullability. Missing tables and columns are
 * skipped, so it is safe on empty, partial, upgraded and current schemas.
 *
 * Used by migration WidenOracleLargeTextColumns1700000000137 and, before
 * `synchronize()`, by the Oracle data source: TypeORM's synchronize would
 * otherwise drop and re-add a VARCHAR2 column whose entity type is now CLOB.
 */
export async function widenOracleLargeTextColumns(runner: QueryRunner): Promise<void> {
  if (runner.connection.options.type !== 'oracle') {
    throw new Error('Oracle large-text widening requires the Oracle adapter');
  }
  for (const [entity, properties] of Object.entries(ORACLE_LARGE_TEXT_COLUMNS)) {
    const metadata = entityMetadata(runner, entity);
    if (!metadata) continue;
    const tableName = metadata.tablePath;
    let table = await runner.getTable(tableName);
    if (!table) continue;
    for (const property of properties) {
      const column = metadata.findColumnWithPropertyName(property);
      if (!column) continue;
      const current = table.findColumnByName(column.databaseName);
      const staging = oracleClobStagingNames(column.databaseName)
        .find((candidate) => table!.findColumnByName(candidate));
      if (!current && !staging) continue;

      let expectedNullable: boolean;
      if (current && !isOracleLobType(current.type)) {
        // An untouched VARCHAR2 column keeps its live nullability.
        expectedNullable = current.isNullable;
      } else if (column.isNullable) {
        // Never loosen an existing CLOB constraint; a bare staging column is nullable.
        expectedNullable = current?.isNullable ?? true;
      } else if (current && !current.isNullable) {
        expectedNullable = false;
      } else {
        // Already CLOB, or resuming from staging: the live nullability is not
        // trustworthy after an interruption. Restore the entity's NOT NULL only
        // when no row would violate it, so drifted data never blocks the upgrade.
        expectedNullable = await containsNull(runner, tableName, current ? column.databaseName : staging!);
      }
      if (current && isOracleLobType(current.type) && current.isNullable === expectedNullable && !staging) continue;
      await widenOracleColumnToClob(runner, tableName, column.databaseName, expectedNullable);
      table = (await runner.getTable(tableName)) ?? table;
    }
  }
}
