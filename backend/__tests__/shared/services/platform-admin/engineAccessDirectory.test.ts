import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DataSource } from 'typeorm';
import { getDataSource } from '@enterpriseglue/shared/db/data-source.js';
import {
  AuditLog,
  AuthzGroup,
  AuthzGroupMembership,
  Engine,
  RbacRolePermission,
  User,
} from '@enterpriseglue/shared/db/entities/index.js';
import {
  EnginePermissions,
  permissionService,
  SYSTEM_ROLE_IDS,
  type RoleAssignmentView,
  type RoleSummary,
} from '@enterpriseglue/shared/services/platform-admin/permissions.js';

vi.mock('@enterpriseglue/shared/db/data-source.js', () => ({ getDataSource: vi.fn() }));

const tenantId = 'tenant-default';
const engineId = 'engine-a';
const scopedManager = {
  platformManager: false,
  scopedManager: true,
  manualAccessReason: null,
  viewAudit: true,
  viewGroups: true,
};

function role(id: string, attributes: Partial<RoleSummary> = {}): RoleSummary {
  return {
    id,
    key: id,
    name: id,
    description: null,
    scope: 'engine',
    kind: 'system',
    tenantId: null,
    isEditable: false,
    isAssignable: true,
    isArchived: false,
    source: 'system',
    sourceRef: null,
    ownershipMode: 'manual',
    sourceHash: null,
    lastAppliedAt: null,
    driftStatus: null,
    permissionCount: 0,
    createdAt: 1,
    updatedAt: 1,
    ...attributes,
  };
}

function grant(id: string, attributes: Partial<RoleAssignmentView> = {}): RoleAssignmentView {
  return {
    id,
    tenantId,
    userId: 'owner',
    principalType: 'user',
    principalId: 'owner',
    principalDisplayName: null,
    principalSecondary: null,
    roleId: SYSTEM_ROLE_IDS.ENGINE_OPERATOR,
    roleKey: null,
    roleName: null,
    roleScope: 'engine',
    resourceType: 'engine',
    resourceId: engineId,
    resourceDisplayName: null,
    resourceSecondary: null,
    scopeType: 'engine',
    scopeId: engineId,
    source: 'manual',
    sourceRef: null,
    ownershipMode: 'manual',
    sourceHash: null,
    lastAppliedAt: null,
    driftStatus: null,
    expiresAt: null,
    lastSeenAt: null,
    createdById: null,
    createdAt: 1,
    updatedAt: 1,
    ...attributes,
  };
}

function fixture(engine: { ownerId: string | null; delegateId: string | null } | null) {
  const permissions = vi
    .fn()
    .mockResolvedValue([{ roleId: 'custom-view', permissionId: EnginePermissions.INSTANCE_VIEW }]);
  const groups = vi.fn().mockResolvedValue([{ id: 'ops' }]);
  const members = vi.fn().mockResolvedValue([
    { groupId: 'ops', userId: 'viewer', expiresAt: null },
    { groupId: 'ops', userId: 'expired', expiresAt: 1 },
  ]);
  const users = vi.fn().mockResolvedValue([
    { id: 'owner', firstName: 'Alex', lastName: 'Morgan', email: 'alex@example.test' },
    { id: 'viewer', firstName: null, lastName: null, email: 'viewer@example.test' },
  ]);
  const audit = vi.fn().mockResolvedValue([
    { id: 'edit', action: 'engine.access.roles.update', userId: 'owner', createdAt: 10 },
    { id: 'sync', action: 'engine.delegate.update', userId: null, createdAt: 20 },
  ]);
  const repositories = new Map<unknown, object>([
    [Engine, { findOne: vi.fn().mockResolvedValue(engine) }],
    [RbacRolePermission, { findBy: permissions }],
    [AuthzGroup, { find: groups }],
    [AuthzGroupMembership, { find: members }],
    [User, { find: users }],
    [AuditLog, { find: audit }],
  ]);
  vi.mocked(getDataSource).mockResolvedValue({
    getRepository: (entity: unknown) => repositories.get(entity),
  } as unknown as DataSource);
  const catalog = vi
    .spyOn(permissionService, 'getRoles')
    .mockResolvedValue([
      role(SYSTEM_ROLE_IDS.ENGINE_OPERATOR),
      role(SYSTEM_ROLE_IDS.ENGINE_OWNER),
      role(SYSTEM_ROLE_IDS.ENGINE_RUNTIME_VIEWER),
      role('custom-view', { kind: 'custom' }),
      role('retired', { isArchived: true }),
      role('project', { scope: 'project' }),
    ]);
  const assignments = vi
    .spyOn(permissionService, 'listRoleAssignments')
    .mockImplementation(async (filter) => {
      if (filter?.resourceType === 'engine_set')
        return [grant('set', { scopeType: 'engine_set', scopeId: 'set-1' })];
      if (filter?.resourceId === null) return [grant('all', { scopeId: null })];
      return [
        grant('direct'),
        grant('legacy', { tenantId: null }),
        grant('group', { principalType: 'group', principalId: 'ops', source: 'sso', sourceRef: 'mapping' }),
        grant('config', { ownershipMode: 'config_locked' }),
        grant('managed', { sourceRef: 'managed' }),
        grant('owner-role', { roleId: SYSTEM_ROLE_IDS.ENGINE_OWNER }),
      ];
    });
  return { catalog, assignments, permissions, groups, members, users, audit };
}

