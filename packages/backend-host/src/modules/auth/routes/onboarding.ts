import { rotateXsrfToken } from '../../../utils/xsrf.js';
import { Router } from 'express';
import { apiLimiter } from '@enterpriseglue/shared/middleware/rateLimiter.js';
import { requireOnboarding } from '@enterpriseglue/shared/middleware/auth.js';
import { resolveTenantContext } from '@enterpriseglue/shared/middleware/tenant.js';
import { validateBody } from '@enterpriseglue/shared/middleware/validate.js';
import { asyncHandler } from '@enterpriseglue/shared/middleware/errorHandler.js';
import { validatePassword } from '@enterpriseglue/shared/utils/password.js';
import { invitationService } from '@enterpriseglue/shared/services/invitations.js';
import { getDataSource } from '@enterpriseglue/shared/db/data-source.js';
import { User } from '@enterpriseglue/shared/infrastructure/persistence/entities/User.js';
import { buildUserCapabilities } from '@enterpriseglue/shared/services/capabilities.js';
import { config, shouldUseSecureCookies } from '@enterpriseglue/shared/config/index.js';
import { logAudit } from '@enterpriseglue/shared/services/audit.js';
import { createAuthenticatedSessionContext, sessionAccountFields } from '@enterpriseglue/shared/utils/session-identity.js';
import { getActivePlatformAdministratorUserIds } from '@enterpriseglue/shared/services/platform-admin/PlatformAdministratorMembershipService.js';
import { authSessionService } from '@enterpriseglue/shared/services/AuthSessionService.js';
import {
  CompleteOnboardingRequestSchema,
  type CompleteOnboardingRequest,
} from '@enterpriseglue/shared/schemas/platform-admin/invitation.js';
import { AuthenticatedSessionOnboardingResponseSchema } from '@enterpriseglue/shared/schemas/auth/session.js';

const router = Router();

const completeOnboarding = asyncHandler(async (req, res) => {
  const { firstName, lastName, newPassword } = req.body as CompleteOnboardingRequest;
  const validation = validatePassword(newPassword);
  if (!validation.valid) {
    return res.status(400).json({ error: validation.errors.join('. ') });
  }

  const result = await invitationService.completeInvitation(String(req.onboarding!.invitationId), newPassword, {
    firstName,
    lastName,
  });
  const dataSource = await getDataSource();
  const userRepo = dataSource.getRepository(User);
  const user = await userRepo.findOneByOrFail({ id: result.user.id });
  const capabilities = await buildUserCapabilities({
    userId: user.id,
    tenantId: result.tenantId || null,
  });
  const platformAdministratorUserIds = await getActivePlatformAdministratorUserIds([user.id], dataSource);
  const now = Date.now();

  await userRepo.update({ id: user.id }, {
    lastLoginAt: now,
    updatedAt: now,
  });

  const session = await authSessionService.issue(user, {
    tenantId: result.tenantId,
    tenantSlug: result.tenantSlug,
    userAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : null,
    ipAddress: req.ip,
  });

  await logAudit({
    userId: user.id,
    action: 'auth.onboarding.completed',
    resourceType: 'user',
    resourceId: user.id,
    ipAddress: req.headers['x-forwarded-for'] as string || req.socket.remoteAddress,
    userAgent: req.headers['user-agent'],
    details: { email: user.email },
  });

  res.clearCookie('onboardingToken', { path: '/' });
  res.cookie('accessToken', session.accessToken, {
    httpOnly: true,
    secure: shouldUseSecureCookies(),
    sameSite: 'lax',
    maxAge: session.expiresIn * 1000,
    path: '/',
  });
  res.cookie('refreshToken', session.refreshToken, {
    httpOnly: true,
    secure: shouldUseSecureCookies(),
    sameSite: 'lax',
    maxAge: config.jwtRefreshTokenExpires * 1000,
    path: '/',
  });
  rotateXsrfToken(req, res, session.refreshToken);

  res.json(AuthenticatedSessionOnboardingResponseSchema.parse({
    user: {
      ...result.user,
      ...sessionAccountFields(platformAdministratorUserIds.has(user.id)),
      capabilities,
      isEmailVerified: true,
      mustResetPassword: false,
      session: createAuthenticatedSessionContext(user.id, result.tenantId || null),
    },
    expiresIn: config.jwtAccessTokenExpires,
    emailVerificationRequired: false,
  }));
});

router.post('/api/auth/complete-onboarding', apiLimiter, requireOnboarding, validateBody(CompleteOnboardingRequestSchema), completeOnboarding);
router.post('/api/t/:tenantSlug/auth/complete-onboarding', apiLimiter, resolveTenantContext({ required: true }), requireOnboarding, validateBody(CompleteOnboardingRequestSchema), completeOnboarding);

export default router;
