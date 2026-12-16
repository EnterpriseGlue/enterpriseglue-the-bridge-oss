import { beforeEach, describe, expect, it, vi } from 'vitest';
import cookieParser from 'cookie-parser';
import { randomUUID } from 'node:crypto';
import { doubleCsrf } from 'csrf-csrf';
import express from 'express';
import request from 'supertest';
import { identityFlowLimiter } from '@enterpriseglue/shared/middleware/rateLimiter.js';
import identityOidcRoute from '../../../../../packages/backend-host/src/modules/auth/routes/identity-oidc.js';
import onboardingRoute from '../../../../../packages/backend-host/src/modules/auth/routes/onboarding.js';
import { buildSignedOidcState, parseSignedOidcState, parseSignedSamlState } from '../../../../../packages/backend-host/src/modules/auth/routes/sso-state.js';
import { generateAccessToken, generateOnboardingToken } from '@enterpriseglue/shared/utils/jwt.js';
import { getTenantDatabaseContext } from '@enterpriseglue/shared/services/tenant-database-context.js';
import { config } from '@enterpriseglue/shared/config/index.js';

const identityProviderService = vi.hoisted(() => ({ getByKey: vi.fn(), getById: vi.fn(), getDirectLoginProviderByKey: vi.fn(), getDirectLoginProviderById: vi.fn(), listEnabledDirectLoginProviders: vi.fn(), listEnabledDirectLoginProvidersForUnauthenticatedLogin: vi.fn() }));
const ssoConnectionService = vi.hoisted(()=>({resolve:vi.fn(async()=>({version:'a'.repeat(64),profile:null,legacy:true}))}));
vi.mock('@enterpriseglue/shared/services/platform-admin/SsoConnectionService.js',()=>({ssoConnectionService}));
const genericOidcService = vi.hoisted(() => ({ createAuthorizationRequest: vi.fn(), exchangeCode: vi.fn(), withCallbackUser: vi.fn(), authenticationAssurance: vi.fn(), verifyBackChannelLogoutToken: vi.fn() }));
const genericSamlService = vi.hoisted(() => ({ createAuthorizationRequest: vi.fn(), validatePostResponse: vi.fn(), extractUserClaims: vi.fn(), authenticationAssurance: vi.fn(), validatePostLogoutRequest: vi.fn(), createLogoutResponse: vi.fn(), validatePostLogoutResponse: vi.fn(), validateRedirectLogoutResponse: vi.fn() }));
const samlAssertionReplayService = vi.hoisted(() => ({ consume: vi.fn() }));
const IdentityProviderAccountLinkRequiredError = vi.hoisted(() => class IdentityProviderAccountLinkRequiredError extends Error {});
const identityProviderProvisioningService = vi.hoisted(() => ({ reconcileOidcLogin: vi.fn(), linkOidcIdentity: vi.fn(), reconcileLdapLogin: vi.fn(), reconcileSamlLogin: vi.fn(), enrollOidcInvitation: vi.fn(), enrollSamlInvitation: vi.fn(), enrollLdapInvitation: vi.fn() }));
const directLdapIdentityService = vi.hoisted(() => ({ authenticate: vi.fn() }));
const authSessionService = vi.hoisted(() => ({ issue: vi.fn() }));
const auditService = vi.hoisted(() => ({ auditFromRequest: vi.fn((_req: unknown, input: unknown) => input), logAudit: vi.fn() }));
const loginMethodService = vi.hoisted(() => ({ get: vi.fn() }));
const recordLoginExperienceMetric = vi.hoisted(() => vi.fn());
const identityProviderRepository = vi.hoisted(() => ({ findOne: vi.fn(), find: vi.fn(), update: vi.fn() }));
const refreshTokenRepository = vi.hoisted(() => ({ findOneBy: vi.fn(), update: vi.fn() }));
const externalIdentityRepository = vi.hoisted(() => ({ find: vi.fn(), findOneBy: vi.fn() }));
const cloudEmailSignupRepository = vi.hoisted(() => ({ findOneBy: vi.fn(), insert: vi.fn(), update: vi.fn(), delete: vi.fn() }));
const sendVerificationEmail = vi.hoisted(() => vi.fn());
const userRepository = vi.hoisted(() => ({ findOneBy: vi.fn() }));
const tenantService = vi.hoisted(() => ({
  getById: vi.fn(),
  getBySlug: vi.fn(),
  getByHostname: vi.fn(),
  ensureSsoMember: vi.fn(),
  hasMembership: vi.fn(),
}));

vi.mock('@enterpriseglue/shared/services/platform-admin/IdentityProviderService.js', () => ({ identityProviderService }));
vi.mock('@enterpriseglue/shared/services/platform-admin/LoginMethodService.js', () => ({ loginMethodService }));
vi.mock('@enterpriseglue/shared/services/platform-admin/GenericOidcService.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('@enterpriseglue/shared/services/platform-admin/GenericOidcService.js')>(),
  genericOidcService,
}));
vi.mock('@enterpriseglue/shared/services/platform-admin/GenericSamlService.js', () => ({ genericSamlService }));
vi.mock('@enterpriseglue/shared/services/platform-admin/SamlAssertionReplayService.js', () => ({ samlAssertionReplayService }));
vi.mock('@enterpriseglue/shared/services/platform-admin/IdentityProviderProvisioningService.js', () => ({ IdentityProviderAccountLinkRequiredError, identityProviderProvisioningService }));
vi.mock('@enterpriseglue/shared/services/platform-admin/DirectLdapIdentityService.js', () => ({ directLdapIdentityService }));
vi.mock('@enterpriseglue/shared/services/AuthSessionService.js', () => ({ authSessionService }));
vi.mock('@enterpriseglue/shared/services/email/auth.js', () => ({ sendVerificationEmail }));
vi.mock('@enterpriseglue/shared/services/platform-admin/TenantService.js', () => ({ tenantService }));
vi.mock('@enterpriseglue/shared/services/platform-admin/PlatformAdministratorMembershipService.js', () => ({
  getActivePlatformAdministratorUserIds: vi.fn().mockResolvedValue(new Set()),
  isCloudEmailLinkAccount: vi.fn().mockResolvedValue(false),
}));
vi.mock('@enterpriseglue/shared/services/audit.js', () => ({ AuditActions: { LOGIN_SUCCESS: 'auth.login.success', LOGIN_FAILED: 'auth.login.failed' }, ...auditService }));
vi.mock('@enterpriseglue/shared/auth/login-experience-metrics.js', () => ({ recordLoginExperienceMetric }));
vi.mock('@enterpriseglue/shared/db/data-source.js', () => ({ getDataSource: vi.fn(async () => ({
  getRepository: (entity: { name?: string }) => entity?.name === 'User'
    ? userRepository
    : entity?.name === 'IdentityProvider'
      ? identityProviderRepository
      : entity?.name === 'ExternalIdentity'
        ? externalIdentityRepository
        : entity?.name === 'CloudEmailSignup'
          ? cloudEmailSignupRepository
          : entity?.name === 'CloudPasskey' ? { findOne: async () => ({ id: 'key' }) }
          : refreshTokenRepository,
  transaction: async (work: any) => work({ getRepository: (entity: { name?: string }) => entity?.name === 'IdentityProvider' ? identityProviderRepository : refreshTokenRepository }),
})) }));

const provider = {
  id: 'provider-1', tenantId: null, key: 'identity.oidc.main', protocol: 'oidc', isEnabled: true,
  updatedAt: 1234,
  authenticationMode: 'direct', configurationJson: JSON.stringify({ issuerUrl: 'https://issuer.example.test', clientId: 'client', callbackUrl: 'https://app.example.test/api/auth/identity/callback', scopes: ['openid'] }),
};

