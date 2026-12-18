import { beforeEach, describe, expect, it, vi } from 'vitest';

const stores = vi.hoisted(() => ({
  externalIdentity: { findOne: vi.fn(), findOneBy: vi.fn(), insert: vi.fn(), update: vi.fn() },
  memberships: { find: vi.fn() },
  audit: { insert: vi.fn() },
  user: { findOneBy: vi.fn(), insert: vi.fn(), update: vi.fn() },
  identityProvider: { update: vi.fn() },
  reconciliationCheckpoint: { update: vi.fn() },
}));
const manager = vi.hoisted(() => ({
  getRepository: vi.fn(),
}));
const ssoNormalizedIdentityService = vi.hoisted(() => ({ upsertIdentityWithManager: vi.fn() }));
const authzGroupService = vi.hoisted(() => ({ ensureAuthenticatedUserMembershipWithManager: vi.fn() }));
const ssoSyncDiagnosticsService = vi.hoisted(() => ({ startRun: vi.fn(), completeRun: vi.fn(), failRun: vi.fn() }));

vi.mock('@enterpriseglue/shared/db/data-source.js', () => ({
  getDataSource: vi.fn(async () => ({ transaction: async (callback: (transactionManager: typeof manager) => unknown) => callback(manager) })),
}));
vi.mock('@enterpriseglue/shared/services/platform-admin/SsoNormalizedIdentityService.js', () => ({ ssoNormalizedIdentityService }));
vi.mock('@enterpriseglue/shared/services/platform-admin/AuthzGroupService.js', () => ({ authzGroupService }));
vi.mock('@enterpriseglue/shared/services/platform-admin/SsoSyncDiagnosticsService.js', () => ({ ssoSyncDiagnosticsService }));

import { IdentityProviderAccountLinkRequiredError, identityProviderProvisioningService } from '@enterpriseglue/shared/services/platform-admin/IdentityProviderProvisioningService.js';
import { config } from '@enterpriseglue/shared/config/index.js';

