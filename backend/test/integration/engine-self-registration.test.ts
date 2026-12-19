import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../../packages/backend-host/src/app.js';
import { getDataSource } from '@enterpriseglue/shared/db/data-source.js';
import { PlatformSettings } from '@enterpriseglue/shared/db/entities/PlatformSettings.js';
import { permissionService, EnginePermissions } from '@enterpriseglue/shared/services/platform-admin/permissions.js';
import { cleanupEngines, cleanupSeededData, seedUser } from '../utils/seed.js';

const app = createApp({ includeRateLimiting: false, includeDocs: false });
const prefix = `test_engine_creation_${randomUUID()}`;
const engines = '/t/default/engines-api/engines';
const ids: string[] = [];
type Account = Awaited<ReturnType<typeof seedUser>>;
let alice: Account, bob: Account, admin: Account;
let original: PlatformSettings | null;
const register = (user: Account, options: object = {}) => request(app).post(engines)
  .set('Authorization', `Bearer ${user.token}`)
  .send({
    name: `${prefix}-engine`, type: 'operaton', baseUrl: 'https://engine.example.com/engine-rest',
    metadataDiscoveryEnabled: false, deploymentDiscoveryEnabled: false, ...options,
  });
const changeMode = (user: Account, engineOnboardingMode: PlatformSettings['engineOnboardingMode']) =>
  request(app).put('/api/admin/settings').set('Authorization', `Bearer ${user.token}`).send({ engineOnboardingMode });
const permissions = (user: Account) => request(app).get('/api/authz/me/permissions')
  .set('Authorization', `Bearer ${user.token}`).expect(200);

