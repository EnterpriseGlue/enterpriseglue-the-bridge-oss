import { describe, expect, it } from 'vitest';
import { sessionAccountFields } from '@enterpriseglue/shared/utils/session-identity.js';
import { useOpenApiFixture } from '../../../../test/utils/openapi-fixture.js';
import {
  AuthenticatedSessionLoginResponseSchema,
  AuthenticatedSessionOnboardingResponseSchema,
  AuthenticatedSessionUserSchema,
  RefreshAccessTokenResponseSchema,
} from '@enterpriseglue/shared/schemas/auth/session.js';

const session = {
  principal: { type: 'user' as const, id: 'user-1' },
  tenant: { id: 'tenant-1' },
};

describe('authenticated browser-session contracts', () => {
  const document = useOpenApiFixture();

  it('keeps verified administrator status independent of passkey enrollment', () => {
    const profile = { id: 'user-1', email: 'user@example.com', session };
    expect(sessionAccountFields(true, true)).toEqual({
      platformRole: 'admin', accountAccess: { platformAdministrator: true, passkeyEnrollment: false },
    });
    const reader = { ...profile, ...sessionAccountFields(false, true) };
    expect(AuthenticatedSessionUserSchema.parse(reader).accountAccess).toEqual({
      platformAdministrator: false, passkeyEnrollment: true,
    });
    expect(AuthenticatedSessionUserSchema.safeParse({
      ...profile, accountAccess: { platformAdministrator: 'false', passkeyEnrollment: true },
    }).success).toBe(false);
  });

  it.each(['get', 'patch'])('documents account state for %s /api/auth/me', (method) => {
    const operation = document().paths['/api/auth/me'][method];
    const schema = operation.responses[200].content['application/json'].schema;
    expect(schema.required).not.toContain('accountAccess');
    expect(schema.properties.accountAccess.properties).toMatchObject({
      platformAdministrator: { type: 'boolean' }, passkeyEnrollment: { type: 'boolean' },
    });
  });

  it('accepts the minimum direct-provider session while retaining compatible profile fields', () => {
    expect(AuthenticatedSessionLoginResponseSchema.parse({
      user: {
        id: 'user-1',
        email: 'user@example.com',
        firstName: 'Example',
        lastName: null,
        platformRole: 'admin',
        session,
        retainedCompatibilityField: 'display-only',
      },
      expiresIn: 900,
    })).toMatchObject({ user: { id: 'user-1', session }, expiresIn: 900 });
  });

  it('preserves the strict onboarding and refresh response boundaries', () => {
    expect(AuthenticatedSessionOnboardingResponseSchema.parse({
      user: { id: 'user-1', email: 'user@example.com', platformRole: 'user', session },
      expiresIn: 900,
      emailVerificationRequired: false,
    }).emailVerificationRequired).toBe(false);
    expect(RefreshAccessTokenResponseSchema.parse({ expiresIn: 900 })).toEqual({ expiresIn: 900 });
    expect(() => RefreshAccessTokenResponseSchema.parse({ user: {}, expiresIn: 900 })).toThrow();
  });

  it('normalizes persisted PostgreSQL timestamp strings in the browser response', () => {
    expect(AuthenticatedSessionUserSchema.parse({
      id: 'user-1',
      email: 'user@example.com',
      createdAt: '1700000000000',
      lastLoginAt: '1700000000123',
      session,
    })).toMatchObject({ createdAt: 1700000000000, lastLoginAt: 1700000000123 });
    expect(AuthenticatedSessionUserSchema.parse({
      id: 'user-1', email: 'user@example.com', createdAt: 1, lastLoginAt: null, session,
    }).lastLoginAt).toBeNull();
    expect(() => AuthenticatedSessionUserSchema.parse({
      id: 'user-1', email: 'user@example.com', createdAt: 'not-a-timestamp', session,
    })).toThrow();
  });

  it('rejects a malformed response-only principal context', () => {
    expect(() => AuthenticatedSessionUserSchema.parse({
      id: 'user-1', email: 'user@example.com', session: { principal: { type: 'service_account', id: 'user-1' }, tenant: { id: null } },
    })).toThrow();
    expect(() => AuthenticatedSessionLoginResponseSchema.parse({
      user: { id: 'user-1', email: 'user@example.com', session },
      expiresIn: 0,
    })).toThrow();
  });
});
