import { Router } from 'express';
import { evaluateResolvedAuthzAction } from '@enterpriseglue/shared/middleware/requireAction.js';
import { readEngineGatewaySettings } from '@enterpriseglue/shared/services/platform-admin/EngineGatewaySettingsService.js';
import { apiLimiter } from '@enterpriseglue/shared/middleware/rateLimiter.js';
import { asyncHandler, Errors } from '@enterpriseglue/shared/middleware/errorHandler.js';
import { createLogger } from '@enterpriseglue/shared/utils/structuredLogger.js';
import { z } from 'zod';
import { requireAuth, requireCloudAccountOrTenantAuth } from '@enterpriseglue/shared/middleware/auth.js';
import { validateBody } from '@enterpriseglue/shared/middleware/validate.js';
import { getDataSource } from '@enterpriseglue/shared/db/data-source.js';
import { User } from '@enterpriseglue/shared/infrastructure/persistence/entities/User.js';
import { PlatformSettings } from '@enterpriseglue/shared/infrastructure/persistence/entities/PlatformSettings.js';
import {
  derivePlatformGovernanceBehavior,
  ALL_ENGINE_CONNECTIONS,
  PublicPlatformBrandingSchema,
  PublicPlatformSettingsSchema,
} from '@enterpriseglue/shared/schemas/platform-admin/platform-settings.js';
import {
  normalizeEngineOnboardingMode,
  normalizeProjectEngineTargetMode,
  normalizeAccessAuthorityMode,
  normalizeEngineRuntimeAuthorizationMode,
} from '@enterpriseglue/shared/services/platform-admin/PlatformSettingsService.js';
import { logAudit, AuditActions } from '@enterpriseglue/shared/services/audit.js';
import { buildUserCapabilities } from '@enterpriseglue/shared/services/capabilities.js';
import { config } from '@enterpriseglue/shared/config/index.js';
import { createAuthenticatedSessionContext, sessionAccountFields } from '@enterpriseglue/shared/utils/session-identity.js';
import { getActivePlatformAdministratorUserIds } from '@enterpriseglue/shared/services/platform-admin/PlatformAdministratorMembershipService.js';
import { AccountVersionSchema, AuthenticatedSessionUserSchema } from '@enterpriseglue/shared/schemas/auth/session.js';
import { productVersion } from '@enterpriseglue/shared/utils/release-version.js';

const logger = createLogger('auth');

const router = Router();

router.get('/api/auth/me/version', apiLimiter, requireCloudAccountOrTenantAuth, (_req, res) => {
  const version = productVersion(process.env.ENTERPRISEGLUE_RELEASE_VERSION, config.nodeEnv === 'development');
  res.set('Cache-Control', 'private, no-store').json(AccountVersionSchema.parse({ version }));
});

/**
 * GET /api/auth/me
 * Get current user profile
 */
router.get('/api/auth/me', apiLimiter, requireCloudAccountOrTenantAuth, asyncHandler(async (req, res) => {
  const dataSource = await getDataSource();
  const userRepo = dataSource.getRepository(User);

  const user = await userRepo.findOneBy({ id: req.user!.userId });

  if (!user) {
    throw Errors.notFound('User');
  }

  const capabilities = await buildUserCapabilities({
    userId: user.id,
    tenantId: req.tenant?.tenantId || null,
  });

  const isAdminVerificationExempt =
    config.adminEmailVerificationExempt &&
    user.email.toLowerCase() === config.adminEmail.toLowerCase() &&
    user.createdByUserId === null;
  const isEmailVerified = Boolean(user.isEmailVerified) || isAdminVerificationExempt;
  const platformAdministratorUserIds = await getActivePlatformAdministratorUserIds([user.id], dataSource);

  const passkeyEnrollment = req.user!.sessionClass === 'cloud_account'
    && req.user!.authenticationMethod === 'email_link' && !!req.user!.sessionId
    && !platformAdministratorUserIds.has(user.id) && !user.mustResetPassword && Boolean(user.isEmailVerified);

  res.json(AuthenticatedSessionUserSchema.parse({
    id: user.id,
    email: user.email,
    firstName: user.firstName,
    lastName: user.lastName,
    ...sessionAccountFields(platformAdministratorUserIds.has(user.id), passkeyEnrollment),
    capabilities: {
      ...capabilities,
      ...(req.user!.sessionClass === 'cloud_account' ? { canEnrollPasskey: passkeyEnrollment } : {}),
    },
    isActive: Boolean(user.isActive),
    isEmailVerified,
    mustResetPassword: Boolean(user.mustResetPassword),
    createdAt: user.createdAt,
    lastLoginAt: user.lastLoginAt,
    session: createAuthenticatedSessionContext(user.id, req.tenant?.tenantId, req.tenant?.tenantSlug),
  }));
}));

