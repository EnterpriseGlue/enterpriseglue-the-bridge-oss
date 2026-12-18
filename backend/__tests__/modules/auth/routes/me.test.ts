import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from 'vitest';
import request from 'supertest';
import express from 'express';
import meRouter from '../../../../../packages/backend-host/src/modules/auth/routes/me.js';
import { getDataSource } from '@enterpriseglue/shared/db/data-source.js';
import { User } from '@enterpriseglue/shared/db/entities/User.js';
import { PlatformSettings } from '@enterpriseglue/shared/db/entities/PlatformSettings.js';

vi.mock('@enterpriseglue/shared/db/data-source.js', () => ({
  getDataSource: vi.fn(),
}));

vi.mock('@enterpriseglue/shared/middleware/auth.js', () => ({
  requireAuth: (req: any, _res: any, next: any) => {
    req.user = { userId: 'user-1', type: 'access', platformRole: 'user' };
    next();
  },
  requireCloudAccountOrTenantAuth: (req: any, _res: any, next: any) => {
    req.user = { userId: 'user-1', type: 'access', platformRole: 'user',
      ...(req.get('test-method') ? {sessionClass:'cloud_account',sessionId:'session',authenticationMethod:req.get('test-method')} : {}) };
    next();
  },
}));

vi.mock('@enterpriseglue/shared/services/audit.js', () => ({
  logAudit: vi.fn(),
  AuditActions: { USER_UPDATE: 'USER_UPDATE' },
}));

vi.mock('@enterpriseglue/shared/services/capabilities.js', () => ({
  buildUserCapabilities: vi.fn().mockResolvedValue({
    canViewAdminMenu: false,
    canAccessAdminRoutes: false,
    canManageUsers: false,
    canViewAuditLogs: false,
    canManagePlatformSettings: false,
    canViewMissionControl: false,
    canManageTenants: false,
  }),
}));

vi.mock('@enterpriseglue/shared/services/platform-admin/PlatformAdministratorMembershipService.js', () => ({
  getActivePlatformAdministratorUserIds: vi.fn().mockResolvedValue(new Set()),
}));

