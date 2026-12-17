import type { Request, RequestHandler, Response, Router } from 'express';
import { z } from 'zod';
import { apiLimiter } from '@enterpriseglue/shared/middleware/rateLimiter.js';
import { asyncHandler, Errors } from '@enterpriseglue/shared/middleware/errorHandler.js';
import { requireAuth } from '@enterpriseglue/shared/middleware/auth.js';
import { validateBody, validateParams, validateQuery } from '@enterpriseglue/shared/middleware/validate.js';
import { getDataSource } from '@enterpriseglue/shared/db/data-source.js';
import { RbacRoleAssignment } from '@enterpriseglue/shared/infrastructure/persistence/entities/RbacRoleAssignment.js';
import { logger } from '@enterpriseglue/shared/utils/logger.js';
import {
  authzGroupService,
  permissionService,
  EnginePermissions,
  Permission,
  PlatformPermissions,
  ProjectPermissions,
  SYSTEM_ROLE_IDS,
  getAccessAuthorityDecision,
} from '@enterpriseglue/shared/services/platform-admin/index.js';
import {
  AuthzGroupCreateSchema,
  AuthzGroupMembershipCreateSchema,
  AuthzGroupUpdateSchema,
  RoleAssignmentCreateSchema,
  EngineDirectRolesSchema,
} from '@enterpriseglue/shared/schemas/platform-admin/authz.js';
import { AUTHZ_PRINCIPAL_TYPES, AUTHZ_RESOURCE_TYPES } from '@enterpriseglue/shared/authz/permission-actions.js';
import {
  normalizeTenantIdForPersistence,
  OSS_DEFAULT_TENANT_ID,
} from '@enterpriseglue/shared/authz/tenant-scope.js';

const authzResourceTypeSchema = z.enum(AUTHZ_RESOURCE_TYPES);
const authzPrincipalTypeSchema = z.enum(AUTHZ_PRINCIPAL_TYPES);
const idParamSchema = z.object({ id: z.string().uuid() });
const resourceIdParamSchema = z.object({ id: z.string().min(1) });
const roleAssignmentQuerySchema = z.object({
  principalType: authzPrincipalTypeSchema.optional(),
  principalId: z.string().min(1).optional(),
  resourceType: authzResourceTypeSchema.optional(),
  resourceId: z.string().optional(),
  scopeType: authzResourceTypeSchema.optional(),
  scopeId: z.string().optional(),
  engineId: z.string().min(1).optional(),
});
const authzGroupMembershipQuerySchema = z.object({
  groupId: z.string().min(1).optional(),
  userId: z.string().uuid().optional(),
});

function effectiveTenantId(req: Request): string {
  return normalizeTenantIdForPersistence(req.tenant?.tenantId) || OSS_DEFAULT_TENANT_ID;
}

function assignmentTenantId(req: Request, input: z.infer<typeof RoleAssignmentCreateSchema>): string | null {
  const explicitTenantId = normalizeTenantIdForPersistence(req.tenant?.tenantId);
  if (explicitTenantId) return explicitTenantId;
  const resourceType = input.scopeType || input.resourceType || 'platform';
  return resourceType === 'platform' ? null : OSS_DEFAULT_TENANT_ID;
}

type ScopedAssignmentResource = {
  resourceType: 'project' | 'engine';
  resourceId: string;
};
type ScopedAssignableRoleLike = {
  id: string;
  key?: string | null;
  scope: string | null;
  kind: string;
  isAssignable: boolean;
  isArchived?: boolean;
};

const roleReadPermissions = [
  PlatformPermissions.AUTHZ_ROLES_VIEW,
  PlatformPermissions.AUTHZ_ROLES_MANAGE,
] as Permission[];
const scopedManagerAssignableSystemRoleIds: Record<ScopedAssignmentResource['resourceType'], Set<string>> = {
  project: new Set([
    SYSTEM_ROLE_IDS.PROJECT_DEVELOPER,
    SYSTEM_ROLE_IDS.PROJECT_DEPLOYER,
    SYSTEM_ROLE_IDS.PROJECT_EDITOR,
    SYSTEM_ROLE_IDS.PROJECT_VIEWER,
  ]),
  engine: new Set([SYSTEM_ROLE_IDS.ENGINE_OPERATOR, SYSTEM_ROLE_IDS.ENGINE_DEPLOYER]),
};

