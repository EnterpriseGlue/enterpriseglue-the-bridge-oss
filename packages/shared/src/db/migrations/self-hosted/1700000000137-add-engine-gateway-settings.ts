import { Table, type MigrationInterface, type QueryRunner } from 'typeorm';
import { EngineGatewaySettings } from '../../../infrastructure/persistence/entities/EngineGatewaySettings.js';
import { portableText } from '../support/portable-columns.js';

export class AddSelfHostedEngineGatewaySettings1700000000137 implements MigrationInterface {
  name = 'AddSelfHostedEngineGatewaySettings1700000000137';

  async up(queryRunner: QueryRunner): Promise<void> {
    const table = queryRunner.connection.getMetadata(EngineGatewaySettings).tablePath;
    if (!await queryRunner.hasTable(table)) {
      await queryRunner.createTable(new Table({
        name: table,
        columns: [
          { name: 'id', ...portableText(queryRunner, 'key'), isPrimary: true },
          { name: 'default_gateway_base_url', ...portableText(queryRunner, 'large'), isNullable: true },
          { name: 'example_gateway_engine_path', ...portableText(queryRunner, 'large'), isNullable: true },
        ],
      }));
    }
    const settings = queryRunner.manager.getRepository(EngineGatewaySettings);
    if (!await settings.findOneBy({ id: 'default' })) {
      await settings.insert({ id: 'default', defaultGatewayBaseUrl: null, exampleGatewayEnginePath: null });
    }
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    const table = queryRunner.connection.getMetadata(EngineGatewaySettings).tablePath;
    if (await queryRunner.hasTable(table)) await queryRunner.dropTable(table);
  }
}
