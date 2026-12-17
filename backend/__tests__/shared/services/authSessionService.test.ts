import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getDataSource } from '@enterpriseglue/shared/db/data-source.js';
import { RefreshToken } from '@enterpriseglue/shared/infrastructure/persistence/entities/RefreshToken.js';
import { IdentityProvider } from '@enterpriseglue/shared/infrastructure/persistence/entities/IdentityProvider.js';
import { authSessionService } from '@enterpriseglue/shared/services/AuthSessionService.js';
import { generateAccessToken, generateRefreshToken } from '@enterpriseglue/shared/utils/jwt.js';
import { config } from '@enterpriseglue/shared/config/index.js';

vi.mock('@enterpriseglue/shared/db/data-source.js', () => ({ getDataSource: vi.fn() }));
vi.mock('@enterpriseglue/shared/utils/jwt.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('@enterpriseglue/shared/utils/jwt.js')>(),
  generateAccessToken: vi.fn(() => 'access-token'), generateRefreshToken: vi.fn(() => 'refresh-token'),
}));
vi.mock('@enterpriseglue/shared/utils/id.js', () => ({ generateId: vi.fn(() => 'session-1') }));
describe('authSessionService', () => {
  const originalCloudConfig = {
    tenancyMode: config.tenancyMode,
    tenancyCloudRequired: config.tenancyCloudRequired,
    cloudAccountIdentityEnabled: config.cloudAccountIdentityEnabled,
  };
  const providerTrust = {
    identityProviderUpdatedAt: 1234,
    identityProviderProtocol: 'oidc' as const,
    identityProviderAuthenticationMode: 'direct' as const,
    identityProviderDirectoryTenantId: null,
    identityProviderConfigurationJson: '{"issuerUrl":"https://idp.example.test"}',
  };
  const insert = vi.fn();
  const providerUpdate = vi.fn();
  const providerFindOne = vi.fn();
  const connection = { options: { type: 'postgres' } };

  beforeEach(() => {
    vi.clearAllMocks();
    insert.mockResolvedValue(undefined);
    providerUpdate.mockResolvedValue({ affected: 1 });
    connection.options.type = 'postgres';
    const manager = {
      connection,
      queryRunner: { isTransactionActive: true },
      getRepository: (entity: unknown) => {
        if (entity === RefreshToken) return { insert };
        if (entity === IdentityProvider) return { update: providerUpdate, findOne: providerFindOne };
        throw new Error('Unexpected repository');
      },
    };
    (getDataSource as any).mockResolvedValue({ ...manager, transaction: async (work: (store: typeof manager) => unknown) => work(manager) });
  });
  afterEach(() => Object.assign(config, originalCloudConfig));

  it('persists provider lineage for a renewable provider-neutral session', async () => {
    await expect(authSessionService.issue({ id: 'user-1', email: 'person@example.test' }, {
      identityProviderId: 'provider-1', ...providerTrust, userAgent: 'test-agent', ipAddress: '127.0.0.1',
      authenticationMethod: 'oidc', mfaVerified: true,
      federationSession: { subjectId: 'subject-1', sessionId: 'sid-1' },
    })).resolves.toEqual(expect.objectContaining({ accessToken: 'access-token', refreshToken: 'refresh-token' }));

    expect(insert).toHaveBeenCalledWith(expect.objectContaining({
      id: 'session-1', userId: 'user-1', identityProviderId: 'provider-1', revokedAt: null,
      providerSubjectId: 'subject-1', providerSessionId: 'sid-1', providerNameIdFormat: null,
      deviceInfo: JSON.stringify({ userAgent: 'test-agent', ip: '127.0.0.1', authenticationMethod: 'oidc', mfaVerified: true, federationSession: { subjectId: 'subject-1', sessionId: 'sid-1', nameIdFormat: null } }),
    }));
    expect(providerUpdate).toHaveBeenCalledWith(expect.objectContaining({
      id: 'provider-1', updatedAt: 1234, protocol: 'oidc', configurationJson: providerTrust.identityProviderConfigurationJson,
    }), { isEnabled: true });
  });

  it('binds local sessions to the native default tenant in single mode', async () => {
    await expect(authSessionService.issue({ id: 'user-1', email: 'person@example.test' }))
      .resolves.toEqual(expect.objectContaining({ tenantId: 'tenant-default' }));
    expect(insert).toHaveBeenCalledWith(expect.objectContaining({ identityProviderId: null, tenantId: 'tenant-default' }));
  });

  it('issues a durable tenant-neutral session only for managed global OIDC/SAML account identity', async () => {
    Object.assign(config, { tenancyMode: 'pooled', tenancyCloudRequired: true, cloudAccountIdentityEnabled: true });
    const user = { id: 'user-1', email: 'person@example.test', authSessionVersion: 7 };

    await expect(authSessionService.issue(user, {
      sessionClass: 'cloud_account',
      identityProviderId: 'provider-1',
      ...providerTrust,
      authenticationMethod: 'oidc',
      federationSession: { subjectId: 'subject-1', sessionId: 'sid-1' },
    })).resolves.toMatchObject({ tenantId: null });

    expect(generateAccessToken).toHaveBeenCalledWith(user, expect.objectContaining({
      sessionClass: 'cloud_account', authenticationMethod: 'oidc',
    }));
    expect(generateRefreshToken).toHaveBeenCalledWith(user, expect.objectContaining({
      sessionClass: 'cloud_account', authenticationMethod: 'oidc',
    }));
    expect(insert).toHaveBeenCalledWith(expect.objectContaining({
      tenantId: null,
      identityProviderId: 'provider-1',
      deviceInfo: expect.stringContaining('"sessionClass":"cloud_account"'),
    }));
    expect(providerUpdate).toHaveBeenCalledWith(expect.objectContaining({
      id: 'provider-1',
      tenantId: expect.objectContaining({ _type: 'isNull' }),
    }), { isEnabled: true });
  });

  it('issues a verified passkey Cloud session without accepting provider lineage', async () => {
    Object.assign(config, { tenancyMode: 'pooled', tenancyCloudRequired: true, cloudAccountIdentityEnabled: true });
    const user = { id: 'user-1', email: 'person@example.test', authSessionVersion: 7 };

    await expect(authSessionService.issue(user, {
      sessionClass: 'cloud_account', authenticationMethod: 'passkey', mfaVerified: true,
    })).resolves.toMatchObject({ tenantId: null });
    expect(insert).toHaveBeenCalledWith(expect.objectContaining({
      tenantId: null, identityProviderId: null, providerSubjectId: null,
      deviceInfo: expect.stringContaining('"authenticationMethod":"passkey"'),
    }));
    expect(providerUpdate).not.toHaveBeenCalled();

    await expect(authSessionService.issue(user, {
      sessionClass: 'cloud_account', authenticationMethod: 'passkey',
    })).rejects.toThrow('Invalid cloud account session');
    await expect(authSessionService.issue(user, {
      sessionClass: 'cloud_account', authenticationMethod: 'passkey', mfaVerified: true,
      identityProviderId: 'provider-1', ...providerTrust,
    })).rejects.toThrow('Invalid cloud account session');
    expect(insert).toHaveBeenCalledTimes(1);
  });

  it('does not turn ordinary pooled or incompletely configured sessions into tenant-neutral authority', async () => {
    Object.assign(config, { tenancyMode: 'pooled', tenancyCloudRequired: true, cloudAccountIdentityEnabled: true });
    await expect(authSessionService.issue({ id: 'user-1', email: 'person@example.test' }))
      .rejects.toThrow('tenant-scoped login');

    config.cloudAccountIdentityEnabled = false;
    await expect(authSessionService.issue({ id: 'user-1', email: 'person@example.test' }, {
      sessionClass: 'cloud_account', identityProviderId: 'provider-1', ...providerTrust,
      authenticationMethod: 'oidc', federationSession: { subjectId: 'subject-1' },
    })).rejects.toThrow('Invalid cloud account session');

    config.cloudAccountIdentityEnabled = true;
    await expect(authSessionService.issue({ id: 'user-1', email: 'person@example.test' }, {
      sessionClass: 'cloud_account', tenantId: 'tenant-a', tenantSlug: 'alpha',
      identityProviderId: 'provider-1', ...providerTrust,
      authenticationMethod: 'oidc', federationSession: { subjectId: 'subject-1' },
    })).rejects.toThrow('Invalid cloud account session');
  });

  it('preserves the current session version in newly issued provider sessions', async () => {
    const user = { id: 'user-1', email: 'person@example.test', authSessionVersion: 7 };

    await authSessionService.issue(user, { identityProviderId: 'provider-1', ...providerTrust });

    expect(generateAccessToken).toHaveBeenCalledWith(user, expect.objectContaining({ administratorRecovery: false, authenticationMethod: undefined, mfaVerified: false, tenantId: 'tenant-default', tenantSlug: 'default' }));
    expect(generateRefreshToken).toHaveBeenCalledWith(user, expect.objectContaining({ administratorRecovery: false, authenticationMethod: undefined, mfaVerified: false, tenantId: 'tenant-default', tenantSlug: 'default' }));
  });

  it('marks administrator-recovery access, refresh, and durable session metadata', async () => {
    const user = { id: 'user-1', email: 'person@example.test', authSessionVersion: 7 };

    await authSessionService.issue(user, { administratorRecovery: true, authenticationMethod: 'recovery', userAgent: 'recovery-agent' });

    expect(generateAccessToken).toHaveBeenCalledWith(user, expect.objectContaining({ administratorRecovery: true, authenticationMethod: 'recovery', mfaVerified: false }));
    expect(generateRefreshToken).toHaveBeenCalledWith(user, expect.objectContaining({ administratorRecovery: true, authenticationMethod: 'recovery', mfaVerified: false }));
    expect(insert).toHaveBeenCalledWith(expect.objectContaining({
      deviceInfo: JSON.stringify({ userAgent: 'recovery-agent', ip: null, recovery: 'platform_administrator', authenticationMethod: 'recovery' }),
    }));
  });

  it('does not issue a provider session after that provider has been disabled', async () => {
    providerUpdate.mockResolvedValueOnce({ affected: 0 });

    await expect(authSessionService.issue({ id: 'user-1', email: 'person@example.test' }, {
      identityProviderId: 'provider-1', ...providerTrust,
    })).rejects.toThrow('changed while sign-in was in progress');

    expect(insert).not.toHaveBeenCalled();
  });

  it('issues an Oracle session only after checking the full configuration on the locked row', async () => {
    connection.options.type = 'oracle';
    const configurationJson = JSON.stringify({ padding: 'a'.repeat(5000), policy: 'current' });
    providerFindOne.mockResolvedValueOnce({ configurationJson });

    await expect(authSessionService.issue({ id: 'user-1', email: 'person@example.test' }, {
      identityProviderId: 'provider-1', ...providerTrust, identityProviderConfigurationJson: configurationJson,
    })).resolves.toMatchObject({ refreshToken: 'refresh-token' });

    expect(providerUpdate).toHaveBeenCalledWith({
      id: 'provider-1',
      updatedAt: 1234,
      protocol: 'oidc',
      authenticationMode: 'direct',
      isEnabled: true,
      directoryTenantId: expect.objectContaining({ _type: 'isNull' }),
    }, { isEnabled: true });
    expect(providerFindOne).toHaveBeenCalledWith({
      where: { id: 'provider-1' },
      select: { configurationJson: true },
    });
    expect(providerUpdate.mock.invocationCallOrder[0]).toBeLessThan(providerFindOne.mock.invocationCallOrder[0]!);
    expect(providerFindOne.mock.invocationCallOrder[0]).toBeLessThan(insert.mock.invocationCallOrder[0]!);
  });

  it('rejects an Oracle session if only the tail of the configuration changed at the same revision', async () => {
    connection.options.type = 'oracle';
    const padding = 'a'.repeat(5000);
    providerFindOne.mockResolvedValueOnce({ configurationJson: JSON.stringify({ padding, policy: 'current' }) });

    await expect(authSessionService.issue({ id: 'user-1', email: 'person@example.test' }, {
      identityProviderId: 'provider-1', ...providerTrust,
      identityProviderConfigurationJson: JSON.stringify({ padding, policy: 'stale' }),
    })).rejects.toThrow('changed while sign-in was in progress');

    expect(insert).not.toHaveBeenCalled();
  });

  it('requires and claims the exact provider generation before inserting a refresh session', async () => {
    await expect(authSessionService.issue({ id: 'user-1', email: 'person@example.test' }, {
      identityProviderId: 'provider-1',
    })).rejects.toThrow('changed while sign-in was in progress');
    expect(providerUpdate).not.toHaveBeenCalled();
    expect(insert).not.toHaveBeenCalled();
  });
});
