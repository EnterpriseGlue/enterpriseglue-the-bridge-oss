import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest';
import { EngineService } from '@enterpriseglue/shared/services/platform-admin/EngineService.js';
import { permissionService } from '@enterpriseglue/shared/services/platform-admin/permissions.js';
import { getDataSource } from '@enterpriseglue/shared/db/data-source.js';
import { Engine } from '@enterpriseglue/shared/db/entities/Engine.js';
import { EngineMember } from '@enterpriseglue/shared/db/entities/EngineMember.js';
import { EnvironmentTag } from '@enterpriseglue/shared/db/entities/EnvironmentTag.js';
import { RbacRoleAssignment } from '@enterpriseglue/shared/db/entities/RbacRoleAssignment.js';
import { User } from '@enterpriseglue/shared/db/entities/User.js';
import { EngineSetMaterialization } from '@enterpriseglue/shared/db/entities/EngineSetMaterialization.js';
import { EngineTenantMapping } from '@enterpriseglue/shared/db/entities/EngineTenantMapping.js';
import { ProjectEngineTarget } from '@enterpriseglue/shared/db/entities/ProjectEngineTarget.js';
import { RuntimeResource } from '@enterpriseglue/shared/db/entities/RuntimeResource.js';
import { RuntimeResourceSet } from '@enterpriseglue/shared/db/entities/RuntimeResourceSet.js';
import { RuntimeResourceSetMaterialization } from '@enterpriseglue/shared/db/entities/RuntimeResourceSetMaterialization.js';
import { EngineBackstopGroupMapping } from '@enterpriseglue/shared/db/entities/EngineBackstopGroupMapping.js';
import { EngineBackstopSyncRun } from '@enterpriseglue/shared/db/entities/EngineBackstopSyncRun.js';
import { EngineBackstopSyncTask } from '@enterpriseglue/shared/db/entities/EngineBackstopSyncTask.js';
import type { EntityManager } from 'typeorm';

vi.mock('@enterpriseglue/shared/db/data-source.js', () => ({
  getDataSource: vi.fn(),
}));