const updateProfileSchema = z.object({
  firstName: z.string().max(100).optional(),
  lastName: z.string().max(100).optional(),
});

/**
 * PATCH /api/auth/me
 * Update current user profile (firstName, lastName)
 */
router.patch('/api/auth/me', apiLimiter, requireCloudAccountOrTenantAuth, validateBody(updateProfileSchema), asyncHandler(async (req, res) => {
  const dataSource = await getDataSource();
  const userRepo = dataSource.getRepository(User);
  const userId = req.user!.userId;
  const { firstName, lastName } = req.body;
  const now = Date.now();

  // Build update object with only provided fields
  const updates: Partial<Pick<User, 'updatedAt' | 'firstName' | 'lastName'>> = { updatedAt: now };
  if (firstName !== undefined) updates.firstName = firstName || null;
  if (lastName !== undefined) updates.lastName = lastName || null;

  await userRepo.update({ id: userId }, updates);

  // Fetch updated user
  const user = await userRepo.findOneBy({ id: userId });

  if (!user) {
    throw Errors.notFound('User');
  }

  await logAudit({
    action: AuditActions.USER_UPDATE,
    userId,
    resourceType: 'user',
    resourceId: userId,
    details: { updated: Object.keys(req.body) },
    ipAddress: req.headers['x-forwarded-for'] as string || req.socket?.remoteAddress,
    userAgent: req.headers['user-agent'],
  });

  const capabilities = await buildUserCapabilities({
    userId: user.id,
    tenantId: req.tenant?.tenantId || null,
  });
  const platformAdministratorUserIds = await getActivePlatformAdministratorUserIds([user.id], dataSource);

  res.json(AuthenticatedSessionUserSchema.parse({
    id: user.id,
    email: user.email,
    firstName: user.firstName,
    lastName: user.lastName,
    ...sessionAccountFields(platformAdministratorUserIds.has(user.id)),
    capabilities,
    isActive: Boolean(user.isActive),
    isEmailVerified: Boolean(user.isEmailVerified),
    mustResetPassword: Boolean(user.mustResetPassword),
    createdAt: user.createdAt,
    lastLoginAt: user.lastLoginAt,
    session: createAuthenticatedSessionContext(user.id, req.tenant?.tenantId, req.tenant?.tenantSlug),
  }));
}));

/**
 * GET /api/auth/branding
 * Get platform branding for header display (public for authenticated users)
 * Uses platform-wide branding from platform_settings
 */
router.get('/api/auth/branding', apiLimiter, async (_req, res) => {
  try {
    const dataSource = await getDataSource();
    const settingsRepo = dataSource.getRepository(PlatformSettings);

    const settings = await settingsRepo.findOneBy({ id: 'default' });

    if (!settings) {
      return res.json(PublicPlatformBrandingSchema.parse({
        logoUrl: null,
        loginLogoUrl: null,
        loginTitleVerticalOffset: 0,
        loginTitleColor: null,
        logoTitle: null,
        logoScale: 100,
        titleFontUrl: null,
        titleFontWeight: '600',
        titleFontSize: 14,
        titleVerticalOffset: 0,
        menuAccentColor: null,
        faviconUrl: null,
      }));
    }

    res.json(PublicPlatformBrandingSchema.parse({
      logoUrl: settings.logoUrl || null,
      loginLogoUrl: settings.loginLogoUrl || null,
      loginTitleVerticalOffset: settings.loginTitleVerticalOffset ?? 0,
      loginTitleColor: settings.loginTitleColor || null,
      logoTitle: settings.logoTitle || null,
      logoScale: settings.logoScale ?? 100,
      titleFontUrl: settings.titleFontUrl || null,
      titleFontWeight: settings.titleFontWeight ?? '600',
      titleFontSize: settings.titleFontSize ?? 14,
      titleVerticalOffset: settings.titleVerticalOffset ?? 0,
      menuAccentColor: settings.menuAccentColor || null,
      faviconUrl: settings.faviconUrl || null,
    }));
  } catch (error) {
    logger.error('Get branding error:', error);
    res.status(500).json({ error: 'Failed to get branding' });
  }
});

/**
 * GET /api/auth/platform-settings
 * Get platform settings needed for authenticated UI (non-admin)
 */