describe('Engine registration for new platform users', () => {
  beforeAll(async () => {
    const settings = (await getDataSource()).getRepository(PlatformSettings);
    original = await settings.findOneBy({ id: 'default' });
    alice = await seedUser(prefix);
    bob = await seedUser(`${prefix}-bob`);
    admin = await seedUser(`${prefix}-admin`, { platformRole: 'admin' });
    // Exercise both ownership states independently of which configuration
    // fixtures ran before this suite. Restore the original in afterAll.
    await settings.save({ id: 'default', updatedAt: Date.now(), accessGovernanceOwnershipMode: 'config_locked' });
    await changeMode(admin, 'self_service').expect(403);
    await settings.update({ id: 'default' }, { accessGovernanceOwnershipMode: 'manual' });
    await request(app).put('/api/admin/settings').set('Authorization', `Bearer ${admin.token}`)
      .send({ engineOnboardingMode: 'self_service', engineConnectionPolicy: { connectionModes: ['direct', 'customer_sidecar'], authTypes: ['basic', 'bearer', 'oauth2-client-credentials', 'none'] }, credentiallessCustomerSidecarsEnabled: false }).expect(200);
  }, 60000);

  afterAll(async () => {
    const settings = (await getDataSource()).getRepository(PlatformSettings);
    if (original) await settings.save(original);
    else if (original === null) await settings.delete({ id: 'default' });
    await cleanupEngines(ids);
    await cleanupSeededData(prefix, [], [alice, bob, admin].filter(Boolean).map(user => user.id));
  }, 30000);

  it('creates only an owner grant and rechecks the current policy on the same tokens', async () => {
    const before = (await permissions(alice)).body;
    expect(before.platformActionAvailability.allowedActions).toContain('engine.inventory.create');
    expect(before.platform).not.toContain('platform:engine:create');
    const created = await register(alice);
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const id = created.body.id;
    ids.push(id);
    expect(created.body).toMatchObject({ connectionMode: 'direct', ownerId: alice.id, tenantId: 'tenant-default', tenancyMode: 'dedicated' });
    const mine = (await permissions(alice)).body.engines.find((entry: { resourceId: string }) => entry.resourceId === id);
    expect(mine.permissions).toContain(EnginePermissions.ENGINE_EDIT);
    expect(await permissionService.hasPermission(EnginePermissions.ENGINE_EDIT, {
      userId: alice.id, tenantId: 'tenant-b', resourceType: 'engine', resourceId: id,
    })).toBe(false);
    const other = await request(app).get(engines).set('Authorization', `Bearer ${bob.token}`).expect(200);
    expect(other.body).not.toContainEqual(expect.objectContaining({ id }));
    const denied = await request(app).get(`${engines}/${id}`).set('Authorization', `Bearer ${bob.token}`);
    expect([403, 404]).toContain(denied.status);
    await changeMode(bob, 'manual_allowed').expect(403);
    await changeMode(admin, 'manual_allowed').expect(200);
    const restricted = (await permissions(alice)).body;
    expect(restricted.platformActionAvailability.allowedActions).not.toContain('engine.inventory.create');
    expect(restricted.engines).toContainEqual(expect.objectContaining({ resourceId: id }));
    await register(alice).expect(403);
    await register(bob).expect(403);
    const registered = await register(admin).expect(201);
    ids.push(registered.body.id);
    await changeMode(admin, 'external_only').expect(200);
    await register(admin).expect(403);
    await changeMode(admin, 'self_service').expect(200);
    const restored = await register(bob).expect(201);
    ids.push(restored.body.id);
    expect(restored.body.ownerId).toBe(bob.id);
    expect((await permissions(bob)).body.engines).not.toContainEqual(expect.objectContaining({ resourceId: id }));
  }, 60000);

  it('restricts routes and authentication independently while preserving existing connections', async () => {
    const setPolicy = (user: Account, engineConnectionPolicy: unknown) => request(app).put('/api/admin/settings')
      .set('Authorization', `Bearer ${user.token}`).send({ engineConnectionPolicy });
    const readSettings = () => request(app).get('/api/auth/platform-settings')
      .set('Authorization', `Bearer ${alice.token}`).expect(200);
    expect((await readSettings()).body.engineConnectionPolicy).toEqual({ connectionModes: ['direct', 'customer_sidecar'], authTypes: ['basic', 'bearer', 'oauth2-client-credentials', 'none'] });
    await setPolicy(alice, { connectionModes: ['customer_sidecar'], authTypes: ['basic'] }).expect(403);
    await setPolicy(admin, 'invalid').expect(400);
    await setPolicy(admin, { connectionModes: ['customer_sidecar'], authTypes: ['none'] }).expect(400);
    await register(alice, { connectionMode: 'customer_sidecar' }).expect(403);
    const sidecar = (await register(admin, { connectionMode: 'customer_sidecar' }).expect(201)).body;
    ids.push(sidecar.id);
    expect(sidecar.connectionMode).toBe('customer_sidecar');
    const direct = (await register(alice, { connectionMode: 'direct' }).expect(201)).body;
    ids.push(direct.id);
    expect(direct.connectionMode).toBe('direct');
    await request(app).put(`${engines}/${direct.id}`).set('Authorization', `Bearer ${alice.token}`)
      .send({ connectionMode: 'customer_sidecar' }).expect(403);
    const policy = { connectionModes: ['customer_sidecar'], authTypes: ['bearer'] };
    await setPolicy(admin, policy).expect(200);
    expect((await readSettings()).body.engineConnectionPolicy).toEqual(policy);
    await register(alice, { connectionMode: 'customer_sidecar', authType: 'basic' }).expect(403);
    await register(alice, { connectionMode: 'direct', authType: 'bearer' }).expect(403);
    await register(alice).expect(403);
    await register(admin, { connectionMode: 'direct' }).expect(403);
    const update = (id: string, fields: object) => request(app).put(`${engines}/${id}`)
      .set('Authorization', `Bearer ${alice.token}`).send(fields);
    await update(sidecar.id, { connectionMode: 'direct' }).expect(403);
    await update(direct.id, { baseUrl: 'https://other.example.com/engine-rest' }).expect(403);
    await update(direct.id, { name: 'Previous engine' }).expect(200);
    const existing = await request(app).get(`${engines}/${direct.id}`).set('Authorization', `Bearer ${alice.token}`).expect(200);
    expect(existing.body.connectionMode).toBe('direct');
    expect((await permissions(alice)).body.platformActionAvailability.allowedActions).not.toContain('engine.inventory.create');
    await register(alice, { connectionMode: 'customer_sidecar', authType: 'bearer' }).expect(403);
    const allowed = await register(admin, { connectionMode: 'customer_sidecar', authType: 'bearer' }).expect(201);
    ids.push(allowed.body.id);
    expect(allowed.body.ownerId).toBe(admin.id);
    await update(allowed.body.id, { authType: 'basic' }).expect(403);
    await setPolicy(admin, { connectionModes: ['direct'], authTypes: ['basic'] }).expect(200);
    await register(alice, { connectionMode: 'customer_sidecar' }).expect(403);
  }, 60000);
});