function toScopedAssignmentResource(resourceType?: unknown, resourceId?: unknown): ScopedAssignmentResource | null {
  if ((resourceType !== 'project' && resourceType !== 'engine') || typeof resourceId !== 'string' || !resourceId.trim()) return null;
  return { resourceType, resourceId: resourceId.trim() };
}

function isScopedManagerAssignableRole(role: ScopedAssignableRoleLike, resource: ScopedAssignmentResource): boolean {
  if (role.scope !== resource.resourceType || !role.isAssignable || role.isArchived) return false;
  if (role.kind === 'custom') return true;
  if (role.kind !== 'system') return false;
  const allowed = scopedManagerAssignableSystemRoleIds[resource.resourceType];
  return allowed.has(role.id) || Boolean(role.key && allowed.has(role.key));
}

async function hasPlatformPermission(req: Request, permission: Permission): Promise<boolean> {
  return permissionService.hasPermission(permission, {
    userId: req.user!.userId,
    tenantId: effectiveTenantId(req),
    resourceType: 'platform',
  });
}

async function hasAnyPlatformPermission(req: Request, permissions: Permission[]): Promise<boolean> {
  for (const permission of permissions) {
    if (await hasPlatformPermission(req, permission)) return true;
  }
  return false;
}

function scopedAssignmentPermission(resourceType: ScopedAssignmentResource['resourceType']): Permission {
  return resourceType === 'project' ? ProjectPermissions.MEMBERS_MANAGE : EnginePermissions.MEMBERS_MANAGE;
}

function scopedAssignmentViewPermission(resourceType: ScopedAssignmentResource['resourceType']): Permission {
  return resourceType === 'project' ? ProjectPermissions.MEMBERS_VIEW : EnginePermissions.MEMBERS_VIEW;
}

async function hasScopedAssignmentPermission(req: Request, resource: ScopedAssignmentResource, permission: Permission): Promise<boolean> {
  return permissionService.hasPermission(permission, {
    userId: req.user!.userId,
    tenantId: effectiveTenantId(req),
    resourceType: resource.resourceType,
    resourceId: resource.resourceId,
  });
}

async function canViewScopedAssignments(req: Request, resource: ScopedAssignmentResource): Promise<boolean> {
  return await hasScopedAssignmentPermission(req, resource, scopedAssignmentViewPermission(resource.resourceType)) ||
    await hasScopedAssignmentPermission(req, resource, scopedAssignmentPermission(resource.resourceType));
}

async function canManageScopedAssignments(req: Request, resource: ScopedAssignmentResource): Promise<boolean> {
  return hasScopedAssignmentPermission(req, resource, scopedAssignmentPermission(resource.resourceType));
}

async function assertCanViewRoleAssignments(req: Request, resource: ScopedAssignmentResource | null): Promise<void> {
  if (await hasAnyPlatformPermission(req, roleReadPermissions)) return;
  if (!resource || !await canViewScopedAssignments(req, resource)) throw Errors.adminRequired();
}

async function assertCanAssignScopedRole(req: Request, input: z.infer<typeof RoleAssignmentCreateSchema>): Promise<void> {
  const authority = await getAccessAuthorityDecision(input.scopeType || input.resourceType);
  if (authority && !authority.manualMutationsAllowed) {
    throw Errors.forbidden(authority.reason || 'Manual access changes are disabled');
  }
  if (await hasPlatformPermission(req, PlatformPermissions.AUTHZ_ROLES_MANAGE)) return;
  const resource = toScopedAssignmentResource(input.resourceType, input.resourceId);
  if (!resource || !await canManageScopedAssignments(req, resource)) throw Errors.adminRequired();

  const role = await permissionService.getRole(input.roleId, effectiveTenantId(req));
  if (!role) throw Errors.notFound('Role');
  if (!isScopedManagerAssignableRole(role, resource)) {
    throw Errors.forbidden('Resource managers can assign only delegated system roles or active custom roles for the same resource scope');
  }
}