router.get('/api/auth/platform-settings', apiLimiter, requireAuth, async (req, res) => {
  try {
    const dataSource = await getDataSource();
    const settingsRepo = dataSource.getRepository(PlatformSettings);

    const settings = await settingsRepo.findOneBy({ id: 'default' });

    if (!settings) {
      return res.json(PublicPlatformSettingsSchema.parse({
        syncPushEnabled: true,
        syncPullEnabled: false,
        gitProjectTokenSharingEnabled: false,
        defaultDeployRoles: ['owner', 'delegate', 'operator'],
        engineOnboardingMode: 'manual_allowed',
        projectEngineTargetMode: 'manual_allowed',
        engineAccessAuthority: 'manual',
        projectAccessAuthority: 'manual',
        engineRuntimeAuthorizationMode: 'enterpriseglue_authoritative',
        governanceBehavior: derivePlatformGovernanceBehavior({
          engineOnboardingMode: 'manual_allowed',
          projectEngineTargetMode: 'manual_allowed',
          engineAccessAuthority: 'manual',
          projectAccessAuthority: 'manual',
          accessGovernanceOwnershipMode: 'manual',
        }),
        engineConnectionPolicy: ALL_ENGINE_CONNECTIONS,
        credentiallessCustomerSidecarsEnabled: false,
        ssoAllEnginesAssignmentMappingsEnabled: true,
        ssoEngineOwnerAssignmentMappingsEnabled: false,
        ssoEngineDelegateAssignmentMappingsEnabled: false,
        ssoRegexClaimMappingsEnabled: false,
        ssoBroadEntitlementMappingsEnabled: false,
        ssoSecretViewMappingsEnabled: false,
        ssoUnredactedAuditMappingsEnabled: false,
        ssoPermanentDeleteMappingsEnabled: false,
      }));
    }

    const defaultDeployRoles = (() => {
      try {
        const raw = settings.defaultDeployRoles;
        return JSON.parse(String(raw || '[]'));
      } catch {
        return ['owner', 'delegate', 'operator'];
      }
    })();

    const engineOnboardingMode = normalizeEngineOnboardingMode(settings.engineOnboardingMode);
    const projectEngineTargetMode = normalizeProjectEngineTargetMode(settings.projectEngineTargetMode);
    const engineAccessAuthority = normalizeAccessAuthorityMode(settings.engineAccessAuthority);
    const projectAccessAuthority = normalizeAccessAuthorityMode(settings.projectAccessAuthority);
    const accessGovernanceOwnershipMode = ['config_locked', 'config_warn'].includes(String(settings.accessGovernanceOwnershipMode))
      ? settings.accessGovernanceOwnershipMode as 'config_locked' | 'config_warn'
      : 'manual';

    const canReadGateway = config.tenancyMode !== 'pooled' && engineOnboardingMode !== 'external_only'
      && (await evaluateResolvedAuthzAction({
        actionId: 'platform.external-engine-systems.manage', request: req,
        userId: req.user!.userId,
        tenantId: req.tenant?.tenantId,
        resource: { type: 'platform', id: null },
      })).allowed;
    if (canReadGateway) res.set('Cache-Control', 'private, no-store');
    const gateway = canReadGateway ? await readEngineGatewaySettings(dataSource) : {};

    res.json(PublicPlatformSettingsSchema.parse({
      ...gateway,
      syncPushEnabled: settings.syncPushEnabled ?? true,
      syncPullEnabled: settings.syncPullEnabled ?? false,
      gitProjectTokenSharingEnabled: settings.gitProjectTokenSharingEnabled ?? false,
      defaultDeployRoles,
      engineOnboardingMode,
      projectEngineTargetMode,
      engineAccessAuthority,
      projectAccessAuthority,
      engineRuntimeAuthorizationMode: normalizeEngineRuntimeAuthorizationMode(settings.engineRuntimeAuthorizationMode),
      governanceBehavior: derivePlatformGovernanceBehavior({
        engineOnboardingMode,
        projectEngineTargetMode,
        engineAccessAuthority,
        projectAccessAuthority,
        accessGovernanceOwnershipMode,
      }),
      engineConnectionPolicy: settings.engineConnectionPolicy ?? ALL_ENGINE_CONNECTIONS,
      credentiallessCustomerSidecarsEnabled: settings.credentiallessCustomerSidecarsEnabled ?? false,
      ssoAllEnginesAssignmentMappingsEnabled: settings.ssoAllEnginesAssignmentMappingsEnabled ?? true,
      ssoEngineOwnerAssignmentMappingsEnabled: settings.ssoEngineOwnerAssignmentMappingsEnabled ?? false,
      ssoEngineDelegateAssignmentMappingsEnabled: settings.ssoEngineDelegateAssignmentMappingsEnabled ?? false,
      ssoRegexClaimMappingsEnabled: settings.ssoRegexClaimMappingsEnabled ?? false,
      ssoBroadEntitlementMappingsEnabled: settings.ssoBroadEntitlementMappingsEnabled ?? false,
      ssoSecretViewMappingsEnabled: settings.ssoSecretViewMappingsEnabled ?? false,
      ssoUnredactedAuditMappingsEnabled: settings.ssoUnredactedAuditMappingsEnabled ?? false,
      ssoPermanentDeleteMappingsEnabled: settings.ssoPermanentDeleteMappingsEnabled ?? false,
    }));
  } catch (error) {
    logger.error('Get platform settings error:', error);
    res.status(500).json({ error: 'Failed to get platform settings' });
  }
});

export default router;