describe('IdentityProviderProvisioningService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    manager.getRepository.mockImplementation((entity: { name: string }) => entity.name === 'ExternalIdentity'
      ? stores.externalIdentity
      : entity.name === 'IdentityProvider'
        ? stores.identityProvider
        : entity.name === 'IdentityReconciliationCheckpoint'
          ? stores.reconciliationCheckpoint
        : entity.name === 'AuthzGroupMembership' ? stores.memberships
        : entity.name === 'AuditLog' ? stores.audit : stores.user);
    stores.memberships.find.mockResolvedValue([]);
    stores.externalIdentity.findOneBy.mockResolvedValue(null);
    stores.identityProvider.update.mockResolvedValue({ affected: 1 });
    stores.reconciliationCheckpoint.update.mockResolvedValue({ affected: 1 });
    stores.externalIdentity.findOne.mockResolvedValue(null);
    stores.externalIdentity.insert.mockResolvedValue(undefined);
    stores.externalIdentity.update.mockResolvedValue(undefined);
    stores.user.findOneBy.mockResolvedValue(null);
    stores.user.insert.mockResolvedValue(undefined);
    ssoNormalizedIdentityService.upsertIdentityWithManager.mockResolvedValue({ id: 'snapshot-1', created: true, groupMembershipsCreated: 2, groupMembershipsRemoved: 1 });
    authzGroupService.ensureAuthenticatedUserMembershipWithManager.mockResolvedValue({ id: 'baseline-1', created: true });
    ssoSyncDiagnosticsService.startRun.mockResolvedValue('run-1');
    ssoSyncDiagnosticsService.completeRun.mockResolvedValue(undefined);
    ssoSyncDiagnosticsService.failRun.mockResolvedValue(undefined);
  });

  it('writes the normalized identity in the provisioning transaction, where membership reconciliation is orchestrated', async () => {
    const provider = { id: 'provider-1', tenantId: 'tenant-1', directoryTenantId: 'directory-1' } as any;
    await identityProviderProvisioningService.provisionLdapUser(provider, {
      subjectId: 'subject-1',
      email: 'person@example.test',
      claims: { sub: 'subject-1', email: 'person@example.test', groups: ['team-a'] },
    });
    expect(stores.externalIdentity.insert).toHaveBeenCalledWith(expect.objectContaining({
      tenantId: 'tenant-1', providerId: 'provider-1', providerType: 'ldap', subjectId: 'subject-1',
      identityKey: expect.any(String), status: 'active', emailHint: 'person@example.test',
    }));
    expect(stores.user.insert.mock.calls[0]?.[0]).not.toHaveProperty('platformRole');

    expect(ssoNormalizedIdentityService.upsertIdentityWithManager).toHaveBeenCalledWith(
      manager,
      expect.objectContaining({
        providerId: 'provider-1',
        providerSubject: 'subject-1',
        providerTenantId: 'directory-1',
        claims: expect.objectContaining({ groups: ['team-a'] }),
      }),
    );
    expect(authzGroupService.ensureAuthenticatedUserMembershipWithManager).toHaveBeenCalledWith(manager, expect.any(String));
  });

  it('retries a first-login unique-key race so the concurrent subject link is reused', async () => {
    const existingUser = { id: 'user-1', email: 'person@example.test', firstName: null, lastName: null, platformRole: 'user', authProvider: 'ldap', passwordHash: null, isActive: true, isEmailVerified: true };
    const existingIdentity = { id: 'identity-1', userId: 'user-1', status: 'active' };
    stores.externalIdentity.findOne
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(existingIdentity)
      .mockResolvedValueOnce(existingIdentity);
    stores.user.findOneBy
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(existingUser);
    stores.user.insert.mockRejectedValueOnce(Object.assign(new Error('duplicate key value violates unique constraint'), { code: '23505' }));
    const provider = { id: 'provider-1', tenantId: 'tenant-1', directoryTenantId: 'directory-1', configurationJson: '{}' } as any;

    await expect(identityProviderProvisioningService.provisionLdapUser(provider, {
      subjectId: 'subject-1', email: 'person@example.test', claims: { sub: 'subject-1', email: 'person@example.test' },
    })).resolves.toMatchObject({ id: 'user-1', email: 'person@example.test' });

    expect(stores.user.insert).toHaveBeenCalledTimes(1);
    expect(stores.externalIdentity.update).toHaveBeenCalledWith({ id: 'identity-1' }, expect.objectContaining({ userId: 'user-1' }));
  });

  it('retains the disabled policy of a legacy provider without a saved linking flag', async () => {
    stores.user.findOneBy.mockResolvedValueOnce({ id: 'local-user-1', email: 'person@example.test', isEmailVerified: true });
    const provider = { id: 'provider-1', tenantId: 'tenant-1', directoryTenantId: 'directory-1', configurationJson: '{}' } as any;

    await expect(identityProviderProvisioningService.provisionLdapUser(provider, {
      subjectId: 'subject-1', email: 'person@example.test', claims: { sub: 'subject-1', email: 'person@example.test' },
    })).rejects.toThrow('Verified email account linking is disabled');
    expect(ssoNormalizedIdentityService.upsertIdentityWithManager).not.toHaveBeenCalled();
  });

  it('keeps the ID and password of an eligible local user when verified linking is enabled', async () => {
    const existingUser = { id: 'local-user-1', email: 'person@example.test', firstName: null, lastName: null, platformRole: 'user', authProvider: 'local', passwordHash: 'local-password-hash', isActive: true, isEmailVerified: true };
    stores.user.findOneBy.mockResolvedValueOnce(existingUser);
    const provider = { id: 'provider-1', tenantId: 'tenant-1', directoryTenantId: 'directory-1', configurationJson: JSON.stringify({ allowVerifiedEmailLinking: true }) } as any;

    await identityProviderProvisioningService.provisionLdapUser(provider, {
      subjectId: 'subject-1', email: 'person@example.test', claims: { sub: 'subject-1', email: 'person@example.test' },
    });
    expect(stores.user.update).toHaveBeenCalledWith({ id: 'local-user-1' }, expect.objectContaining({ email: 'person@example.test', authProvider: 'local' }));
    expect(ssoNormalizedIdentityService.upsertIdentityWithManager).toHaveBeenCalledWith(manager, expect.objectContaining({ userId: 'local-user-1', combineRoles: true }));
    expect(stores.user.insert).not.toHaveBeenCalled();
    expect(stores.user.update.mock.calls[0][1]).not.toHaveProperty('passwordHash');
  });

  it.each(['disabled', 'unverified', 'pending', 'locked', 'reset', 'administrator', 'another subject', 'linking off'])(
    'makes no identity or grant changes on a blocked password account (%s)', async (reason) => {
      stores.user.findOneBy.mockResolvedValue({
        id: 'existing', authProvider: 'local', email: 'person@example.test',
        isActive: reason !== 'disabled', isEmailVerified: reason !== 'unverified',
        passwordHash: reason === 'pending' ? null : 'hash', mustResetPassword: reason === 'reset',
        lockedUntil: reason === 'locked' ? Date.now() + 60000 : null,
      });
      if (reason === 'administrator') stores.memberships.find.mockResolvedValue([{ userId: 'existing', expiresAt: null }]);
      if (reason === 'another subject') stores.externalIdentity.findOneBy.mockResolvedValue({ subjectId: 'old' });
      const provider = { id: 'p', tenantId: null, configurationJson: JSON.stringify({ allowVerifiedEmailLinking: reason !== 'linking off' }) } as any;
      await expect(identityProviderProvisioningService.provisionOidcUser(provider, {
        sub: 'new', email: 'person@example.test', email_verified: true,
      } as any)).rejects.toThrow(/independent verification|linking is disabled/);
      expect(stores.user.update).not.toHaveBeenCalled();
      expect(stores.externalIdentity.insert).not.toHaveBeenCalled();
      expect(stores.audit.insert).not.toHaveBeenCalled();
      expect(ssoNormalizedIdentityService.upsertIdentityWithManager).not.toHaveBeenCalled();
    });

  it('keeps SAML login and account linking independent of role mapping', async () => {
    stores.user.findOneBy.mockResolvedValue({ id: 'local', authProvider: 'local', email: 'person@example.test',
      isActive: true, isEmailVerified: true, passwordHash: 'hash' });
    const provider = { id: 'p', tenantId: null, configurationJson: '{"allowVerifiedEmailLinking":true,"roleMappingMode":"existing_only"}' } as any;
    await identityProviderProvisioningService.provisionSamlUser(provider, {
      subjectId: 'saml-subject', email: 'PERSON@example.test', claims: { groups: ['operators'] },
    });
    expect(stores.externalIdentity.insert).toHaveBeenCalledWith(expect.objectContaining({ userId: 'local', subjectId: 'saml-subject' }));
    expect(ssoNormalizedIdentityService.upsertIdentityWithManager).toHaveBeenCalledWith(manager, expect.objectContaining({ combineRoles: false }));
  });

  it('does not use email verification evidence for preferred_username', async () => {
    const provider = { id: 'p', tenantId: null, configurationJson: '{"allowVerifiedEmailLinking":true}' } as any;
    await expect(identityProviderProvisioningService.provisionOidcUser(provider, {
      sub: 'new', preferred_username: 'person@example.test', email_verified: true,
    } as any)).rejects.toThrow('email must be verified');
    expect(stores.user.findOneBy).not.toHaveBeenCalled();
  });

  it('never uses an unverified OIDC email for an account link, even when the provider enables verified-email linking', async () => {
    const provider = { id: 'provider-1', tenantId: 'tenant-1', directoryTenantId: 'directory-1', configurationJson: JSON.stringify({ allowVerifiedEmailLinking: true }) } as any;

    await expect(identityProviderProvisioningService.provisionOidcUser(provider, {
      sub: 'subject-1', email: 'person@example.test', email_verified: false,
    } as any)).rejects.toThrow('email must be verified');

    expect(stores.user.findOneBy).not.toHaveBeenCalled();
    expect(ssoNormalizedIdentityService.upsertIdentityWithManager).not.toHaveBeenCalled();
  });

  it('links a realistic Entra subject to the authenticated account without relying on email_verified', async () => {
    const currentUser = {
      id: 'user-1', email: 'person@example.test', firstName: 'Person', lastName: 'Example',
      authProvider: 'oidc', passwordHash: null, isActive: true, isEmailVerified: true, authSessionVersion: 7,
    };
    stores.user.findOneBy.mockResolvedValueOnce(currentUser);
    const provider = {
      id: 'provider-1', tenantId: 'tenant-1', directoryTenantId: '11111111-2222-3333-4444-555555555555',
      protocol: 'oidc', authenticationMode: 'direct', isEnabled: true, updatedAt: 50, configurationJson: '{}',
    } as any;

    await expect(identityProviderProvisioningService.linkOidcIdentity(provider, {
      sub: 'entra-subject-1', oid: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
      tid: provider.directoryTenantId, preferred_username: 'person@example.test',
    } as any, { userId: currentUser.id, tenantId: 'tenant-1' })).resolves.toMatchObject({
      id: currentUser.id,
      email: currentUser.email,
    });

    expect(stores.externalIdentity.insert).toHaveBeenCalledWith(expect.objectContaining({
      tenantId: 'tenant-1', providerId: provider.id, subjectId: 'entra-subject-1',
      userId: currentUser.id, emailHint: currentUser.email, status: 'active',
    }));
    expect(ssoNormalizedIdentityService.upsertIdentityWithManager).toHaveBeenCalledWith(manager, expect.objectContaining({
      userId: currentUser.id,
      providerSubject: 'entra-subject-1',
    }));
  });

  it('links a global Cloud Entra subject to an authenticated tenant account without granting tenant authorization', async () => {
    const originalMode = config.tenancyMode;
    const originalCloudIdentity = config.cloudAccountIdentityEnabled;
    config.tenancyMode = 'pooled';
    config.cloudAccountIdentityEnabled = true;
    const currentUser = {
      id: 'user-1', email: 'person@example.test', firstName: 'Person', lastName: 'Example',
      authProvider: 'local', passwordHash: 'hash', isActive: true, isEmailVerified: true, authSessionVersion: 7,
    };
    stores.user.findOneBy.mockResolvedValueOnce(currentUser);
    const provider = {
      id: 'provider-global', tenantId: null, directoryTenantId: '11111111-2222-3333-4444-555555555555',
      protocol: 'oidc', authenticationMode: 'direct', isEnabled: true, updatedAt: 50, configurationJson: '{}',
    } as any;
    try {
      await expect(identityProviderProvisioningService.linkOidcIdentity(provider, {
        sub: 'entra-subject-global', tid: provider.directoryTenantId,
        preferred_username: currentUser.email,
      } as any, { userId: currentUser.id, tenantId: 'tenant-1' })).resolves.toMatchObject({
        id: currentUser.id,
        email: currentUser.email,
      });
    } finally {
      config.tenancyMode = originalMode;
      config.cloudAccountIdentityEnabled = originalCloudIdentity;
    }

    expect(stores.externalIdentity.insert).toHaveBeenCalledWith(expect.objectContaining({
      tenantId: null, providerId: provider.id, subjectId: 'entra-subject-global', userId: currentUser.id,
    }));
    expect(ssoNormalizedIdentityService.upsertIdentityWithManager).toHaveBeenCalledWith(manager, expect.objectContaining({
      tenantId: null, providerId: provider.id, userId: currentUser.id,
    }));
  });

  it('rejects authenticated linking when the provider email does not match the current account', async () => {
    stores.user.findOneBy.mockResolvedValueOnce({ id: 'user-1', email: 'owner@example.test', isActive: true });
    const provider = { id: 'provider-1', tenantId: 'tenant-1', directoryTenantId: 'directory-1', configurationJson: '{}' } as any;

    await expect(identityProviderProvisioningService.linkOidcIdentity(provider, {
      sub: 'subject-1', preferred_username: 'attacker@example.test',
    } as any, { userId: 'user-1', tenantId: 'tenant-1' })).rejects.toThrow('does not match the authenticated account');
    expect(stores.externalIdentity.insert).not.toHaveBeenCalled();
    expect(ssoNormalizedIdentityService.upsertIdentityWithManager).not.toHaveBeenCalled();
  });

  it('rejects authenticated linking across tenants or when the subject belongs to another account', async () => {
    const provider = { id: 'provider-1', tenantId: 'tenant-1', directoryTenantId: 'directory-1', configurationJson: '{}' } as any;
    await expect(identityProviderProvisioningService.linkOidcIdentity(provider, {
      sub: 'subject-1', preferred_username: 'person@example.test',
    } as any, { userId: 'user-1', tenantId: 'tenant-2' })).rejects.toThrow('does not match the authenticated tenant');

    stores.externalIdentity.findOne.mockResolvedValueOnce({ userId: 'other-user', status: 'active' });
    await expect(identityProviderProvisioningService.linkOidcIdentity(provider, {
      sub: 'subject-1', preferred_username: 'person@example.test',
    } as any, { userId: 'user-1', tenantId: 'tenant-1' })).rejects.toThrow('cannot be linked to this account');
    expect(stores.user.findOneBy).not.toHaveBeenCalled();
  });

  it('requires authenticated account control for a pooled email collision', async () => {
    const originalMode = config.tenancyMode;
    config.tenancyMode = 'pooled';
    stores.user.findOneBy.mockResolvedValueOnce({ id: 'existing-user', email: 'person@example.test', isActive: true });
    const provider = { id: 'provider-1', tenantId: 'tenant-1', directoryTenantId: 'directory-1', configurationJson: '{}' } as any;
    try {
      await expect(identityProviderProvisioningService.provisionOidcUser(provider, {
        sub: 'new-subject', preferred_username: 'person@example.test',
      } as any)).rejects.toBeInstanceOf(IdentityProviderAccountLinkRequiredError);
    } finally {
      config.tenancyMode = originalMode;
    }
    expect(stores.externalIdentity.insert).not.toHaveBeenCalled();
  });

  it('fails closed before identity writes when OIDC reports an incomplete group result', async () => {
    const provider = { id: 'provider-1', tenantId: 'tenant-1', directoryTenantId: 'directory-1', configurationJson: '{}' } as any;

    await expect(identityProviderProvisioningService.provisionOidcUser(provider, {
      sub: 'subject-1', email: 'person@example.test', email_verified: true, hasgroups: true,
    } as any)).rejects.toThrow('OIDC group claims are incomplete');

    expect(stores.externalIdentity.findOne).not.toHaveBeenCalled();
    expect(stores.user.findOneBy).not.toHaveBeenCalled();
    expect(stores.user.insert).not.toHaveBeenCalled();
    expect(ssoNormalizedIdentityService.upsertIdentityWithManager).not.toHaveBeenCalled();
    expect(authzGroupService.ensureAuthenticatedUserMembershipWithManager).not.toHaveBeenCalled();
  });

  it('fails closed when a provider is disabled or changed before the provisioning transaction', async () => {
    stores.identityProvider.update.mockResolvedValueOnce({ affected: 0 });
    const provider = { id: 'provider-1', tenantId: 'tenant-1', isEnabled: true, updatedAt: 50, configurationJson: '{}' } as any;

    await expect(identityProviderProvisioningService.provisionOidcUser(provider, {
      sub: 'subject-1', email: 'person@example.test', email_verified: true,
    } as any)).rejects.toThrow('changed or was disabled');

    expect(stores.externalIdentity.findOne).not.toHaveBeenCalled();
    expect(ssoNormalizedIdentityService.upsertIdentityWithManager).not.toHaveBeenCalled();
  });

  it('claims the exact provider generation and reconciliation lease before scheduled LDAP identity writes', async () => {
    const provider = {
      id: 'provider-1', tenantId: 'tenant-1', isEnabled: true, updatedAt: 50,
      protocol: 'ldap', authenticationMode: 'direct', directoryTenantId: 'directory-1',
      configurationJson: '{"url":"ldaps://directory.example.test"}',
    } as any;

    await identityProviderProvisioningService.provisionLdapUserForReconciliation(provider, {
      subjectId: 'subject-1', email: 'person@example.test', claims: { sub: 'subject-1', email: 'person@example.test' },
    }, { providerId: provider.id, leaseId: 'lease-1' });

    expect(stores.identityProvider.update).toHaveBeenCalledWith({
      id: provider.id,
      isEnabled: true,
      updatedAt: 50,
      protocol: 'ldap',
      authenticationMode: 'direct',
      directoryTenantId: 'directory-1',
      configurationJson: provider.configurationJson,
    }, { isEnabled: true });
    expect(stores.reconciliationCheckpoint.update).toHaveBeenCalledWith(expect.objectContaining({
      providerId: provider.id,
      leaseId: 'lease-1',
      leaseExpiresAt: expect.any(Object),
    }), expect.objectContaining({ updatedAt: expect.any(Number) }));
    expect(stores.externalIdentity.findOne).toHaveBeenCalled();
  });

  it('makes zero identity or membership writes when a scheduled LDAP worker has lost its lease', async () => {
    stores.reconciliationCheckpoint.update.mockResolvedValueOnce({ affected: 0 });
    const provider = {
      id: 'provider-1', tenantId: 'tenant-1', isEnabled: true, updatedAt: 50,
      protocol: 'ldap', authenticationMode: 'direct', directoryTenantId: null,
      configurationJson: '{"url":"ldaps://directory.example.test"}',
    } as any;

    await expect(identityProviderProvisioningService.provisionLdapUserForReconciliation(provider, {
      subjectId: 'subject-1', email: 'person@example.test', claims: { sub: 'subject-1', email: 'person@example.test' },
    }, { providerId: provider.id, leaseId: 'superseded-lease' })).rejects.toThrow('lease was lost');

    expect(stores.externalIdentity.findOne).not.toHaveBeenCalled();
    expect(stores.externalIdentity.insert).not.toHaveBeenCalled();
    expect(stores.externalIdentity.update).not.toHaveBeenCalled();
    expect(stores.user.findOneBy).not.toHaveBeenCalled();
    expect(stores.user.insert).not.toHaveBeenCalled();
    expect(stores.user.update).not.toHaveBeenCalled();
    expect(ssoNormalizedIdentityService.upsertIdentityWithManager).not.toHaveBeenCalled();
    expect(authzGroupService.ensureAuthenticatedUserMembershipWithManager).not.toHaveBeenCalled();
  });

  it('fails closed before identity writes when the Entra token tenant differs from the configured directory tenant', async () => {
    const provider = { id: 'provider-1', tenantId: 'tenant-1', directoryTenantId: '11111111-2222-3333-4444-555555555555', configurationJson: '{}' } as any;

    await expect(identityProviderProvisioningService.provisionOidcUser(provider, {
      sub: 'entra-subject-1', oid: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
      tid: '99999999-aaaa-bbbb-cccc-dddddddddddd', email: 'entra-operator@example.test', email_verified: true,
    } as any)).rejects.toThrow('OIDC ID token directory tenant does not match the configured identity provider');

    expect(stores.externalIdentity.findOne).not.toHaveBeenCalled();
    expect(stores.user.findOneBy).not.toHaveBeenCalled();
    expect(stores.user.insert).not.toHaveBeenCalled();
    expect(ssoNormalizedIdentityService.upsertIdentityWithManager).not.toHaveBeenCalled();
    expect(authzGroupService.ensureAuthenticatedUserMembershipWithManager).not.toHaveBeenCalled();
  });

  it('normalizes the configured OIDC group claim before entitlement mappings are evaluated', async () => {
    const provider = {
      id: 'provider-1', tenantId: 'tenant-1', directoryTenantId: 'directory-1',
      configurationJson: JSON.stringify({ groupClaim: 'enterprise_groups' }),
    } as any;

    await identityProviderProvisioningService.provisionOidcUser(provider, {
      sub: 'subject-1', email: 'person@example.test', email_verified: true, enterprise_groups: ['operators', 'auditors'],
    } as any);

    expect(ssoNormalizedIdentityService.upsertIdentityWithManager).toHaveBeenCalledWith(manager, expect.objectContaining({
      claims: expect.objectContaining({ groups: ['operators', 'auditors'] }),
    }));
  });

  it('rejects a linked provider subject when its verified email belongs to another user', async () => {
    stores.externalIdentity.findOne.mockResolvedValueOnce({ userId: 'linked-user-1' });
    const linkedUser = { id: 'linked-user-1', email: 'before@example.test', isEmailVerified: true };
    const conflictingUser = { id: 'other-user-1', email: 'person@example.test', isEmailVerified: true };
    stores.user.findOneBy.mockResolvedValueOnce(linkedUser).mockResolvedValueOnce(conflictingUser);
    const provider = { id: 'provider-1', tenantId: 'tenant-1', directoryTenantId: 'directory-1', configurationJson: '{}' } as any;

    await expect(identityProviderProvisioningService.provisionLdapUser(provider, {
      subjectId: 'subject-1', email: 'person@example.test', claims: { sub: 'subject-1', email: 'person@example.test' },
    })).rejects.toThrow('already linked to another user account');
    expect(ssoNormalizedIdentityService.upsertIdentityWithManager).not.toHaveBeenCalled();
  });

  it('fails closed after an external identity has been explicitly unlinked', async () => {
    stores.externalIdentity.findOne.mockResolvedValueOnce({ userId: 'linked-user-1', status: 'unlinked' });
    const provider = { id: 'provider-1', tenantId: 'tenant-1', directoryTenantId: 'directory-1', configurationJson: '{}' } as any;

    await expect(identityProviderProvisioningService.provisionLdapUser(provider, {
      subjectId: 'subject-1', email: 'person@example.test', claims: { sub: 'subject-1', email: 'person@example.test' },
    })).rejects.toThrow('administrator-approved verified sign-in recovery');
    expect(stores.user.findOneBy).not.toHaveBeenCalled();
    expect(ssoNormalizedIdentityService.upsertIdentityWithManager).not.toHaveBeenCalled();
  });

  it('recovers an explicitly unlinked identity only from a fresh verified sign-in for its recorded email', async () => {
    const unlinkedIdentity = { id: 'identity-1', userId: 'old-user-1', status: 'unlinked', emailHint: 'person@example.test' };
    const recoveredUser = { id: 'recovered-user-1', email: 'person@example.test', firstName: null, lastName: null, platformRole: 'user', authProvider: 'local', passwordHash: 'local-password-hash', isActive: true, isEmailVerified: true };
    stores.externalIdentity.findOne
      .mockResolvedValueOnce(unlinkedIdentity)
      .mockResolvedValueOnce(unlinkedIdentity)
      .mockResolvedValueOnce({ ...unlinkedIdentity, userId: 'recovered-user-1', status: 'active' });
    stores.user.findOneBy.mockResolvedValue(recoveredUser);
    const provider = { id: 'provider-1', tenantId: 'tenant-1', directoryTenantId: 'directory-1', configurationJson: JSON.stringify({ allowVerifiedEmailLinking: true }) } as any;

    await expect(identityProviderProvisioningService.provisionOidcUser(provider, {
      sub: 'subject-1', email: 'person@example.test', email_verified: true,
    } as any)).resolves.toMatchObject({ id: 'recovered-user-1' });

    expect(stores.externalIdentity.update).toHaveBeenCalledWith({ id: 'identity-1' }, expect.objectContaining({ userId: 'recovered-user-1', status: 'active' }));
    expect(ssoNormalizedIdentityService.upsertIdentityWithManager).toHaveBeenCalledWith(manager, expect.objectContaining({ userId: 'recovered-user-1' }));
  });

  it('keeps an unlinked identity blocked when the fresh provider email differs from its recorded email', async () => {
    stores.externalIdentity.findOne.mockResolvedValue({ id: 'identity-1', userId: 'old-user-1', status: 'unlinked', emailHint: 'other@example.test' });
    const provider = { id: 'provider-1', tenantId: 'tenant-1', directoryTenantId: 'directory-1', configurationJson: JSON.stringify({ allowVerifiedEmailLinking: true }) } as any;

    await expect(identityProviderProvisioningService.provisionOidcUser(provider, {
      sub: 'subject-1', email: 'person@example.test', email_verified: true,
    } as any)).rejects.toThrow('administrator-approved verified sign-in recovery');

    expect(stores.user.findOneBy).not.toHaveBeenCalled();
    expect(stores.externalIdentity.update).not.toHaveBeenCalled();
  });

  it('records the same diagnostics model for direct login reconciliation', async () => {
    const provider = { id: 'provider-1', tenantId: 'tenant-1', directoryTenantId: 'directory-1' } as any;
    await identityProviderProvisioningService.reconcileLdapLogin(provider, {
      subjectId: 'subject-1', email: 'person@example.test', claims: { sub: 'subject-1', email: 'person@example.test' },
    });

    expect(ssoSyncDiagnosticsService.startRun).toHaveBeenCalledWith(expect.objectContaining({
      tenantId: 'tenant-1', providerId: 'provider-1', trigger: 'login', details: expect.objectContaining({ source: 'identity_provider_reconciliation', protocol: 'ldap' }),
    }));
    expect(ssoSyncDiagnosticsService.completeRun).toHaveBeenCalledWith('run-1', expect.objectContaining({
      tenantId: 'tenant-1', providerId: 'provider-1', userId: expect.any(String),
      groupMembershipsCreated: 2, groupMembershipsRemoved: 1,
    }));
  });

  it('records a failed login reconciliation without suppressing the provisioning failure', async () => {
    stores.externalIdentity.findOne.mockResolvedValueOnce({ userId: 'linked-user-1', status: 'unlinked' });
    const provider = { id: 'provider-1', tenantId: 'tenant-1', directoryTenantId: 'directory-1' } as any;

    await expect(identityProviderProvisioningService.reconcileLdapLogin(provider, {
      subjectId: 'subject-1', email: 'person@example.test', claims: { sub: 'subject-1', email: 'person@example.test' },
    })).rejects.toThrow('administrator-approved verified sign-in recovery');

    expect(ssoSyncDiagnosticsService.failRun).toHaveBeenCalledWith('run-1', expect.any(Error), expect.objectContaining({
      tenantId: 'tenant-1', providerId: 'provider-1', details: expect.objectContaining({ mode: 'login' }),
    }));
  });
});
