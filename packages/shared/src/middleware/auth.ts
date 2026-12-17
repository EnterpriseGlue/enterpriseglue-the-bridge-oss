import { requireCloudAdministratorMfa } from '@enterpriseglue/shared/services/platform-admin/requireCloudAdministratorMfa.js';
import { Request, Response, NextFunction } from 'express';
import { hasCloudAccountAuthentication, normalizeUserJwtPayload, verifyToken, type AuthenticatedUserJwtPayload, type JwtPayload, type UserJwtPayload } from '@enterpriseglue/shared/utils/jwt.js';
import { Errors, AppError } from './errorHandler.js';
import { getDataSource } from '@enterpriseglue/shared/db/data-source.js';
import { User } from '@enterpriseglue/shared/infrastructure/persistence/entities/User.js';
import { RefreshToken } from '@enterpriseglue/shared/infrastructure/persistence/entities/RefreshToken.js';
import { documentationSessionService } from '@enterpriseglue/shared/services/DocumentationSessionService.js';
import { IsNull, MoreThan, type DataSource } from 'typeorm';
import { requireDocumentationGatewaySecret, verifyDocumentationGrant, verifyDocumentationIdentity } from '@enterpriseglue/shared/utils/documentation-identity.js';
import { config } from '@enterpriseglue/shared/config/index.js';
import { updateBpmnEngineRequestContext } from '@enterpriseglue/shared/services/bpmn-engine-request-context.js';
import { permissionService, PlatformPermissions } from '@enterpriseglue/shared/services/platform-admin/permissions.js';
import { getActivePlatformAdministratorUserIds, isCloudEmailLinkAccount } from '@enterpriseglue/shared/services/platform-admin/PlatformAdministratorMembershipService.js';
import { tenantService } from '@enterpriseglue/shared/services/platform-admin/TenantService.js';
import { tenantLoginPolicyService } from '@enterpriseglue/shared/services/platform-admin/TenantLoginPolicyService.js';
import { runWithTenantDatabaseContext } from '@enterpriseglue/shared/services/tenant-database-context.js';
import { OSS_DEFAULT_TENANT_ID, OSS_DEFAULT_TENANT_SLUG } from '@enterpriseglue/shared/authz/tenant-scope.js';

/**
 * Authentication middleware
 * Verifies JWT tokens and adds user info to request
 */

// Extend Express Request type to include user
declare global {
  namespace Express {
    interface Request {
      user?: AuthenticatedUserJwtPayload;
      onboarding?: UserJwtPayload;
    }
  }
}

export interface EnterprisePostAuthContext {
  tokenPayload: JwtPayload;
  user: User;
}

export type EnterprisePostAuthResolver = (
  req: Request,
  context: EnterprisePostAuthContext
) => void | Promise<void>;

function getRequestTokenCandidate(req: Request): string | null {
  const authHeader = typeof req.headers.authorization === 'string' ? req.headers.authorization : null;
  if (authHeader?.startsWith('Bearer ')) {
    const bearerToken = authHeader.slice(7).trim();
    if (bearerToken.length > 0) {
      return bearerToken;
    }
  }

  const cookieToken = typeof req.cookies?.accessToken === 'string' ? req.cookies.accessToken.trim() : '';
  return cookieToken.length > 0 ? cookieToken : null;
}

function isStructurallyValidJwt(token: string): boolean {
  const segments = token.split('.');
  return segments.length === 3 && segments.every(segment => /^[A-Za-z0-9_-]+$/.test(segment));
}

function readRequiredAuthPayload(req: Request): JwtPayload {
  const tokenCandidate = getRequestTokenCandidate(req);
  if (tokenCandidate === null) {
    throw Errors.unauthorized('No token provided');
  }

  if (!isStructurallyValidJwt(tokenCandidate)) {
    throw Errors.unauthorized('Malformed token');
  }

  return verifyToken(tokenCandidate);
}

function readOptionalAuthPayload(req: Request): JwtPayload | null {
  const tokenCandidate = getRequestTokenCandidate(req);
  if (tokenCandidate === null || !isStructurallyValidJwt(tokenCandidate)) {
    return null;
  }

  return verifyToken(tokenCandidate);
}

