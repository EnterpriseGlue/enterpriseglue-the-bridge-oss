import { z } from 'zod';
import { RELEASE_VERSION_PATTERN } from '../../utils/release-version.js';

export const AccountVersionSchema = z.object({
  // Keep the nullable field typed as a string in generated OpenAPI 3.0.
  version: z.string().regex(new RegExp(`^development$|${RELEASE_VERSION_PATTERN.source}`)).nullable(),
}).strict();
export type AccountVersion = z.infer<typeof AccountVersionSchema>;

// PostgreSQL bigint columns can be hydrated as strings, while SQLite and
// in-memory adapters provide numbers. Normalize at the HTTP boundary so the
// browser session contract remains numeric across supported databases.
const TimestampSchema = z.union([
  z.number(),
  z.string().regex(/^\d+$/).transform(Number),
]);

/**
 * Request-derived identity context returned by authenticated browser endpoints.
 * It deliberately is not a reusable JWT claim: tenant selection can differ on
 * a subsequent request.
 */
export const AuthenticatedSessionContextSchema = z.object({
  principal: z.object({ type: z.literal('user'), id: z.string() }),
  tenant: z.object({ id: z.string().nullable(), slug: z.string().min(1).max(63).optional() }),
});

/**
 * Canonical minimum profile returned by an authenticated browser session.
 * Profile fields vary by endpoint while legacy profile extensions remain
 * compatible, so preserve extensions after validating the authorization-
 * relevant identity and session boundary.
 */
export const AuthenticatedSessionUserSchema = z.object({
  id: z.string(),
  email: z.string().email(),
  firstName: z.string().nullable().optional(),
  lastName: z.string().nullable().optional(),
  platformRole: z.enum(['admin', 'user']).optional(),
  // Account state comes from the authenticated host, independently of tenant grants.
  accountAccess: z.object({
    platformAdministrator: z.boolean(),
    passkeyEnrollment: z.boolean(),
  }).optional(),
  capabilities: z.record(z.string(), z.boolean()).optional(),
  isActive: z.boolean().optional(),
  isEmailVerified: z.boolean().optional(),
  mustResetPassword: z.boolean().optional(),
  createdAt: TimestampSchema.optional(),
  lastLoginAt: TimestampSchema.nullable().optional(),
  session: AuthenticatedSessionContextSchema,
}).passthrough();

export const AuthenticatedSessionLoginResponseSchema = z.object({
  user: AuthenticatedSessionUserSchema,
  expiresIn: z.number().positive(),
  emailVerificationRequired: z.boolean().optional(),
}).strict();

export const AuthenticatedSessionOnboardingResponseSchema = AuthenticatedSessionLoginResponseSchema.extend({
  emailVerificationRequired: z.literal(false),
});

export const RefreshAccessTokenResponseSchema = z.object({
  expiresIn: z.number().positive(),
}).strict();

export const LogoutResponseSchema = z.object({
  message: z.string(),
  /** Present only when the verified provider supports standards-based RP logout. */
  federatedLogoutUrl: z.string().url().nullable(),
}).strict();

export const AuthenticatedIdentityProviderLinkSchema = z.object({
  id: z.string(),
  displayName: z.string(),
  organization: z.string().nullable(),
  protocol: z.literal('oidc'),
  linked: z.boolean(),
}).strict();

export const AuthenticatedIdentityProviderLinksSchema = z.object({
  providers: z.array(AuthenticatedIdentityProviderLinkSchema),
}).strict();

export type AuthenticatedSessionContext = z.infer<typeof AuthenticatedSessionContextSchema>;
export type AuthenticatedSessionUser = z.infer<typeof AuthenticatedSessionUserSchema>;
export type AuthenticatedSessionLoginResponse = z.infer<typeof AuthenticatedSessionLoginResponseSchema>;
export type AuthenticatedSessionOnboardingResponse = z.infer<typeof AuthenticatedSessionOnboardingResponseSchema>;
export type RefreshAccessTokenResponse = z.infer<typeof RefreshAccessTokenResponseSchema>;
export type LogoutResponse = z.infer<typeof LogoutResponseSchema>;
export type AuthenticatedIdentityProviderLink = z.infer<typeof AuthenticatedIdentityProviderLinkSchema>;
export type AuthenticatedIdentityProviderLinks = z.infer<typeof AuthenticatedIdentityProviderLinksSchema>;