describe('EngineService', () => {
  const service = new EngineService();

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  it('keeps invitation engine grants inside the supplied transaction', async () => {
    const manager = { getRepository: vi.fn() } as unknown as EntityManager;
    const assignRole = vi.spyOn(permissionService, 'assignRole').mockResolvedValue({ id: 'grant-a', warnings: [] });
    await expect(service.addEngineMember('engine-a', 'invitee-a', 'operator', 'inviter-a', manager, 'alpha')).resolves.toMatchObject({ id: 'grant-a' });
    expect(assignRole).toHaveBeenCalledWith(expect.objectContaining({ tenantId: 'alpha', principalId: 'invitee-a', resourceType: 'engine', resourceId: 'engine-a' }), manager);
    expect(getDataSource).not.toHaveBeenCalled();
  });

  it('returns the canonical owner role for an engine', async () => {
    const engineRepo = {
      findOne: vi.fn().mockResolvedValue({
        id: 'engine-1',
        tenantId: 'tenant-a',
        tenancyMode: 'dedicated',
        ownerId: 'user-1',
        delegateId: null,
      }),
    };
    const assignmentSpy = vi.spyOn(permissionService, 'getAssignedEngineRole').mockResolvedValue('owner');

    (getDataSource as unknown as Mock).mockResolvedValue({
      getRepository: (entity: unknown) => {
        if (entity === Engine) return engineRepo;
        throw new Error('Unexpected repository');
      },
    });

    const role = await service.getEngineRole('user-1', 'engine-1');
    expect(role).toBe('owner');
    expect(assignmentSpy).toHaveBeenCalledWith('user-1', 'engine-1', undefined);
  });

  it('returns the canonical member role for an engine', async () => {
    const engineRepo = {
      findOne: vi.fn().mockResolvedValue({
        id: 'engine-1',
        tenantId: 'tenant-a',
        tenancyMode: 'dedicated',
        ownerId: 'owner-1',
        delegateId: null,
      }),
    };
    const assignmentSpy = vi.spyOn(permissionService, 'getAssignedEngineRole').mockResolvedValue('operator');

    (getDataSource as unknown as Mock).mockResolvedValue({
      getRepository: (entity: unknown) => {
        if (entity === Engine) return engineRepo;
        throw new Error('Unexpected repository');
      },
    });

    const role = await service.getEngineRole('user-1', 'engine-1');
    expect(role).toBe('operator');
    expect(assignmentSpy).toHaveBeenCalledWith('user-1', 'engine-1', undefined);
  });

  it('uses scoped RBAC engine assignments when legacy membership is absent', async () => {
    const engineRepo = {
      findOne: vi.fn().mockResolvedValue({
        id: 'engine-1',
        tenantId: 'tenant-a',
        tenancyMode: 'dedicated',
        ownerId: 'owner-1',
        delegateId: null,
      }),
    };
    const memberRepo = {
      findOne: vi.fn().mockResolvedValue(null),
    };
    const assignmentSpy = vi.spyOn(permissionService, 'getAssignedEngineRole').mockResolvedValue('operator');

    (getDataSource as unknown as Mock).mockResolvedValue({
      getRepository: (entity: unknown) => {
        if (entity === Engine) return engineRepo;
        if (entity === EngineMember) return memberRepo;
        throw new Error('Unexpected repository');
      },
    });

    const role = await service.getEngineRole('user-1', 'engine-1');

    expect(role).toBe('operator');
    expect(assignmentSpy).toHaveBeenCalledWith('user-1', 'engine-1', undefined);
  });

  it('does not resolve a null-owned dedicated engine role through a tenant context', async () => {
    const engineRepo = {
      findOne: vi.fn()
        .mockResolvedValueOnce({
          id: 'engine-migration',
          tenantId: null,
          tenancyMode: 'dedicated',
        })
        .mockResolvedValueOnce({
          id: 'engine-shared',
          tenantId: null,
          tenancyMode: 'shared',
        })
        .mockResolvedValueOnce({
          id: 'engine-migration',
          tenantId: null,
          tenancyMode: 'dedicated',
        }),
    };
    const assignmentSpy = vi.spyOn(permissionService, 'getAssignedEngineRole').mockResolvedValue('operator');

    (getDataSource as unknown as Mock).mockResolvedValue({
      getRepository: (entity: unknown) => {
        if (entity === Engine) return engineRepo;
        throw new Error('Unexpected repository');
      },
    });

    await expect(service.getEngineRole('user-1', 'engine-migration', 'tenant-a')).resolves.toBeNull();
    await expect(service.getEngineRole('user-1', 'engine-shared', 'tenant-a')).resolves.toBe('operator');
    await expect(service.getEngineRole('user-1', 'engine-migration')).resolves.toBeNull();
    expect(assignmentSpy).toHaveBeenCalledTimes(1);
    expect(assignmentSpy).toHaveBeenCalledWith('user-1', 'engine-shared', 'tenant-a');
  });

  it('uses topology-aware engine discovery for tenant and platform assignments', async () => {
    const engineFind = vi.fn().mockResolvedValue([]);
    const assignmentQb = {
      innerJoin: vi.fn().mockReturnThis(),
      where: vi.fn().mockReturnThis(),
      andWhere: vi.fn().mockReturnThis(),
      getMany: vi.fn().mockResolvedValue([]),
    };
    vi.spyOn(permissionService, 'getAssignedEngineRoles').mockResolvedValue([
      { engineId: null, role: 'operator' },
    ]);

    (getDataSource as unknown as Mock).mockResolvedValue({
      getRepository: (entity: unknown) => {
        if (entity === Engine) return { find: engineFind };
        if (entity === EnvironmentTag) return { find: vi.fn().mockResolvedValue([]) };
        if (entity === RbacRoleAssignment) return { createQueryBuilder: vi.fn().mockReturnValue(assignmentQb) };
        throw new Error('Unexpected repository');
      },
    });

    await service.getUserEngines('user-1', 'tenant-a');
    await service.getUserEngines('user-1');

    expect(engineFind).toHaveBeenNthCalledWith(1, {
      where: [
        { tenantId: 'tenant-a' },
        {
          tenantId: expect.objectContaining({ _type: 'isNull' }),
          tenancyMode: 'shared',
        },
      ],
    });
    expect(engineFind).toHaveBeenNthCalledWith(2, {
      where: [
        { tenantId: expect.objectContaining({ _type: 'not' }) },
        {
          tenantId: expect.objectContaining({ _type: 'isNull' }),
          tenancyMode: 'shared',
        },
      ],
    });
  });

  it('includes engines granted by custom scoped RBAC assignments', async () => {
    const engine = { id: 'engine-1', name: 'Engine 1', ownerId: 'owner-1', delegateId: null, environmentTagId: null };
    const engineRepo = { find: vi.fn().mockResolvedValue([engine]) };
    const tagRepo = {
      find: vi.fn().mockResolvedValue([]),
    };
    const assignmentQb = {
      innerJoin: vi.fn().mockReturnThis(),
      where: vi.fn().mockReturnThis(),
      andWhere: vi.fn().mockReturnThis(),
      getMany: vi.fn().mockResolvedValue([{ id: 'assignment-1', scopeId: 'engine-1' }]),
    };
    const assignmentRepo = {
      createQueryBuilder: vi.fn().mockReturnValue(assignmentQb),
    };
    const assignmentSpy = vi.spyOn(permissionService, 'getAssignedEngineRoles').mockResolvedValue([]);

    (getDataSource as unknown as Mock).mockResolvedValue({
      getRepository: (entity: unknown) => {
        if (entity === Engine) return engineRepo;
        if (entity === EnvironmentTag) return tagRepo;
        if (entity === RbacRoleAssignment) return assignmentRepo;
        throw new Error('Unexpected repository');
      },
    });

    const engines = await service.getUserEngines('user-1');

    expect(engines).toEqual([
      expect.objectContaining({
        engine,
        role: 'custom',
      }),
    ]);
    expect(assignmentSpy).toHaveBeenCalledWith('user-1', undefined);
  });

  it('keeps canonical engine visibility identical for direct and customer-sidecar transports', async () => {
    const directEngine = { id: 'engine-direct', name: 'Direct', connectionMode: 'direct', ownerId: null, delegateId: null, environmentTagId: null };
    const sidecarEngine = { id: 'engine-sidecar', name: 'Sidecar', connectionMode: 'customer_sidecar', ownerId: null, delegateId: null, environmentTagId: null };
    const assignmentQb = {
      innerJoin: vi.fn().mockReturnThis(), where: vi.fn().mockReturnThis(), andWhere: vi.fn().mockReturnThis(),
      getMany: vi.fn().mockResolvedValue([{ scopeId: 'engine-direct' }, { scopeId: 'engine-sidecar' }]),
    };
    (getDataSource as unknown as Mock).mockResolvedValue({
      getRepository: (entity: unknown) => {
        if (entity === Engine) return { find: vi.fn().mockResolvedValue([directEngine, sidecarEngine]) };
        if (entity === EnvironmentTag) return { find: vi.fn().mockResolvedValue([]) };
        if (entity === RbacRoleAssignment) return { createQueryBuilder: vi.fn().mockReturnValue(assignmentQb) };
        throw new Error('Unexpected repository');
      },
    });
    vi.spyOn(permissionService, 'getAssignedEngineRoles').mockResolvedValue([]);

    const visible = await service.getUserEngines('user-1');

    expect(visible.map(({ engine }) => engine.id)).toEqual(['engine-direct', 'engine-sidecar']);
    expect(visible.map(({ role }) => role)).toEqual(['custom', 'custom']);
  });

  it('lists effective engine members from canonical assignments with role precedence', async () => {
    const engineRepo = { findOne: vi.fn().mockResolvedValue({ id: 'engine-1' }) };
    const assignmentQb = {
      where: vi.fn().mockReturnThis(),
      andWhere: vi.fn().mockReturnThis(),
      getMany: vi.fn().mockResolvedValue([
        { id: 'legacy-owner', principalId: 'user-1', roleId: 'system.engine.owner', createdById: null, createdAt: 10, source: 'legacy' },
        { id: 'manual-operator', principalId: 'user-1', roleId: 'system.engine.operator', createdById: 'admin-1', createdAt: 20, source: 'manual' },
        { id: 'sso-deployer', principalId: 'user-2', roleId: 'system.engine.deployer', createdById: null, createdAt: 15, source: 'sso' },
      ]),
    };
    const assignmentRepo = { createQueryBuilder: vi.fn().mockReturnValue(assignmentQb) };
    const userRepo = {
      find: vi.fn().mockResolvedValue([
        { id: 'user-1', email: 'owner@example.test', firstName: 'Owner', lastName: null },
        { id: 'user-2', email: 'deployer@example.test', firstName: 'Deployer', lastName: null },
      ]),
    };

    (getDataSource as unknown as Mock).mockResolvedValue({
      getRepository: (entity: unknown) => {
        if (entity === Engine) return engineRepo;
        if (entity === RbacRoleAssignment) return assignmentRepo;
        if (entity === User) return userRepo;
        throw new Error('Unexpected repository');
      },
    });

    const members = await service.getEngineMembers('engine-1');

    expect(members).toEqual([
      expect.objectContaining({ id: 'legacy-owner', userId: 'user-1', role: 'owner', source: 'legacy' }),
      expect.objectContaining({ id: 'sso-deployer', userId: 'user-2', role: 'deployer', source: 'sso' }),
    ]);
  });

  it('mirrors delegate governance changes into managed role assignments', async () => {
    const legacySyncSpy = vi.spyOn(permissionService, 'syncLegacyRoleAssignments');
    const engineRepo = {
      findOne: vi.fn().mockResolvedValue({
        id: 'engine-1',
        ownerId: 'owner-1',
        delegateId: null,
        tenantId: 'tenant-1',
        createdAt: 100,
        updatedAt: 200,
      }),
      update: vi.fn().mockResolvedValue({ affected: 1 }),
    };
    const assignmentRepo = {
      find: vi.fn().mockResolvedValue([
        {
          id: 'system:engine:engine-1:owner:owner-1',
          principalType: 'user',
          principalId: 'owner-1',
          roleId: 'system.engine.owner',
          sourceRef: 'engine:engine-1:governance-owner',
        },
      ]),
      delete: vi.fn().mockResolvedValue({ affected: 0 }),
      update: vi.fn().mockResolvedValue({ affected: 1 }),
      insert: vi.fn().mockResolvedValue({ identifiers: [] }),
    };
    const manager = {
      getRepository: (entity: unknown) => {
        if (entity === User) return { findOne: vi.fn().mockResolvedValue({ id: 'target-user' }) };
        if (entity === Engine) return engineRepo;
        if (entity === RbacRoleAssignment) return assignmentRepo;
        throw new Error('Unexpected repository');
      },
    };
    vi.mocked(getDataSource).mockResolvedValue({ transaction: (_isolation: string, change: (store: typeof manager) => unknown) => change(manager) } as never);

    await service.assignDelegate('engine-1', 'delegate-1');

    expect(engineRepo.update).toHaveBeenCalledWith({ id: 'engine-1' }, expect.objectContaining({
      delegateId: 'delegate-1',
    }));
    expect(assignmentRepo.update).toHaveBeenCalledWith({ id: 'system:engine:engine-1:owner:owner-1' }, expect.objectContaining({
      tenantId: 'tenant-1',
      principalType: 'user',
      principalId: 'owner-1',
      scopeType: 'engine',
      scopeId: 'engine-1',
    }));
    expect(assignmentRepo.insert).toHaveBeenCalledWith(expect.objectContaining({
      id: 'system:engine:engine-1:delegate:delegate-1',
      tenantId: 'tenant-1',
      principalType: 'user',
      principalId: 'delegate-1',
      roleId: 'system.engine.delegate',
      scopeType: 'engine',
      scopeId: 'engine-1',
      source: 'system',
      sourceRef: 'engine:engine-1:governance-delegate',
      createdById: null,
    }));
    const insertedAssignment = assignmentRepo.insert.mock.calls[0][0];
    expect(insertedAssignment).not.toHaveProperty('userId');
    expect(insertedAssignment).not.toHaveProperty('resourceType');
    expect(insertedAssignment).not.toHaveProperty('resourceId');
    expect(insertedAssignment).not.toHaveProperty('sourceMappingId');
    expect(legacySyncSpy).not.toHaveBeenCalled();
  });

  it('materializes a new engine owner assignment without legacy reconciliation', async () => {
    const legacySyncSpy = vi.spyOn(permissionService, 'syncLegacyRoleAssignments');
    const assignmentRepo = {
      find: vi.fn().mockResolvedValue([]),
      delete: vi.fn().mockResolvedValue({ affected: 0 }),
      update: vi.fn().mockResolvedValue({ affected: 0 }),
      insert: vi.fn().mockResolvedValue({ identifiers: [] }),
    };
    const engineRepo = { insert: vi.fn().mockResolvedValue({ identifiers: [] }) };
    const manager = {
      getRepository: (entity: unknown) => {
        if (entity === Engine) return engineRepo;
        if (entity === RbacRoleAssignment) return assignmentRepo;
        throw new Error('Unexpected repository');
      },
    };
    const dataSource = {
      transaction: (callback: (providedManager: typeof manager) => unknown) => callback(manager),
    } as any;

    await service.createEngineWithGovernanceAssignments({
      id: 'engine-1',
      ownerId: 'owner-1',
      delegateId: null,
      tenantId: 'tenant-1',
      createdAt: 100,
      updatedAt: 100,
    }, dataSource);

    expect(engineRepo.insert).toHaveBeenCalledWith(expect.objectContaining({ id: 'engine-1', ownerId: 'owner-1' }));
    expect(assignmentRepo.insert).toHaveBeenCalledWith(expect.objectContaining({
      id: 'system:engine:engine-1:owner:owner-1',
      principalType: 'user',
      principalId: 'owner-1',
      roleId: 'system.engine.owner',
      scopeType: 'engine',
      scopeId: 'engine-1',
      source: 'system',
      sourceRef: 'engine:engine-1:governance-owner',
    }));
    expect(legacySyncSpy).not.toHaveBeenCalled();
  });

  it('mirrors ownership transfer as accountable owner metadata plus managed owner assignment', async () => {
    const legacySyncSpy = vi.spyOn(permissionService, 'syncLegacyRoleAssignments');
    const engineRepo = {
      findOne: vi.fn().mockResolvedValue({
        id: 'engine-1',
        ownerId: 'old-owner',
        delegateId: 'delegate-1',
        tenantId: null,
        createdAt: 100,
        updatedAt: 200,
      }),
      update: vi.fn().mockResolvedValue({ affected: 1 }),
    };
    const assignmentRepo = {
      find: vi.fn().mockResolvedValue([
        {
          id: 'system:engine:engine-1:owner:old-owner',
          userId: 'old-owner',
          roleId: 'system.engine.owner',
          sourceMappingId: 'engine:engine-1:governance-owner',
          sourceRef: 'engine:engine-1:governance-owner',
        },
        {
          id: 'system:engine:engine-1:delegate:delegate-1',
          userId: 'delegate-1',
          roleId: 'system.engine.delegate',
          sourceMappingId: 'engine:engine-1:governance-delegate',
          sourceRef: 'engine:engine-1:governance-delegate',
        },
      ]),
      delete: vi.fn().mockResolvedValue({ affected: 2 }),
      update: vi.fn().mockResolvedValue({ affected: 0 }),
      insert: vi.fn().mockResolvedValue({ identifiers: [] }),
    };
    const manager = {
      getRepository: (entity: unknown) => {
        if (entity === User) return { findOne: vi.fn().mockResolvedValue({ id: 'target-user' }) };
        if (entity === Engine) return engineRepo;
        if (entity === RbacRoleAssignment) return assignmentRepo;
        throw new Error('Unexpected repository');
      },
    };
    vi.mocked(getDataSource).mockResolvedValue({ transaction: (_isolation: string, change: (store: typeof manager) => unknown) => change(manager) } as never);

    await service.transferOwnership('engine-1', 'new-owner');

    expect(engineRepo.update).toHaveBeenCalledWith({ id: 'engine-1' }, expect.objectContaining({
      ownerId: 'new-owner',
      delegateId: null,
    }));
    expect(assignmentRepo.delete).toHaveBeenCalledWith(expect.objectContaining({
      id: expect.anything(),
    }));
    expect(assignmentRepo.insert).toHaveBeenCalledTimes(1);
    expect(assignmentRepo.insert).toHaveBeenCalledWith(expect.objectContaining({
      id: 'system:engine:engine-1:owner:new-owner',
      principalType: 'user',
      principalId: 'new-owner',
      roleId: 'system.engine.owner',
      source: 'system',
      sourceRef: 'engine:engine-1:governance-owner',
    }));
    expect(legacySyncSpy).not.toHaveBeenCalled();
  });

  it('updates a legacy engine member with a direct canonical manual assignment', async () => {
    const legacySyncSpy = vi.spyOn(permissionService, 'syncLegacyRoleAssignments');
    const assignRoleSpy = vi.spyOn(permissionService, 'assignRole').mockResolvedValue({ id: 'assignment-1', warnings: [] });
    const memberRepo = {
      findOne: vi.fn().mockResolvedValue({ engineId: 'engine-1', userId: 'user-1', role: 'operator', grantedById: 'admin-1', createdAt: 100 }),
    };
    const transactionMemberRepo = {
      delete: vi.fn().mockResolvedValue({ affected: 1 }),
      insert: vi.fn().mockResolvedValue(undefined),
    };
    const assignmentRepo = {
      delete: vi.fn().mockResolvedValue({ affected: 1 }),
    };
    (getDataSource as unknown as Mock).mockResolvedValue({
      getRepository: (entity: unknown) => {
        if (entity === EngineMember) return memberRepo;
        if (entity === RbacRoleAssignment) return assignmentRepo;
        throw new Error('Unexpected repository');
      },
      transaction: async (callback: any) => callback({
        getRepository: (entity: unknown) => {
          if (entity === EngineMember) return transactionMemberRepo;
          throw new Error('Unexpected transaction repository');
        },
      }),
    });

    await service.updateEngineMemberRole('engine-1', 'user-1', 'deployer', 'admin-2');

    expect(assignRoleSpy).toHaveBeenCalledWith({
      principalType: 'user',
      principalId: 'user-1',
      roleId: 'system.engine.deployer',
      resourceType: 'engine',
      resourceId: 'engine-1',
      source: 'manual',
      createdById: 'admin-2',
    });
    expect(assignmentRepo.delete).toHaveBeenCalledWith({ id: expect.anything() });
    expect(legacySyncSpy).not.toHaveBeenCalled();
  });

  it('writes configuration engine updates and decommissions through a supplied transaction store', async () => {
    const update = vi.fn().mockResolvedValue({ affected: 1 });
    const assignmentDelete = vi.fn().mockResolvedValue(undefined);
    const engineSetMaterializationDelete = vi.fn().mockResolvedValue(undefined);
    const runtimeSetMaterializationDelete = vi.fn().mockResolvedValue(undefined);
    const mappingUpdate = vi.fn().mockResolvedValue(undefined);
    const runtimeResourceUpdate = vi.fn().mockResolvedValue(undefined);
    const runtimeResourceSetUpdate = vi.fn().mockResolvedValue(undefined);
    const projectTargetUpdate = vi.fn().mockResolvedValue(undefined);
    const engineMemberDelete = vi.fn().mockResolvedValue(undefined);
    const backstopMappingUpdate = vi.fn().mockResolvedValue(undefined);
    const store = { getRepository: (entity: unknown) => {
      if (entity === Engine) return {
        update,
        findOne: vi.fn().mockResolvedValue({
          id: 'engine-1',
          registrationSource: 'config',
          configKeyIdentity: 'tenant-a:engine.central',
        }),
      };
      if (entity === RbacRoleAssignment) return { delete: assignmentDelete };
      if (entity === EngineMember) return { delete: engineMemberDelete };
      if (entity === EngineTenantMapping) return { update: mappingUpdate };
      if (entity === RuntimeResource) return {
        find: vi.fn().mockResolvedValue([{ id: 'runtime-1' }]),
        update: runtimeResourceUpdate,
      };
      if (entity === RuntimeResourceSet) return {
        find: vi.fn().mockResolvedValue([{ id: 'runtime-set-1' }]),
        update: runtimeResourceSetUpdate,
      };
      if (entity === RuntimeResourceSetMaterialization) {
        return { delete: runtimeSetMaterializationDelete };
      }
      if (entity === ProjectEngineTarget) return { update: projectTargetUpdate };
      if (entity === EngineBackstopSyncTask || entity === EngineBackstopSyncRun) {
        return { findOne: vi.fn().mockResolvedValue(null) };
      }
      if (entity === EngineBackstopGroupMapping) return {
        findOne: vi.fn().mockResolvedValue(null),
        update: backstopMappingUpdate,
      };
      if (entity === EngineSetMaterialization) {
        return { delete: engineSetMaterializationDelete };
      }
      throw new Error('Unexpected repository');
    } };
    await service.updateConfiguredEngine('engine-1', {
      name: 'Payments', baseUrl: 'https://engine.example.test', type: 'operaton', externalId: 'payments', labelsJson: '{}',
      sourceHash: 'hash-1', lastAppliedAt: 100, ownershipMode: 'config_locked', lifecycleStatus: 'active', driftStatus: 'in_sync',
      authType: 'none', username: null, passwordEnc: null, oauthTokenUrl: null, oauthScopes: null, oauthAudience: null,
      version: null, environmentTagId: null, runtimeAccessScope: 'engine_wide', deploymentIntegration: 'enterpriseglue_proxy',
      metadataDiscoveryEnabled: true, deploymentDiscoveryEnabled: true, reconciliationIntervalSeconds: 300,
      pipelineReceiptEnabled: true, connectionMode: 'direct',
    }, store as any);
    await service.decommissionConfiguredEngine('engine-1', { lastAppliedAt: 200 }, store as any);

    expect(update).toHaveBeenNthCalledWith(1, { id: 'engine-1' }, expect.objectContaining({
      name: 'Payments', sourceHash: 'hash-1', lifecycleStatus: 'active', updatedAt: expect.any(Number),
    }));
    expect(update).toHaveBeenNthCalledWith(2, { id: 'engine-1' }, { id: 'engine-1' });
    expect(update).toHaveBeenNthCalledWith(3, { id: 'engine-1' }, expect.objectContaining({
      lifecycleStatus: 'decommissioned', driftStatus: 'decommissioned',
      configKeyIdentity: null, lastAppliedAt: 200,
    }));
    expect(assignmentDelete).toHaveBeenCalledTimes(3);
    expect(engineMemberDelete).toHaveBeenCalledWith({ engineId: 'engine-1' });
    expect(mappingUpdate).toHaveBeenCalledWith(
      { engineId: 'engine-1' },
      expect.objectContaining({ isActive: false }),
    );
    expect(runtimeResourceUpdate).toHaveBeenCalledWith(
      { engineId: 'engine-1' },
      expect.objectContaining({ isActive: false }),
    );
    expect(runtimeResourceSetUpdate).toHaveBeenCalledWith(
      { engineId: 'engine-1' },
      expect.objectContaining({ isArchived: true }),
    );
    expect(projectTargetUpdate).toHaveBeenCalledWith(
      { engineId: 'engine-1' },
      expect.objectContaining({ status: 'archived' }),
    );
    expect(engineSetMaterializationDelete).toHaveBeenCalledWith({ engineId: 'engine-1' });
    expect(runtimeSetMaterializationDelete).toHaveBeenCalledTimes(2);
    expect(backstopMappingUpdate).toHaveBeenCalledWith(
      { engineId: 'engine-1' },
      expect.objectContaining({ isActive: false }),
    );
  });

  it.each([
    ['direct', 'active task', true, false],
    ['customer_sidecar', 'retained native journal', false, true],
  ] as const)('blocks %s decommission before mutation when the backstop has an %s', async (connectionMode, _kind, activeTask, retainedJournal) => {
    const engineUpdate = vi.fn();
    const assignmentDelete = vi.fn();
    const store = { getRepository: (entity: unknown) => {
      if (entity === Engine) return {
        findOne: vi.fn().mockResolvedValue({ id: 'engine-1', connectionMode, registrationSource: 'user' }),
        update: engineUpdate.mockResolvedValue({ affected: 1 }),
      };
      if (entity === EngineBackstopSyncTask) return {
        findOne: vi.fn().mockResolvedValue(activeTask ? { id: 'task-1' } : null),
      };
      if (entity === EngineBackstopSyncRun) return {
        findOne: vi.fn().mockResolvedValue(retainedJournal ? { id: 'run-1' } : null),
      };
      if (entity === RbacRoleAssignment) return { delete: assignmentDelete };
      throw new Error('Unexpected repository');
    } };

    await expect(service.decommissionEngine('engine-1', {}, store as any))
      .rejects.toMatchObject({ statusCode: 409 });
    expect(engineUpdate).toHaveBeenCalledOnce();
    expect(engineUpdate).toHaveBeenCalledWith({ id: 'engine-1' }, { id: 'engine-1' });
    expect(assignmentDelete).not.toHaveBeenCalled();
  });

  it('removes canonical legacy assignments when a legacy engine member is removed', async () => {
    const legacySyncSpy = vi.spyOn(permissionService, 'syncLegacyRoleAssignments');
    const memberRepo = {
      findOne: vi.fn().mockResolvedValue({ engineId: 'engine-1', userId: 'user-1', role: 'operator' }),
      delete: vi.fn().mockResolvedValue({ affected: 1 }),
    };
    const assignmentQb = {
      where: vi.fn().mockReturnThis(),
      andWhere: vi.fn().mockReturnThis(),
      getMany: vi.fn().mockResolvedValue([]),
    };
    const assignmentRepo = {
      delete: vi.fn().mockResolvedValue({ affected: 1 }),
      createQueryBuilder: vi.fn().mockReturnValue(assignmentQb),
    };
    (getDataSource as unknown as Mock).mockResolvedValue({
      getRepository: (entity: unknown) => {
        if (entity === EngineMember) return memberRepo;
        if (entity === RbacRoleAssignment) return assignmentRepo;
        throw new Error('Unexpected repository');
      },
    });

    await service.removeEngineMember('engine-1', 'user-1', 'admin-1');

    expect(assignmentRepo.delete).toHaveBeenCalledWith({ id: expect.anything() });
    expect(legacySyncSpy).not.toHaveBeenCalled();
  });
});
