import { describe, expect, it } from 'vitest';
import {
  ADMIN_NAV_PLATFORM_PERMISSIONS,
  EnginePermission,
  hasAdminRouteAccess,
  hasEnginesUiAccess,
  hasMissionControlSectionAccess,
  hasMissionControlUiAccess,
  hasStarbaseUiAccess,
  MISSION_CONTROL_BATCH_DELETE_ENGINE_PERMISSIONS,
  MISSION_CONTROL_PROCESSES_ENGINE_PERMISSIONS,
  PlatformPermission,
  ProjectPermission,
} from '@src/shared/auth/permissions';
import { evaluateActionSnapshot } from '@src/shared/auth/guards';
import type { CurrentUserPermissions } from '@src/shared/types/auth';

const baseSnapshot: CurrentUserPermissions = {
  userId: 'user-1',
  tenantId: null,
  platform: [],
  projects: [],
  engines: [],
  authorizationVersion: 'test-authz-v1',
  generatedAt: 1,
};

const baseUser = undefined;

describe('frontend permission helpers', () => {
  it('maps generic admin route access to required permissions', () => {
    expect(
      hasAdminRouteAccess(
        { ...baseSnapshot, platform: [PlatformPermission.AUTHZ_ROLES_VIEW] },
        baseUser,
        [PlatformPermission.AUTHZ_ROLES_VIEW]
      )
    ).toBe(true);

    expect(hasAdminRouteAccess(baseSnapshot, baseUser, [PlatformPermission.AUTHZ_ROLES_VIEW])).toBe(false);
  });

  it('maps admin navigation permissions to generic admin route access', () => {
    expect(hasAdminRouteAccess(
      { ...baseSnapshot, platform: [ADMIN_NAV_PLATFORM_PERMISSIONS[0]] },
      baseUser
    )).toBe(true);
  });

  it('maps Engines UI access to platform create permission or engine-scoped access', () => {
    expect(
      hasEnginesUiAccess(
        { ...baseSnapshot, platform: [PlatformPermission.ENGINE_CREATE] },
        baseUser
      )
    ).toBe(true);

    expect(
      hasEnginesUiAccess(
        {
          ...baseSnapshot,
          engines: [{ resourceId: 'engine-1', permissions: [EnginePermission.MEMBERS_VIEW], runtimePermissions: [] }],
        },
        baseUser
      )
    ).toBe(true);

    expect(
      hasEnginesUiAccess(
        {
          ...baseSnapshot,
          engines: [{ resourceId: 'engine-1', permissions: [EnginePermission.SECRETS_MANAGE], runtimePermissions: [] }],
        },
        baseUser
      )
    ).toBe(true);

    expect(hasEnginesUiAccess(baseSnapshot, baseUser)).toBe(false);
  });

  it('uses the server decision for own-engine creation without requiring broader registry access', () => {
    const own = { ...baseSnapshot, platform: ['platform:engine:create-own'] };
    expect(hasEnginesUiAccess(own)).toBe(false);
    expect(hasEnginesUiAccess({ ...own, platformActionAvailability: {
      allowedActions: ['engine.inventory.create'], restrictions: {},
    } })).toBe(true);
    const restricted = { ...own, platformActionAvailability: {
      allowedActions: [], restrictions: {
        'engine.inventory.create': { reasonCode: 'engine_create_permission_required', reason: 'Ask your administrator', managementSource: 'platform_policy' as const },
      },
    } };
    expect(hasEnginesUiAccess(restricted)).toBe(false);
    expect(hasEnginesUiAccess({ ...restricted, engines: [
      { resourceId: 'mine', permissions: [EnginePermission.ENGINE_EDIT], runtimePermissions: [] },
    ] })).toBe(true);
  });

  it('maps Mission Control UI and section access to runtime engine permissions', () => {
    const processViewer = {
      ...baseSnapshot,
      engines: [{ resourceId: 'engine-1', permissions: [EnginePermission.INSTANCE_VIEW], runtimePermissions: [] }],
    };
    const deleteBatchUser = {
      ...baseSnapshot,
      engines: [{ resourceId: 'engine-1', permissions: [EnginePermission.INSTANCE_VIEW, EnginePermission.INSTANCE_DELETE], runtimePermissions: [] }],
    };
    const splitPermissions = {
      ...baseSnapshot,
      engines: [
        { resourceId: 'engine-1', permissions: [EnginePermission.INSTANCE_VIEW], runtimePermissions: [] },
        { resourceId: 'engine-2', permissions: [EnginePermission.INSTANCE_DELETE], runtimePermissions: [] },
      ],
    };
    const runtimeResourceViewer = {
      ...baseSnapshot,
      // The snapshot deliberately does not expose the resource key. It only
      // gives the navigation guard enough information to let the backend
      // filter the process picker for a resource-scoped user.
      engines: [{ resourceId: 'engine-1', permissions: [], runtimePermissions: [EnginePermission.INSTANCE_VIEW] }],
    };

    expect(hasMissionControlUiAccess(processViewer, baseUser)).toBe(true);
    expect(hasMissionControlSectionAccess(processViewer, baseUser, MISSION_CONTROL_PROCESSES_ENGINE_PERMISSIONS)).toBe(true);
    expect(hasMissionControlSectionAccess(deleteBatchUser, baseUser, MISSION_CONTROL_BATCH_DELETE_ENGINE_PERMISSIONS)).toBe(true);
    expect(hasMissionControlSectionAccess(splitPermissions, baseUser, MISSION_CONTROL_BATCH_DELETE_ENGINE_PERMISSIONS)).toBe(false);
    expect(hasMissionControlUiAccess(runtimeResourceViewer, baseUser)).toBe(true);
    expect(hasMissionControlSectionAccess(runtimeResourceViewer, baseUser, MISSION_CONTROL_PROCESSES_ENGINE_PERMISSIONS)).toBe(true);
    expect(hasMissionControlSectionAccess(runtimeResourceViewer, baseUser, MISSION_CONTROL_BATCH_DELETE_ENGINE_PERMISSIONS)).toBe(false);
    expect(hasMissionControlUiAccess(baseSnapshot, baseUser)).toBe(false);
  });

  it('maps Starbase UI access to project create permission or project-scoped access', () => {
    expect(
      hasStarbaseUiAccess(
        { ...baseSnapshot, platform: [PlatformPermission.PROJECT_CREATE] },
        baseUser
      )
    ).toBe(true);

    expect(
      hasStarbaseUiAccess(
        {
          ...baseSnapshot,
          projects: [{ resourceId: 'project-1', permissions: ['project:files:view'] }],
        },
        baseUser
      )
    ).toBe(true);

    expect(hasStarbaseUiAccess(baseSnapshot, baseUser)).toBe(false);
  });

  it('evaluates Starbase project collection reads from visible project snapshots', () => {
    const allowed = evaluateActionSnapshot(
      {
        ...baseSnapshot,
        projects: [{ resourceId: 'project-1', permissions: [ProjectPermission.FILES_VIEW] }],
      },
      'project.projects.read',
      { type: 'project', id: null }
    );
    const denied = evaluateActionSnapshot(
      {
        ...baseSnapshot,
        projects: [{ resourceId: 'project-1', permissions: [ProjectPermission.FILES_EDIT] }],
      },
      'project.projects.read',
      { type: 'project', id: null }
    );

    expect(allowed.allowed).toBe(true);
    expect(allowed.resourceType).toBe('project');
    expect(allowed.resourceId).toBeNull();
    expect(denied.allowed).toBe(false);
  });

  it('prefers server-calculated availability and preserves its source-aware denial reason', () => {
    const decision = evaluateActionSnapshot(
      {
        ...baseSnapshot,
        engines: [{
          resourceId: 'engine-1',
          permissions: [EnginePermission.MEMBERS_ADD],
          runtimePermissions: [],
          actionAvailability: {
            allowedActions: [],
            restrictions: {
              'engine.members.add': {
                reasonCode: 'engine_access_sso_managed',
                reason: 'Engine access is SSO-managed.',
                managementSource: 'sso',
                sourceRef: 'bundle:workforce',
              },
            },
          },
        }],
      },
      'engine.members.add',
      { type: 'engine', id: 'engine-1' },
    );

    expect(decision).toMatchObject({
      allowed: false,
      state: 'disabled',
      reason: 'Engine access is SSO-managed.',
      reasonCode: 'engine_access_sso_managed',
      managementSource: 'sso',
      sourceRef: 'bundle:workforce',
    });
  });

  it('uses legacy permission evaluation when action availability is absent', () => {
    expect(evaluateActionSnapshot(
      {
        ...baseSnapshot,
        engines: [{
          resourceId: 'engine-1',
          permissions: [EnginePermission.MEMBERS_ADD],
          runtimePermissions: [],
        }],
      },
      'engine.members.add',
      { type: 'engine', id: 'engine-1' },
    ).allowed).toBe(true);
  });

  it('falls back to engine permissions for runtime-enforced actions omitted from availability', () => {
    const decision = evaluateActionSnapshot(
      {
        ...baseSnapshot,
        engines: [{
          resourceId: 'engine-1',
          permissions: [EnginePermission.INSTANCE_VIEW],
          runtimePermissions: [],
          actionAvailability: {
            allowedActions: [],
            restrictions: {},
          },
        }],
      },
      'engine.runtime.decisions.read',
      { type: 'engine', id: 'engine-1' },
    );

    expect(decision).toMatchObject({
      allowed: true,
      permissionId: EnginePermission.INSTANCE_VIEW,
      reason: 'Allowed by current permission snapshot',
      resourceId: 'engine-1',
    });
  });
});