describe('engine access directory decisions', () => {
  afterEach(() => vi.restoreAllMocks());

  it('distinguishes direct grants, inherited access and appointments for a scoped manager', async () => {
    fixture({ ownerId: 'owner', delegateId: 'unavailable' });
    const data = await permissionService.getEngineAccessDirectory(engineId, tenantId, scopedManager);
    expect(data.assignments.filter((grant) => grant.editable).map((grant) => grant.id)).toEqual([
      'direct',
      'legacy',
    ]);
    expect(data.assignments.map((grant) => grant.id)).toEqual([
      'direct',
      'legacy',
      'group',
      'config',
      'managed',
      'owner-role',
      'all',
      'set',
    ]);
    expect(data.roles.filter((role) => role.grantable).map((role) => role.id)).toEqual([
      SYSTEM_ROLE_IDS.ENGINE_OPERATOR,
      'custom-view',
    ]);
    expect(data.roles.find((role) => role.id === 'custom-view')).toMatchObject({
      machineEligible: true,
      permissions: [EnginePermissions.INSTANCE_VIEW],
    });
    expect(data.owner?.name).toBe('Alex Morgan');
    expect(data.delegate).toEqual({ id: 'unavailable', name: 'Identity unavailable', email: null });
    expect(data.groupMembers).toEqual([
      { groupId: 'ops', id: 'viewer', name: 'viewer@example.test', email: 'viewer@example.test' },
    ]);
    expect(data.activity?.map((event) => event.actor)).toEqual(['Alex Morgan', null]);
  });

  it('shows additional grantable roles to a platform manager and restricts group and audit visibility independently', async () => {
    const { groups, audit } = fixture({ ownerId: null, delegateId: null });
    const data = await permissionService.getEngineAccessDirectory(engineId, tenantId, {
      ...scopedManager,
      platformManager: true,
      scopedManager: false,
      viewGroups: false,
      viewAudit: false,
    });
    expect(data.roles.filter((role) => role.grantable).map((role) => role.id)).toEqual([
      SYSTEM_ROLE_IDS.ENGINE_OPERATOR,
      SYSTEM_ROLE_IDS.ENGINE_RUNTIME_VIEWER,
      'custom-view',
    ]);
    expect(data).toMatchObject({
      owner: null,
      delegate: null,
      groupMembers: [],
      activity: null,
      canEdit: true,
    });
    expect(groups).not.toHaveBeenCalled();
    expect(audit).not.toHaveBeenCalled();
  });

  it('keeps SSO-managed access read-only for a platform administrator', async () => {
    fixture({ ownerId: 'owner', delegateId: null });
    const data = await permissionService.getEngineAccessDirectory(engineId, tenantId, {
      ...scopedManager,
      platformManager: true,
      manualAccessReason: 'Managed by SSO',
    });
    expect(data).toMatchObject({ canEdit: false, manualAccessReason: 'Managed by SSO' });
    expect(data.assignments.every((grant) => !grant.editable)).toBe(true);
    expect(data.roles.every((role) => !role.grantable)).toBe(true);
  });

  it('returns appointments alone for a governance-only caller', async () => {
    const source = fixture({ ownerId: 'owner', delegateId: null });
    const data = await permissionService.getEngineAccessDirectory(engineId, tenantId, {
      ...scopedManager,
      scopedManager: false,
      governanceOnly: true,
      viewAudit: false,
    });
    expect(data).toMatchObject({
      owner: { id: 'owner' },
      delegate: null,
      canEdit: false,
      canViewDirectory: false,
      roles: [],
      assignments: [],
      groupMembers: [],
      activity: null,
    });
    for (const lookup of [
      source.catalog,
      source.assignments,
      source.permissions,
      source.groups,
      source.members,
      source.audit,
    ]) {
      expect(lookup).not.toHaveBeenCalled();
    }
  });

  it('requires a visible engine before looking up any principals or grants', async () => {
    const source = fixture(null);
    await expect(
      permissionService.getEngineAccessDirectory(engineId, tenantId, scopedManager),
    ).rejects.toMatchObject({ statusCode: 404 });
    expect(source.assignments).not.toHaveBeenCalled();
    expect(source.users).not.toHaveBeenCalled();
  });
});
