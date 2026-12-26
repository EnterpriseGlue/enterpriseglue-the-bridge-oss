import { Table, TableIndex, type MigrationInterface, type QueryRunner } from 'typeorm';
import { portableBigint, portableText } from './support/portable-columns.js';

export class AddReleaseEffectJournal1700000000139 implements MigrationInterface {
  name = 'AddReleaseEffectJournal1700000000139';

  async up(q: QueryRunner) {
    const name = q.connection.getMetadata('ReleaseEffectEntry').tablePath;
    if (await q.hasTable(name)) throw new Error('Unverified release journal already exists');
    const key = portableText(q, 'key');
    await q.createTable(new Table({ name, columns: [
      { name: 'id', ...key, isPrimary: true },
      { name: 'release_id', ...key },
      { name: 'cohort_epoch', ...portableBigint(q) },
      { name: 'source_id', ...key },
      { name: 'operation_hash', ...key },
      { name: 'phase', ...key },
      { name: 'receipt_hash', ...key, isNullable: true },
      { name: 'recorded_at', ...portableBigint(q) },
    ], indices: [new TableIndex({ name: 'idx_effect_journal_cohort',
      columnNames: ['release_id', 'cohort_epoch', 'source_id'] })] }));
  }

  async down(q: QueryRunner) {
    const name = q.connection.getMetadata('ReleaseEffectEntry').tablePath;
    if (await q.hasTable(name)) throw new Error('Release evidence is retained. Restore the verified predecessor instead.');
  }
}
