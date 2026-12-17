import { Tenant } from '@enterpriseglue/shared/infrastructure/persistence/entities/Tenant.js';
import { createHash, randomBytes } from 'crypto';
import { getDataSource } from '@enterpriseglue/shared/db/data-source.js';
import { Invitation, type InvitationDeliveryMethod, type InvitationResourceType } from '@enterpriseglue/shared/infrastructure/persistence/entities/Invitation.js';
import { User } from '@enterpriseglue/shared/infrastructure/persistence/entities/User.js';
import { ExternalIdentity } from '@enterpriseglue/shared/infrastructure/persistence/entities/ExternalIdentity.js';
import { Errors } from '@enterpriseglue/shared/interfaces/middleware/errorHandler.js';
import { config } from '@enterpriseglue/shared/config/index.js';
import { generatePassword, hashPassword, verifyPassword } from '@enterpriseglue/shared/utils/password.js';
import { generateId } from '@enterpriseglue/shared/utils/id.js';
import { sendInvitationEmail } from './email/index.js';
import { projectMemberService } from './platform-admin/ProjectMemberService.js';
import { engineService } from './platform-admin/EngineService.js';
import { getAccessAuthorityDecision } from './platform-admin/AccessAuthorityService.js';
import type { User as UserContract } from '@enterpriseglue/shared/contracts/auth.js';
import { getActivePlatformAdministratorUserIds } from './platform-admin/PlatformAdministratorMembershipService.js';
import { IsNull, MoreThan, type Repository, type EntityManager } from 'typeorm';
import { loginMethodService } from './platform-admin/LoginMethodService.js';
import { permissionService } from './platform-admin/permissions.js';
import { NATIVE_TENANT_ROLE_IDS } from '@enterpriseglue/shared/authz/native-tenant-roles.js';
import { OSS_DEFAULT_TENANT_ID } from '@enterpriseglue/shared/authz/tenant-scope.js';

const INVITATION_EXPIRY_MS = 24 * 60 * 60 * 1000;
const OTP_LOCK_WINDOW_MS = 15 * 60 * 1000;
const OTP_MAX_FAILED_ATTEMPTS = 5;

export type InvitationDisplayStatus = 'pending' | 'expired' | 'onboarding';

export interface CreateInvitationInput {
  userId: string;
  email: string;
  tenantSlug?: string;
  resourceType: InvitationResourceType;
  resourceId?: string;
  resourceName?: string;
  resourceRole?: string;
  resourceRoles?: string[];
  createdByUserId: string;
  invitedByName: string;
  deliveryMethod: InvitationDeliveryMethod;
  tenantId?: string;
}

export interface CreateInvitationResult {
  invitationId: string;
  inviteUrl: string;
  oneTimePassword?: string;
  emailSent: boolean;
  emailError?: string;
}

export interface InvitationInfo {
  projectId?: string;
  email: string;
  tenantSlug: string;
  resourceType: InvitationResourceType;
  resourceName: string | null;
  resourceRole: string | null;
  resourceRoles: string[];
  deliveryMethod: InvitationDeliveryMethod;
  expiresAt: number;
  status: InvitationDisplayStatus;
}

export interface VerifiedInvitationResult {
  invitationId: string;
  userId: string;
  tenantSlug: string;
  tenantId: string;
}

/** Server-verified onboarding context, never an arbitrary account-link request. */
export interface InvitationEnrollmentContext {
  invitationId: string;
  userId: string;
  tenantId: string;
  tenantSlug: string;
  authSessionVersion: 0;
}

function hashOpaqueToken(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function normalizeTenantSlug(value?: string): string {
  const trimmed = String(value || '').trim();
  return trimmed.length > 0 ? trimmed : 'default';
}

function parseRoles(value: string | null): string[] {
  if (!value) {
    return [];
  }

  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.map((item) => String(item)) : [];
  } catch {
    return [];
  }
}

function serializeRoles(value?: string[]): string | null {
  if (!Array.isArray(value) || value.length === 0) {
    return null;
  }

  return JSON.stringify(value.map((item) => String(item)));
}

