import type { MigrationInterface, QueryRunner } from 'typeorm';
import { widenOracleLargeTextColumns } from '../support/oracle-large-text.js';

/**
 * Registered only by OracleAdapter. Schemas created before the Oracle
 * large-text policy hold documents (BPMN/DMN XML, engine responses, JSON) in
 * VARCHAR2(4000 BYTE) columns; widen every policy column to CLOB in place,
 * keeping rows, defaults and nullability. Fresh schemas are created as CLOB by
 * the adapter and are recorded at this baseline without running it.
 */
export class WidenOracleLargeTextColumns1700000000137 implements MigrationInterface {
  name = 'WidenOracleLargeTextColumns1700000000137';

  async up(runner: QueryRunner): Promise<void> {
    await widenOracleLargeTextColumns(runner);
  }

  async down(): Promise<void> {
    // Shrinking a CLOB back to VARCHAR2(4000 BYTE) would truncate or reject documents.
    throw new Error('Oracle large-text widening cannot be automatically reversed; retain the CLOB columns when rolling back application code');
  }
}