async function assertCanRemoveScopedAssignment(req: Request, id: string): Promise<void> {
  const assignment = await (await getDataSource()).getRepository(RbacRoleAssignment).findOne({ where: { id } });
  if (!assignment) throw Errors.notFound('Role assignment');

  const authority = await getAccessAuthorityDecision(assignment.scopeType);
  if (authority && !authority.manualMutationsAllowed) {
    throw Errors.forbidden(authority.reason || 'Manual access changes are disabled');
  }
  if (await hasPlatformPermission(req, PlatformPermissions.AUTHZ_ROLES_MANAGE)) return;

  const resource = toScopedAssignmentResource(
    assignment.scopeType,
    assignment.scopeId
  );
  if (!resource || !await canManageScopedAssignments(req, resource)) throw Errors.adminRequired();
  const role = await permissionService.getRole(assignment.roleId, effectiveTenantId(req));
  if (!role || !isScopedManagerAssignableRole(role, resource) || assignment.source !== 'manual') {
    throw Errors.forbidden('Resource managers can remove only manual delegated system or custom role assignments for the same resource scope');
  }
}

export interface AssignmentRouteDependencies {
  requirePlatformAction: (actionId: string) => RequestHandler;
}

export function registerAssignmentRoutes(router: Router, { requirePlatformAction }: AssignmentRouteDependencies): void {
  router.get('/api/authz/engines/:id/access', apiLimiter, requireAuth, validateParams(resourceIdParamSchema), asyncHandler(async (req: Request, res: Response) => {
    const resource = { resourceType: 'engine' as const, resourceId: String(req.params.id) };
    const viewDirectory = await hasAnyPlatformPermission(req, roleReadPermissions) || await canViewScopedAssignments(req, resource);
    if (!viewDirectory && !await hasPlatformPermission(req, PlatformPermissions.SETTINGS_MANAGE)) throw Errors.adminRequired();
    const [platformManager, scopedManager, authority, viewGroups, viewAudit] = await Promise.all([
      hasPlatformPermission(req, PlatformPermissions.AUTHZ_ROLES_MANAGE),
      canManageScopedAssignments(req, resource),
      getAccessAuthorityDecision('engine'),
      hasPlatformPermission(req, PlatformPermissions.AUTHZ_ROLES_VIEW),
      hasPlatformPermission(req, PlatformPermissions.AUDIT_VIEW),
    ]);
    res.json(await permissionService.getEngineAccessDirectory(resource.resourceId, effectiveTenantId(req), {
      platformManager, scopedManager, governanceOnly: !viewDirectory, manualAccessReason: authority?.reason || null, viewGroups, viewAudit,
    }));
  }));

  router.put('/api/authz/engines/:id/direct-roles', apiLimiter, requireAuth, validateParams(resourceIdParamSchema), validateBody(EngineDirectRolesSchema), asyncHandler(async (req: Request, res: Response) => {
    const resource = { resourceType: 'engine' as const, resourceId: String(req.params.id) };
    const authority = await getAccessAuthorityDecision('engine');
    if (!authority?.manualMutationsAllowed) throw Errors.forbidden(authority?.reason || 'Manual access changes are disabled.');
    const platformManager = await hasPlatformPermission(req, PlatformPermissions.AUTHZ_ROLES_MANAGE);
    if (!platformManager && !await canManageScopedAssignments(req, resource)) throw Errors.forbidden('You cannot edit access on this engine.');
    try {
      await permissionService.updateEngineDirectRoles(resource.resourceId, effectiveTenantId(req), req.user!.userId, platformManager, req.body);
    } catch (error: any) {
      if (error.statusCode) throw error;
      if (['40001', '40P01', '23505'].includes(error.code)) throw Errors.conflict('Access changed during this edit. Reopen the person and review their current roles.');
      if (error.name === 'QueryFailedError') throw error;
      throw Errors.badRequest(error.message || 'Unable to update direct roles');
    }
    res.json({ success: true });
  }));

  router.get('/api/authz/role-assignments', apiLimiter, requireAuth, validateQuery(roleAssignmentQuerySchema), asyncHandler(async (req: Request, res: Response) => {
    try {
      const resource = toScopedAssignmentResource(req.query.resourceType, req.query.resourceId);
      // Runtime-resource scopes cannot be delegated through the engine-member
      // manager path. Requiring the platform-level assignment permission keeps
      // this cross-resource inventory view from exposing unrelated grants.
      await assertCanViewRoleAssignments(req, req.query.engineId ? null : resource);
      const assignments = await permissionService.listRoleAssignments({
        tenantId: effectiveTenantId(req),
        principalType: typeof req.query.principalType === 'string' ? req.query.principalType as any : undefined,
        principalId: typeof req.query.principalId === 'string' ? req.query.principalId : undefined,
        resourceType: typeof req.query.resourceType === 'string' ? req.query.resourceType as any : undefined,
        resourceId: typeof req.query.resourceId === 'string' ? req.query.resourceId : undefined,
        scopeType: typeof req.query.scopeType === 'string' ? req.query.scopeType as any : undefined,
        scopeId: typeof req.query.scopeId === 'string' ? req.query.scopeId : undefined,
        runtimeEngineId: typeof req.query.engineId === 'string' ? req.query.engineId : undefined,
      });
      res.json(assignments);
    } catch (error: any) {
      if (error.statusCode) throw error;
      logger.error('List role assignments error:', error);
      throw Errors.internal('Failed to list role assignments');
    }
  }));

  router.post('/api/authz/role-assignments', apiLimiter, requireAuth, validateBody(RoleAssignmentCreateSchema), asyncHandler(async (req: Request, res: Response) => {
    try {
      const tenantId = assignmentTenantId(req, req.body);
      const input = req.body.resourceType === 'tenant' || req.body.scopeType === 'tenant'
        ? {
            ...req.body,
            resourceType: 'tenant' as const,
            resourceId: tenantId,
            scopeType: 'tenant' as const,
            scopeId: tenantId,
          }
        : req.body;
      await assertCanAssignScopedRole(req, input);
      const result = await permissionService.assignRole({
        ...input,
        tenantId,
        createdById: req.user!.userId,
      });
      res.status(201).json(result);
    } catch (error: any) {
      if (error.statusCode) throw error;
      logger.error('Assign role error:', error);
      throw Errors.badRequest(error.message || 'Failed to assign role');
    }
  }));

  router.delete('/api/authz/role-assignments/:id', apiLimiter, requireAuth, validateParams(idParamSchema), asyncHandler(async (req: Request, res: Response) => {
    try {
      await assertCanRemoveScopedAssignment(req, String(req.params.id));
      await permissionService.removeRoleAssignment(String(req.params.id), req.user!.userId);
      res.status(204).send();
    } catch (error: any) {
      if (error.statusCode) throw error;
      logger.error('Remove role assignment error:', error);
      throw Errors.badRequest(error.message || 'Failed to remove role assignment');
    }
  }));

  router.get('/api/authz/groups', apiLimiter, requireAuth, requirePlatformAction('platform.authz.groups.read'), asyncHandler(async (req: Request, res: Response) => {
    try {
      const groups = await authzGroupService.listGroups({
        tenantId: effectiveTenantId(req),
        includeArchived: req.query.includeArchived === 'true',
      });
      res.json(groups);
    } catch (error: any) {
      if (error.statusCode) throw error;
      logger.error('List authz groups error:', error);
      throw Errors.internal('Failed to list authorization groups');
    }
  }));

  router.post('/api/authz/groups', apiLimiter, requireAuth, requirePlatformAction('platform.authz.groups.manage'), validateBody(AuthzGroupCreateSchema), asyncHandler(async (req: Request, res: Response) => {
    try {
      const result = await authzGroupService.createGroup({
        ...req.body,
        tenantId: effectiveTenantId(req),
        source: 'manual',
        createdById: req.user!.userId,
      });
      res.status(201).json(result);
    } catch (error: any) {
      if (error.statusCode) throw error;
      logger.error('Create authz group error:', error);
      throw Errors.badRequest(error.message || 'Failed to create authorization group');
    }
  }));

  router.put('/api/authz/groups/:id', apiLimiter, requireAuth, requirePlatformAction('platform.authz.groups.manage'), validateParams(resourceIdParamSchema), validateBody(AuthzGroupUpdateSchema), asyncHandler(async (req: Request, res: Response) => {
    try {
      await authzGroupService.updateGroup(String(req.params.id), {
        ...req.body,
        tenantId: effectiveTenantId(req),
        updatedById: req.user!.userId,
      });
      res.json({ success: true });
    } catch (error: any) {
      if (error.statusCode) throw error;
      logger.error('Update authz group error:', error);
      throw Errors.badRequest(error.message || 'Failed to update authorization group');
    }
  }));

  router.delete('/api/authz/groups/:id', apiLimiter, requireAuth, requirePlatformAction('platform.authz.groups.manage'), validateParams(resourceIdParamSchema), asyncHandler(async (req: Request, res: Response) => {
    try {
      await authzGroupService.updateGroup(String(req.params.id), {
        tenantId: effectiveTenantId(req),
        isArchived: true,
        updatedById: req.user!.userId,
      });
      res.status(204).send();
    } catch (error: any) {
      if (error.statusCode) throw error;
      logger.error('Archive authz group error:', error);
      throw Errors.badRequest(error.message || 'Failed to archive authorization group');
    }
  }));

  router.get('/api/authz/group-memberships', apiLimiter, requireAuth, requirePlatformAction('platform.authz.groups.read'), validateQuery(authzGroupMembershipQuerySchema), asyncHandler(async (req: Request, res: Response) => {
    try {
      const memberships = await authzGroupService.listMemberships({
        tenantId: effectiveTenantId(req),
        groupId: typeof req.query.groupId === 'string' ? req.query.groupId : undefined,
        userId: typeof req.query.userId === 'string' ? req.query.userId : undefined,
      });
      res.json(memberships);
    } catch (error: any) {
      if (error.statusCode) throw error;
      logger.error('List authz group memberships error:', error);
      throw Errors.internal('Failed to list authorization group memberships');
    }
  }));

  router.post('/api/authz/group-memberships', apiLimiter, requireAuth, requirePlatformAction('platform.authz.groups.manage'), validateBody(AuthzGroupMembershipCreateSchema), asyncHandler(async (req: Request, res: Response) => {
    try {
      const result = await authzGroupService.addMembership({
        ...req.body,
        tenantId: effectiveTenantId(req),
        source: 'manual',
        createdById: req.user!.userId,
      });
      res.status(201).json(result);
    } catch (error: any) {
      if (error.statusCode) throw error;
      logger.error('Create authz group membership error:', error);
      throw Errors.badRequest(error.message || 'Failed to create authorization group membership');
    }
  }));

  router.delete('/api/authz/group-memberships/:id', apiLimiter, requireAuth, requirePlatformAction('platform.authz.groups.manage'), validateParams(resourceIdParamSchema), asyncHandler(async (req: Request, res: Response) => {
    try {
      await authzGroupService.removeMembership(String(req.params.id), req.user!.userId);
      res.status(204).send();
    } catch (error: any) {
      if (error.statusCode) throw error;
      logger.error('Delete authz group membership error:', error);
      throw Errors.badRequest(error.message || 'Failed to remove authorization group membership');
    }
  }));
}