function buildInviteUrl(inviteToken: string, tenantSlug: string): string {
  return `${config.frontendUrl}/t/${encodeURIComponent(tenantSlug)}/invite/${inviteToken}`;
}

async function revokeOutstandingInvitations(
  invitationRepo: Repository<Invitation>,
  now: number,
  scope: {
    userId: string;
    tenantId?: string | null;
    resourceType: InvitationResourceType;
    resourceId?: string | null;
    excludeInvitationId?: string;
  }
): Promise<void> {
  const revokeExistingQb = invitationRepo.createQueryBuilder()
    .update(Invitation)
    .set({
      status: 'revoked',
      revokedAt: now,
      updatedAt: now,
    })
    .where('user_id = :userId', { userId: scope.userId })
    .andWhere('resource_type = :resourceType', { resourceType: scope.resourceType })
    .andWhere('revoked_at IS NULL')
    .andWhere('completed_at IS NULL');

  if (scope.tenantId) revokeExistingQb.andWhere('tenant_id = :tenantId', { tenantId: scope.tenantId });

  if (scope.excludeInvitationId) {
    revokeExistingQb.andWhere('id <> :excludeInvitationId', { excludeInvitationId: scope.excludeInvitationId });
  }

  if (scope.resourceId) {
    revokeExistingQb.andWhere('resource_id = :resourceId', { resourceId: scope.resourceId });
  } else {
    revokeExistingQb.andWhere('resource_id IS NULL');
  }

  await revokeExistingQb.execute();
}

function toInvitationDisplayStatus(invitation: Pick<Invitation, 'status' | 'expiresAt'>, now: number): InvitationDisplayStatus {
  if (invitation.status === 'otp_verified') {
    return 'onboarding';
  }

  if (invitation.expiresAt < now) {
    return 'expired';
  }

  return 'pending';
}

function toInvitationInfo(invitation: Invitation, now: number): InvitationInfo {
  return {
    email: invitation.email,
    tenantSlug: invitation.tenantSlug,
    resourceType: invitation.resourceType,
    ...(invitation.resourceType === 'project' && invitation.resourceId && invitation.status !== 'revoked'
      && Number(invitation.expiresAt) > now ? { projectId: invitation.resourceId } : {}),
    resourceName: invitation.resourceName,
    resourceRole: invitation.resourceRole,
    resourceRoles: parseRoles(invitation.resourceRolesJson),
    deliveryMethod: invitation.deliveryMethod,
    // PostgreSQL returns bigint columns as strings. Normalize at the service
    // boundary so every adapter exposes the numeric public API contract.
    expiresAt: Number(invitation.expiresAt),
    status: toInvitationDisplayStatus(invitation, now),
  };
}

async function getInvitationByTokenValue(token: string): Promise<Invitation | null> {
  const dataSource = await getDataSource();
  const invitationRepo = dataSource.getRepository(Invitation);
  const inviteTokenHash = hashOpaqueToken(token);
  return invitationRepo.findOneBy({ inviteTokenHash });
}

function assertLocalLoginAllowed(localLoginDisabled: boolean): void {
  if (localLoginDisabled) {
    throw Errors.forbidden('Local login is disabled by platform sign-in policy. One-time password invites are unavailable.');
  }
}

function assertPendingInvitationAccount(user: User | null, email: string, inviterId: string | null): asserts user is User {
  // Inviter-visible links/OTPs are enrollment credentials, not proof of control
  // of an established account. Only that inviter's unused pending user qualifies.
  if (!user || !inviterId || user.createdByUserId !== inviterId || user.email.toLowerCase() !== email.toLowerCase()
    || user.authProvider !== 'local' || user.passwordHash !== null || user.isActive !== true
    || user.isEmailVerified !== false || user.lastLoginAt !== null || (user.authSessionVersion ?? 0) !== 0) {
    throw Errors.conflict('An invitation cannot initialize an existing account; sign in to that account first');
  }
}