/**
 * Old sessions did not carry principal fields. Normalize them to the only
 * supported browser-session principal while rejecting a mismatched identity.
 */
async function runEnterprisePostAuthResolver(
  req: Request,
  context: EnterprisePostAuthContext
): Promise<void> {
  const resolver = (req.app?.locals as Record<string, unknown> | undefined)?.enterpriseTenantAuthorizationResolver;
  if (typeof resolver === 'function') {
    await (resolver as EnterprisePostAuthResolver)(req, context);
  }
}

async function establishNativeSessionTenant(req: Request, payload: UserJwtPayload): Promise<void> {
  if (config.tenancyMode !== 'pooled') {
    if (payload.tenantId && payload.tenantId !== OSS_DEFAULT_TENANT_ID) {
      throw Errors.unauthorized('Session tenant does not match this deployment');
    }
    if (req.tenant && req.tenant.tenantId !== OSS_DEFAULT_TENANT_ID) return;
    req.tenant = { tenantId: OSS_DEFAULT_TENANT_ID, tenantSlug: OSS_DEFAULT_TENANT_SLUG };
    return;
  }

  // Recovery sessions intentionally remain platform-only and are never
  // treated as an implicit tenant membership.
  if (payload.recovery === 'platform_administrator' && !payload.tenantId) return;
  if (!payload.tenantId || !payload.tenantSlug) throw Errors.unauthorized('Tenant-scoped session required');
  const tenant = await tenantService.getById(payload.tenantId);
  if (!tenant || tenant.status !== 'active' || tenant.slug !== payload.tenantSlug) {
    throw Errors.unauthorized('Session tenant is no longer active');
  }
  const routedTenant = req.tenant;
  if (routedTenant && (routedTenant.tenantId !== tenant.id || routedTenant.tenantSlug !== tenant.slug)) {
    throw Errors.forbidden('Session tenant does not match the requested tenant');
  }
  if (routedTenant && ((routedTenant.placementKey !== undefined && routedTenant.placementKey !== tenant.placementKey)
    || (routedTenant.placementEpoch !== undefined && routedTenant.placementEpoch !== Number(tenant.placementEpoch)))) {
    throw Errors.unauthorized('Session tenant placement is no longer current');
  }
  if (!await tenantService.hasMembership(payload.userId, tenant.id)) {
    throw Errors.forbidden('Tenant membership is no longer active');
  }
  req.tenant = {
    ...routedTenant,
    tenantId: tenant.id,
    tenantSlug: tenant.slug,
    placementKey: tenant.placementKey,
    placementEpoch: Number(tenant.placementEpoch),
  };
}

function managedCloudAccountSessionsEnabled(): boolean {
  return config.tenancyMode === 'pooled'
    && config.tenancyCloudRequired
    && config.cloudAccountIdentityEnabled;
}

function persistedSessionClass(session: RefreshToken): JwtPayload['sessionClass'] | null {
  try {
    const value = session.deviceInfo ? JSON.parse(session.deviceInfo) as Record<string, unknown> : null;
    return value?.sessionClass === 'cloud_account' ? 'cloud_account' : null;
  } catch {
    return null;
  }
}

function continueWithTenantContext(req: Request, next: NextFunction): void {
  if (!req.tenant) return next();
  updateBpmnEngineRequestContext({ tenantId: req.tenant.tenantId, tenantSlug: req.tenant.tenantSlug });
  runWithTenantDatabaseContext(req.tenant, () => next());
}

async function requireCurrentBrowserSession(payload: UserJwtPayload, dataSource: DataSource): Promise<RefreshToken | undefined> {
  // A pooled upgrade must not leave renewable legacy credentials outside the
  // exact-session revocation boundary. Single-tenant compatibility is retained.
  if (!payload.sessionId) {
    if (config.tenancyMode === 'pooled') throw Errors.unauthorized('Sign in again to establish a current browser session');
    return;
  }
  const session = await dataSource.getRepository(RefreshToken).findOneBy({
    id: payload.sessionId, userId: payload.userId, tenantId: payload.tenantId || IsNull(),
    revokedAt: IsNull(), expiresAt: MoreThan(Date.now()),
  });
  if (!session) throw Errors.unauthorized('Session has been revoked');
  if (persistedSessionClass(session) !== (payload.sessionClass || null)) {
    throw Errors.unauthorized('Session has been revoked');
  }
  return session;
}