describe('GET /api/auth/me', () => {
  let app: express.Application;
  let tenant: { tenantId: string; tenantSlug: string } | undefined;

  beforeEach(() => {
    tenant = undefined;
    app = express();
    app.disable('x-powered-by');
    app.use(express.json());
    app.use((req, _res, next) => {
      req.tenant = tenant;
      next();
    });
    app.use(meRouter);
    vi.clearAllMocks();
  });

  describe('GET /api/auth/me/version', () => {
    afterEach(() => vi.unstubAllEnvs());

    it.each([
      ['0.45.2', '0.45.2'],
      [undefined, null],
      ['', null],
      ['internal-build@host', null],
      ['1.2.3\nprivate', null],
      ['01.2.3', null],
    ])('only reports a release for a valid build value %j', async (value, version) => {
      vi.stubEnv('ENTERPRISEGLUE_HOST_VERSION', '0.16.0');
      vi.stubEnv('ENTERPRISEGLUE_RELEASE_VERSION', value);
      const response = await request(app).get('/api/auth/me/version').expect(200);
      expect(response.body).toEqual({ version });
      expect(response.headers['cache-control']).toBe('private, no-store');
      expect(getDataSource).not.toHaveBeenCalled();
    });
  });

  it.each([undefined, { tenantId: 'org-northwind', tenantSlug: 'northwind' }])('returns the current profile with the verified tenant scope %j', async (scope) => {
    tenant = scope;
    const mockUser = {
      id: 'user-1',
      email: 'test@example.com',
      firstName: 'Test',
      lastName: 'User',
      platformRole: 'user',
      isActive: true,
      createdAt: 1000,
    };

    const userRepo = { findOneBy: vi.fn().mockResolvedValue(mockUser) };

    (getDataSource as unknown as Mock).mockResolvedValue({
      getRepository: (entity: unknown) => {
        if (entity === User) return userRepo;
        throw new Error('Unexpected repository');
      },
    });

    const response = await request(app).get('/api/auth/me');

    expect(response.status).toBe(200);
    expect(response.body.email).toBe('test@example.com');
    expect(response.body.session).toEqual({
      principal: { type: 'user', id: 'user-1' },
      tenant: scope ? { id: scope.tenantId, slug: scope.tenantSlug } : { id: null },
    });
  });

  it.each([['oidc',false],['passkey',false],['email_link',true]] as const)(
    'shows passkey enrollment only to an eligible session (%s)', async (method, eligible) => {
      const account = {id:'user-1',email:'user@example.test',isActive:true,isEmailVerified:true,createdAt:1000};
      (getDataSource as unknown as Mock).mockResolvedValue({ getRepository: () => ({findOneBy:async()=>account}) });
      const response = await request(app).get('/api/auth/me').set('test-method',method);
      expect(response.status).toBe(200);
      expect(response.body.capabilities.canEnrollPasskey).toBe(eligible);
      expect(response.body.accountAccess.passkeyEnrollment).toBe(eligible);
    });

  it('returns branding settings', async () => {
    const mockSettings = {
      id: 'default',
      logoUrl: 'https://example.com/logo.png',
      logoTitle: 'My Platform',
    };

    const settingsRepo = { findOneBy: vi.fn().mockResolvedValue(mockSettings) };

    (getDataSource as unknown as Mock).mockResolvedValue({
      getRepository: (entity: unknown) => {
        if (entity === PlatformSettings) return settingsRepo;
        throw new Error('Unexpected repository');
      },
    });

    const response = await request(app).get('/api/auth/branding');

    expect(response.status).toBe(200);
    expect(response.body.logoUrl).toBe('https://example.com/logo.png');
  });

  it('returns authenticated platform settings with engine onboarding mode', async () => {
    const mockSettings = {
      id: 'default',
      syncPushEnabled: true,
      syncPullEnabled: false,
      gitProjectTokenSharingEnabled: false,
      defaultDeployRoles: JSON.stringify(['owner', 'delegate', 'operator']),
      engineOnboardingMode: 'external_only',
      projectEngineTargetMode: 'hybrid',
      engineAccessAuthority: 'sso_managed',
      projectAccessAuthority: 'sso_managed',
      engineRuntimeAuthorizationMode: 'enterpriseglue_authoritative',
      accessGovernanceOwnershipMode: 'config_locked',
      credentiallessCustomerSidecarsEnabled: true,
      ssoAllEnginesAssignmentMappingsEnabled: false,
      ssoEngineOwnerAssignmentMappingsEnabled: true,
      ssoEngineDelegateAssignmentMappingsEnabled: false,
      ssoRegexClaimMappingsEnabled: true,
      ssoSecretViewMappingsEnabled: true,
      ssoUnredactedAuditMappingsEnabled: false,
      ssoPermanentDeleteMappingsEnabled: false,
    };

    const settingsRepo = { findOneBy: vi.fn().mockResolvedValue(mockSettings) };

    (getDataSource as unknown as Mock).mockResolvedValue({
      getRepository: (entity: unknown) => {
        if (entity === PlatformSettings) return settingsRepo;
        throw new Error('Unexpected repository');
      },
    });

    const response = await request(app).get('/api/auth/platform-settings');

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      syncPushEnabled: true,
      defaultDeployRoles: ['owner', 'delegate', 'operator'],
      engineOnboardingMode: 'external_only',
      projectEngineTargetMode: 'hybrid',
      engineAccessAuthority: 'sso_managed',
      projectAccessAuthority: 'sso_managed',
      engineRuntimeAuthorizationMode: 'enterpriseglue_authoritative',
      governanceBehavior: {
        manualEngineAccessMutationsAllowed: false,
        manualProjectAccessMutationsAllowed: false,
        manualEngineRegistrationAllowed: false,
        manualProjectEngineTargetMutationsAllowed: true,
        governanceSettingsMutations: 'blocked',
      },
      credentiallessCustomerSidecarsEnabled: true,
      ssoAllEnginesAssignmentMappingsEnabled: false,
      ssoEngineOwnerAssignmentMappingsEnabled: true,
      ssoEngineDelegateAssignmentMappingsEnabled: false,
      ssoRegexClaimMappingsEnabled: true,
      ssoSecretViewMappingsEnabled: true,
      ssoUnredactedAuditMappingsEnabled: false,
      ssoPermanentDeleteMappingsEnabled: false,
    });
  });
});