export class InvitationService {
  private assertRoutedTenant(invitation: Invitation | null, expected?: { tenantId: string; tenantSlug: string }): void {
    if (expected && (!invitation || (invitation.tenantId || OSS_DEFAULT_TENANT_ID) !== expected.tenantId
      || invitation.tenantSlug !== expected.tenantSlug)) throw Errors.notFound('Invitation');
  }
  async revokeOutstandingInvitations(scope: {
    userId: string;
    resourceType: InvitationResourceType;
    resourceId?: string | null;
    excludeInvitationId?: string;
  }): Promise<void> {
    const dataSource = await getDataSource();
    await revokeOutstandingInvitations(dataSource.getRepository(Invitation), Date.now(), scope);
  }

  async isLocalLoginDisabled(tenantId?: string | null): Promise<boolean> {
    return !await loginMethodService.ordinaryLocalPasswordEnabled(tenantId || null);
  }

  async createInvitation(input: CreateInvitationInput): Promise<CreateInvitationResult> {
    const dataSource = await getDataSource();
    const invitationRepo = dataSource.getRepository(Invitation);
    const localLoginDisabled = !await loginMethodService.ordinaryLocalPasswordEnabled(input.tenantId || null);
    const deliveryMethod = input.deliveryMethod === 'email' ? 'email' : 'manual';

    if (localLoginDisabled && deliveryMethod !== 'email') {
      assertLocalLoginAllowed(localLoginDisabled);
    }

    const tenantSlug = normalizeTenantSlug(input.tenantSlug);
    const tenantId = input.tenantId?.trim() || (config.tenancyMode !== 'pooled' ? OSS_DEFAULT_TENANT_ID : null);
    if (!tenantId) throw Errors.validation('Tenant context is required for invitations');
    if (config.tenancyMode === 'pooled') {
      const pendingUser = await dataSource.getRepository(User).findOneBy({ id: input.userId });
      assertPendingInvitationAccount(pendingUser, input.email, input.createdByUserId);
      if (await dataSource.getRepository(ExternalIdentity).existsBy({ userId: input.userId })) {
        throw Errors.conflict('An invitation cannot initialize an existing account; sign in to that account first');
      }
    }
    const organization = deliveryMethod === 'email' && (input.resourceType === 'project' || input.resourceType === 'engine')
      ? await dataSource.getRepository(Tenant).findOne({ where: { id: tenantId }, select: ['name'] })
      : undefined;
    const inviteToken = randomBytes(32).toString('hex');
    const inviteTokenHash = hashOpaqueToken(inviteToken);
    const oneTimePassword = generatePassword();
    const oneTimePasswordHash = await hashPassword(oneTimePassword);
    const now = Date.now();
    const invitationId = generateId();

    await revokeOutstandingInvitations(invitationRepo, now, {
      userId: input.userId,
      tenantId,
      resourceType: input.resourceType,
      resourceId: input.resourceId || null,
    });

    await invitationRepo.insert({
      id: invitationId,
      userId: input.userId,
      email: input.email.toLowerCase(),
      tenantId,
      tenantSlug,
      resourceType: input.resourceType,
      resourceId: input.resourceId || null,
      resourceName: input.resourceName || null,
      // The retained nullable column is migration compatibility only. New
      // invitations grant platform access through canonical group membership.
      resourceRole: input.resourceRole || null,
      resourceRolesJson: serializeRoles(input.resourceRoles),
      inviteTokenHash,
      oneTimePasswordHash,
      deliveryMethod,
      status: 'pending',
      expiresAt: now + INVITATION_EXPIRY_MS,
      createdAt: now,
      updatedAt: now,
      createdByUserId: input.createdByUserId,
      otpVerifiedAt: null,
      completedAt: null,
      revokedAt: null,
      failedAttempts: 0,
      lockedUntil: null,
    });

    const invitation = await invitationRepo.findOneByOrFail({ id: invitationId });
    const inviteUrl = buildInviteUrl(inviteToken, tenantSlug);

    let emailSent = false;
    let emailError: string | undefined;

    if (deliveryMethod === 'email') {
      const result = await sendInvitationEmail({
        to: input.email,
        tenantName: organization?.name?.trim() || (input.resourceType === 'tenant' && input.resourceName) || tenantSlug,
        inviteUrl,
        resourceType: input.resourceType,
        invitedByName: input.invitedByName,
        tenantId,
        expiresIn: '24 hours',
        resourceName: input.resourceName,
      });
      emailSent = result.success;
      emailError = result.error;
    }

    return {
      invitationId: invitation.id,
      inviteUrl,
      oneTimePassword: emailSent ? undefined : oneTimePassword,
      emailSent,
      emailError,
    };
  }