async function authenticateBrowserSession(
  req: Request,
  next: NextFunction,
  allowCloudAccount: boolean,
  verifiedDocumentationSource?: UserJwtPayload,
  requireRecentAccount = false,
): Promise<void> {
  const payload = normalizeUserJwtPayload(verifiedDocumentationSource ?? readRequiredAuthPayload(req));

  if (payload.type !== 'access') {
    throw Errors.unauthorized('Invalid token type. Use access token.');
  }

  const cloudAccountSession = payload.sessionClass === 'cloud_account';
  if (cloudAccountSession && (!allowCloudAccount
    || !managedCloudAccountSessionsEnabled()
    || !payload.sessionId
    || !hasCloudAccountAuthentication(payload)
    || req.tenant !== undefined)) {
    throw Errors.unauthorized('Cloud account session is not valid for this route');
  }

  const dataSource = await getDataSource();
  const userRepo = dataSource.getRepository(User);
  const user = await userRepo.findOneBy({ id: payload.userId, isActive: true });

  if (!user) {
    throw Errors.unauthorized('User not found or inactive');
  }
  if ((payload.authSessionVersion ?? 0) !== (user.authSessionVersion ?? 0)) {
    throw Errors.unauthorized('Session has been revoked');
  }
  if (payload.authenticationMethod === 'email_link' && (!managedCloudAccountSessionsEnabled() ||
    !hasCloudAccountAuthentication(payload) || !await isCloudEmailLinkAccount(user, dataSource))) {
    throw Errors.unauthorized('Sign in again using an eligible account method');
  }
  await requireCloudAdministratorMfa(user.id, payload.cloudAdministratorMfaVerified, dataSource);
  const session = await requireCurrentBrowserSession(payload, dataSource);
  if (payload.recovery === 'platform_administrator'
    && !(await getActivePlatformAdministratorUserIds([payload.userId], dataSource)).has(payload.userId)) {
    throw Errors.unauthorized('Session has been revoked');
  }

  const requestPath = req.path;
  if (requireRecentAccount) {
    if (!cloudAccountSession || verifiedDocumentationSource) throw Errors.forbidden('Account session required');
    const timestamp = Number(session?.deviceInfo && JSON.parse(session.deviceInfo).authenticatedAt);
    const now = Date.now();
    if (!Number.isSafeInteger(timestamp) || timestamp > now || now - timestamp >= 5 * 60_000 || user.mustResetPassword) {
      throw Errors.forbidden('Sign in again before connecting another sign-in method');
    }
  }
  const allowUnverifiedPaths = [
    '/api/auth/me',
    '/api/auth/reset-password',
    '/api/auth/change-password',
    '/api/auth/logout',
  ];

  const isAdminVerificationExempt =
    config.adminEmailVerificationExempt &&
    user.email.toLowerCase() === config.adminEmail.toLowerCase() &&
    user.createdByUserId === null;

  const documentationRequest = verifiedDocumentationSource !== undefined || requestPath === '/api/auth/documentation/grant';
  if (documentationRequest && user.mustResetPassword) throw Errors.forbidden('Complete the required password reset before opening documentation');
  if ((cloudAccountSession || documentationRequest) && !user.isEmailVerified) {
    throw Errors.forbidden('Email verification required');
  }
  if (!cloudAccountSession && !user.isEmailVerified && !isAdminVerificationExempt
    && !allowUnverifiedPaths.includes(requestPath)) {
    throw Errors.forbidden('Email verification required');
  }

  // Do not establish downstream request identity until the token's subject
  // has passed the active-account, verification, and revocation checks.
  req.user = { ...payload, email: user.email };
  updateBpmnEngineRequestContext({ userId: payload.userId });

  if (!cloudAccountSession) {
    await runEnterprisePostAuthResolver(req, { tokenPayload: payload, user });
    await establishNativeSessionTenant(req, payload);
    if (req.tenant) await tenantLoginPolicyService.requireCompanySso(req.tenant, payload, session, dataSource);
  }

  continueWithTenantContext(req, next);
}

