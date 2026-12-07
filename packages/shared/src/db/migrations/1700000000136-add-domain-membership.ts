import { Table, TableColumn, TableIndex, type MigrationInterface, type QueryRunner } from 'typeorm';
import { migrationDatabase, portableBigint, portableBoolean, portableText } from './support/portable-columns.js';

export class AddDomainMembership1700000000136 implements MigrationInterface {
  name = 'AddDomainMembership1700000000136';

  async up(q: QueryRunner) {
    const domains = q.connection.getMetadata('TenantDiscoveryDomain').tablePath;
    const membership = q.connection.getMetadata('TenantDomainMembership').tablePath;
    if (!await q.hasColumn(domains, 'auto_accept_members')) {
      await q.addColumn(domains, new TableColumn({ name: 'auto_accept_members', ...portableBoolean(q),
        default: migrationDatabase(q) === 'oracle' ? 0 : false }));
    }
    const key = portableText(q, 'key');
    if (!await q.hasTable(membership)) await q.createTable(new Table({ name: membership, columns: [
      { name: 'id', ...key, isPrimary: true }, { name: 'tenant_id', ...key }, { name: 'user_id', ...key },
      { name: 'state', ...key }, { name: 'updated_at', ...portableBigint(q) },
    ], indices: [new TableIndex({ name: 'uq_domain_membership_user', columnNames: ['tenant_id', 'user_id'], isUnique: true })] }));
  }

  async down(q: QueryRunner) {
    const membership = q.connection.getMetadata('TenantDomainMembership').tablePath;
    if (await q.hasTable(membership)) {
      if (await q.manager.getRepository('TenantDomainMembership').count()) throw new Error('Membership decisions must be retained.');
      await q.dropTable(membership);
    }
    const domains = q.connection.getMetadata('TenantDiscoveryDomain').tablePath;
    if (await q.hasColumn(domains, 'auto_accept_members')) await q.dropColumn(domains, 'auto_accept_members');
  }
}