  async getInvitationInfo(token: string, expectedTenant?: { tenantId: string; tenantSlug: string }): Promise<InvitationInfo> {
    const invitation = await getInvitationByTokenValue(token);
    this.assertRoutedTenant(invitation, expectedTenant);
    const now = Date.now();

    if (!invitation || invitation.revokedAt || invitation.completedAt) {
      throw Errors.notFound('Invitation');
    }

    return toInvitationInfo(invitation, now);
  }

  async verifyOneTimePassword(token: string, oneTimePassword: string, expectedTenant?: { tenantId: string; tenantSlug: string }): Promise<VerifiedInvitationResult> {
    const dataSource = await getDataSource();
    const invitationRepo = dataSource.getRepository(Invitation);
    const invitation = await getInvitationByTokenValue(token);
    this.assertRoutedTenant(invitation, expectedTenant);
    const now = Date.now();

    if (!invitation || invitation.revokedAt || invitation.completedAt) {
      throw Errors.validation('Invalid or expired invitation');
    }
    assertLocalLoginAllowed(!await loginMethodService.ordinaryLocalPasswordEnabled(invitation.tenantId));

    if (invitation.status !== 'pending') {
      throw Errors.validation('This invitation has already been used');
    }

    if (invitation.expiresAt < now) {
      throw Errors.validation('This invitation has expired');
    }

    if (invitation.lockedUntil && invitation.lockedUntil > now) {
      throw Errors.validation('Too many invalid one-time password attempts. Please wait before trying again.');
    }

    const isValid = await verifyPassword(oneTimePassword, invitation.oneTimePasswordHash);

    if (!isValid) {
      const failedAttempts = invitation.failedAttempts + 1;
      const lockedUntil = failedAttempts >= OTP_MAX_FAILED_ATTEMPTS ? now + OTP_LOCK_WINDOW_MS : null;
      await invitationRepo.update({ id: invitation.id }, {
        failedAttempts,
        lockedUntil,
        updatedAt: now,
      });
      throw Errors.validation('Invalid one-time password');
    }

    const updateResult = await invitationRepo.createQueryBuilder()
      .update(Invitation)
      .set({
        status: 'otp_verified',
        otpVerifiedAt: now,
        failedAttempts: 0,
        lockedUntil: null,
        updatedAt: now,
      })
      .where('id = :id', { id: invitation.id })
      .andWhere('status = :status', { status: 'pending' })
      .andWhere('otp_verified_at IS NULL')
      .execute();

    if (!updateResult.affected) {
      throw Errors.validation('This invitation has already been used');
    }

    return {
      invitationId: invitation.id,
      userId: invitation.userId,
      tenantSlug: invitation.tenantSlug,
      tenantId: invitation.tenantId || OSS_DEFAULT_TENANT_ID,
    };
  }

