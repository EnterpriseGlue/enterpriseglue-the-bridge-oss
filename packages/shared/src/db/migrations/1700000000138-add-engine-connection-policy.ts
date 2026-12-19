import { TableColumn, type MigrationInterface, type QueryRunner } from 'typeorm';
import { portableText } from './support/portable-columns.js';

export class AddEngineConnectionPolicy1700000000138 implements MigrationInterface {
  name = 'AddEngineConnectionPolicy1700000000138';

  async up(runner: QueryRunner): Promise<void> {
    const table = runner.connection.getMetadata('PlatformSettings').tablePath;
    if (!await runner.hasColumn(table, 'engine_connection_policy')) {
      await runner.addColumn(table, new TableColumn({
        name: 'engine_connection_policy', ...portableText(runner, 'key'), isNullable: true,
      }));
    }
  }

  async down(runner: QueryRunner): Promise<void> {
    const table = runner.connection.getMetadata('PlatformSettings').tablePath;
    if (!await runner.hasColumn(table, 'engine_connection_policy')) return;
    const settings = await runner.manager.getRepository('PlatformSettings').findOneBy({ id: 'default' });
    if (settings?.engineConnectionPolicy) {
      throw new Error('Allow all engine connection routes and authentication methods before downgrading');
    }
    await runner.dropColumn(table, 'engine_connection_policy');
  }
}