describe('provider-neutral OIDC routes', () => {
  let app: express.Application;
  beforeEach(() => {
    vi.clearAllMocks();
    ssoConnectionService.resolve.mockResolvedValue({version:'a'.repeat(64),profile:null,legacy:true});
    identityProviderService.getByKey.mockResolvedValue(provider);
    identityProviderService.getById.mockResolvedValue(provider);
    identityProviderService.getDirectLoginProviderByKey.mockResolvedValue(provider);
    identityProviderService.getDirectLoginProviderById.mockResolvedValue(provider);
    identityProviderService.listEnabledDirectLoginProviders.mockResolvedValue([provider]);
    identityProviderService.listEnabledDirectLoginProvidersForUnauthenticatedLogin.mockResolvedValue([provider]);
    loginMethodService.get.mockResolvedValue({
      localPassword: { enabled: false },
      providerSelection: 'chooser',
      autoRedirectProviderId: null,
      providers: [{ id: 'provider-1', key: 'identity.oidc.main', displayName: 'Corporate identity', organization: 'Example', protocol: 'oidc', loginMethod: 'redirect', preferred: true, loginDomains: ['example.test'] }],
      configurationStatus: 'ready',
    });
    genericOidcService.createAuthorizationRequest.mockResolvedValue({ url: 'https://issuer.example.test/authorize', codeVerifier: 'verifier' });
    genericOidcService.exchangeCode.mockResolvedValue({ sub: 'subject-1', email: 'person@example.test', nonce: 'nonce' });
    genericOidcService.withCallbackUser.mockImplementation((_configuration, claims) => claims);
    genericOidcService.authenticationAssurance.mockReturnValue({ mfaVerified: false });
    genericOidcService.verifyBackChannelLogoutToken.mockResolvedValue({ sub: 'subject-1', sid: 'session-1', events: {} });
    identityProviderProvisioningService.reconcileOidcLogin.mockResolvedValue({ id: 'user-1', email: 'person@example.test', isActive: true, authSessionVersion: 7 });
    identityProviderProvisioningService.linkOidcIdentity.mockResolvedValue({ id: 'user-1', email: 'person@example.test', isActive: true, authSessionVersion: 7 });
    identityProviderProvisioningService.reconcileLdapLogin.mockResolvedValue({ id: 'user-1', email: 'person@example.test', isActive: true, authSessionVersion: 7 });
    identityProviderProvisioningService.reconcileSamlLogin.mockResolvedValue({ id: 'user-1', email: 'person@example.test', isActive: true, authSessionVersion: 7 });
    const enrolled = { user: { id: 'pending-user', email: 'person@example.test', isActive: true, authSessionVersion: 1 },
      session: { accessToken: 'enrolled-access', refreshToken: 'enrolled-refresh', expiresIn: 900, tenantId: 'tenant-default' } };
    identityProviderProvisioningService.enrollOidcInvitation.mockResolvedValue(enrolled);
    identityProviderProvisioningService.enrollSamlInvitation.mockResolvedValue(enrolled);
    identityProviderProvisioningService.enrollLdapInvitation.mockResolvedValue(enrolled);
    userRepository.findOneBy.mockResolvedValue({ id: 'pending-user', isActive: true, authSessionVersion: 0 });
    directLdapIdentityService.authenticate.mockResolvedValue({ subjectId: 'ldap-user-1', email: 'person@example.test', displayName: 'Person', firstName: 'Person', lastName: 'Example', groups: ['ops'] });
    genericSamlService.createAuthorizationRequest.mockResolvedValue({ url: 'https://idp.example.test/sso?SAMLRequest=request', entryPoint: 'https://idp.example.test/sso' });
    genericSamlService.validatePostResponse.mockResolvedValue({ nameID: 'person@example.test', groups: ['ops'] });
    genericSamlService.extractUserClaims.mockReturnValue({ subjectId: 'subject-1', email: 'person@example.test', displayName: 'Person', firstName: 'Person', lastName: 'Example', directoryTenantId: null, claims: { sub: 'subject-1', email: 'person@example.test', groups: ['ops'] } });
    genericSamlService.authenticationAssurance.mockReturnValue({ mfaVerified: false, authnContext: [] });
    genericSamlService.validatePostLogoutRequest.mockResolvedValue({ nameID: 'subject-1', sessionIndex: 'session-1', issuer: 'https://issuer.example.test', ID: '_logout-request' });
    genericSamlService.createLogoutResponse.mockResolvedValue('https://issuer.example.test/slo?SAMLResponse=response');
    genericSamlService.validatePostLogoutResponse.mockResolvedValue(undefined);
    genericSamlService.validateRedirectLogoutResponse.mockResolvedValue(undefined);
    samlAssertionReplayService.consume.mockResolvedValue(undefined);
    authSessionService.issue.mockResolvedValue({ accessToken: 'access', refreshToken: 'refresh', expiresIn: 900, tenantId: 'tenant-default' });
    identityProviderRepository.findOne.mockResolvedValue(provider);
    identityProviderRepository.find.mockResolvedValue([]);
    identityProviderRepository.update.mockResolvedValue({ affected: 1 });
    refreshTokenRepository.update.mockResolvedValue({ affected: 1 });
    refreshTokenRepository.findOneBy.mockResolvedValue({ deviceInfo: null });
    externalIdentityRepository.find.mockResolvedValue([]);
    tenantService.getById.mockResolvedValue({ id: 'tenant-default', slug: 'default', status: 'active', placementKey: 'shard-a', placementEpoch: 1 });
    tenantService.getBySlug.mockResolvedValue({ id: 'tenant-default', slug: 'default', status: 'active', placementKey: 'shard-a', placementEpoch: 1 });
    tenantService.getByHostname.mockResolvedValue(null);
    tenantService.ensureSsoMember.mockResolvedValue(undefined);
    tenantService.hasMembership.mockResolvedValue(true);
    app = express();
    app.use(express.json());
    app.use(express.urlencoded({ extended: false }));
    app.use(cookieParser());
    // Match the production cookie-session boundary. Protocol state/correlation
    // cookies alone are not access cookies. Form-post OIDC callbacks bypass SPA
    // CSRF because they enforce their own signed state and browser-cookie proof.
    const csrfSecret = randomUUID();
    const skipCsrfProtection = (req: express.Request) => {
      if (['/api/auth/login', '/api/auth/refresh', '/api/csrf-token'].includes(req.path)) return true;
      if (req.method === 'POST' && /^\/api\/(?:t\/[^/]+\/)?auth\/identity\/callback$/.test(req.path)) return true;
      const hasBearer = typeof req.headers.authorization === 'string' && req.headers.authorization.startsWith('Bearer ');
      return hasBearer || !req.cookies?.accessToken;
    };
    const { doubleCsrfProtection, generateCsrfToken } = doubleCsrf({
      getSecret: () => csrfSecret,
      getSessionIdentifier: (req) => req.res?.locals.xsrfSessionIdentifier ?? req.cookies?.refreshToken ?? req.cookies?.accessToken ?? req.ip ?? '',
      cookieName: 'XSRF-TOKEN',
      cookieOptions: { httpOnly: false, secure: false, sameSite: 'lax', path: '/' },
      getCsrfTokenFromRequest: (req) => req.headers['x-xsrf-token'] as string,
      skipCsrfProtection,
    });
    app.use((req, res, next) => {
      // Fail closed on a missing double-submit cookie. Keep the full library
      // check for the HMAC, header, and session binding on every admitted request.
      if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && !skipCsrfProtection(req)
        && req.cookies?.['XSRF-TOKEN'] === undefined) {
        res.status(403).json({ error: 'CSRF cookie required' });
        return;
      }
      doubleCsrfProtection(req, res, next);
    });
    app.get('/api/csrf-token', (req, res) => res.json({ csrfToken: generateCsrfToken(req, res) }));
    app.use(identityOidcRoute);
    app.use(onboardingRoute);
    app.use((error: any, _req: any, res: any, _next: any) => res.status(error.statusCode || 500).json({ error: error.message }));
  });

  it('starts direct OIDC only after binding the selected provider into state and PKCE cookies', async () => {
    const response = await request(app).get('/api/auth/identity/identity.oidc.main/start').redirects(0);
    expect(response.status).toBe(302);
    expect(response.headers.location).toBe('https://issuer.example.test/authorize');
    expect(genericOidcService.createAuthorizationRequest).toHaveBeenCalledWith(
      expect.any(Object), expect.any(String), expect.any(String), {tenantId:null,expectedVersion:'a'.repeat(64)},
    );
    const setCookie = response.headers['set-cookie'];
    const cookies = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
    expect(cookies.join(';')).toContain('identity_oidc_state=');
    expect(cookies.join(';')).toContain('identity_oidc_verifier=verifier');
  });

  it('rejects a signed callback after its SSO connection changes before exchanging the code',async()=>{
    const browser=request.agent(app);
    await browser.get('/api/auth/identity/identity.oidc.main/start').redirects(0);
    const state=genericOidcService.createAuthorizationRequest.mock.calls[0][1];
    expect(parseSignedOidcState(state)?.ssoConnectionVersion).toBe('a'.repeat(64));
    ssoConnectionService.resolve.mockResolvedValue({version:'b'.repeat(64),profile:null,legacy:false});
    const callback=await browser.get('/api/auth/identity/callback').query({state,code:'old-code'}).redirects(0);
    expect(callback.status).toBe(401);expect(callback.body.error).toContain('SSO connection changed');expect(genericOidcService.exchangeCode).not.toHaveBeenCalled();expect(authSessionService.issue).not.toHaveBeenCalled();
  });

  it.each(['/cloud/onboarding', '/documentation/access'])('admits a global account provider and returns to %s without tenant membership', async (returnTo) => {
    const originalMode = config.tenancyMode;
    const originalCloudIdentity = config.cloudAccountIdentityEnabled;
    const originalCloudRequired = config.tenancyCloudRequired;
    config.tenancyMode = 'pooled';
    config.tenancyCloudRequired = true;
    config.cloudAccountIdentityEnabled = true;
    authSessionService.issue.mockResolvedValueOnce({ accessToken: 'access', refreshToken: 'refresh', expiresIn: 900, tenantId: null });
    try {
      const listed = await request(app).get('/api/auth/cloud-signup/providers');
      expect(listed.status).toBe(200);
      expect(listed.body).toEqual([{ id: provider.id, displayName: provider.key, protocol: 'oidc' }]);
      expect(JSON.stringify(listed.body)).not.toContain('configurationJson');

      const started = await request(app).get(`/api/auth/cloud-signup/providers/provider-1/start?returnTo=${encodeURIComponent(returnTo)}`).redirects(0);
      expect(started.status).toBe(302);
      expect(identityProviderService.getDirectLoginProviderById).toHaveBeenCalledWith(provider.id, null);
      const authorizationCalls = genericOidcService.createAuthorizationRequest.mock.calls;
      const state = authorizationCalls[authorizationCalls.length - 1]?.[1];
      expect(parseSignedOidcState(state)).toMatchObject({ providerId: provider.id, returnTo });
      const cookies = (started.headers['set-cookie'] as unknown as string[]).map((cookie) => cookie.split(';')[0]);
      const completed = await request(app).get(`/api/auth/identity/callback?code=code&state=${encodeURIComponent(state)}`).set('Cookie', cookies).redirects(0);
      expect(completed.status).toBe(302);
      expect(completed.headers.location).toBe(`${config.frontendUrl.replace(/\/$/, '')}${returnTo}`);
      expect(tenantService.ensureSsoMember).not.toHaveBeenCalled();
      expect(authSessionService.issue).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'user-1' }),
        expect.objectContaining({
          identityProviderId: provider.id,
          authenticationMethod: 'oidc',
          sessionClass: 'cloud_account',
        }),
      );
    } finally {
      config.tenancyMode = originalMode;
      config.tenancyCloudRequired = originalCloudRequired;
      config.cloudAccountIdentityEnabled = originalCloudIdentity;
    }
  });

  it('allows only the exact organization-login return path for a global Cloud provider', async () => {
    const originalCloudIdentity = config.cloudAccountIdentityEnabled;
    config.cloudAccountIdentityEnabled = true;
    try {
      const started = await request(app).get('/api/auth/cloud-signup/providers/provider-1/start?returnTo=%2Flogin').redirects(0);
      expect(started.status).toBe(302);
      const calls = genericOidcService.createAuthorizationRequest.mock.calls;
      expect(parseSignedOidcState(calls[calls.length - 1]?.[1])).toMatchObject({ providerId: provider.id, returnTo: '/login' });
      for (const query of ['returnTo=%2Flogin%2F', 'returnTo=%2Flogin%3Fnext%3D%2Fadmin', 'returnTo=%2Flogin&tenantId=other']) {
        expect((await request(app).get(`/api/auth/cloud-signup/providers/provider-1/start?${query}`)).status).toBe(400);
      }
    } finally { config.cloudAccountIdentityEnabled = originalCloudIdentity; }
  });

  it.each([['organizations',false],['common',false],['organizations',true]] as const)(
    'verifies a first Microsoft %s login by email (existing account %s)', async (authority, existing) => {
    const original = {
      tenancyMode: config.tenancyMode,
      tenancyCloudRequired: config.tenancyCloudRequired,
      cloudAccountIdentityEnabled: config.cloudAccountIdentityEnabled,
    };
    Object.assign(config, { tenancyMode: 'pooled', tenancyCloudRequired: true, cloudAccountIdentityEnabled: true });
    const microsoft = {
      ...provider,
      key: 'cloud-signup-microsoft',
      configurationJson: JSON.stringify({
        ...JSON.parse(provider.configurationJson),
        issuerUrl: `https://login.microsoftonline.com/${authority}/v2.0`,
      }),
    };
    const directory = randomUUID();
    const verifiedEmail = 'verified@example.test';
    identityProviderService.getByKey.mockResolvedValue(microsoft);
    identityProviderService.getDirectLoginProviderById.mockResolvedValue(microsoft);
    identityProviderRepository.findOne.mockResolvedValue(microsoft);
    genericOidcService.exchangeCode.mockResolvedValue({
      sub: 'subject-1', tid: directory, email: 'mutable@example.test', email_verified: true,
    });
    externalIdentityRepository.findOneBy.mockResolvedValueOnce(null).mockResolvedValueOnce({
      emailHint: verifiedEmail, directoryTenantId: directory,
    }).mockResolvedValueOnce({
      emailHint: verifiedEmail, directoryTenantId: randomUUID(),
    });
    cloudEmailSignupRepository.update.mockResolvedValue({ affected: 1 });
    cloudEmailSignupRepository.delete.mockResolvedValue({ affected: 1 });
    sendVerificationEmail.mockResolvedValue({ success: true });
    const emailRoute = '/api/auth/cloud-signup/microsoft/email';
    const cookiesOf = (response: { headers: Record<string, unknown> }) =>
      (response.headers['set-cookie'] as string[]).map((cookie) => cookie.split(';')[0]);
    const signIn = async () => {
      const start = await request(app).get(`/api/auth/cloud-signup/providers/${provider.id}/start`)
        .query({ returnTo: '/login' }).redirects(0);
      expect(start.status).toBe(302);
      const state = genericOidcService.createAuthorizationRequest.mock.lastCall?.[1];
      return request(app).get('/api/auth/identity/callback').query({ code: 'code', state })
        .set('Cookie', cookiesOf(start)).redirects(0);
    };

    try {
      const first = await signIn();
      expect(first.status).toBe(302);
      expect(new URL(first.headers.location).pathname).toBe('/signup/microsoft/email');
      expect(identityProviderProvisioningService.reconcileOidcLogin).not.toHaveBeenCalled();
      expect(authSessionService.issue).not.toHaveBeenCalled();
      const [browserCookie] = cookiesOf(first).filter((cookie) => cookie.startsWith('cloud_microsoft_signup='));
      expect(browserCookie).toBeDefined();
      const [pending] = cloudEmailSignupRepository.insert.mock.lastCall!;
      cloudEmailSignupRepository.findOneBy.mockResolvedValue(pending);

      const sent = await request(app).post(emailRoute + '/request').set('Cookie', browserCookie).send({ email: verifiedEmail });
      expect(sent.status).toBe(202);
      const [delivery] = sendVerificationEmail.mock.lastCall!;
      expect(delivery.to).toBe(verifiedEmail);
      expect(delivery.purpose).toBe('cloud-microsoft');
      const [, updated] = cloudEmailSignupRepository.update.mock.lastCall!;
      cloudEmailSignupRepository.findOneBy.mockResolvedValue({ ...pending, ...updated });
      const link = new URL(delivery.verificationUrl);
      const unbound = await request(app).get(link.pathname + link.search).redirects(0);
      expect(unbound.status).toBe(401);
      const wrongBrowser = await request(app).get(link.pathname + link.search).set('Accept', 'text/html').redirects(0);
      expect(wrongBrowser.status).toBe(302);
      expect(wrongBrowser.headers.location).toBe(new URL('/signup/microsoft/email?invalid=1', link).href);
      expect(wrongBrowser.headers['set-cookie']).toBeUndefined();
      expect(wrongBrowser.headers['referrer-policy']).toBe('no-referrer');
      expect(wrongBrowser.headers['cache-control']).toBe('no-store');
      expect(authSessionService.issue).not.toHaveBeenCalled();
      const opened = await request(app).get(link.pathname + link.search).set('Cookie', browserCookie).redirects(0);
      expect(opened.status).toBe(302);
      const flow = new URL(first.headers.location).searchParams.get('flow');
      expect(flow).toMatch(/^[a-f0-9-]{36}$/);
      expect(new URL(opened.headers.location).searchParams.get('flow')).toBe(flow);
      expect(opened.headers.location).not.toContain(verifiedEmail);
      expect(opened.headers.location).not.toContain(link.searchParams.get('token'));
      const [mailCookie] = cookiesOf(opened);
      if (existing) {
        identityProviderProvisioningService.reconcileOidcLogin.mockRejectedValueOnce(new IdentityProviderAccountLinkRequiredError());
        userRepository.findOneBy.mockResolvedValueOnce({id:'member',email:verifiedEmail,isActive:true});
        const conflict = await request(app).post(emailRoute + '/complete').set('Cookie', [browserCookie, mailCookie]);
        expect(conflict.status).toBe(409);
        expect(conflict.body).toEqual({error:'Confirm your existing account', providerId:microsoft.id,email:false,passkey:true});
        expect(cookiesOf(conflict).some(cookie => cookie.startsWith('identity_link_constraint='))).toBe(true);
        expect(authSessionService.issue).not.toHaveBeenCalled();
        expect(identityProviderProvisioningService.linkOidcIdentity).not.toHaveBeenCalled();
        cloudEmailSignupRepository.delete.mockResolvedValueOnce({affected:0});
        const replay = await request(app).post(emailRoute + '/complete').set('Cookie', [browserCookie, mailCookie]);
        expect(replay.status).toBe(401);
        expect(authSessionService.issue).not.toHaveBeenCalled();

        // Sign in independently through the original account before connecting.
        const member = {id:'member',email:verifiedEmail,isActive:true,isEmailVerified:true,authSessionVersion:7};
        const sessionId = randomUUID();
        const signedIn = 'accessToken=' + generateAccessToken(member,{sessionId,sessionClass:'cloud_account',authenticationMethod:'passkey',mfaVerified:true});
        userRepository.findOneBy.mockResolvedValue(member);
        refreshTokenRepository.findOneBy.mockResolvedValue({deviceInfo:JSON.stringify({sessionClass:'cloud_account',authenticatedAt:Date.now()})});
        const csrf = await request(app).get('/api/csrf-token').set('Cookie',signedIn);
        const restriction = cookiesOf(conflict).find(c => c.startsWith('identity_link_constraint='))!;
        const connect = async (sub: string, tid: string) => {
          const start = await request(app).post('/api/auth/me/identity-providers/' + microsoft.id + '/link')
            .set('Origin',new URL(config.frontendUrl).origin).set('Cookie',[signedIn,restriction,...cookiesOf(csrf)])
            .set('x-xsrf-token',csrf.body.csrfToken).send({confirm:true});
          expect(start.status).toBe(200);
          const state = genericOidcService.createAuthorizationRequest.mock.lastCall?.[1];
          expect(parseSignedOidcState(state)?.accountLink?.subjectConstraint).toBeDefined();
          genericOidcService.exchangeCode.mockResolvedValueOnce({sub,tid,email:verifiedEmail});
          return request(app).get('/api/auth/identity/callback').query({state,code:'reauth'})
            .set('Cookie',[signedIn,...cookiesOf(start)]).redirects(0);
        };
        expect((await connect('different',directory)).headers.location).toContain('linkError=1');
        expect((await connect('subject-1',randomUUID())).headers.location).toContain('linkError=1');
        expect(identityProviderProvisioningService.linkOidcIdentity).not.toHaveBeenCalled();
        expect((await connect('subject-1',directory)).headers.location).toContain('linked=1');
        expect(identityProviderProvisioningService.linkOidcIdentity).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({id:microsoft.id}),expect.objectContaining({sub:'subject-1',tid:directory}),
          {userId:member.id,tenantId:null});
        expect(authSessionService.issue).not.toHaveBeenCalled();
        return;
      }
      const completed = await request(app).post(emailRoute + '/complete').set('Cookie', [browserCookie, mailCookie]);
      expect(completed.status).toBe(200);
      expect(completed.body).toEqual({ destination: '/login' });
      expect(identityProviderProvisioningService.reconcileOidcLogin).toHaveBeenLastCalledWith(microsoft, {
        sub: 'subject-1', tid: directory, email: verifiedEmail, email_verified: true,
      });

      const returning = await signIn();
      expect(returning.status).toBe(302);
      expect(new URL(returning.headers.location).pathname).toBe('/login');
      expect(identityProviderProvisioningService.reconcileOidcLogin).toHaveBeenLastCalledWith(microsoft,
        expect.objectContaining({ sub: 'subject-1', tid: directory, email: verifiedEmail, email_verified: false }));
      expect(authSessionService.issue).toHaveBeenCalledTimes(2);
      expect(authSessionService.issue).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'user-1' }),
        expect.objectContaining({ sessionClass: 'cloud_account', identityProviderId: provider.id }));
      expect(cloudEmailSignupRepository.insert).toHaveBeenCalledTimes(1);
      expect(tenantService.ensureSsoMember).not.toHaveBeenCalled();

      const wrongDirectory = await signIn();
      expect(wrongDirectory.status).toBe(401);
      expect(authSessionService.issue).toHaveBeenCalledTimes(2);
    } finally {
      Object.assign(config, original);
    }
  });

  it('keeps Cloud account provider discovery disabled by default', async () => {
    const originalCloudIdentity = config.cloudAccountIdentityEnabled;
    config.cloudAccountIdentityEnabled = false;
    try {
      expect((await request(app).get('/api/auth/cloud-signup/providers')).status).toBe(404);
      expect((await request(app).get('/api/auth/cloud-signup/providers/provider-1/start')).status).toBe(404);
      expect(identityProviderService.listEnabledDirectLoginProvidersForUnauthenticatedLogin).not.toHaveBeenCalled();
      expect(identityProviderService.listEnabledDirectLoginProviders).not.toHaveBeenCalled();
    } finally { config.cloudAccountIdentityEnabled = originalCloudIdentity; }
  });

  it('discovers global Cloud providers even when ordinary login shadows their key', async () => {
    const originalCloudIdentity = config.cloudAccountIdentityEnabled;
    config.cloudAccountIdentityEnabled = true;
    const tenantProvider = { ...provider, id: 'tenant-provider', tenantId: 'tenant-default' };
    identityProviderService.listEnabledDirectLoginProvidersForUnauthenticatedLogin.mockResolvedValue([tenantProvider]);
    identityProviderService.listEnabledDirectLoginProviders.mockResolvedValue([provider]);
    try {
      const response = await request(app).get('/api/auth/cloud-signup/providers');
      expect(response.status).toBe(200);
      expect(response.body).toEqual([{ id: provider.id, displayName: provider.key, protocol: 'oidc' }]);
      expect(identityProviderService.listEnabledDirectLoginProviders).toHaveBeenCalledWith(null);
      expect(identityProviderService.listEnabledDirectLoginProvidersForUnauthenticatedLogin).not.toHaveBeenCalled();
    } finally { config.cloudAccountIdentityEnabled = originalCloudIdentity; }
  });

  it('rejects tenant providers and unapproved return paths at Cloud signup entry', async () => {
    const originalCloudIdentity = config.cloudAccountIdentityEnabled;
    config.cloudAccountIdentityEnabled = true;
    try {
      identityProviderService.getDirectLoginProviderById.mockResolvedValue({ ...provider, tenantId: 'tenant-a' });
      expect((await request(app).get('/api/auth/cloud-signup/providers/provider-1/start?returnTo=%2Fcloud%2Fonboarding')).status).toBe(404);
      for (const query of ['returnTo=https%3A%2F%2Fevil.invalid', 'returnTo=%2Fcloud%2Fonboarding&tenantId=tenant-a', '']) {
        expect((await request(app).get(`/api/auth/cloud-signup/providers/provider-1/start?${query}`)).status).toBe(400);
      }
      expect(genericOidcService.createAuthorizationRequest).not.toHaveBeenCalled();
    } finally { config.cloudAccountIdentityEnabled = originalCloudIdentity; }
  });

  it('uses cross-site-capable state cookies for an HTTPS OIDC form-post flow', async () => {
    const originalFrontendUrl = config.frontendUrl;
    config.frontendUrl = 'https://app.example.test';
    genericOidcService.createAuthorizationRequest.mockResolvedValueOnce({
      url: 'https://appleid.apple.com/auth/authorize', codeVerifier: 'verifier', responseMode: 'form_post',
    });
    try {
      const response = await request(app).get('/api/auth/identity/identity.oidc.main/start').redirects(0);
      const cookies = Array.isArray(response.headers['set-cookie']) ? response.headers['set-cookie'] : [response.headers['set-cookie']];
      expect(cookies.join(';')).toContain('SameSite=None');
      expect(cookies.join(';')).toContain('Secure');
    } finally {
      config.frontendUrl = originalFrontendUrl;
    }
  });

  const enrollment = { invitationId: 'invite-1', userId: 'pending-user', tenantId: 'tenant-default', tenantSlug: 'default', authSessionVersion: 0 as const };
  const onboardingCookie = (overrides = {}) => `onboardingToken=${generateOnboardingToken({ ...enrollment, ...overrides })}`;
  function expectNoOutsideEnrollmentWrites() {
    expect(authSessionService.issue).not.toHaveBeenCalled();
    expect(tenantService.ensureSsoMember).not.toHaveBeenCalled();
    expect(identityProviderProvisioningService.reconcileOidcLogin).not.toHaveBeenCalled();
    expect(identityProviderProvisioningService.reconcileSamlLogin).not.toHaveBeenCalled();
    expect(identityProviderProvisioningService.reconcileLdapLogin).not.toHaveBeenCalled();
  }
  function expectEnrollmentCookies(response: request.Response) {
    const cookies = response.headers['set-cookie'] as unknown as string[];
    expect(cookies).toEqual(expect.arrayContaining([expect.stringContaining('accessToken=enrolled-access'),
      expect.stringContaining('refreshToken=enrolled-refresh'), expect.stringContaining('onboardingToken=;')]));
    expect(cookies.filter((cookie) => cookie.startsWith('accessToken='))).toHaveLength(1);
  }

  it.each(['missing', 'missing-cookie', 'mismatched', 'foreign-session'])('rejects %s CSRF proof before cookie-authenticated enrollment', async (proof) => {
    const browserCookies = ['accessToken=existing-browser-session', onboardingCookie()];
    const tokenResponse = await request(app).get('/api/csrf-token')
      .set('Cookie', proof === 'foreign-session' ? ['accessToken=other-browser-session'] : browserCookies);
    expect(tokenResponse.status).toBe(200);
    const rawCookies = tokenResponse.headers['set-cookie'];
    const csrfCookies = (Array.isArray(rawCookies) ? rawCookies : [rawCookies]).map((cookie) => cookie.split(';')[0]);
    const enrollmentRequest = request(app).post('/api/auth/onboarding/providers/provider-1/login')
      .set('Cookie', [...browserCookies, ...(proof === 'missing-cookie' ? [] : csrfCookies)]);
    if (proof !== 'missing') enrollmentRequest.set('X-XSRF-TOKEN', proof === 'mismatched' ? 'invalid-token' : tokenResponse.body.csrfToken);
    const response = await enrollmentRequest.send({ username: 'person', password: 'directory-password' });
    expect(response.status).toBe(403);
    expect(identityProviderService.getDirectLoginProviderById).not.toHaveBeenCalled();
    expect(directLdapIdentityService.authenticate).not.toHaveBeenCalled();
    expect(identityProviderProvisioningService.enrollLdapInvitation).not.toHaveBeenCalled();
    expectNoOutsideEnrollmentWrites();
  });

  it('accepts a generated session-bound CSRF token before cookie-authenticated LDAP enrollment', async () => {
    identityProviderService.getDirectLoginProviderById.mockResolvedValue({ ...provider, tenantId: enrollment.tenantId, protocol: 'ldap' });
    const browserCookies = ['accessToken=existing-browser-session', onboardingCookie()];
    const tokenResponse = await request(app).get('/api/csrf-token').set('Cookie', browserCookies);
    expect(tokenResponse.status).toBe(200);
    const rawCookies = tokenResponse.headers['set-cookie'];
    const csrfCookies = (Array.isArray(rawCookies) ? rawCookies : [rawCookies]).map((cookie) => cookie.split(';')[0]);
    const response = await request(app).post('/api/auth/onboarding/providers/provider-1/login')
      .set('Cookie', [...browserCookies, ...csrfCookies]).set('X-XSRF-TOKEN', tokenResponse.body.csrfToken)
      .send({ username: 'person', password: 'directory-password' });
    expect(response.status).toBe(200);
    expect(identityProviderProvisioningService.enrollLdapInvitation).toHaveBeenCalledOnce();
    expectEnrollmentCookies(response);
    expectNoOutsideEnrollmentWrites();
  });

  it('returns onboarding login methods only for the verified invitation tenant', async () => {
    const originalMode = config.tenancyMode;
    config.tenancyMode = 'pooled';
    try {
    expect((await request(app).get('/api/auth/onboarding/login-methods?tenantId=foreign')).status).toBe(401);
    expect(loginMethodService.get).not.toHaveBeenCalled();
    const response = await request(app).get('/api/auth/onboarding/login-methods?tenantId=foreign').set('Cookie', onboardingCookie());
    expect(response.status).toBe(200);
    expect(loginMethodService.get).toHaveBeenCalledExactlyOnceWith(enrollment.tenantId);
    expect(response.body).toMatchObject({ localPassword: { enabled: false }, providers: [{ id: 'provider-1' }] });
    expect(response.body.providers[0]).not.toHaveProperty('configurationJson');
    } finally { config.tenancyMode = originalMode; }
  });

  it.each(['/api/auth/onboarding/login-methods', '/api/t/default/auth/onboarding/login-methods'])('preserves single-mode password setup for a current nonzero-version onboarding session through %s', async (path) => {
    const originalMode = config.tenancyMode;
    config.tenancyMode = 'single';
    userRepository.findOneBy.mockResolvedValue({ id: enrollment.userId, isActive: true, authSessionVersion: 4 });
    try {
      const response = await request(app).get(path).set('Cookie', onboardingCookie({ authSessionVersion: 4 }));
      expect(response.status).toBe(200);
      expect(response.body).toEqual({ localPassword: { enabled: true }, providers: [], autoRedirectProviderId: null,
        providerSelection: 'chooser', configurationStatus: 'ready' });
      expect(loginMethodService.get).not.toHaveBeenCalled();
      expectNoOutsideEnrollmentWrites();
    } finally { config.tenancyMode = originalMode; }
  });

  it.each(['login-methods', 'providers/provider-1/start', 'providers/provider-1/login', 'complete-onboarding'])('denies sibling onboarding route before downstream effects (%s)', async (action) => {
    const originalMode = config.tenancyMode;
    config.tenancyMode = 'pooled';
    tenantService.getBySlug.mockResolvedValue({ id: 'beta', slug: 'beta', status: 'active', placementKey: 'shard-b', placementEpoch: 1 });
    try {
      const path = action === 'complete-onboarding' ? '/api/t/beta/auth/complete-onboarding' : `/api/t/beta/auth/onboarding/${action}`;
      const response = await (action.endsWith('/login') || action === 'complete-onboarding' ? request(app).post(path).send({}) : request(app).get(path))
        .set('Cookie', onboardingCookie());
      expect(response.status).toBe(403);
      expect(response.body.error).toContain('routed tenant context');
      expect(identityProviderService.getDirectLoginProviderById).not.toHaveBeenCalled();
      expect(loginMethodService.get).not.toHaveBeenCalled();
      expectNoOutsideEnrollmentWrites();
    } finally { config.tenancyMode = originalMode; }
  });

  it.each(['login-methods', 'providers/provider-1/start', 'providers/provider-1/login', 'complete-onboarding'])('admits the matching canonical onboarding route (%s)', async (action) => {
    const originalMode = config.tenancyMode;
    config.tenancyMode = 'pooled';
    const tenant = { id: enrollment.tenantId, slug: enrollment.tenantSlug, status: 'active', placementKey: 'shard-a', placementEpoch: 1 };
    tenantService.getBySlug.mockResolvedValue(tenant);
    tenantService.getById.mockResolvedValue(tenant);
    identityProviderService.getDirectLoginProviderById.mockResolvedValue({ ...provider, tenantId: tenant.id, protocol: action.endsWith('/login') ? 'ldap' : 'oidc' });
    try {
      const path = action === 'complete-onboarding' ? '/api/t/default/auth/complete-onboarding' : `/api/t/default/auth/onboarding/${action}`;
      const response = await (action.endsWith('/login') ? request(app).post(path).send({ username: 'directory-user', password: 'verified-password' })
        : action === 'complete-onboarding' ? request(app).post(path).send({ firstName: 'Test', lastName: 'User', newPassword: 'lowercaseonly' }) : request(app).get(path))
        .set('Cookie', onboardingCookie()).redirects(0);
      expect(response.status).toBe(action.endsWith('/start') ? 302 : action === 'complete-onboarding' ? 400 : 200);
      if (action === 'complete-onboarding') expect(response.body.error).toMatch(/uppercase/); // Real completion handler rejects the weak password before persistence.
      else if (action === 'login-methods') expect(loginMethodService.get).toHaveBeenCalledWith(tenant.id);
      else expect(identityProviderService.getDirectLoginProviderById).toHaveBeenCalledWith(provider.id, tenant.id);
      expectNoOutsideEnrollmentWrites();
    } finally { config.tenancyMode = originalMode; }
  });

  it.each(['oidc', 'saml'] as const)('completes %s invitation enrollment using only the preissued session and verified evidence', async (protocol) => {
    const selected = { ...provider, tenantId: enrollment.tenantId, protocol };
    identityProviderService.getDirectLoginProviderById.mockResolvedValue(selected);
    identityProviderService.getByKey.mockResolvedValue(selected);
    genericOidcService.exchangeCode.mockResolvedValue({ sub: 'verified-subject', email: 'person@example.test', email_verified: true, sid: 'verified-sid' });
    genericOidcService.authenticationAssurance.mockReturnValue({ mfaVerified: true });
    genericSamlService.validatePostResponse.mockResolvedValue({ sessionIndex: 'verified-sid', nameIDFormat: 'verified-format' });
    genericSamlService.authenticationAssurance.mockReturnValue({ mfaVerified: true });
    const started = await request(app).get('/api/auth/onboarding/providers/provider-1/start?tenantSlug=foreign&enrollment=ignored')
      .set('Cookie', onboardingCookie()).redirects(0);
    expect(started.status).toBe(302);
    expect(identityProviderService.getDirectLoginProviderById).toHaveBeenCalledWith('provider-1', enrollment.tenantId);
    const state = protocol === 'oidc' ? genericOidcService.createAuthorizationRequest.mock.calls[0][1] : genericSamlService.createAuthorizationRequest.mock.calls[0][1];
    expect((protocol === 'oidc' ? parseSignedOidcState(state) : parseSignedSamlState(state))?.enrollment).toEqual(enrollment);
    // Send only existing protocol correlation cookies: the Strict onboarding
    // cookie is deliberately absent on the cross-site callback.
    const cookies = (started.headers['set-cookie'] as unknown as string[]).map((cookie) => cookie.split(';')[0]);
    const response = protocol === 'oidc'
      ? await request(app).get(`/api/auth/identity/callback?code=verified-code&state=${encodeURIComponent(state)}`).set('Cookie', cookies).redirects(0)
      : await request(app).post('/api/auth/providers/saml/callback').set('Cookie', cookies).type('form').send({ SAMLResponse: 'verified-response', RelayState: state }).redirects(0);
    expect(response.status).toBe(302);
    const enroll = protocol === 'oidc' ? identityProviderProvisioningService.enrollOidcInvitation : identityProviderProvisioningService.enrollSamlInvitation;
    expect(enroll).toHaveBeenCalledExactlyOnceWith(selected, expect.any(Object), enrollment, expect.objectContaining({ mfaVerified: true,
      federationSession: expect.objectContaining({ subjectId: protocol === 'oidc' ? 'verified-subject' : 'subject-1', sessionId: 'verified-sid' }) }));
    if (protocol === 'saml') {
      expect(enroll.mock.calls[0][3].federationSession.nameIdFormat).toBe('verified-format');
      expect(samlAssertionReplayService.consume.mock.invocationCallOrder[0]).toBeLessThan(enroll.mock.invocationCallOrder[0]);
    }
    expectEnrollmentCookies(response); expectNoOutsideEnrollmentWrites();
  });

  it('enrolls LDAP only after directory authentication with server-derived invitation and no claimed MFA', async () => {
    const selected = { ...provider, tenantId: enrollment.tenantId, protocol: 'ldap' };
    identityProviderService.getDirectLoginProviderById.mockResolvedValue(selected);
    const response = await request(app).post('/api/auth/onboarding/providers/provider-1/login').set('Cookie', onboardingCookie())
      .send({ username: 'person', password: 'directory-password' });
    expect(response.status).toBe(200);
    expect(identityProviderProvisioningService.enrollLdapInvitation).toHaveBeenCalledWith(selected,
      expect.objectContaining({ subjectId: 'ldap-user-1' }), enrollment,
      expect.objectContaining({ mfaVerified: false, federationSession: { subjectId: 'ldap-user-1' } }));
    expect(directLdapIdentityService.authenticate.mock.invocationCallOrder[0]).toBeLessThan(identityProviderProvisioningService.enrollLdapInvitation.mock.invocationCallOrder[0]);
    expectEnrollmentCookies(response); expectNoOutsideEnrollmentWrites();
  });

  it.each(['start', 'login'])('rejects missing onboarding authority before %s provider lookup', async (action) => {
    const path = `/api/auth/onboarding/providers/provider-1/${action}`;
    const response = action === 'start' ? await request(app).get(path) : await request(app).post(path).send({ username: 'person', password: 'secret' });
    expect(response.status).toBe(401);
    expect(identityProviderService.getDirectLoginProviderById).not.toHaveBeenCalled();
    expectNoOutsideEnrollmentWrites();
  });

  it.each([{ tenantId: 'foreign' }, { id: 'foreign' }, { isEnabled: false }, { authenticationMode: 'claims_only' }])('rejects mismatched or ineligible onboarding provider (%j)', async (change) => {
    identityProviderService.getDirectLoginProviderById.mockResolvedValue({ ...provider, tenantId: enrollment.tenantId, ...change });
    const response = await request(app).get('/api/auth/onboarding/providers/provider-1/start').set('Cookie', onboardingCookie());
    expect(response.status).toBe(404);
    expect(genericOidcService.createAuthorizationRequest).not.toHaveBeenCalled();
    expectNoOutsideEnrollmentWrites();
  });

  it('rejects a nonfresh onboarding version even when it matches the current user', async () => {
    userRepository.findOneBy.mockResolvedValue({ id: enrollment.userId, isActive: true, authSessionVersion: 1 });
    const response = await request(app).get('/api/auth/onboarding/providers/provider-1/start').set('Cookie', onboardingCookie({ authSessionVersion: 1 }));
    expect(response.status).toBe(401);
    expect(identityProviderService.getDirectLoginProviderById).not.toHaveBeenCalled();
  });

  it('does not turn a general login query or LDAP body into enrollment authority', async () => {
    await request(app).get(`/api/auth/providers/provider-1/start?enrollment=${encodeURIComponent(JSON.stringify(enrollment))}`).set('Cookie', onboardingCookie());
    expect(parseSignedOidcState(genericOidcService.createAuthorizationRequest.mock.calls[0][1])).not.toHaveProperty('enrollment');
    const response = await request(app).post('/api/auth/onboarding/providers/provider-1/login').set('Cookie', onboardingCookie())
      .send({ username: 'person', password: 'secret', enrollment });
    expect(response.status).toBe(400);
    expect(identityProviderProvisioningService.enrollLdapInvitation).not.toHaveBeenCalled();
  });

  it.each(['oidc', 'saml'] as const)('keeps %s enrollment fail-closed for missing browser correlation and failed transactional enrollment', async (protocol) => {
    const selected = { ...provider, tenantId: enrollment.tenantId, protocol };
    identityProviderService.getDirectLoginProviderById.mockResolvedValue(selected);
    identityProviderService.getByKey.mockResolvedValue(selected);
    const started = await request(app).get('/api/auth/onboarding/providers/provider-1/start').set('Cookie', onboardingCookie());
    expect(started.status).toBe(302);
    const state = protocol === 'oidc' ? genericOidcService.createAuthorizationRequest.mock.calls[0][1] : genericSamlService.createAuthorizationRequest.mock.calls[0][1];
    const enroll = protocol === 'oidc' ? identityProviderProvisioningService.enrollOidcInvitation : identityProviderProvisioningService.enrollSamlInvitation;
    const callback = (cookies: string[]) => protocol === 'oidc'
      ? request(app).get(`/api/auth/identity/callback?code=code&state=${encodeURIComponent(state)}`).set('Cookie', cookies)
      : request(app).post('/api/auth/providers/saml/callback').set('Cookie', cookies).type('form').send({ SAMLResponse: 'verified-response', RelayState: state });
    expect((await callback([])).status).toBe(401);
    expect(enroll).not.toHaveBeenCalled();
    enroll.mockRejectedValue({ statusCode: 409, message: 'Invitation no longer available' });
    const cookies = (started.headers['set-cookie'] as unknown as string[]).map((cookie) => cookie.split(';')[0]);
    const rejected = await callback(cookies);
    expect(rejected.status).toBe(409);
    expect(enroll).toHaveBeenCalledOnce();
    const rejectedCookies = rejected.headers['set-cookie'];
    expect((Array.isArray(rejectedCookies) ? rejectedCookies : rejectedCookies ? [rejectedCookies] : []).join(';')).not.toMatch(/(?:accessToken|refreshToken)=/);
    expectNoOutsideEnrollmentWrites();
  });

  it.each(['oidc', 'saml'] as const)('rejects a replacement provider before %s enrollment authentication', async (protocol) => {
    const selected = { ...provider, tenantId: enrollment.tenantId, protocol };
    identityProviderService.getDirectLoginProviderById.mockResolvedValue(selected);
    const started = await request(app).get('/api/auth/onboarding/providers/provider-1/start').set('Cookie', onboardingCookie());
    const state = protocol === 'oidc' ? genericOidcService.createAuthorizationRequest.mock.calls[0][1] : genericSamlService.createAuthorizationRequest.mock.calls[0][1];
    identityProviderService.getByKey.mockResolvedValue({ ...selected, id: 'replacement-provider' });
    const cookies = (started.headers['set-cookie'] as unknown as string[]).map((cookie) => cookie.split(';')[0]);
    const rejected = protocol === 'oidc'
      ? await request(app).get(`/api/auth/identity/callback?code=code&state=${encodeURIComponent(state)}`).set('Cookie', cookies)
      : await request(app).post('/api/auth/providers/saml/callback').set('Cookie', cookies).type('form').send({ SAMLResponse: 'signed-response', RelayState: state });
    expect(rejected.status).toBe(401);
    expect(genericOidcService.exchangeCode).not.toHaveBeenCalled();
    expect(genericSamlService.validatePostResponse).not.toHaveBeenCalled();
    expect(identityProviderProvisioningService.enrollOidcInvitation).not.toHaveBeenCalled();
    expect(identityProviderProvisioningService.enrollSamlInvitation).not.toHaveBeenCalled();
    expectNoOutsideEnrollmentWrites();
  });

  it('rejects a replayed SAML enrollment before consuming its invitation', async () => {
    const selected = { ...provider, tenantId: enrollment.tenantId, protocol: 'saml' };
    identityProviderService.getDirectLoginProviderById.mockResolvedValue(selected);
    identityProviderService.getByKey.mockResolvedValue(selected);
    const started = await request(app).get('/api/auth/onboarding/providers/provider-1/start').set('Cookie', onboardingCookie());
    const state = genericSamlService.createAuthorizationRequest.mock.calls[0][1];
    samlAssertionReplayService.consume.mockRejectedValue({ statusCode: 401, message: 'Already used' });
    const rejected = await request(app).post('/api/auth/providers/saml/callback')
      .set('Cookie', (started.headers['set-cookie'] as unknown as string[]).map((cookie) => cookie.split(';')[0]))
      .type('form').send({ SAMLResponse: 'replayed', RelayState: state });
    expect(rejected.status).toBe(401);
    expect(identityProviderProvisioningService.enrollSamlInvitation).not.toHaveBeenCalled();
    expectNoOutsideEnrollmentWrites();
  });

  it.each(['directory', 'enrollment'] as const)('does not issue LDAP enrollment cookies after %s failure', async (failure) => {
    identityProviderService.getDirectLoginProviderById.mockResolvedValue({ ...provider, tenantId: enrollment.tenantId, protocol: 'ldap' });
    (failure === 'directory' ? directLdapIdentityService.authenticate : identityProviderProvisioningService.enrollLdapInvitation).mockRejectedValue(new Error('private failure'));
    const response = await request(app).post('/api/auth/onboarding/providers/provider-1/login').set('Cookie', onboardingCookie())
      .send({ username: 'person', password: 'secret' });
    expect(response.status).toBe(401);
    expect(response.body.error).toBe('Invalid directory credentials');
    expect(response.headers['set-cookie']).toBeUndefined();
    if (failure === 'directory') expect(identityProviderProvisioningService.enrollLdapInvitation).not.toHaveBeenCalled();
    expectNoOutsideEnrollmentWrites();
  });

  it('rejects claims-only providers from direct browser login', async () => {
    identityProviderService.getDirectLoginProviderByKey.mockResolvedValue({ ...provider, authenticationMode: 'claims_only' });
    const response = await request(app).get('/api/auth/identity/identity.oidc.main/start');
    expect(response.status).toBe(403);
    expect(genericOidcService.createAuthorizationRequest).not.toHaveBeenCalled();
  });

  it('lists minimal provider-neutral direct-login options without provider configuration', async () => {
    const response = await request(app).get('/api/auth/providers/enabled');
    expect(response.status).toBe(200);
    expect(response.body).toEqual([{ id: 'provider-1', key: 'identity.oidc.main', displayName: 'identity.oidc.main', organization: null, protocol: 'oidc', loginMethod: 'redirect' }]);
    expect(identityProviderService.listEnabledDirectLoginProvidersForUnauthenticatedLogin).toHaveBeenCalledWith();
    expect(identityFlowLimiter).toHaveBeenCalledOnce();
  });

  it('returns the sanitized, policy-resolved login-method contract', async () => {
    const response = await request(app).get('/api/auth/login-methods');

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      localPassword: { enabled: false },
      providerSelection: 'chooser',
      providers: [{ displayName: 'Corporate identity', organization: 'Example', loginDomains: ['example.test'] }],
    });
    expect(response.body.providers[0]).not.toHaveProperty('configurationJson');
    expect(loginMethodService.get).toHaveBeenCalledWith(null);
  });

  it('resolves default-tenant discovery and binds the canonical slug into provider state', async () => {
    const methods = await request(app).get('/api/t/default/auth/login-methods');
    expect(methods.status).toBe(200);
    expect(loginMethodService.get).toHaveBeenCalledWith('tenant-default');

    const start = await request(app).get('/api/t/default/auth/providers/provider-1/start').redirects(0);
    expect(start.status).toBe(302);
    expect(identityProviderService.getDirectLoginProviderById).toHaveBeenCalledWith('provider-1', 'tenant-default');
    const authorizationCalls = genericOidcService.createAuthorizationRequest.mock.calls;
    const encodedState = authorizationCalls[authorizationCalls.length - 1]?.[1];
    const state = parseSignedOidcState(encodedState);
    expect(state).toMatchObject({ tenantSlug: 'default', providerId: 'provider-1' });
  });

  it('does not treat an arbitrary slug as the single OSS tenant', async () => {
    expect((await request(app).get('/api/t/acme/auth/login-methods')).status).toBe(404);
  });

  it('starts OIDC login through the exact provider id', async () => {
    const response = await request(app).get('/api/auth/providers/provider-1/start').redirects(0);
    expect(response.status).toBe(302);
    expect(identityProviderService.getDirectLoginProviderById).toHaveBeenCalledWith('provider-1', null);
    expect(response.headers.location).toBe('https://issuer.example.test/authorize');
    expect(recordLoginExperienceMetric).toHaveBeenCalledWith({ method: 'oidc', event: 'selected' });
  });

  it('lists tenant OIDC providers and their current authenticated link status', async () => {
    const originalMode = config.tenancyMode;
    config.tenancyMode = 'pooled';
    const tenantProvider = { ...provider, tenantId: 'tenant-default', displayName: 'Microsoft', organization: 'EnterpriseGlue' };
    identityProviderService.listEnabledDirectLoginProviders.mockResolvedValueOnce([tenantProvider]);
    externalIdentityRepository.find.mockResolvedValueOnce([{ providerId: tenantProvider.id }]);
    const sessionId = randomUUID();
    const currentUser = { id: 'user-1', email: 'person@example.test', isActive: true, isEmailVerified: true, authSessionVersion: 7 };
    userRepository.findOneBy.mockResolvedValueOnce(currentUser);
    const accessToken = generateAccessToken(currentUser, {
      sessionId, tenantId: 'tenant-default', tenantSlug: 'default', authenticationMethod: 'oidc',
    });
    try {
      const response = await request(app).get('/api/auth/me/identity-providers').set('Cookie', `accessToken=${accessToken}`);
      expect(response.status).toBe(200);
      expect(response.body).toEqual({ providers: [{
        id: tenantProvider.id, displayName: 'Microsoft', organization: 'EnterpriseGlue', protocol: 'oidc', linked: true,
      }] });
      expect(externalIdentityRepository.find).toHaveBeenCalledWith(expect.objectContaining({
        where: expect.objectContaining({ tenantId: 'tenant-default', userId: currentUser.id, status: 'active' }),
      }));
    } finally {
      config.tenancyMode = originalMode;
    }
  });

  it('lists global Cloud OIDC providers for explicit authenticated account linking without exposing configuration', async () => {
    const originalMode = config.tenancyMode;
    const originalCloudIdentity = config.cloudAccountIdentityEnabled;
    config.tenancyMode = 'pooled';
    config.cloudAccountIdentityEnabled = true;
    const globalProvider = {
      ...provider,
      id: 'provider-global',
      key: 'identity.microsoft',
      tenantId: null,
      displayName: 'Microsoft',
      organization: 'EnterpriseGlue',
      configurationJson: JSON.stringify({ clientId: 'must-not-leak', clientSecret: 'must-not-leak' }),
    };
    identityProviderService.listEnabledDirectLoginProviders
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([globalProvider]);
    const sessionId = randomUUID();
    const currentUser = { id: 'user-1', email: 'person@example.test', isActive: true, isEmailVerified: true, authSessionVersion: 7 };
    userRepository.findOneBy.mockResolvedValueOnce(currentUser);
    const accessToken = generateAccessToken(currentUser, {
      sessionId, tenantId: 'tenant-default', tenantSlug: 'default', authenticationMethod: 'local',
    });
    try {
      const response = await request(app).get('/api/auth/me/identity-providers').set('Cookie', `accessToken=${accessToken}`);
      expect(response.status).toBe(200);
      expect(response.body).toEqual({ providers: [{
        id: globalProvider.id, displayName: 'Microsoft', organization: 'EnterpriseGlue', protocol: 'oidc', linked: false,
      }] });
      expect(JSON.stringify(response.body)).not.toContain('must-not-leak');
      expect(externalIdentityRepository.find).not.toHaveBeenCalled();
    } finally {
      config.tenancyMode = originalMode;
      config.cloudAccountIdentityEnabled = originalCloudIdentity;
    }
  });

  it('links only the confirmed global subject to the same recent, verified account without a tenant', async () => {
    const original = { tenancyMode:config.tenancyMode, tenancyCloudRequired:config.tenancyCloudRequired,
      cloudAccountIdentityEnabled:config.cloudAccountIdentityEnabled };
    Object.assign(config,{tenancyMode:'pooled',tenancyCloudRequired:true,cloudAccountIdentityEnabled:true});
    const global = {...provider,id:'id-primary',tenantId:null};
    const user = { id:'user-1',email:'person@example.test',isActive:true,isEmailVerified:true,authSessionVersion:7 };
    const sessionId=randomUUID();
    const cookie = (id:string) => 'accessToken='+generateAccessToken(user,{sessionId:id,sessionClass:'cloud_account',authenticationMethod:'oidc'});
    const browser = cookie(sessionId);
    const origin = new URL(config.frontendUrl).origin;
    const url = '/api/auth/me/identity-providers/id-primary/link';
    const currentSession = {deviceInfo:JSON.stringify({sessionClass:'cloud_account',authenticatedAt:Date.now()})};
    userRepository.findOneBy.mockResolvedValue(user);
    refreshTokenRepository.findOneBy.mockResolvedValue(currentSession);
    identityProviderService.getDirectLoginProviderById.mockResolvedValue(global);
    identityProviderService.getByKey.mockResolvedValue(global);
    identityProviderService.listEnabledDirectLoginProviders.mockResolvedValue([global,{...global,id:'tenant-only',tenantId:'tenant-one'}]);
    try {
      const list=await request(app).get('/api/auth/me/identity-providers').set('Cookie',browser);
      expect(list.status).toBe(200);
      expect(list.body.providers.map((item:{id:string})=>item.id)).toEqual([global.id]);
      refreshTokenRepository.findOneBy.mockResolvedValue({...currentSession,identityProviderId:global.id,providerSubjectId:'subject-1'});
      const current=await request(app).get('/api/auth/me/identity-providers').set('Cookie',browser);
      expect(current.body.providers[0].linked).toBe(true);
      expect(JSON.stringify(current.body)).not.toContain('subject-1');
      refreshTokenRepository.findOneBy.mockResolvedValue(currentSession);
      expect((await request(app).get(url).set('Cookie',browser)).status).toBe(401);
      const csrf=await request(app).get('/api/csrf-token').set('Cookie',browser);
      const cookies=(response: {headers: Record<string,unknown>})=>(response.headers['set-cookie'] as string[]).map(item=>item.split(';')[0]!);
      const confirm=(body:object,from=origin)=>request(app).post(url).set('Origin',from)
        .set('Cookie',[browser,...cookies(csrf)]).set('x-xsrf-token',csrf.body.csrfToken).send(body);
      expect((await request(app).post(url).set('Cookie',browser).set('Origin',origin).send({confirm:true})).status).toBe(403);
      expect((await confirm({confirm:true},'https://other.invalid')).status).toBe(403);
      expect((await confirm({confirm:true,userId:'someone-else'})).status).toBe(400);
      refreshTokenRepository.findOneBy.mockResolvedValueOnce({deviceInfo:JSON.stringify({sessionClass:'cloud_account',authenticatedAt:Date.now()-400000})});
      expect((await confirm({confirm:true})).status).toBe(403);
      identityProviderService.getDirectLoginProviderById.mockResolvedValueOnce({...global,tenantId:'tenant-one'});
      expect((await confirm({confirm:true})).status).toBe(404);
      expect(genericOidcService.createAuthorizationRequest).not.toHaveBeenCalled();
      const started=await confirm({confirm:true});
      expect(started.status).toBe(200);
      expect(new URL(started.body.authorizationUrl).searchParams.get('max_age')).toBe('0');
      const state=genericOidcService.createAuthorizationRequest.mock.lastCall?.[1];
      expect(parseSignedOidcState(state)?.accountLink).toEqual({userId:user.id,sessionId,tenantId:null,authSessionVersion:7});
      expect(identityProviderProvisioningService.linkOidcIdentity).not.toHaveBeenCalled();
      const callback=(access:string)=>request(app).get('/api/auth/identity/callback?code=example&state='+encodeURIComponent(state))
        .set('Cookie',[access,...cookies(started)]).redirects(0);
      await callback(cookie(randomUUID()));
      expect(genericOidcService.exchangeCode).not.toHaveBeenCalled();
      expect(identityProviderProvisioningService.linkOidcIdentity).not.toHaveBeenCalled();
      const cancelled=await request(app).get('/api/auth/identity/callback')
        .query({error:'access_denied',state}).set('Cookie',[browser,...cookies(started)]);
      expect(cancelled.headers.location).toBe(origin+'/documentation/access?view=account&linkError=1');
      expect(identityProviderProvisioningService.linkOidcIdentity).not.toHaveBeenCalled();
      const done=await callback(browser);
      expect(done.headers.location).toBe(origin+'/documentation/access?view=account&linked=1');
      // A prior, verified provider conflict constrains the fresh callback.
      const wrongSubject = 'identity_link_constraint=id-primary:' + (Date.now()+60000) + '.' + 'a'.repeat(64);
      const constrained=await request(app).post(url).set('Origin',origin)
        .set('Cookie',[browser,wrongSubject,...cookies(csrf)]).set('x-xsrf-token',csrf.body.csrfToken).send({confirm:true});
      const constrainedState=genericOidcService.createAuthorizationRequest.mock.lastCall?.[1];
      expect(parseSignedOidcState(constrainedState)?.accountLink?.subjectConstraint).toBeDefined();
      const mismatch=await request(app).get('/api/auth/identity/callback')
        .query({code:'different',state:constrainedState}).set('Cookie',[browser,...cookies(constrained)]);
      expect(mismatch.headers.location).toBe(origin+'/documentation/access?view=account&linkError=1');
      expect(identityProviderProvisioningService.linkOidcIdentity).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({id:global.id,tenantId:null}),expect.objectContaining({sub:'subject-1'}),{userId:user.id,tenantId:null});
      expect(authSessionService.issue).not.toHaveBeenCalled();
      expect(identityProviderProvisioningService.reconcileOidcLogin).not.toHaveBeenCalled();
    } finally { Object.assign(config,original); }
  });

  it('links a global Cloud OIDC subject only from the exact current tenant session', async () => {
    const originalMode = config.tenancyMode;
    const originalCloudIdentity = config.cloudAccountIdentityEnabled;
    config.tenancyMode = 'pooled';
    config.cloudAccountIdentityEnabled = true;
    const globalProvider = { ...provider, id: 'provider-global', key: 'identity.microsoft', tenantId: null };
    identityProviderService.getDirectLoginProviderById.mockResolvedValueOnce(null);
    identityProviderService.getById.mockResolvedValueOnce(globalProvider);
    identityProviderService.getByKey.mockResolvedValueOnce(globalProvider);
    const sessionId = randomUUID();
    const currentUser = { id: 'user-1', email: 'person@example.test', isActive: true, isEmailVerified: true, authSessionVersion: 7 };
    userRepository.findOneBy.mockResolvedValue(currentUser);
    const accessToken = generateAccessToken(currentUser, {
      sessionId, tenantId: 'tenant-default', tenantSlug: 'default', authenticationMethod: 'local',
    });
    try {
      const started = await request(app)
        .get(`/api/auth/me/identity-providers/${globalProvider.id}/link?returnTo=%2Ft%2Fdefault%2F`)
        .set('Cookie', `accessToken=${accessToken}`)
        .redirects(0);
      expect(started.status).toBe(302);
      const authorizationCalls = genericOidcService.createAuthorizationRequest.mock.calls;
      const state = authorizationCalls[authorizationCalls.length - 1]?.[1];
      expect(parseSignedOidcState(state)).toMatchObject({
        providerId: globalProvider.id,
        tenantSlug: 'default',
        accountLink: { userId: currentUser.id, tenantId: 'tenant-default', authSessionVersion: 7, sessionId },
      });
      expect(parseSignedOidcState(state)).not.toHaveProperty('identityProviderTenantId');
      const protocolCookies = (started.headers['set-cookie'] as unknown as string[]).map((cookie) => cookie.split(';')[0]);
      const completed = await request(app)
        .get(`/api/auth/identity/callback?code=code-1&state=${encodeURIComponent(state)}`)
        .set('Cookie', [...protocolCookies, `accessToken=${accessToken}`])
        .redirects(0);
      expect(completed.status).toBe(302);
      expect(completed.headers.location).toBe(`${config.frontendUrl.replace(/\/$/, '')}/t/default/`);
      expect(identityProviderProvisioningService.linkOidcIdentity).toHaveBeenCalledWith(
        expect.objectContaining({ id: globalProvider.id, tenantId: null }),
        expect.objectContaining({ sub: 'subject-1' }),
        { userId: currentUser.id, tenantId: 'tenant-default' },
      );
      expect(authSessionService.issue).not.toHaveBeenCalled();
    } finally {
      config.tenancyMode = originalMode;
      config.cloudAccountIdentityEnabled = originalCloudIdentity;
    }
  });

  it('links an exact OIDC subject only while the initiating tenant session remains current', async () => {
    const originalMode = config.tenancyMode;
    config.tenancyMode = 'pooled';
    const tenantProvider = { ...provider, tenantId: 'tenant-default' };
    identityProviderService.getDirectLoginProviderById.mockResolvedValueOnce(tenantProvider);
    identityProviderService.getByKey.mockResolvedValueOnce(tenantProvider);
    const sessionId = randomUUID();
    const currentUser = { id: 'user-1', email: 'person@example.test', isActive: true, isEmailVerified: true, authSessionVersion: 7 };
    userRepository.findOneBy.mockResolvedValue(currentUser);
    const accessToken = generateAccessToken(currentUser, {
      sessionId, tenantId: 'tenant-default', tenantSlug: 'default', authenticationMethod: 'oidc',
    });
    try {
      const started = await request(app)
        .get(`/api/auth/me/identity-providers/${tenantProvider.id}/link?returnTo=%2Ft%2Fdefault%2F`)
        .set('Cookie', `accessToken=${accessToken}`)
        .redirects(0);
      expect(started.status).toBe(302);
      const authorizationCalls = genericOidcService.createAuthorizationRequest.mock.calls;
      const state = authorizationCalls[authorizationCalls.length - 1]?.[1];
      expect(parseSignedOidcState(state)).toMatchObject({
        providerId: tenantProvider.id,
        tenantSlug: 'default',
        accountLink: { userId: currentUser.id, tenantId: 'tenant-default', authSessionVersion: 7, sessionId },
      });
      const protocolCookies = (started.headers['set-cookie'] as unknown as string[]).map((cookie) => cookie.split(';')[0]);
      const completed = await request(app)
        .get(`/api/t/default/auth/identity/callback?code=code-1&state=${encodeURIComponent(state)}`)
        .set('Cookie', [...protocolCookies, `accessToken=${accessToken}`])
        .redirects(0);
      expect(completed.status).toBe(302);
      expect(completed.headers.location).toBe(`${config.frontendUrl.replace(/\/$/, '')}/t/default/`);
      expect(identityProviderProvisioningService.linkOidcIdentity).toHaveBeenCalledWith(
        expect.objectContaining({ id: tenantProvider.id }),
        expect.objectContaining({ sub: 'subject-1' }),
        { userId: currentUser.id, tenantId: 'tenant-default' },
      );
      expect(authSessionService.issue).not.toHaveBeenCalled();
      expect(auditService.logAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'identity.provider.account_linked' }));
    } finally {
      config.tenancyMode = originalMode;
    }
  });

  it('rejects an account-link callback after the initiating session is absent', async () => {
    const tenantProvider = { ...provider, tenantId: 'tenant-default' };
    identityProviderService.getByKey.mockResolvedValueOnce(tenantProvider);
    const state = buildSignedOidcState(
      { params: { tenantSlug: 'default' }, query: { returnTo: '/t/default/' } } as any,
      tenantProvider.id,
      { key: tenantProvider.key, tenantId: tenantProvider.tenantId },
      undefined,
      { userId: 'user-1', tenantId: 'tenant-default', authSessionVersion: 7, sessionId: '11111111-2222-4333-8444-555555555555' },
    );
    const response = await request(app)
      .get(`/api/t/default/auth/identity/callback?code=code-1&state=${encodeURIComponent(state)}`)
      .set('Cookie', [`identity_oidc_state=${state}`, 'identity_oidc_verifier=verifier'])
      .redirects(0);
    expect(response.status).toBe(401);
    expect(genericOidcService.exchangeCode).not.toHaveBeenCalled();
    expect(identityProviderProvisioningService.linkOidcIdentity).not.toHaveBeenCalled();
  });

  it('rejects an account-link callback from a different current session for the same user', async () => {
    const originalMode = config.tenancyMode;
    config.tenancyMode = 'pooled';
    const tenantProvider = { ...provider, tenantId: 'tenant-default' };
    identityProviderService.getByKey.mockResolvedValueOnce(tenantProvider);
    const currentUser = { id: 'user-1', email: 'person@example.test', isActive: true, isEmailVerified: true, authSessionVersion: 7 };
    userRepository.findOneBy.mockResolvedValue(currentUser);
    const otherSessionId = randomUUID();
    const accessToken = generateAccessToken(currentUser, {
      sessionId: otherSessionId, tenantId: 'tenant-default', tenantSlug: 'default', authenticationMethod: 'oidc',
    });
    const state = buildSignedOidcState(
      { params: { tenantSlug: 'default' }, query: { returnTo: '/t/default/' } } as any,
      tenantProvider.id,
      { key: tenantProvider.key, tenantId: tenantProvider.tenantId },
      undefined,
      { userId: currentUser.id, tenantId: 'tenant-default', authSessionVersion: 7, sessionId: randomUUID() },
    );
    try {
      const response = await request(app)
        .get(`/api/t/default/auth/identity/callback?code=code-1&state=${encodeURIComponent(state)}`)
        .set('Cookie', [`identity_oidc_state=${state}`, 'identity_oidc_verifier=verifier', `accessToken=${accessToken}`])
        .redirects(0);
      expect(response.status).toBe(401);
      expect(genericOidcService.exchangeCode).not.toHaveBeenCalled();
      expect(identityProviderProvisioningService.linkOidcIdentity).not.toHaveBeenCalled();
    } finally {
      config.tenancyMode = originalMode;
    }
  });

  it('redirects a pooled account collision to a safe account-linking instruction', async () => {
    const tenantProvider = { ...provider, tenantId: 'tenant-default' };
    identityProviderService.getByKey.mockResolvedValueOnce(tenantProvider);
    identityProviderProvisioningService.reconcileOidcLogin.mockRejectedValueOnce(new IdentityProviderAccountLinkRequiredError());
    const state = buildSignedOidcState(
      { params: { tenantSlug: 'default' }, query: {} } as any,
      tenantProvider.id,
      { key: tenantProvider.key, tenantId: tenantProvider.tenantId },
    );
    const response = await request(app)
      .get(`/api/t/default/auth/identity/callback?code=code-1&state=${encodeURIComponent(state)}`)
      .set('Cookie', [`identity_oidc_state=${state}`, 'identity_oidc_verifier=verifier'])
      .redirects(0);
    expect(response.status).toBe(302);
    expect(response.headers.location).toContain('/t/default/login?error=account_link_required');
    expect(new URL(response.headers.location, 'http://localhost').searchParams.get('message'))
      .toBe('Use the method you signed up with, then connect this one from your profile.');
    expect(authSessionService.issue).not.toHaveBeenCalled();
  });

  it('completes only when callback state is bound to the exact provider', async () => {
    const state = buildSignedOidcState({ params: {}, query: {} } as any, 'provider-1', { key: 'identity.oidc.main', tenantId: null });
    const response = await request(app)
      .get(`/api/auth/identity/callback?code=code-1&state=${encodeURIComponent(state)}`)
      .set('Cookie', [`identity_oidc_state=${state}`, 'identity_oidc_verifier=verifier', 'accessToken=existing-session'])
      .redirects(0);
    expect(response.status).toBe(302);
    expect(identityProviderService.getByKey).toHaveBeenLastCalledWith('identity.oidc.main', null);
    expect(genericOidcService.exchangeCode).toHaveBeenCalledWith(
      expect.any(Object),
      { code: 'code-1', codeVerifier: 'verifier', nonce: expect.any(String) },
      { tenantId: null },
      { tenantId:null,expectedVersion:undefined },
    );
    expect(identityProviderProvisioningService.reconcileOidcLogin).toHaveBeenCalledWith(expect.objectContaining({ protocol: 'oidc' }), expect.objectContaining({ sub: 'subject-1', email: 'person@example.test' }));
    expect(identityProviderProvisioningService.reconcileOidcLogin.mock.invocationCallOrder[0]).toBeLessThan(authSessionService.issue.mock.invocationCallOrder[0]);
    expect(authSessionService.issue).toHaveBeenCalledWith(expect.objectContaining({ id: 'user-1', authSessionVersion: 7 }), expect.objectContaining({ identityProviderId: 'provider-1', identityProviderUpdatedAt: 1234 }));
    expect(recordLoginExperienceMetric).toHaveBeenCalledWith(expect.objectContaining({ method: 'oidc', event: 'succeeded' }));
  });

  it.each(['/api/auth/identity/callback', '/api/t/default/auth/identity/callback'])('accepts a form-urlencoded OIDC callback through %s', async (path) => {
    const tenantId = path.includes('/api/t/') ? 'tenant-default' : null;
    const selectedProvider = { ...provider, tenantId };
    identityProviderService.getByKey.mockResolvedValue(selectedProvider);
    const state = buildSignedOidcState(
      { params: tenantId ? { tenantSlug: 'default' } : {}, query: {} } as any,
      selectedProvider.id,
      { key: selectedProvider.key, tenantId },
    );
    const response = await request(app)
      .post(path)
      .set('Cookie', [`identity_oidc_state=${state}`, 'identity_oidc_verifier=verifier', 'accessToken=existing-session'])
      .type('form')
      .send({ code: 'apple-code', state, user: JSON.stringify({ email: 'ignored@example.test' }) })
      .redirects(0);
    expect(response.status).toBe(302);
    expect(genericOidcService.exchangeCode).toHaveBeenLastCalledWith(
      expect.any(Object),
      { code: 'apple-code', codeVerifier: 'verifier', nonce: expect.any(String) },
      { tenantId },
      { tenantId,expectedVersion:undefined },
    );
  });

  it('rejects non-form and oversized OIDC POST callbacks before token exchange', async () => {
    const nonForm = await request(app).post('/api/auth/identity/callback').send({ code: 'code', state: 'state' });
    expect(nonForm.status).toBe(400);
    const oversized = await request(app).post('/api/auth/identity/callback').type('form').send({ state: 'x'.repeat(17 * 1024) });
    expect(oversized.status).toBe(413);
    expect(genericOidcService.exchangeCode).not.toHaveBeenCalled();
  });

  it('preserves the legacy single-mode root callback after default-tenant ownership backfill', async () => {
    const tenantProvider = { ...provider, tenantId: 'tenant-default' };
    identityProviderService.getByKey.mockResolvedValue(tenantProvider);
    const state = buildSignedOidcState(
      { params: {}, query: {} } as any,
      tenantProvider.id,
      { key: tenantProvider.key, tenantId: tenantProvider.tenantId },
    );

    const response = await request(app)
      .get(`/api/auth/identity/callback?code=code-1&state=${encodeURIComponent(state)}`)
      .set('Cookie', [`identity_oidc_state=${state}`, 'identity_oidc_verifier=verifier'])
      .redirects(0);

    expect(response.status).toBe(302);
    expect(identityProviderService.getByKey).toHaveBeenCalledWith(
      tenantProvider.key,
      'tenant-default',
    );
    expect(tenantService.ensureSsoMember).toHaveBeenCalledWith(
      'tenant-default',
      'user-1',
      tenantProvider.id,
    );
    expect(authSessionService.issue).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'user-1' }),
      expect.objectContaining({
        tenantId: 'tenant-default',
        tenantSlug: 'default',
        identityProviderId: tenantProvider.id,
      }),
    );
  });

  it('rejects a tenant-scoped OIDC callback when the route differs from signed state', async () => {
    const tenantProvider = { ...provider, tenantId: 'tenant-default' };
    const state = buildSignedOidcState(
      { params: { tenantSlug: 'other' }, query: {} } as any,
      tenantProvider.id,
      { key: tenantProvider.key, tenantId: tenantProvider.tenantId },
    );
    const response = await request(app)
      .get(`/api/t/default/auth/identity/callback?code=code-1&state=${encodeURIComponent(state)}`)
      .set('Cookie', [`identity_oidc_state=${state}`, 'identity_oidc_verifier=verifier'])
      .redirects(0);
    expect(response.status).toBe(401);
    expect(genericOidcService.exchangeCode).not.toHaveBeenCalled();
    expect(authSessionService.issue).not.toHaveBeenCalled();
  });

  it('binds a tenant provider session and records SSO-owned tenant membership', async () => {
    const tenantProvider = { ...provider, tenantId: 'tenant-default' };
    let providerLookupContext: ReturnType<typeof getTenantDatabaseContext>;
    identityProviderService.getByKey.mockImplementation(async () => {
      providerLookupContext = getTenantDatabaseContext();
      return tenantProvider;
    });
    const state = buildSignedOidcState(
      { params: { tenantSlug: 'default' }, query: {} } as any,
      'provider-1',
      { key: tenantProvider.key, tenantId: tenantProvider.tenantId },
    );

    const response = await request(app)
      .get(`/api/t/default/auth/identity/callback?code=code-1&state=${encodeURIComponent(state)}`)
      .set('Cookie', [`identity_oidc_state=${state}`, 'identity_oidc_verifier=verifier'])
      .redirects(0);

    expect(response.status).toBe(302);
    expect(providerLookupContext).toEqual({
      tenantId: 'tenant-default',
      tenantSlug: 'default',
    });
    expect(tenantService.ensureSsoMember).toHaveBeenCalledWith('tenant-default', 'user-1', 'provider-1');
    expect(authSessionService.issue).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'user-1' }),
      expect.objectContaining({ tenantId: 'tenant-default', tenantSlug: 'default', identityProviderId: 'provider-1' }),
    );
  });

  it('restores the signed tenant database context before a SAML callback reads its provider', async () => {
    const samlProvider = {
      ...provider,
      tenantId: 'tenant-default',
      key: 'identity.saml.main',
      protocol: 'saml',
      configurationJson: JSON.stringify({
        entityId: 'enterpriseglue',
        idpEntityId: 'https://idp.example.test',
        callbackUrl: 'https://app.example.test/api/auth/providers/saml/callback',
        ssoUrl: 'https://idp.example.test/sso',
        signingCertificateRef: 'EG_SAML_CERT',
      }),
    };
    identityProviderService.getDirectLoginProviderById.mockResolvedValue(samlProvider);
    let providerLookupContext: ReturnType<typeof getTenantDatabaseContext>;
    identityProviderService.getByKey.mockImplementation(async () => {
      providerLookupContext = getTenantDatabaseContext();
      return samlProvider;
    });
    const browser = request.agent(app);
    await browser.get('/api/t/default/auth/providers/provider-1/start').redirects(0);
    const relayState = genericSamlService.createAuthorizationRequest.mock.calls[0][1];

    const callback = await browser
      .post('/api/t/default/auth/providers/saml/callback')
      .type('form')
      .send({ SAMLResponse: 'signed-response', RelayState: relayState })
      .redirects(0);

    expect(callback.status).toBe(302);
    expect(providerLookupContext).toEqual({
      tenantId: 'tenant-default',
      tenantSlug: 'default',
    });
    expect(tenantService.ensureSsoMember).toHaveBeenCalledWith('tenant-default', 'user-1', 'provider-1');
  });

  it('rejects callback state when its provider id resolves to a different same-protocol provider', async () => {
    const state = buildSignedOidcState({ params: {}, query: {} } as any, 'provider-1', { key: 'identity.oidc.main', tenantId: null });
    identityProviderService.getByKey.mockResolvedValue({
      ...provider,
      id: 'provider-2',
      key: 'identity.oidc.secondary',
    });

    const response = await request(app)
      .get(`/api/auth/identity/callback?code=code-1&state=${encodeURIComponent(state)}`)
      .set('Cookie', [`identity_oidc_state=${state}`, 'identity_oidc_verifier=verifier'])
      .redirects(0);

    expect(response.status).toBe(401);
    expect(response.body.error).toBe('Identity provider state does not match the selected provider');
    expect(genericOidcService.exchangeCode).not.toHaveBeenCalled();
    expect(identityProviderProvisioningService.reconcileOidcLogin).not.toHaveBeenCalled();
    expect(authSessionService.issue).not.toHaveBeenCalled();
    expect(recordLoginExperienceMetric).toHaveBeenCalledWith(expect.objectContaining({ method: 'oidc', event: 'failed' }));
  });

  it('rejects a tenant/provider-tampered OIDC state even when the attacker matches the cookie', async () => {
    const valid = buildSignedOidcState({ params: {}, query: {} } as any, 'provider-1', { key: 'identity.oidc.main', tenantId: null });
    const parts = valid.split('.');
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    const inner = JSON.parse(Buffer.from(payload.state, 'base64url').toString('utf8'));
    inner.identityProviderTenantId = 'tenant-b';
    inner.identityProviderKey = 'identity.oidc.other';
    payload.state = Buffer.from(JSON.stringify(inner)).toString('base64url');
    const tampered = `${parts[0]}.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.${parts[2]}`;

    const response = await request(app)
      .get(`/api/auth/identity/callback?code=code-1&state=${encodeURIComponent(tampered)}`)
      .set('Cookie', [`identity_oidc_state=${tampered}`, 'identity_oidc_verifier=verifier'])
      .redirects(0);

    expect(response.status).toBe(401);
    expect(identityProviderService.getByKey).not.toHaveBeenCalled();
    expect(genericOidcService.exchangeCode).not.toHaveBeenCalled();
  });

  it('authenticates a direct LDAP provider without returning directory credentials', async () => {
    identityProviderService.getDirectLoginProviderByKey.mockResolvedValue({ ...provider, protocol: 'ldap', authenticationMode: 'direct' });
    const response = await request(app).post('/api/auth/identity/identity.oidc.main/ldap/login').send({ username: 'person@example.test', password: 'directory-password' });
    expect(response.status).toBe(200);
    expect(directLdapIdentityService.authenticate).toHaveBeenCalledWith(expect.objectContaining({ protocol: 'ldap' }), 'person@example.test', 'directory-password');
    expect(response.body.user.email).toBe('person@example.test');
    expect(response.body.user.session).toEqual({
      principal: { type: 'user', id: 'user-1' },
      tenant: { id: 'tenant-default' },
    });
    expect(response.headers['set-cookie']).toEqual(expect.arrayContaining([expect.stringContaining('accessToken='), expect.stringContaining('refreshToken=')]));
    expect(identityProviderProvisioningService.reconcileLdapLogin).toHaveBeenCalledWith(expect.objectContaining({ protocol: 'ldap' }), expect.objectContaining({
      subjectId: 'ldap-user-1', claims: { sub: 'ldap-user-1', email: 'person@example.test', groups: ['ops'] },
    }));
    expect(recordLoginExperienceMetric).toHaveBeenCalledWith({ method: 'ldap', event: 'selected' });
    expect(recordLoginExperienceMetric).toHaveBeenCalledWith(expect.objectContaining({ method: 'ldap', event: 'succeeded' }));
    expect(identityProviderProvisioningService.reconcileLdapLogin.mock.invocationCallOrder[0]).toBeLessThan(authSessionService.issue.mock.invocationCallOrder[0]);
    expect(authSessionService.issue).toHaveBeenCalledWith(expect.objectContaining({ id: 'user-1' }), expect.objectContaining({ identityProviderId: 'provider-1', identityProviderUpdatedAt: 1234 }));
  });

  it('authenticates direct LDAP through the exact provider id', async () => {
    identityProviderService.getDirectLoginProviderById.mockResolvedValue({ ...provider, protocol: 'ldap', authenticationMode: 'direct' });
    const response = await request(app).post('/api/auth/providers/provider-1/login').send({ username: 'person@example.test', password: 'directory-password' });
    expect(response.status).toBe(200);
    expect(identityProviderService.getDirectLoginProviderById).toHaveBeenCalledWith('provider-1', null);
    expect(directLdapIdentityService.authenticate).toHaveBeenCalledWith(expect.objectContaining({ protocol: 'ldap' }), 'person@example.test', 'directory-password');
  });

  it('authenticates direct LDAP only in the resolved tenant scope', async () => {
    identityProviderService.getDirectLoginProviderById.mockResolvedValue({ ...provider, protocol: 'ldap', authenticationMode: 'direct' });
    const response = await request(app).post('/api/t/default/auth/providers/provider-1/login').send({ username: 'person@example.test', password: 'directory-password' });
    expect(response.status).toBe(200);
    expect(identityProviderService.getDirectLoginProviderById).toHaveBeenCalledWith('provider-1', 'tenant-default');
  });

  it('does not expose LDAP transport failures during direct sign-in', async () => {
    identityProviderService.getDirectLoginProviderByKey.mockResolvedValue({ ...provider, protocol: 'ldap', authenticationMode: 'direct' });
    directLdapIdentityService.authenticate.mockRejectedValue(new Error('ETIMEDOUT ldaps://directory.internal:636 bind password=directory-password'));

    const response = await request(app)
      .post('/api/auth/identity/identity.oidc.main/ldap/login')
      .send({ username: 'person@example.test', password: 'directory-password' });

    expect(response.status).toBe(401);
    expect(response.body.error).toBe('Invalid directory credentials');
    expect(JSON.stringify(response.body)).not.toContain('directory.internal');
    expect(JSON.stringify(response.body)).not.toContain('directory-password');
    expect(auditService.logAudit).toHaveBeenCalledWith(expect.anything());
    expect(authSessionService.issue).not.toHaveBeenCalled();
  });

  it('does not reconcile memberships or issue a session when LDAP safety budgets stop authentication', async () => {
    identityProviderService.getDirectLoginProviderByKey.mockResolvedValue({ ...provider, protocol: 'ldap', authenticationMode: 'direct' });
    directLdapIdentityService.authenticate.mockRejectedValue(new Error('LDAP group search exceeded its safety limit'));

    const response = await request(app)
      .post('/api/auth/identity/identity.oidc.main/ldap/login')
      .send({ username: 'person@example.test', password: 'directory-password' });

    expect(response.status).toBe(401);
    expect(identityProviderProvisioningService.reconcileLdapLogin).not.toHaveBeenCalled();
    expect(authSessionService.issue).not.toHaveBeenCalled();
  });

  it('starts and completes direct SAML login through the exact provider id', async () => {
    const samlProvider = {
      ...provider,
      key: 'identity.saml.main',
      protocol: 'saml',
      configurationJson: JSON.stringify({ entityId: 'enterpriseglue', idpEntityId: 'https://idp.example.test', callbackUrl: 'https://app.example.test/api/auth/providers/saml/callback', ssoUrl: 'https://idp.example.test/sso', signingCertificateRef: 'EG_SAML_CERT' }),
    };
    identityProviderService.getDirectLoginProviderById.mockResolvedValue(samlProvider);
    identityProviderService.getByKey.mockResolvedValue(samlProvider);
    identityProviderService.listEnabledDirectLoginProviders.mockResolvedValue([samlProvider]);

    const browser = request.agent(app);
    const start = await browser.get('/api/auth/providers/provider-1/start').redirects(0);
    expect(start.status).toBe(302);
    expect(start.headers.location).toContain('https://idp.example.test/sso');
    const relayState = genericSamlService.createAuthorizationRequest.mock.calls[0][1];
    const requestId = genericSamlService.createAuthorizationRequest.mock.calls[0][2];
    expect(relayState).toEqual(expect.any(String));
    expect(requestId).toMatch(/^_[A-Za-z0-9_-]{32,160}$/);

    const callback = await browser
      .post('/api/auth/providers/saml/callback')
      .type('form')
      .send({ SAMLResponse: 'signed-response', RelayState: relayState })
      .redirects(0);
    expect(callback.status).toBe(302);
    expect(genericSamlService.validatePostResponse).toHaveBeenCalledWith(
      expect.any(Object), 'signed-response', requestId, { tenantId: null },
    );
    expect(samlAssertionReplayService.consume).toHaveBeenCalledWith({ providerId: 'provider-1', tenantId: null, requestId });
    expect(identityProviderProvisioningService.reconcileSamlLogin).toHaveBeenCalledWith(expect.objectContaining({ protocol: 'saml' }), expect.objectContaining({ subjectId: 'subject-1', claims: expect.objectContaining({ groups: ['ops'] }) }));
    expect(identityProviderProvisioningService.reconcileSamlLogin.mock.invocationCallOrder[0]).toBeLessThan(authSessionService.issue.mock.invocationCallOrder[0]);
    expect(authSessionService.issue).toHaveBeenCalledWith(expect.objectContaining({ id: 'user-1' }), expect.objectContaining({ identityProviderId: 'provider-1', identityProviderUpdatedAt: 1234 }));
    expect(callback.headers['set-cookie']).toEqual(expect.arrayContaining([expect.stringContaining('identity_saml_request=;')]));
  });

  it('rejects a valid signed SAML response when the initiating browser cookie is missing or wrong', async () => {
    const samlProvider = { ...provider, protocol: 'saml' };
    identityProviderService.getDirectLoginProviderById.mockResolvedValue(samlProvider);
    identityProviderService.getByKey.mockResolvedValue(samlProvider);
    const initiatingBrowser = request.agent(app);
    await initiatingBrowser.get('/api/auth/providers/provider-1/start').redirects(0);
    const relayState = genericSamlService.createAuthorizationRequest.mock.calls[0][1];

    const missing = await request(app).post('/api/auth/providers/saml/callback').type('form').send({ SAMLResponse: 'signed-response', RelayState: relayState });
    expect(missing.status).toBe(401);
    const wrong = await request(app).post('/api/auth/providers/saml/callback')
      .set('Cookie', 'identity_saml_request=_wrong_browser_request_00000000000000000000000000000000')
      .type('form').send({ SAMLResponse: 'signed-response', RelayState: relayState });
    expect(wrong.status).toBe(401);
    expect(genericSamlService.validatePostResponse).not.toHaveBeenCalled();
    expect(identityProviderProvisioningService.reconcileSamlLogin).not.toHaveBeenCalled();
    expect(authSessionService.issue).not.toHaveBeenCalled();
  });

  it('fails closed when a provider-neutral SAML RelayState is unsigned or expired', async () => {
    identityProviderService.getByKey.mockResolvedValue({ ...provider, protocol: 'saml' });
    const response = await request(app)
      .post('/api/auth/providers/saml/callback')
      .type('form')
      .send({ SAMLResponse: 'signed-response', RelayState: 'forged-state' });

    expect(response.status).toBe(401);
    expect(genericSamlService.validatePostResponse).not.toHaveBeenCalled();
    expect(identityProviderProvisioningService.reconcileSamlLogin).not.toHaveBeenCalled();
  });

  it('rejects a replayed SAML assertion before provisioning a user session', async () => {
    const samlProvider = { ...provider, protocol: 'saml' };
    identityProviderService.getDirectLoginProviderById.mockResolvedValue(samlProvider);
    identityProviderService.getByKey.mockResolvedValue(samlProvider);
    samlAssertionReplayService.consume.mockRejectedValue({ statusCode: 401, message: 'SAML assertion has already been used' });
    const browser = request.agent(app);
    await browser.get('/api/auth/providers/provider-1/start').redirects(0);
    const relayState = genericSamlService.createAuthorizationRequest.mock.calls[0][1];
    const response = await browser
      .post('/api/auth/providers/saml/callback')
      .type('form')
      .send({ SAMLResponse: 'replayed-response', RelayState: relayState });

    expect(response.status).toBe(401);
    expect(identityProviderProvisioningService.reconcileSamlLogin).not.toHaveBeenCalled();
    expect(authSessionService.issue).not.toHaveBeenCalled();
  });

  it('rejects OIDC session issuance after a provider trust edit and never audits login success', async () => {
    authSessionService.issue.mockRejectedValue({ statusCode: 401, message: 'Identity provider changed while sign-in was in progress' });
    const state = buildSignedOidcState({ params: {}, query: {} } as any, 'provider-1', { key: provider.key, tenantId: null });
    const response = await request(app)
      .get(`/api/auth/identity/callback?code=code-1&state=${encodeURIComponent(state)}`)
      .set('Cookie', [`identity_oidc_state=${state}`, 'identity_oidc_verifier=verifier'])
      .redirects(0);

    expect(response.status).toBe(401);
    expect(auditService.logAudit).not.toHaveBeenCalledWith(expect.objectContaining({ action: 'auth.login.success' }));
    expect(auditService.logAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'auth.login.failed', details: expect.objectContaining({ reason: 'session_not_issued' }) }));
    const oidcCookies = response.headers['set-cookie'];
    const oidcCookieHeader = Array.isArray(oidcCookies) ? oidcCookies.join(';') : oidcCookies || '';
    expect(oidcCookieHeader).not.toContain('accessToken=');
    expect(oidcCookieHeader).not.toContain('refreshToken=');
  });

  it('rejects SAML session issuance after a provider trust edit and never audits login success', async () => {
    const samlProvider = { ...provider, protocol: 'saml' };
    identityProviderService.getDirectLoginProviderById.mockResolvedValue(samlProvider);
    identityProviderService.getByKey.mockResolvedValue(samlProvider);
    authSessionService.issue.mockRejectedValue({ statusCode: 401, message: 'Identity provider changed while sign-in was in progress' });
    const browser = request.agent(app);
    await browser.get('/api/auth/providers/provider-1/start').redirects(0);
    const relayState = genericSamlService.createAuthorizationRequest.mock.calls[0][1];
    const response = await browser.post('/api/auth/providers/saml/callback').type('form').send({ SAMLResponse: 'signed-response', RelayState: relayState });

    expect(response.status).toBe(401);
    expect(auditService.logAudit).not.toHaveBeenCalledWith(expect.objectContaining({ action: 'auth.login.success' }));
    expect(auditService.logAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'auth.login.failed', details: expect.objectContaining({ reason: 'session_not_issued' }) }));
    const samlCookies = response.headers['set-cookie'];
    const samlCookieHeader = Array.isArray(samlCookies) ? samlCookies.join(';') : samlCookies || '';
    expect(samlCookieHeader).not.toContain('accessToken=');
    expect(samlCookieHeader).not.toContain('refreshToken=');
  });

  it('revokes only the provider subject and session from a verified OIDC back-channel logout token', async () => {
    const response = await request(app)
      .post('/api/auth/providers/provider-1/oidc/backchannel-logout')
      .type('form')
      .send({ logout_token: 'signed-logout-token' });

    expect(response.status).toBe(200);
    expect(genericOidcService.verifyBackChannelLogoutToken).toHaveBeenCalledWith(expect.any(Object), 'signed-logout-token', {tenantId:null});
    expect(identityProviderRepository.update).toHaveBeenCalledWith(expect.objectContaining({ id: provider.id, updatedAt: provider.updatedAt, configurationJson: provider.configurationJson, protocol: 'oidc', isEnabled: true, authenticationMode: 'direct' }), { isEnabled: true });
    expect(identityProviderRepository.update.mock.invocationCallOrder[0]).toBeLessThan(refreshTokenRepository.update.mock.invocationCallOrder[0]);
    expect(refreshTokenRepository.update).toHaveBeenCalledWith(expect.objectContaining({
      identityProviderId: 'provider-1', providerSubjectId: 'subject-1', providerSessionId: 'session-1',
    }), expect.objectContaining({ revokedAt: expect.any(Number) }));
  });

  it('rejects a non-form OIDC back-channel request before token verification', async () => {
    const response = await request(app)
      .post('/api/auth/providers/provider-1/oidc/backchannel-logout')
      .send({ logout_token: 'signed-logout-token' });

    expect(response.status).toBe(400);
    expect(genericOidcService.verifyBackChannelLogoutToken).not.toHaveBeenCalled();
    expect(refreshTokenRepository.update).not.toHaveBeenCalled();
  });

  it('rejects logout against a changed provider before revoking any session', async () => {
    identityProviderRepository.update.mockResolvedValue({ affected: 0 });
    const response = await request(app).post('/api/auth/providers/provider-1/oidc/backchannel-logout').type('form').send({ logout_token: 'signed-logout-token' });
    expect(response.status).toBe(401);
    expect(refreshTokenRepository.update).not.toHaveBeenCalled();
  });

  it('validates a signed IdP-initiated SAML LogoutRequest before targeted revocation and response', async () => {
    const samlProvider = {
      ...provider,
      key: 'identity.saml.main',
      protocol: 'saml',
      configurationJson: JSON.stringify({
        sloUrl: 'https://issuer.example.test/slo',
        logoutCallbackUrl: 'http://localhost:5173/api/auth/identity/identity.saml.main/saml/logout',
      }),
    };
    identityProviderRepository.find.mockResolvedValue([samlProvider]);

    const response = await request(app)
      .post('/api/auth/identity/identity.saml.main/saml/logout')
      .type('form')
      .send({ SAMLRequest: 'signed-logout-request', RelayState: 'idp-state' })
      .redirects(0);

    expect(response.status).toBe(302);
    expect(response.headers.location).toBe('https://issuer.example.test/slo?SAMLResponse=response');
    expect(genericSamlService.validatePostLogoutRequest).toHaveBeenCalledBefore(refreshTokenRepository.update);
    expect(refreshTokenRepository.update).toHaveBeenCalledWith(expect.objectContaining({
      identityProviderId: 'provider-1', providerSubjectId: 'subject-1', providerSessionId: 'session-1',
    }), expect.any(Object));
    expect(genericSamlService.createLogoutResponse).toHaveBeenCalledWith(
      expect.any(Object), expect.objectContaining({ ID: '_logout-request' }), 'idp-state', { tenantId: null },
    );
  });
});