  async redeemEmailInvitation(token: string, expectedTenant?: { tenantId: string; tenantSlug: string }): Promise<VerifiedInvitationResult> {
    const dataSource = await getDataSource();
    const invitationRepo = dataSource.getRepository(Invitation);
    const invitation = await getInvitationByTokenValue(token);
    this.assertRoutedTenant(invitation, expectedTenant);
    const now = Date.now();

    if (!invitation || invitation.revokedAt || invitation.completedAt) {
      throw Errors.validation('Invalid or expired invitation');
    }

    if (invitation.deliveryMethod !== 'email') {
      throw Errors.validation('This invitation requires a one-time password');
    }

    if (invitation.status === 'pending' && invitation.expiresAt < now) {
      throw Errors.validation('This invitation has expired');
    }

    if (invitation.status === 'pending') {
      const updateResult = await invitationRepo.createQueryBuilder()
        .update(Invitation)
        .set({
          status: 'otp_verified',
          otpVerifiedAt: now,
          failedAttempts: 0,
          lockedUntil: null,
          updatedAt: now,
        })
        .where('id = :id', { id: invitation.id })
        .andWhere('status = :status', { status: 'pending' })
        .andWhere('delivery_method = :deliveryMethod', { deliveryMethod: 'email' })
        .execute();

      if (!updateResult.affected) {
        const refreshed = await invitationRepo.findOneBy({ id: invitation.id });
        if (!refreshed || refreshed.revokedAt || refreshed.completedAt || refreshed.deliveryMethod !== 'email' || refreshed.status !== 'otp_verified') {
          throw Errors.validation('This invitation is no longer available');
        }
      }
    } else if (invitation.status !== 'otp_verified') {
      throw Errors.validation('This invitation has already been used');
    }

    return {
      invitationId: invitation.id,
      userId: invitation.userId,
      tenantSlug: invitation.tenantSlug,
      tenantId: invitation.tenantId || OSS_DEFAULT_TENANT_ID,
    };
  }

  async completeInvitation(
    invitationId: string,
    newPassword: string,
    profile?: { firstName?: string; lastName?: string }
  ): Promise<{ user: UserContract; tenantId: string; tenantSlug: string }> {
    const dataSource = await getDataSource();
    const invitationRepo = dataSource.getRepository(Invitation);
    const userRepo = dataSource.getRepository(User);
    const invitation = await invitationRepo.findOneBy({ id: invitationId });
    const now = Date.now();
    const firstName = typeof profile?.firstName === 'string' ? profile.firstName.trim() : '';
    const lastName = typeof profile?.lastName === 'string' ? profile.lastName.trim() : '';

    if (!invitation || invitation.revokedAt || invitation.completedAt) {
      throw Errors.validation('Invalid invitation state');
    }

    if (invitation.status !== 'otp_verified' || !invitation.otpVerifiedAt) {
      throw Errors.validation('One-time password verification is required before setting a password');
    }

    if (config.tenancyMode === 'pooled' && !await loginMethodService.ordinaryLocalPasswordEnabled(invitation.tenantId)) {
      throw Errors.forbidden('Use the organization identity provider to complete this invitation');
    }

    if (invitation.resourceType === 'project' || invitation.resourceType === 'engine') {
      const authority = await getAccessAuthorityDecision(invitation.resourceType);
      if (authority && !authority.manualMutationsAllowed) {
        throw Errors.forbidden(
          authority.reason || `Manual ${invitation.resourceType} access changes are disabled`,
        );
      }
    }

    const user = await userRepo.findOneBy({ id: invitation.userId });

    if (!user) {
      throw Errors.validation('Invitation user could not be found');
    }

    if (config.tenancyMode === 'pooled') {
      assertPendingInvitationAccount(user, invitation.email, invitation.createdByUserId);
      if (await dataSource.getRepository(ExternalIdentity).existsBy({ userId: user.id })) {
        throw Errors.conflict('An invitation cannot initialize an existing account; sign in to that account first');
      }
    }

    const passwordHash = await hashPassword(newPassword);

    await dataSource.transaction(async (manager) => {
      if (config.tenancyMode === 'pooled') {
        await this.claimInvitation(manager, invitation, user, now);
      }
      const initialized = await manager.getRepository(User).update(config.tenancyMode === 'pooled' ? {
        id: user.id, email: user.email, createdByUserId: invitation.createdByUserId!,
        authProvider: 'local', passwordHash: IsNull(), isActive: true, isEmailVerified: false,
        lastLoginAt: IsNull(), authSessionVersion: 0,
      } : { id: user.id }, {
        passwordHash,
        ...(config.tenancyMode === 'pooled' ? { authSessionVersion: 1 } : {}),
        firstName: firstName || user.firstName || null,
        lastName: lastName || user.lastName || null,
        mustResetPassword: false,
        isEmailVerified: true,
        emailVerificationToken: null,
        emailVerificationTokenExpiry: null,
        failedLoginAttempts: 0,
        lockedUntil: null,
        updatedAt: now,
      });
      if (config.tenancyMode === 'pooled' && initialized.affected !== 1) {
        throw Errors.conflict('An invitation cannot initialize an existing account; sign in to that account first');
      }

      await this.grantInvitationResources(manager, invitation, user, now);
    });

    const updatedUser = await userRepo.findOneByOrFail({ id: user.id });
    const platformAdministratorUserIds = await getActivePlatformAdministratorUserIds([updatedUser.id], dataSource);

    return {
      user: {
        id: updatedUser.id,
        email: updatedUser.email,
        firstName: updatedUser.firstName || undefined,
        lastName: updatedUser.lastName || undefined,
        platformRole: platformAdministratorUserIds.has(updatedUser.id) ? 'admin' : 'user',
        isActive: Boolean(updatedUser.isActive),
        isEmailVerified: Boolean(updatedUser.isEmailVerified),
        mustResetPassword: Boolean(updatedUser.mustResetPassword),
        createdAt: updatedUser.createdAt,
        lastLoginAt: updatedUser.lastLoginAt || undefined,
      },
      tenantId: invitation.tenantId || OSS_DEFAULT_TENANT_ID,
      tenantSlug: invitation.tenantSlug,
    };
  }

