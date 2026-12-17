import type { DataSource } from 'typeorm';
import { widenOracleLargeTextColumns } from './migrations/support/oracle-large-text.js';

const GUARDED = Symbol.for('enterpriseglue.oracleLargeTextSynchronizeGuard');

/**
 * Makes `synchronize()` on Oracle data-preserving for large-text columns.
 *
 * The bootstrap path in run-migrations.ts calls `synchronize()` before pending
 * migrations whenever a core table is missing, which includes every Oracle
 * schema created before migration 124. The entity model declares the
 * `ORACLE_LARGE_TEXT_COLUMNS` as CLOB, and TypeORM's Oracle schema builder
 * changes a VARCHAR2 column to CLOB by dropping and re-adding it, discarding
 * documents such as files.xml. Widening those columns in place first leaves
 * synchronize nothing to change on them. On empty schemas this is a no-op.
 */
export function installOracleLargeTextSynchronizeGuard(dataSource: DataSource): void {
  if (dataSource.options?.type !== 'oracle') return;
  const guarded = dataSource as DataSource & { [GUARDED]?: true };
  if (guarded[GUARDED]) return;
  guarded[GUARDED] = true;

  const synchronize = dataSource.synchronize.bind(dataSource);
  dataSource.synchronize = async (dropBeforeSync = false): Promise<void> => {
    if (!dropBeforeSync) {
      const runner = dataSource.createQueryRunner();
      try {
        await widenOracleLargeTextColumns(runner);
      } finally {
        await runner.release();
      }
    }
    await synchronize(dropBeforeSync);
  };
}
