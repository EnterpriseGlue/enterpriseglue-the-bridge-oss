import { getDataSource } from '@enterpriseglue/shared/db/data-source.js';
import { Engine } from '@enterpriseglue/shared/db/entities/Engine.js';
import { User } from '@enterpriseglue/shared/db/entities/User.js';
import { AuditLog } from '@enterpriseglue/shared/db/entities/AuditLog.js';
import { randomUUID } from 'node:crypto';
import { cleanupEngines, cleanupSeededData, seedEngine, seedUser } from './seed.js';

if (
  process.env.ENGINE_ACCESS_BROWSER_TEST !== '1' ||
  process.env.NODE_ENV !== 'test' ||
  !['localhost', '127.0.0.1'].includes(process.env.POSTGRES_HOST || '') ||
  !process.env.POSTGRES_DATABASE?.includes('test')
) {
  throw new Error('Use an explicitly enabled, disposable local PostgreSQL test database.');
}
const db = await getDataSource();
try {
  if (process.argv[2] === 'create') {
    const prefix = 'engine-access-ui-' + randomUUID().slice(0, 8);
    const person = await seedUser(prefix);
    await db.getRepository(User).update(person.id, { firstName: 'Alex', lastName: 'Morgan' });
    const viewer = await seedUser(prefix + '-viewer');
    await db.getRepository(User).update(viewer.id, { firstName: 'Maya', lastName: 'Chen' });
    const name = 'Post Approval ' + prefix;
    const engine = await seedEngine(person.id, 'http://127.0.0.1:1', name);
    await db.getRepository(Engine).update(engine.id, { ownerId: null });
    const { permissionService } =
      await import('@enterpriseglue/shared/services/platform-admin/permissions.js');
    await permissionService.syncLegacyRoleAssignments({ projectIds: [], engineIds: [engine.id] }, db);
    await permissionService.assignRole({
      tenantId: 'tenant-default',
      principalType: 'user',
      principalId: viewer.id,
      roleId: 'system.engine.runtime_viewer',
      scopeType: 'engine',
      scopeId: engine.id,
      source: 'sso',
      sourceRef: prefix,
      createdById: person.id,
    });
    console.log(
      JSON.stringify({
        prefix,
        name,
        engineId: engine.id,
        personId: person.id,
        email: person.email,
        viewerId: viewer.id,
      }),
    );
  } else if (process.argv[2] === 'clean') {
    const { prefix, engineId, personId, viewerId } = JSON.parse(process.argv[3]);
    if (
      !/^engine-access-ui-[a-f0-9]{8}$/.test(prefix) ||
      !(await db.getRepository(Engine).findOneBy({ id: engineId, name: 'Post Approval ' + prefix })) ||
      !(await db.getRepository(User).findOneBy({ id: personId, email: prefix + '@example.com' })) ||
      !(await db.getRepository(User).findOneBy({ id: viewerId, email: prefix + '-viewer@example.com' }))
    ) {
      throw new Error('Fixture identity does not match');
    }
    await db.getRepository(AuditLog).delete({ resourceType: 'engine', resourceId: engineId });
    await cleanupEngines([engineId]);
    await cleanupSeededData(prefix, [], [personId, viewerId]);
  }
} finally {
  await db.destroy();
}