  /** Caller verifies the provider and holds its trust row before this operation. */
  async enrollSsoAccountWithManager(manager: EntityManager, context: InvitationEnrollmentContext, identity: {
    email: string; emailVerified: boolean; authProvider: 'oidc' | 'saml' | 'ldap';
    firstName?: string | null; lastName?: string | null;
  }): Promise<User> {
    if (config.tenancyMode !== 'pooled' || !manager.queryRunner?.isTransactionActive || context.authSessionVersion !== 0
      || [context.invitationId, context.userId, context.tenantId, context.tenantSlug].some((value) => typeof value !== 'string' || !value.trim())) {
      throw Errors.unauthorized('Verified transactional invitation enrollment is required');
    }
    const invitation = await manager.getRepository(Invitation).findOneBy({
      id: context.invitationId, userId: context.userId, tenantId: context.tenantId, tenantSlug: context.tenantSlug,
    });
    if (!context.tenantId || !context.tenantSlug || !invitation || invitation.status !== 'otp_verified'
      || !invitation.otpVerifiedAt || invitation.revokedAt || invitation.completedAt
      || !identity.emailVerified || invitation.email.toLowerCase() !== identity.email.trim().toLowerCase()) {
      throw Errors.conflict('Invitation does not match the verified identity');
    }
    const userRepo = manager.getRepository(User);
    const user = await userRepo.findOneBy({ id: context.userId });
    assertPendingInvitationAccount(user, invitation.email, invitation.createdByUserId);
    if (await manager.getRepository(ExternalIdentity).existsBy({ userId: user.id })) {
      throw Errors.conflict('An invitation cannot initialize an existing account; sign in to that account first');
    }
    if (invitation.resourceType === 'project' || invitation.resourceType === 'engine') {
      const authority = await getAccessAuthorityDecision(invitation.resourceType);
      if (authority && !authority.manualMutationsAllowed) throw Errors.forbidden(authority.reason || 'Manual resource access changes are disabled');
    }
    const now = Date.now();
    await this.claimInvitation(manager, invitation, user, now);
    const initialized = await userRepo.update({
      id: user.id, email: user.email, createdByUserId: invitation.createdByUserId!,
      authProvider: 'local', passwordHash: IsNull(), isActive: true, isEmailVerified: false,
      lastLoginAt: IsNull(), authSessionVersion: 0,
    }, {
      authProvider: identity.authProvider, authSessionVersion: 1, isEmailVerified: true,
      firstName: identity.firstName || user.firstName || null, lastName: identity.lastName || user.lastName || null,
      mustResetPassword: false, emailVerificationToken: null, emailVerificationTokenExpiry: null,
      failedLoginAttempts: 0, lockedUntil: null, lastLoginAt: now, updatedAt: now,
    });
    if (initialized.affected !== 1) throw Errors.conflict('Invitation account is no longer available for enrollment');
    await this.grantInvitationResources(manager, invitation, user, now);
    return userRepo.findOneByOrFail({ id: user.id });
  }