/**
 * Middleware to require authentication
 * Verifies JWT token from Authorization header OR cookies
 * Supports both Bearer token auth (email/password) and cookie auth (Microsoft OAuth)
 */
export async function requireAuth(req: Request, res: Response, next: NextFunction) {
  try {
    await authenticateBrowserSession(req, next, false);
  } catch (error) {
    if (error instanceof AppError) {
      return next(error);
    }
    if (error instanceof Error) {
      return next(Errors.unauthorized(error.message));
    }
    return next(Errors.unauthorized('Authentication failed'));
  }
}

/**
 * Admit either an ordinary tenant/recovery session or the explicit managed
 * Cloud account class. Use only for the account bootstrap surface; tenant and
 * application routes must continue to use requireAuth.
 */
export async function requireCloudAccountOrTenantAuth(req: Request, res: Response, next: NextFunction) {
  try {
    await authenticateBrowserSession(req, next, true);
  } catch (error) {
    if (error instanceof AppError) return next(error);
    if (error instanceof Error) return next(Errors.unauthorized(error.message));
    return next(Errors.unauthorized('Authentication failed'));
  }
}

/** Used only for explicit provider connection from a non-tenant browser account. */
export async function requireRecentAccountAuth(req: Request, _res: Response, next: NextFunction) {
  try {
    await authenticateBrowserSession(req, next, true, undefined, true);
  } catch (error) {
    return next(error instanceof AppError ? error : Errors.unauthorized('Authentication failed'));
  }
}

/** Admit documentation tokens only on the explicit read/exchange endpoints.
 * Signature, audience and gateway proof precede the ordinary live account,
 * exact-session, verification and membership checks. No browser API accepts
 * this token family or the signing key used by the documentation gateway.
 */
export function requireDocumentationAuth(kind: 'grant' | 'session') {
  return async (req: Request, _res: Response, next: NextFunction) => {
    try {
      requireDocumentationGatewaySecret(req.headers['x-enterpriseglue-documentation-key']);
      const claims = kind === 'grant'
        ? verifyDocumentationGrant(req.body?.code, req.body?.verifier)
        : verifyDocumentationIdentity(getRequestTokenCandidate(req), 'documentation_session');
      if (kind === 'session') await documentationSessionService.requireSession(claims);
      await authenticateBrowserSession(req, next, true, normalizeUserJwtPayload(claims.source));
    } catch (error) { next(error instanceof AppError ? error : Errors.unauthorized('Documentation authentication failed')); }
  };
}

/**
 * Middleware to require canonical platform-administration permission.
 * Must be used after requireAuth
 */
export async function requireAdmin(req: Request, res: Response, next: NextFunction) {
  if (!req.user) {
    return next(Errors.unauthorized('Authentication required'));
  }

  try {
    const allowed = await permissionService.hasPermission(PlatformPermissions.AUTHZ_ROLES_MANAGE, {
      userId: req.user.userId,
      tenantId: req.tenant?.tenantId || null,
      resourceType: 'platform',
    });
    if (!allowed) {
      return next(Errors.adminRequired());
    }
  } catch {
    return next(Errors.internal('Authorization check failed'));
  }

  return next();
}

