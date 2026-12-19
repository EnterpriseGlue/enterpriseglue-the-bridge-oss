import type { AuthenticatedSessionContext } from '@enterpriseglue/shared/contracts/auth.js';

/**
 * Build the response-only identity context for an authenticated user request.
 * Tenant scope is request-derived and must never be inferred from a role.
 */
export function createAuthenticatedSessionContext(
  userId: string,
  tenantId: string | null | undefined,
  tenantSlug?: string,
): AuthenticatedSessionContext {
  return {
    principal: { type: 'user', id: userId },
    tenant: { id: tenantId ?? null, ...(tenantId && tenantSlug ? { slug: tenantSlug } : {}) },
  };
}

/** Keep legacy clients and the typed browser account state on the same authority. */
export function sessionAccountFields(platformAdministrator: boolean, passkeyEnrollment = false) {
  return {
    platformRole: platformAdministrator ? 'admin' as const : 'user' as const,
    accountAccess: { platformAdministrator, passkeyEnrollment: !platformAdministrator && passkeyEnrollment },
  };
}