  private async claimInvitation(manager: EntityManager, invitation: Invitation, user: User, now: number): Promise<void> {
    const expiresAt = Number(invitation.expiresAt);
    if (!Number.isSafeInteger(expiresAt) || expiresAt <= Date.now()) throw Errors.conflict('Invitation is no longer available for enrollment');
    const claim = await manager.getRepository(Invitation).update({
      id: invitation.id, tenantId: invitation.tenantId || IsNull(), tenantSlug: invitation.tenantSlug,
      userId: user.id, email: invitation.email, createdByUserId: invitation.createdByUserId || IsNull(),
      resourceType: invitation.resourceType, resourceId: invitation.resourceId || IsNull(),
      resourceRole: invitation.resourceRole || IsNull(), resourceRolesJson: invitation.resourceRolesJson || IsNull(),
      status: 'otp_verified', otpVerifiedAt: Number(invitation.otpVerifiedAt),
      revokedAt: IsNull(), completedAt: IsNull(), expiresAt: MoreThan(Date.now()),
    }, { status: 'completed', completedAt: now, updatedAt: now });
    if (claim.affected !== 1 || expiresAt <= Date.now()) throw Errors.conflict('Invitation is no longer available for enrollment');
  }

  private async grantInvitationResources(manager: EntityManager, invitation: Invitation, user: User, now: number): Promise<void> {
    // Resource grants and consumption remain in the caller's enrollment transaction.
    if (invitation.resourceType === 'project' && invitation.resourceId) {
      const roles = parseRoles(invitation.resourceRolesJson);
      await projectMemberService.addMember(
        invitation.resourceId,
        user.id,
        roles.length > 0 ? (roles as Array<'delegate' | 'developer' | 'editor' | 'viewer' | 'owner'>) : [String(invitation.resourceRole || 'viewer') as 'delegate' | 'developer' | 'editor' | 'viewer' | 'owner'],
        invitation.createdByUserId || user.createdByUserId || user.id,
        manager,
        config.tenancyMode === 'pooled' ? invitation.tenantId || OSS_DEFAULT_TENANT_ID : undefined,
      );
    }

    if (invitation.resourceType === 'engine' && invitation.resourceId) {
      await engineService.addEngineMember(
        invitation.resourceId,
        user.id,
        String(invitation.resourceRole || 'operator') as 'operator' | 'deployer',
        invitation.createdByUserId || user.createdByUserId || user.id,
        manager,
        config.tenancyMode === 'pooled' ? invitation.tenantId || OSS_DEFAULT_TENANT_ID : undefined,
      );
    }

    const tenantId = invitation.tenantId || OSS_DEFAULT_TENANT_ID;
    // In pooled mode the invitation must establish tenant membership before
    // resource access can be used. A legacy single-mode project or engine
    // invitation must retain its historical resource-only scope instead of
    // implicitly granting tenant-wide Viewer access.
    if (config.tenancyMode === 'pooled' || invitation.resourceType === 'tenant') {
      await permissionService.assignRole({
        tenantId,
        principalType: 'user',
        principalId: user.id,
        roleId: invitation.resourceType === 'tenant' && invitation.resourceRole === 'admin'
          ? NATIVE_TENANT_ROLE_IDS.ADMIN
          : NATIVE_TENANT_ROLE_IDS.VIEWER,
        scopeType: 'tenant',
        scopeId: tenantId,
        source: 'manual',
        sourceRef: invitation.id,
        createdById: invitation.createdByUserId || user.id,
      }, manager);
    }

    await revokeOutstandingInvitations(manager.getRepository(Invitation), now, {
      userId: invitation.userId,
      tenantId: invitation.tenantId,
      resourceType: invitation.resourceType,
      resourceId: invitation.resourceId || null,
      excludeInvitationId: invitation.id,
    });

    if (config.tenancyMode !== 'pooled') await manager.getRepository(Invitation).update({ id: invitation.id }, {
      status: 'completed',
      completedAt: now,
      updatedAt: now,
    });
  }
}

export const invitationService = new InvitationService();