export async function requireOnboarding(req: Request, res: Response, next: NextFunction) {
  try {
    const token = typeof req.cookies?.onboardingToken === 'string' ? req.cookies.onboardingToken : '';
    const payload = normalizeUserJwtPayload(verifyToken(token));

    if (payload.type !== 'onboarding' || typeof payload.invitationId !== 'string' || payload.invitationId.trim().length === 0) {
      return next(Errors.unauthorized('Invalid onboarding token'));
    }

    // New onboarding tokens are session-bound; retain compatibility for
    // short-lived pre-refactor tokens that did not carry this claim.
    if (payload.authSessionVersion !== undefined) {
      const user = await (await getDataSource()).getRepository(User).findOneBy({ id: payload.userId, isActive: true });
      if (!user) return next(Errors.unauthorized('User not found or inactive'));
      if (payload.authSessionVersion !== (user.authSessionVersion ?? 0)) {
        return next(Errors.unauthorized('Session has been revoked'));
      }
    }

    const routedTenant = req.tenant;
    if (routedTenant && ((payload.tenantId && routedTenant.tenantId !== payload.tenantId)
      || (payload.tenantSlug && routedTenant.tenantSlug !== payload.tenantSlug))) {
      return next(Errors.forbidden('Invitation tenant does not match the routed tenant context'));
    }
    if (config.tenancyMode === 'pooled') {
      if (!payload.tenantId || !payload.tenantSlug) return next(Errors.unauthorized('Tenant-scoped onboarding required'));
      const tenant = await tenantService.getById(payload.tenantId);
      if (!tenant || tenant.status !== 'active' || tenant.slug !== payload.tenantSlug) {
        return next(Errors.unauthorized('Invitation tenant is no longer active'));
      }
      if (routedTenant && ((routedTenant.placementKey !== undefined && routedTenant.placementKey !== tenant.placementKey)
        || (routedTenant.placementEpoch !== undefined && routedTenant.placementEpoch !== Number(tenant.placementEpoch)))) {
        return next(Errors.unauthorized('Invitation tenant placement is no longer current'));
      }
      // The route resolver owns verified placement/release assertions. Retain
      // that context instead of replacing it with a token-derived projection.
      req.tenant = routedTenant || { tenantId: tenant.id, tenantSlug: tenant.slug, placementKey: tenant.placementKey, placementEpoch: Number(tenant.placementEpoch) };
    }
    req.onboarding = payload;
    return continueWithTenantContext(req, next);
  } catch (error) {
    if (error instanceof AppError) {
      return next(error);
    }
    if (error instanceof Error) {
      return next(Errors.unauthorized(error.message));
    }
    return next(Errors.unauthorized('Authentication failed'));
  }
}

/**
 * Optional auth - adds user if token present, but doesn't require it
 * Checks both Authorization header and cookies
 */
export async function optionalAuth(req: Request, res: Response, next: NextFunction) {
  try {
    const tokenPayload = readOptionalAuthPayload(req);
    const payload = tokenPayload ? normalizeUserJwtPayload(tokenPayload) : null;
    if (payload?.type === 'access') {
      const dataSource = await getDataSource();
      const user = await dataSource.getRepository(User).findOneBy({
        id: payload.userId,
        isActive: true,
      });
      const recoveryIsCurrent = payload.recovery !== 'platform_administrator'
        || (await getActivePlatformAdministratorUserIds([payload.userId], dataSource)).has(payload.userId);
      if (user && recoveryIsCurrent && (payload.authSessionVersion ?? 0) === (user.authSessionVersion ?? 0)) {
        if (payload.authenticationMethod === 'email_link' && (!managedCloudAccountSessionsEnabled() ||
          !hasCloudAccountAuthentication(payload) || !await isCloudEmailLinkAccount(user, dataSource))) return next();
        await requireCloudAdministratorMfa(user.id, payload.cloudAdministratorMfaVerified, dataSource);
        const session = await requireCurrentBrowserSession(payload, dataSource);
        req.user = { ...payload, email: user.email };
        // Optional authentication must establish the same tenant-aware request
        // context as required authentication. If the enterprise resolver cannot
        // resolve that context, clear the tentative identity and continue as an
        // anonymous request rather than exposing a partially authenticated user.
        try {
          await runEnterprisePostAuthResolver(req, { tokenPayload: payload, user });
          await establishNativeSessionTenant(req, payload);
          if (req.tenant) await tenantLoginPolicyService.requireCompanySso(req.tenant, payload, session, dataSource);
        } catch {
          delete req.user;
          return next();
        }
        updateBpmnEngineRequestContext({ userId: payload.userId });
      }
    }
  } catch {
    // Ignore errors for optional auth
    delete req.user;
    if (config.tenancyMode === 'pooled') delete req.tenant;
  }

  continueWithTenantContext(req, next);
}
