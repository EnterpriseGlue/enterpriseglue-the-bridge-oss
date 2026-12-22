import { testMessages } from '../../__tests__/fixtures/account-messages.js';
import { sendEmailWithConfig } from '@enterpriseglue/shared/services/email/config.js';
import { cloudSignupLink } from '../utils/cloud-signup-link.js';
import { TenantDiscoveryDomain } from '@enterpriseglue/shared/infrastructure/persistence/entities/TenantDiscoveryDomain.js';
import { ssoConnectionService } from '@enterpriseglue/shared/services/platform-admin/SsoConnectionService.js';
import { BackfillNativeTenantOwnership1700000000125 } from '@enterpriseglue/shared/db/migrations/1700000000125-backfill-native-tenant-ownership.js';
import { RestorePlatformGroupOwnership1700000000135 } from '@enterpriseglue/shared/db/migrations/1700000000135-restore-platform-group-ownership.js';
import { withPostgresMigrationContext } from '@enterpriseglue/shared/db/postgres-migration-context.js';
import { TenantLoginPolicy } from '@enterpriseglue/shared/infrastructure/persistence/entities/TenantLoginPolicy.js';
import { PlatformUserResponseSchema } from '@enterpriseglue/shared/schemas/platform-admin/user-directory.js';
import { randomUUID, createHash, generateKeyPairSync } from 'node:crypto';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Server } from 'node:http';
import { beforeAll, afterAll, describe, it, expect, vi } from 'vitest';
import { DataSource } from 'typeorm';
import express from 'express';
import rateLimit from 'express-rate-limit';
import request from 'supertest';
import { installBrowserRequestProtection } from '@enterpriseglue/backend-host/middleware/browser-request-protection.js';
import { XSRF_HEADER_NAME } from '@enterpriseglue/shared/utils/xsrf.js';
import { verifyToken } from '@enterpriseglue/shared/utils/jwt.js';
import { genericOidcService, type OidcIdentityClaims } from '@enterpriseglue/shared/services/platform-admin/GenericOidcService.js';
import { MockOidcProvider } from '../identity-mocks/index.js';

const domainProof = vi.hoisted(() => ({ records: [] as string[][] }));
vi.mock('node:dns/promises', async (original) => {
  const dns = await original<typeof import('node:dns/promises')>();
  return { ...dns, resolveTxt: (name: string) => name === '_enterpriseglue-discovery.horsesbooking.com' ? Promise.resolve(domainProof.records) : dns.resolveTxt(name) };
});
// Only connection selection is injected for persistence. Repositories, transactions, TypeORM
// subscriber, RLS policies, JWT verification, callback and session services are real.
const database = vi.hoisted(() => ({current:null as DataSource|null}));
vi.mock('@enterpriseglue/shared/db/data-source.js', () => ({getDataSource:async () => {
  if (!database.current) throw new Error('Fixture is not initialized');
  return database.current;
}}));
// Tenant OIDC uses an explicit Undici dispatcher. Keep the real connection
// scope and lease checks while routing its external requests to the signed fixture.
vi.mock('undici', async (importOriginal) => ({
  ...await importOriginal<typeof import('undici')>(),
  fetch: (input: URL | string, init?: RequestInit) => globalThis.fetch(input, init),
}));
import { config } from '@enterpriseglue/shared/config/index.js';
import { PostgresAdapter } from '@enterpriseglue/shared/db/adapters/PostgresAdapter.js';
import { installPostgresContextBoundary, assertPostgresContextBoundary } from '@enterpriseglue/shared/infrastructure/persistence/subscribers/TenantRlsSubscriber.js';
import { applyPostgresTenantPolicies } from '@enterpriseglue/shared/db/postgres-tenant-policy.js';
import { identityProviderService } from '@enterpriseglue/shared/services/platform-admin/IdentityProviderService.js';
import { authzGroupService } from '@enterpriseglue/shared/services/platform-admin/AuthzGroupService.js';
import { permissionService } from '@enterpriseglue/shared/services/platform-admin/permissions.js';
import { logger } from '@enterpriseglue/shared/utils/logger.js';
import { User } from '@enterpriseglue/shared/infrastructure/persistence/entities/User.js';
import { PlatformSettings } from '@enterpriseglue/shared/infrastructure/persistence/entities/PlatformSettings.js';
import { ExternalIdentity } from '@enterpriseglue/shared/infrastructure/persistence/entities/ExternalIdentity.js';
import { RefreshToken } from '@enterpriseglue/shared/infrastructure/persistence/entities/RefreshToken.js';
import { SsoSyncRun } from '@enterpriseglue/shared/infrastructure/persistence/entities/SsoSyncRun.js';
import { AuthzGroupMembership } from '@enterpriseglue/shared/infrastructure/persistence/entities/AuthzGroupMembership.js';
import { runWithPlatformDatabaseCapability, getPlatformDatabaseCapability } from '@enterpriseglue/shared/services/platform-database-context.js';
import { requireCloudAccountOrTenantAuth, requireAuth } from '@enterpriseglue/shared/middleware/auth.js';
import identityRoutes from '@enterpriseglue/backend-host/modules/auth/routes/identity-oidc.js';
import refreshRoutes from '@enterpriseglue/backend-host/modules/auth/routes/refresh.js';
import cloudEmailRoutes from '@enterpriseglue/backend-host/modules/auth/routes/cloud-email-passkey.js';
import { generateRegistrationOptions, verifyRegistrationResponse } from '@enterpriseglue/backend-host/modules/auth/routes/cloud-passkey-webauthn.js';
import { sendVerificationEmail } from '@enterpriseglue/shared/services/email/auth.js';
import { mockCloudPasskeyCredential } from '../../__tests__/fixtures/cloudPasskeyCredential.js';
import { CloudPasskey } from '@enterpriseglue/shared/infrastructure/persistence/entities/CloudPasskey.js';
import tenantRoutes from '@enterpriseglue/backend-host/modules/tenancy/routes/tenants.js';
import { tenantService } from '@enterpriseglue/shared/services/platform-admin/TenantService.js';
import { tenantLoginPolicyService } from '@enterpriseglue/shared/services/platform-admin/TenantLoginPolicyService.js';
import { parseSignedOidcState } from '@enterpriseglue/backend-host/modules/auth/routes/sso-state.js';
import { runConfigBundleBootstrap } from '@enterpriseglue/backend-host/services/configBundleBootstrap.js';
import { ConfigBundleApplyRun } from '@enterpriseglue/shared/infrastructure/persistence/entities/ConfigBundleApplyRun.js';
import { getActivePlatformAdministratorUserIds } from '@enterpriseglue/shared/services/platform-admin/PlatformAdministratorMembershipService.js';
import { verifyPostgresTenantRls } from '@enterpriseglue/shared/db/postgres-tenant-rls.js';
import { userService } from '@enterpriseglue/shared/services/platform-admin/UserService.js';
import { claimActivePlatformAdministratorMembership, PLATFORM_ADMINISTRATORS_GROUP_ID } from '@enterpriseglue/shared/services/platform-admin/PlatformAdministratorMembershipService.js';
import loginRoutes from '@enterpriseglue/backend-host/modules/auth/routes/login.js';
import meRoutes from '@enterpriseglue/backend-host/modules/auth/routes/me.js';
import engineRoutes from '@enterpriseglue/backend-host/modules/mission-control/engines/routes.js';
import { Tenant } from '@enterpriseglue/shared/infrastructure/persistence/entities/Tenant.js';
import { GitProvider } from '@enterpriseglue/shared/infrastructure/persistence/entities/GitProvider.js';
import { getTenantDatabaseContext, runWithTenantDatabaseContext } from '@enterpriseglue/shared/services/tenant-database-context.js';
import { AuditLog } from '@enterpriseglue/shared/infrastructure/persistence/entities/AuditLog.js';
import { RbacRoleAssignment } from '@enterpriseglue/shared/infrastructure/persistence/entities/RbacRoleAssignment.js';
import { seedGitProviders } from '@enterpriseglue/shared/db/seed/gitProviders.js';
import { setupStatusService } from '@enterpriseglue/shared/services/admin/SetupStatusService.js';

vi.mock('@enterpriseglue/shared/services/email/config.js', async (original) => ({
  ...await original<typeof import('@enterpriseglue/shared/services/email/config.js')>(), sendEmailWithConfig: vi.fn(),
}));
vi.mock('@enterpriseglue/shared/services/email/auth.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('@enterpriseglue/shared/services/email/auth.js')>(),
  sendVerificationEmail: vi.fn(),
}));
vi.mock('@enterpriseglue/backend-host/modules/auth/routes/cloud-passkey-webauthn.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('@enterpriseglue/backend-host/modules/auth/routes/cloud-passkey-webauthn.js')>(),
  generateRegistrationOptions: vi.fn(), verifyRegistrationResponse: vi.fn(),
}));

const suffix=randomUUID().replace(/-/g,'').slice(0,10);
const schema=`global_${suffix}`, ownerName=`owner_${suffix}`, runtimeName=`runtime_${suffix}`, password=`fixture_${suffix}`;
const env=(name:string,fallback:string) => process.env[`MIGRATION_TEST_${name}`] || process.env[name] || fallback;
const connection={type:'postgres' as const, host:env('POSTGRES_HOST','127.0.0.1'),port:Number(env('POSTGRES_PORT','5432')),database:env('POSTGRES_DATABASE','postgres')};
const admin=new DataSource({...connection,username:env('POSTGRES_USER','postgres'),password:env('POSTGRES_PASSWORD','postgres')});
const protocol=new MockOidcProvider({callbackUrl:'http://localhost:5173/api/auth/identity/callback'});
const original={tenancyMode:config.tenancyMode,tenancyCloudRequired:config.tenancyCloudRequired,cloudAccountIdentityEnabled:config.cloudAccountIdentityEnabled,postgresSchema:config.postgresSchema,accountMessages:config.accountMessages};
let owner:DataSource, runtime:DataSource, app:express.Express, providerId:string, microsoftProviderId:string;
let server:Server;
const microsoftIssuer = 'https://login.microsoftonline.com/common/v2.0';

describe('verified global OIDC callback and renewable sessions under forced PostgreSQL RLS', () => {
  beforeAll(async () => {
    Object.assign(config,{tenancyMode:'pooled',tenancyCloudRequired:true,cloudAccountIdentityEnabled:true,postgresSchema:schema,accountMessages:testMessages});
    await admin.initialize();
    await admin.query(`CREATE ROLE ${ownerName} LOGIN PASSWORD '${password}' NOSUPERUSER NOBYPASSRLS`);
    await admin.query(`CREATE ROLE ${runtimeName} LOGIN PASSWORD '${password}' NOSUPERUSER NOBYPASSRLS`);
    await admin.query(`CREATE SCHEMA ${schema} AUTHORIZATION ${ownerName}`);
    const options=new PostgresAdapter().getDataSourceOptions();
    if(options.type!=='postgres') throw new Error('Expected PostgreSQL');
    const build=(username:string) => {const source=new DataSource({...options,...connection,url:undefined,username,password,schema,migrations:[],logging:false,extra:{max:2}}); installPostgresContextBoundary(source);return source;};
    owner=build(ownerName); await owner.initialize(); await owner.synchronize();
    database.current=owner;
    await permissionService.seedRbacFoundation(owner);
    await authzGroupService.seedDefaultPlatformGroups(owner);
    const provider=await identityProviderService.upsert({tenantId:null,key:'identity.oidc.global-fixture',displayName:'Verified fixture',protocol:'oidc',isEnabled:true,authenticationMode:'direct',configuration:protocol.configuration()});
    providerId=provider.id;
    const microsoft = await identityProviderService.upsert({
      tenantId: null, key: 'identity.oidc.microsoft-fixture', displayName: 'Microsoft', protocol: 'oidc',
      isEnabled: true, authenticationMode: 'direct', configuration: { ...protocol.configuration(), issuerUrl: microsoftIssuer + '/' },
    });
    microsoftProviderId = microsoft.id;
    const runner=owner.createQueryRunner();try{await applyPostgresTenantPolicies(runner);}finally{await runner.release();}
    await owner.query(`GRANT USAGE ON SCHEMA ${schema} TO ${runtimeName}`);
    await owner.query(`GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA ${schema} TO ${runtimeName}`);
    runtime=build(runtimeName);await runtime.initialize();assertPostgresContextBoundary(runtime);database.current=runtime;
    vi.stubGlobal('fetch',protocol.fetch.bind(protocol));
    app = express();
    app.set('trust proxy', 'loopback');
    app.use(express.json(), express.urlencoded({ extended: false }));
    installBrowserRequestProtection(app);
    app.use(identityRoutes);app.use(refreshRoutes);app.use(tenantRoutes);app.use(cloudEmailRoutes);app.use(loginRoutes);
    app.use(meRoutes);
    app.use(engineRoutes);
    app.use(rateLimit({ windowMs: 60_000, limit: 50, standardHeaders: true, legacyHeaders: false }));
    app.get('/cloud-probe',requireCloudAccountOrTenantAuth,(req,res)=>res.json({userId:req.user!.userId,sessionClass:req.user!.sessionClass,
      tenantId:req.user!.tenantId, authenticationMethod:req.user!.authenticationMethod, mfaVerified:req.user!.mfaVerified}));
    app.get('/tenant-only-probe',requireAuth,(_req,res)=>res.json({ok:true}));
    app.get('/tenant-permissions-probe',requireAuth,(req,res,next)=>{
      permissionService.getCurrentUserPermissions(req.user!.userId,req.tenant!.tenantId)
        .then(permissions=>res.json({tenantId:req.tenant!.tenantId,platform:permissions.platform})).catch(next);
    });
    app.use((error:any,_req:express.Request,res:express.Response,_next:express.NextFunction)=>res.status(error.statusCode || 500).json({error:error.message}));
    // Supertest's implicit server is otherwise reopened on an ephemeral port
    // for every request. Keep one listener for these multi-request cookie flows.
    server=await new Promise<Server>((resolve,reject)=>{
      const listener=app.listen(0,'127.0.0.1',()=>resolve(listener));
      listener.once('error',reject);
    });
    vi.spyOn(logger,'error');vi.spyOn(logger,'warn');
  },30_000);
  afterAll(async()=>{
    if(server?.listening)await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));
    vi.unstubAllGlobals();vi.restoreAllMocks();database.current=null;
    if(runtime?.isInitialized)await runtime.destroy();if(owner?.isInitialized)await owner.destroy();
    if(admin.isInitialized){await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);await admin.query(`DROP ROLE IF EXISTS ${runtimeName}`);await admin.query(`DROP ROLE IF EXISTS ${ownerName}`);await admin.destroy();}
    Object.assign(config,original);
  });
  async function signIn(subject:string,email:string,returnTo:'/cloud/onboarding'|'/login'='/cloud/onboarding', amr?:string[]) {
    const browser=request.agent(server);
    const start=await browser.get(`/api/auth/cloud-signup/providers/${providerId}/start?returnTo=${encodeURIComponent(returnTo)}`);
    expect(start.status,start.body.error).toBe(302);
    const location=new URL(start.headers.location);
    const state=location.searchParams.get('state')!;
    const parsed=parseSignedOidcState(state)!;
    protocol.setTokenClaims({sub:subject,email,email_verified:true,nonce:parsed.nonce,...(amr?{amr}:{})});
    const callback=await browser.get('/api/auth/identity/callback').query({state,code:'verified-code'});
    return {browser,callback};
  }
  async function browserPost(browser: ReturnType<typeof request.agent>, path: string, body: object = {}) {
    const csrf = await browser.get('/api/csrf-token').expect(200);
    return browser.post(path).set(XSRF_HEADER_NAME, csrf.body.csrfToken).send(body);
  }
  it('preserves and repairs global administrator authority under forced RLS without promoting tenant administrators', async () => {
    const administrator = await userService.createPendingUser({ email: 'ownership-admin@example.test', platformRole: 'admin', createdByUserId: 'fixture-operator' });
    const member = await userService.createPendingUser({ email: 'ownership-member@example.test', createdByUserId: 'fixture-operator' });
    const tenant = await tenantService.create({ name: 'Ownership tenant', slug: 'ownership-tenant', ownerUserId: member.id });
    try {
      const check = (userId: string) => runWithTenantDatabaseContext({ tenantId: tenant.id, tenantSlug: tenant.slug }, () =>
        permissionService.hasPermission('platform:tenants:view', { userId, tenantId: tenant.id, resourceType: 'platform' }));
      expect(await check(administrator.id)).toBe(true);
      expect(await check(member.id)).toBe(false);
      await withPostgresMigrationContext(owner, 'apply', async () => {
        const runner = owner.createQueryRunner();
        try {
          // Limit the historical replay to this test's authorization tables.
          await new BackfillNativeTenantOwnership1700000000125().up({
            connection: { driver: owner.driver, entityMetadatas: owner.entityMetadatas.filter(metadata => ['authz_groups', 'authz_group_memberships'].includes(metadata.tableName)) },
            hasTable: runner.hasTable.bind(runner), query: runner.query.bind(runner),
          } as any);
          expect((await getActivePlatformAdministratorUserIds([administrator.id], owner)).has(administrator.id)).toBe(true);
          await runner.manager.getRepository(AuthzGroupMembership).update({ userId: administrator.id, groupId: PLATFORM_ADMINISTRATORS_GROUP_ID }, { tenantId: 'tenant-default' });
          expect(await getActivePlatformAdministratorUserIds([administrator.id], owner)).toEqual(new Set());
          await new RestorePlatformGroupOwnership1700000000135().up(runner);
        } finally { await runner.release(); }
      }, { tables: new Set(['authz_groups', 'authz_group_memberships']) });
      expect((await getActivePlatformAdministratorUserIds([administrator.id], runtime)).has(administrator.id)).toBe(true);
      expect(await check(administrator.id)).toBe(true);
      expect(await check(member.id)).toBe(false);
      await userService.updateUser(administrator.id, { platformRole: 'user' });
      expect(await check(administrator.id)).toBe(false);
    } finally {
      await admin.query(`DELETE FROM ${schema}.authz_group_memberships WHERE user_id IN ($1,$2)`, [administrator.id, member.id]);
      await admin.query(`DELETE FROM ${schema}.role_assignments WHERE principal_id IN ($1,$2)`, [administrator.id, member.id]);
      await admin.query(`DELETE FROM ${schema}.tenants WHERE id=$1`, [tenant.id]);
      await admin.query(`DELETE FROM ${schema}.users WHERE id IN ($1,$2)`, [administrator.id, member.id]);
    }
  });

  it('reads scoped SSO policy through forced RLS and protects active tenant proxy routes',async()=>{
    const tenant=await tenantService.create({name:'SSO policy fixture',slug:'sso-policy-fixture'});
    const profile={key:'rls.proxy',displayName:'RLS proxy',host:'proxy.example.net',port:8090,enabled:true,scopeKeys:[tenant.id],requiredScopeKeys:[],allowedIdentityProviderHosts:['login.microsoftonline.com'],allowPrivateProxy:false};
    try{
      const initial=await ssoConnectionService.view(tenant.id);expect(initial.connection).toEqual({mode:'direct'});
      await ssoConnectionService.saveCatalogue({profiles:[profile]},undefined,'fixture');
      await runWithTenantDatabaseContext({tenantId:tenant.id,tenantSlug:tenant.slug},()=>runtime.getRepository(TenantLoginPolicy).update({tenantId:tenant.id},{ssoConnectionJson:JSON.stringify({connection:{mode:'proxy',proxyProfileKey:profile.key},ownershipMode:'manual',sourceRef:null,driftStatus:null,lastTest:null})}));
      // A platform service has no ambient tenant DB context. It must not mistake
      // RLS-hidden policy for unset/legacy and permit a direct route.
      expect(getTenantDatabaseContext()).toBeUndefined();
      await expect(ssoConnectionService.resolve(tenant.id)).rejects.toThrow('not qualified');
      await expect(ssoConnectionService.saveCatalogue({profiles:[{...profile,host:'replacement.example.net'}]},undefined,'fixture')).rejects.toThrow('replacement');
      expect((await ssoConnectionService.view(tenant.id)).connection).toEqual({mode:'proxy',proxyProfileKey:profile.key});
    }finally{
      await runWithTenantDatabaseContext({tenantId:tenant.id,tenantSlug:tenant.slug},()=>runtime.getRepository(TenantLoginPolicy).update({tenantId:tenant.id},{ssoConnectionJson:JSON.stringify({connection:{mode:'direct'},ownershipMode:'manual',sourceRef:null,driftStatus:null,lastTest:null})}));
      await ssoConnectionService.saveCatalogue({profiles:[]},undefined,'fixture');
    }
  });

  it('lists only public global choices, exchanges a real signed token, persists identity and renews a tenant-neutral session', async()=>{
    const listed=await request(server).get('/api/auth/cloud-signup/providers');expect(listed.status).toBe(200);
    expect(listed.body).toHaveLength(2);
    expect(listed.body).toEqual(expect.arrayContaining([
      { id: providerId, displayName: 'Verified fixture', protocol: 'oidc' },
      { id: microsoftProviderId, displayName: 'Microsoft', protocol: 'oidc' },
    ]));
    const {browser,callback}=await signIn('verified-a','verified-a@example.test');
    expect(callback.status,JSON.stringify(callback.body)).toBe(302);
    expect(callback.headers.location).toContain('/cloud/onboarding');
    const probe=await browser.get('/cloud-probe');expect(probe.status,JSON.stringify(probe.body)).toBe(200);
    expect(probe.body.sessionClass).toBe('cloud_account');expect(probe.body.tenantId).toBeUndefined();
    expect((await browser.get('/tenant-only-probe')).status).toBe(401);
    expect((await browser.post('/api/auth/refresh').send({})).status).toBe(200);
    const users=await runtime.getRepository(User).findBy({email:'verified-a@example.test'});expect(users).toHaveLength(1);
    const bound=users[0].id;
    expect(await runtime.getRepository(ExternalIdentity).find()).toEqual([]);
    const identities=await runWithPlatformDatabaseCapability({kind:'provider-account',providerId,subjectId:'verified-a',userId:bound},()=>runtime.getRepository(ExternalIdentity).find());expect(identities).toHaveLength(1);
    const memberships=await runWithPlatformDatabaseCapability({kind:'authenticated-account',userId:bound},()=>runtime.getRepository(AuthzGroupMembership).find());expect(memberships.map(row=>row.groupId)).toContain('system.group.authenticated_users');
    const permissions=await permissionService.getCurrentUserPermissions(bound,null);expect(permissions.platform.length).toBeGreaterThan(0);
    expect(await runtime.getRepository(SsoSyncRun).find()).toEqual([]);
    const sessions=await runtime.getRepository(RefreshToken).findBy({userId:bound});expect(sessions).toHaveLength(1);
    const signing = { tenantPlacementV2ShardId: config.tenantPlacementV2ShardId,
      tenantWorkloadReceiptPrivateKey: config.tenantWorkloadReceiptPrivateKey, tenantWorkloadReceiptKeyId: config.tenantWorkloadReceiptKeyId,
      tenantWorkloadReceiptIssuer: config.tenantWorkloadReceiptIssuer, platformCloudIdentityAudience: config.platformCloudIdentityAudience };
    const signer = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    Object.assign(config, { tenantPlacementV2ShardId: 'fixture-shard', tenantWorkloadReceiptPrivateKey: signer.privateKey.export({ format: 'pem', type: 'pkcs8' }),
      tenantWorkloadReceiptKeyId: 'fixture-key', tenantWorkloadReceiptIssuer: 'fixture-issuer', platformCloudIdentityAudience: 'fixture-audience' });
    try {
      const identity = await browserPost(browser, '/api/platform/cloud-identity', { action: 'platform.tenants.self_create', includeRequester: true });
      expect(identity.status, JSON.stringify(identity.body)).toBe(200);
      const payload = JSON.parse(Buffer.from(identity.body.token.split('.')[1], 'base64url').toString());
      expect(payload).toMatchObject({ schemaVersion: 'platform-cloud-identity.enterpriseglue.io/v2',
        action: 'platform.tenants.self_create', sub: 'user:' + bound, requester: { email: 'verified-a@example.test', method: 'sso' } });
    } finally { Object.assign(config, signing); }
    expect(logger.error).not.toHaveBeenCalled();expect(logger.warn).not.toHaveBeenCalled();
  });
  it('returns verified Cloud sign-in to organization login without assigning a tenant from email',async()=>{
    const {browser,callback}=await signIn('verified-a','verified-a@example.test','/login');
    expect(callback.status,JSON.stringify(callback.body)).toBe(302);
    expect(callback.headers.location).toBe(`${config.frontendUrl.replace(/\/$/,'')}/login`);
    const probe=await browser.get('/cloud-probe');
    expect(probe.status).toBe(200);
    expect(probe.body).toMatchObject({sessionClass:'cloud_account'});
    expect(probe.body.tenantId).toBeUndefined();
    const memberships=await browser.get('/api/auth/my-tenants');
    expect(memberships.status).toBe(200);
    expect(memberships.body).toEqual([]);
  });
  it('keeps two verified subjects separate and denies another account scope',async()=>{
    const {browser,callback}=await signIn('verified-b','verified-b@example.test');expect(callback.status,JSON.stringify(callback.body)).toBe(302);
    const probe=await browser.get('/cloud-probe');expect(probe.status).toBe(200);
    const identity=await runWithPlatformDatabaseCapability({kind:'provider-account',providerId,subjectId:'verified-a',userId:probe.body.userId},()=>runtime.getRepository(ExternalIdentity).find());
    expect(identity).toEqual([]);
    const own=await runWithPlatformDatabaseCapability({kind:'authenticated-account',userId:probe.body.userId},()=>runtime.getRepository(AuthzGroupMembership).find());expect(own.every(row=>row.userId===probe.body.userId)).toBe(true);
  });
  it('rejects a bad token before creating user or identity records',async()=>{
    protocol.setFailureMode('invalid_token');
    try{const {callback}=await signIn('rejected','rejected@example.test');expect(callback.status).not.toBe(302);expect(await runtime.getRepository(User).countBy({email:'rejected@example.test'})).toBe(0);}
    finally{protocol.setFailureMode('none');}
  });
  it('preserves manual administrator read authority without exposing other account memberships',async()=>{
    const user=(await runtime.getRepository(User).findBy({email:'verified-a@example.test'}))[0];
    await admin.query(`INSERT INTO ${schema}.authz_group_memberships (id,tenant_id,group_id,user_id,source,source_ref,created_at,updated_at) VALUES ($1,NULL,'system.group.platform_administrators',$2,'manual','manual-platform-administrator',1,1)`,[randomUUID(),user.id]);
    expect((await getActivePlatformAdministratorUserIds([user.id],runtime)).has(user.id)).toBe(true);
    const other=(await runtime.getRepository(User).findBy({email:'verified-b@example.test'}))[0];
    expect((await getActivePlatformAdministratorUserIds([other.id],runtime)).size).toBe(0);
    const rows=await runWithPlatformDatabaseCapability({kind:'authenticated-account',userId:other.id},()=>runtime.getRepository(AuthzGroupMembership).find());
    expect(rows.every(row=>row.userId===other.id)).toBe(true);
    await authzGroupService.seedDefaultPlatformGroups(runtime);
    expect(await authzGroupService.backfillAuthenticatedUserMemberships(runtime)).toEqual({scanned:2,created:0});
  });
  it('requires four command policies and rejects a legacy or extra broad policy during runtime verification',async()=>{
    const verify=async()=>{const runner=runtime.createQueryRunner();try{return await verifyPostgresTenantRls(runner);}finally{await runner.release();}};
    const ready=await verify();expect(ready.expected).toBeGreaterThan(0);expect(ready.enforced).toBe(ready.expected);
    await owner.query(`CREATE POLICY eg_tenant_isolation ON ${schema}.projects USING (true)`);
    expect((await verify()).enforced).toBe(ready.expected-1);
    for(const command of ['select','insert','update','delete'])await owner.query(`DROP POLICY eg_tenant_isolation_${command} ON ${schema}.projects`);
    expect((await verify()).enforced).toBe(ready.expected-1);
    const runner=owner.createQueryRunner();try{await applyPostgresTenantPolicies(runner);}finally{await runner.release();}
    expect((await verify()).enforced).toBe(ready.expected);
  }, 30_000); // This case rewrites every protected table policy, not one query.
  it('applies and replays provider-only startup configuration with a persisted scoped receipt',async()=>{
    const saved={configBootstrapMode:config.configBootstrapMode,configBundlePath:config.configBundlePath,configExpectedSha256:config.configExpectedSha256,configExpectedTenantScope:config.configExpectedTenantScope,configRequireSecretPreflight:config.configRequireSecretPreflight};
    const directory=await mkdtemp(join(tmpdir(),'eg-bootstrap-rls-'));
    const payload={bundle:{apiVersion:'enterpriseglue.ai/v1beta1',kind:'EnterpriseGlueConfigBundle',metadata:{key:'platform.signup-fixture',owner:'platform-team'},tenantKey:'platform',mode:'additive',imports:['./identity-providers.json']},files:{'./identity-providers.json':{identityProviders:[{key:'bootstrap-oidc',type:'oidc',authenticationMode:'direct',enabled:true,oidc:{...protocol.configuration(),clientSecretRef:'env://EG_CONFIG_BUNDLE_SECRET',clientAuthentication:'client_secret_post'},sync:{triggers:['login'],requiredForLogin:true,incompleteEntitlements:'fail_closed',connectorCapability:'claim_only',scheduled:false}}]}}};
    const bytes=JSON.stringify(payload),file=join(directory,'bundle.json');await writeFile(file,bytes);
    Object.assign(config,{configBootstrapMode:'apply',configBundlePath:file,configExpectedSha256:createHash('sha256').update(bytes).digest('hex'),configExpectedTenantScope:'platform',configRequireSecretPreflight:true});
    vi.stubEnv('EG_CONFIG_BUNDLE_SECRET','disposable-protocol-client-secret');
    try{
      expect((await runConfigBundleBootstrap()).status).toBe('applied');
      expect((await runConfigBundleBootstrap()).status).toBe('applied');
      expect(await runtime.getRepository(ConfigBundleApplyRun).find()).toEqual([]);
      const receipts=await runWithPlatformDatabaseCapability({kind:'config-bootstrap',bundleKey:'platform.signup-fixture',providerKeys:['bootstrap-oidc']},()=>runtime.getRepository(ConfigBundleApplyRun).find());
      expect(receipts).toHaveLength(1);expect(receipts[0].status).toBe('succeeded');
      expect(JSON.parse(receipts[0].resultJson!).bootstrap.status).toBe('applied');

      // Simulate a previous compiler's preview while preserving the original file
      // digest, scope and completed startup. The next boot must reuse this row.
      const scope = { kind: 'config-bootstrap' as const, bundleKey: payload.bundle.metadata.key, providerKeys: ['bootstrap-oidc'] };
      const previousHash = createHash('sha256').update('earlier compiler output').digest('hex');
      const stored = JSON.parse(receipts[0].resultJson!);
      await runWithPlatformDatabaseCapability(scope, () => runtime.getRepository(ConfigBundleApplyRun).update(
        { id: receipts[0].id },
        { canonicalHash: previousHash, resultJson: JSON.stringify({ ...stored, canonicalHash: previousHash }) },
      ));
      expect((await runConfigBundleBootstrap()).status).toBe('applied');
      const restarted = await runWithPlatformDatabaseCapability(scope, () => runtime.getRepository(ConfigBundleApplyRun).find());
      expect(restarted).toMatchObject([{ id: receipts[0].id, canonicalHash: previousHash }]);
      expect(JSON.parse(restarted[0].resultJson!)).toEqual({ ...stored, canonicalHash: previousHash });
      expect(await runtime.getRepository(ConfigBundleApplyRun).find()).toEqual([]);
      expect(await runWithPlatformDatabaseCapability({ ...scope, bundleKey: 'platform.other' },
        () => runtime.getRepository(ConfigBundleApplyRun).find())).toEqual([]);
    }finally{Object.assign(config,saved);vi.unstubAllEnvs();await rm(directory,{recursive:true,force:true});}
  });
  it('bounds login diagnostics to one provider/run and revokes deferred diagnostic work',async()=>{
    const runId=randomUUID();
    const insert=(id:string,provider:string)=>runtime.query(`INSERT INTO ${schema}.sso_sync_runs (id,tenant_id,provider_id,trigger,status,started_at) VALUES ($1,NULL,$2,'login','running',1)`,[id,provider]);
    let release!:()=>void;const gate=new Promise<void>(resolve=>{release=resolve;});let deferred!:Promise<unknown>;
    await runWithPlatformDatabaseCapability({kind:'provider-login',providerId,subjectId:'verified-a',runId},async()=>{
      await insert(runId,providerId);
      await expect(insert(randomUUID(),providerId)).rejects.toThrow('row-level security');
      await expect(insert(randomUUID(),'other-provider')).rejects.toThrow('row-level security');
      const rows=await runtime.getRepository(SsoSyncRun).find();expect(rows.map(row=>row.id)).toEqual([runId]);
      deferred=(async()=>{await gate;return runtime.getRepository(SsoSyncRun).find();})();
    });
    release();expect(await deferred).toEqual([]);
  });
  it('seeds Git defaults only for the canonical active tenant, without global rows',async()=>{
    await expect(seedGitProviders()).rejects.toThrow('canonical active default tenant');
    await runtime.getRepository(Tenant).insert({id:'tenant-default',name:'Default',slug:'default',status:'active',placementKey:'fixture',placementEpoch:1,createdByUserId:null,createdAt:1,updatedAt:1});
    await seedGitProviders();await seedGitProviders();
    expect(await runtime.getRepository(GitProvider).find()).toEqual([]);
    const providers=await runWithTenantDatabaseContext({tenantId:'tenant-default',tenantSlug:'default'},()=>runtime.getRepository(GitProvider).find());
    expect(providers).toHaveLength(4);expect(providers.every(provider=>provider.tenantId==='tenant-default')).toBe(true);
    await runtime.getRepository(Tenant).update({id:'tenant-default'},{status:'suspended'});
    await expect(seedGitProviders()).rejects.toThrow('canonical active default tenant');
  });

  const adminMemberships = (userId: string) => runWithPlatformDatabaseCapability({ kind: 'authenticated-account', userId }, () =>
    runtime.getRepository(AuthzGroupMembership).findBy({ userId, groupId: PLATFORM_ADMINISTRATORS_GROUP_ID }));

  it('grants and revokes manual administration through the existing user command without removing source-managed administration', async () => {
    const target = await userService.createPendingUser({ email: 'manual-command@example.test', platformRole: 'admin', createdByUserId: 'fixture-operator' });
    expect(target.platformRole).toBe('admin');
    expect((await adminMemberships(target.id)).map(row => row.source)).toEqual(['manual']);
    await runtime.transaction(manager => authzGroupService.ensureLegacyPlatformAdministratorMembershipWithManager(manager, target.id));
    const demoted = await userService.updateUser(target.id, { platformRole: 'user' });
    expect(demoted.platformRole).toBe('admin'); // Legacy source remains authoritative.
    expect((await adminMemberships(target.id)).map(row => row.source)).toEqual(['system']);
    await userService.updateUser(target.id, { platformRole: 'admin' });
    expect((await adminMemberships(target.id)).map(row => row.source).sort()).toEqual(['manual', 'system']);
  });

  it('denies unscoped, wrong-target and source-changing administrator mutations under the restricted role', async () => {
    const target = await userService.createPendingUser({ email: 'manual-denial@example.test', createdByUserId: 'fixture-operator' });
    const repo = runtime.getRepository(AuthzGroupMembership);
    const row = { id: randomUUID(), tenantId: null, groupId: PLATFORM_ADMINISTRATORS_GROUP_ID, userId: target.id, source: 'manual', sourceRef: 'manual-platform-administrator', expiresAt: null, createdById: null, createdAt: 1, updatedAt: 1 };
    await expect(repo.insert(row)).rejects.toThrow('row-level security');
    await expect(runtime.transaction(manager => authzGroupService.ensureManualPlatformAdministratorMembershipWithManager(manager, target.id))).rejects.toThrow('Explicit manual administrator grant');
    await expect(runWithPlatformDatabaseCapability({ kind: 'manual-administrator-grant', userId: 'different-user' }, () => repo.insert(row))).rejects.toThrow('row-level security');
    await expect(runWithPlatformDatabaseCapability({ kind: 'manual-administrator-grant', userId: target.id }, () => repo.insert({ ...row, source: 'system' }))).rejects.toThrow('row-level security');
    await expect(runWithPlatformDatabaseCapability({ kind: 'manual-administrator-grant', userId: target.id }, () => repo.insert({ ...row, sourceRef: 'another-source' }))).rejects.toThrow('row-level security');
    expect(await adminMemberships(target.id)).toEqual([]);
    await userService.updateUser(target.id, { platformRole: 'admin' });
    expect((await runWithPlatformDatabaseCapability({ kind: 'manual-administrator-revoke', userId: 'different-user' }, () => repo.delete({ userId: target.id }))).affected).toBe(0);
    expect((await adminMemberships(target.id))).toHaveLength(1);
  });

  it('allows only an exact active recovery no-op snapshot, denying every persisted-field change', async () => {
    const target = await userService.createPendingUser({ email: 'recovery-claim@example.test', platformRole: 'admin', createdByUserId: 'fixture-operator' });
    const row = (await adminMemberships(target.id))[0];
    const capability = { kind: 'administrator-recovery-claim' as const, userId: row.userId, membershipId: row.id, source: row.source,
      sourceRef: row.sourceRef, expiresAt: row.expiresAt === null ? null : String(row.expiresAt), createdById: row.createdById,
      createdAt: String(row.createdAt), updatedAt: String(row.updatedAt) };
    await expect(runtime.transaction(manager => claimActivePlatformAdministratorMembership(target.id, manager))).resolves.toBe(true);
    const mutations = [{ id: randomUUID() }, { tenantId: 'foreign-tenant' }, { groupId: 'system.group.authenticated_users' },
      { userId: 'other-user' }, { source: 'system' }, { sourceRef: 'other-source' }, { expiresAt: Date.now() + 60_000 },
      { createdById: 'other-actor' }, { createdAt: Number(row.createdAt) + 1 }, { updatedAt: Number(row.updatedAt) + 1 }];
    for (const mutation of mutations) {
      await expect(runWithPlatformDatabaseCapability(capability, () => runtime.getRepository(AuthzGroupMembership).update({ id: row.id }, mutation))).rejects.toThrow('row-level security');
    }
    expect(await adminMemberships(target.id)).toEqual([row]);
    await admin.query(`UPDATE ${schema}.authz_group_memberships SET expires_at=1 WHERE id=$1`, [row.id]);
    // Even a stale caller clock cannot override PostgreSQL's actual expiry check.
    await expect(runtime.transaction(manager => claimActivePlatformAdministratorMembership(target.id, manager, 0))).resolves.toBe(false);
  });

  it('rolls back user creation and manual grants when their audit insert fails', async () => {
    await admin.query(`CREATE FUNCTION ${schema}.reject_manual_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.details::jsonb->>'sourceRef'='manual-platform-administrator' THEN RAISE EXCEPTION 'fixture manual audit failure'; END IF; RETURN NEW; END $$`);
    await admin.query(`CREATE TRIGGER reject_manual_audit BEFORE INSERT ON ${schema}.audit_logs FOR EACH ROW EXECUTE FUNCTION ${schema}.reject_manual_audit()`);
    try {
      // Audit logging catches its own error; the query boundary still refuses
      // any further work/commit in the now-aborted transaction.
      await expect(userService.createPendingUser({ email: 'manual-rollback@example.test', platformRole: 'admin', createdByUserId: 'fixture-operator' })).rejects.toThrow('Failed transaction requires rollback');
      expect(await runtime.getRepository(User).countBy({ email: 'manual-rollback@example.test' })).toBe(0);
    } finally {
      await admin.query(`DROP TRIGGER reject_manual_audit ON ${schema}.audit_logs`);
      await admin.query(`DROP FUNCTION ${schema}.reject_manual_audit()`);
    }
  });

  it('rolls back failed demotion and atomically revokes existing sessions when demotion succeeds', async () => {
    const target = await userService.createPendingUser({ email: 'demote-rollback@example.test', platformRole: 'admin', createdByUserId: 'fixture-operator' });
    const before = (await runtime.getRepository(User).findOneBy({ id: target.id }))!;
    const tokenId = randomUUID();
    await runtime.getRepository(RefreshToken).insert({ id: tokenId, userId: target.id, tenantId: null, tokenHash: randomUUID(), expiresAt: Date.now() + 60_000, createdAt: Date.now(), revokedAt: null });
    await admin.query(`CREATE FUNCTION ${schema}.reject_manual_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.details::jsonb->>'sourceRef'='manual-platform-administrator' THEN RAISE EXCEPTION 'fixture manual audit failure'; END IF; RETURN NEW; END $$`);
    await admin.query(`CREATE TRIGGER reject_manual_audit BEFORE INSERT ON ${schema}.audit_logs FOR EACH ROW EXECUTE FUNCTION ${schema}.reject_manual_audit()`);
    try {
      await expect(userService.updateUser(target.id, { platformRole: 'user' })).rejects.toThrow('Failed transaction requires rollback');
      expect((await runtime.getRepository(User).findOneBy({ id: target.id }))!.updatedAt).toBe(before.updatedAt);
      expect((await adminMemberships(target.id))).toHaveLength(1);
      expect((await runtime.getRepository(RefreshToken).findOneBy({ id: tokenId }))!.revokedAt).toBeNull();
    } finally {
      await admin.query(`DROP TRIGGER reject_manual_audit ON ${schema}.audit_logs`);
      await admin.query(`DROP FUNCTION ${schema}.reject_manual_audit()`);
    }
    expect((await userService.updateUser(target.id, { platformRole: 'user' })).platformRole).toBe('user');
    expect((await adminMemberships(target.id))).toHaveLength(0);
    expect((await runtime.getRepository(User).findOneBy({ id: target.id }))!.authSessionVersion).toBe(Number(before.authSessionVersion || 0) + 1);
    expect((await runtime.getRepository(RefreshToken).findOneBy({ id: tokenId }))!.revokedAt).not.toBeNull();
  });

  it('verifies the actual password before recovery claims and stops recovery after manual demotion', async () => {
    const result = await userService.createUser({ email: 'real-recovery@example.test', platformRole: 'admin', createdByUserId: 'fixture-operator' });
    const recoveryApp = express(); recoveryApp.use(express.json()); recoveryApp.use(loginRoutes);
    recoveryApp.use((error: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => res.status(error.statusCode || 500).json({ error: error.message }));
    const login = (password: string) => request(recoveryApp).post('/api/auth/recovery/login').send({ email: result.user.email, password });
    expect((await login('incorrect-password')).status).toBe(401);
    expect(await runtime.getRepository(RefreshToken).countBy({ userId: result.user.id })).toBe(0);
    const success = await login(result.temporaryPassword);
    expect(success.status, JSON.stringify(success.body)).toBe(200);
    expect(await runtime.getRepository(RefreshToken).countBy({ userId: result.user.id })).toBe(1);
    await userService.updateUser(result.user.id, { platformRole: 'user' });
    const denied = await login(result.temporaryPassword);
    expect(denied.status, JSON.stringify(denied.body)).toBe(401);
    expect(denied.body.error).toBe('Invalid email or password');
    const sessions = await runtime.getRepository(RefreshToken).findBy({ userId: result.user.id });
    expect(sessions).toHaveLength(1); expect(sessions[0].revokedAt).not.toBeNull();
  });

  it.each(['updateUser', 'deactivateUser'] as const)('removes only the canonical inactive user baseline through %s', async method => {
    const target = await userService.createPendingUser({ email: `baseline-${method}@example.test`, createdByUserId: 'fixture-operator' });
    const profile = await userService.getUser(target.id);
    expect(PlatformUserResponseSchema.parse(profile)).toEqual(profile);
    await expect(userService.updateUser(target.id, { firstName: 'Unverified ownership override' })).rejects.toMatchObject({ statusCode: 409 });
    const baseline = () => runWithPlatformDatabaseCapability({ kind: 'authenticated-account', userId: target.id }, () =>
      runtime.getRepository(AuthzGroupMembership).findBy({ userId: target.id, groupId: 'system.group.authenticated_users' }));
    expect(await baseline()).toHaveLength(1);
    await expect(runtime.transaction(manager => authzGroupService.removeAuthenticatedUserMembershipWithManager(manager, target.id))).rejects.toThrow('persisted inactive user');
    await expect(runtime.transaction(manager => authzGroupService.removeAuthenticatedUserMembershipWithManager(manager, 'unknown-user'))).rejects.toThrow('persisted inactive user');
    const { userDirectoryService } = await import('@enterpriseglue/shared/services/platform-admin/UserDirectoryService.js');
    if (method === 'updateUser') {
      await expect(userService.updateUser(target.id, { isActive: false })).rejects.toMatchObject({ statusCode: 409 });
      expect(await baseline()).toHaveLength(1);
      await userDirectoryService.deactivate({ userId: target.id, actorId: 'fixture-operator', tenantId: null, reason: 'Fixture containment' });
    } else await userService.deactivateUser(target.id);
    expect(await baseline()).toHaveLength(0);
    expect((await runtime.getRepository(User).findOneBy({ id: target.id }))!.isActive).toBe(false);
    await expect(userService.updateUser(target.id, { isActive: true })).rejects.toMatchObject({ statusCode: 409 });
    await userDirectoryService.reactivate({ userId: target.id, actorId: 'fixture-operator', tenantId: null, reason: 'Fixture restoration' });
    expect(await baseline()).toHaveLength(1);
    const revocation = await userDirectoryService.revokeSessions({ userId: target.id, actorId: 'fixture-operator', tenantId: null, reason: 'Fixture session invalidation' });
    expect(revocation.authSessionVersion).toBe(3);
    expect(getPlatformDatabaseCapability()).toBeUndefined();
    const audits = await admin.query(`SELECT action, details FROM ${schema}.audit_logs WHERE resource_id=$1`, [target.id]);
    expect(audits).toEqual(expect.arrayContaining([
      expect.objectContaining({ action: 'identity.user.reactivate' }),
      expect.objectContaining({ action: 'identity.user.sessions.revoke' }),
    ]));
    if (method === 'updateUser') expect(audits).toContainEqual(expect.objectContaining({ action: 'identity.user.deactivate' }));
    const forbidden = { id: randomUUID(), tenantId: null, userId: 'fixture-operator', action: 'identity.user.deactivate', resourceType: 'user', resourceId: target.id,
      ipAddress: null, userAgent: null, details: '{}', createdAt: Date.now() };
    await expect(runtime.getRepository(AuditLog).insert(forbidden)).rejects.toThrow('row-level security');
    await expect(runWithPlatformDatabaseCapability({ kind: 'audit-append', rowId: randomUUID() }, () => runtime.getRepository(AuditLog).insert(forbidden))).rejects.toThrow('row-level security');
    expect(getPlatformDatabaseCapability()).toBeUndefined();
  });

  it('creates a tenant and its audited owner assignment from the platform context without leaking tenant scope', async () => {
    const target = await userService.createPendingUser({ email: 'tenant-creator@example.test', createdByUserId: 'fixture-operator' });
    vi.mocked(logger.error).mockClear();
    const created = await tenantService.create({ name: 'Created tenant', slug: ' Created-Tenant ', ownerUserId: target.id });
    expect(created.slug).toBe('created-tenant');
    expect(getTenantDatabaseContext()).toBeUndefined();
    const assignments = await runtime.getRepository(RbacRoleAssignment).findBy({ tenantId: created.id, principalId: target.id });
    expect(assignments).toHaveLength(1);
    expect(assignments[0]).toMatchObject({ scopeType: 'tenant', scopeId: created.id });
    const audits = await runWithTenantDatabaseContext({ tenantId: created.id, tenantSlug: created.slug }, () =>
      runtime.getRepository(AuditLog).findBy({ tenantId: created.id, action: 'authz.role_assignment.create' }));
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ userId: target.id, resourceId: assignments[0].id });
    expect(await runtime.getRepository(AuditLog).findBy({ tenantId: created.id })).toEqual([]);
    const providers = runtime.getRepository(GitProvider);
    const tenantProviders = await runWithTenantDatabaseContext({ tenantId: created.id, tenantSlug: created.slug }, () => providers.find());
    expect(tenantProviders).toEqual([expect.objectContaining({ tenantId: created.id, type: 'github', isActive: true })]);
    expect(await providers.find()).toEqual([]);
    expect(await runWithTenantDatabaseContext({ tenantId: 'tenant-default', tenantSlug: 'default' }, () =>
      providers.findBy({ tenantId: created.id }))).toEqual([]);
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('rolls back tenant creation, GitHub defaults and owner assignment when the tenant audit fails', async () => {
    const target = await userService.createPendingUser({ email: 'tenant-rollback@example.test', createdByUserId: 'fixture-operator' });
    const readProviderCount = async () => (await admin.query(`SELECT COUNT(*)::int AS count FROM ${schema}.git_providers`))[0].count;
    const providerCount = await readProviderCount();
    await admin.query(`CREATE FUNCTION ${schema}.reject_tenant_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action='authz.role_assignment.create' THEN RAISE EXCEPTION 'fixture tenant audit failure'; END IF; RETURN NEW; END $$`);
    await admin.query(`CREATE TRIGGER reject_tenant_audit BEFORE INSERT ON ${schema}.audit_logs FOR EACH ROW EXECUTE FUNCTION ${schema}.reject_tenant_audit()`);
    try {
      await expect(tenantService.create({ name: 'Rollback tenant', slug: 'rollback-tenant', ownerUserId: target.id })).rejects.toThrow('fixture tenant audit failure');
      expect(await runtime.getRepository(Tenant).countBy({ slug: 'rollback-tenant' })).toBe(0);
      expect(await runtime.getRepository(RbacRoleAssignment).countBy({ principalId: target.id, scopeType: 'tenant' })).toBe(0);
      expect(await readProviderCount()).toBe(providerCount);
      expect(getTenantDatabaseContext()).toBeUndefined();
    } finally {
      await admin.query(`DROP TRIGGER reject_tenant_audit ON ${schema}.audit_logs`);
      await admin.query(`DROP FUNCTION ${schema}.reject_tenant_audit()`);
    }
  });

  it('resolves real pooled setup status with a fast caller witness and one delegated boolean query', async () => {
    const administrator = await userService.createPendingUser({ email: 'setup-admin@example.test', platformRole: 'admin', createdByUserId: 'fixture-operator' });
    const delegate = await userService.createPendingUser({ email: 'setup-delegate@example.test', createdByUserId: 'fixture-operator' });
    const membership = runtime.getRepository(AuthzGroupMembership);
    const find = vi.spyOn(membership, 'find');
    const createQueryBuilder = vi.spyOn(membership, 'createQueryBuilder');
    const userFind = vi.spyOn(runtime.getRepository(User), 'find');
    try {
      expect((await setupStatusService.getSetupStatus(administrator.id)).isConfigured).toBe(true);
      expect(find).toHaveBeenCalledTimes(1); expect(createQueryBuilder).not.toHaveBeenCalled();
      find.mockClear(); createQueryBuilder.mockClear();
      expect((await setupStatusService.getSetupStatus(delegate.id)).isConfigured).toBe(true);
      expect(find).toHaveBeenCalledTimes(1); expect(createQueryBuilder).toHaveBeenCalledTimes(1);
      expect(userFind).not.toHaveBeenCalled();
    } finally { find.mockRestore(); createQueryBuilder.mockRestore(); userFind.mockRestore(); }
  });

  it('reports no administrator when only expired, inactive-user, or tenant-scoped lookalike grants remain', async () => {
    const lookalike = await userService.createPendingUser({ email: 'setup-lookalike@example.test', createdByUserId: 'fixture-operator' });
    const inactive = await userService.createPendingUser({ email: 'setup-inactive@example.test', createdByUserId: 'fixture-operator' });
    const before = await admin.query(`SELECT id, expires_at FROM ${schema}.authz_group_memberships WHERE tenant_id IS NULL AND group_id=$1`, [PLATFORM_ADMINISTRATORS_GROUP_ID]);
    const tenant = await tenantService.create({ name: 'Setup lookalike', slug: 'setup-lookalike' });
    const membershipId = randomUUID();
    const inactiveMembershipId = randomUUID();
    try {
      await admin.query(`UPDATE ${schema}.authz_group_memberships SET expires_at=1 WHERE tenant_id IS NULL AND group_id=$1`, [PLATFORM_ADMINISTRATORS_GROUP_ID]);
      await admin.query(`UPDATE ${schema}.users SET is_active=false WHERE id=$1`, [inactive.id]);
      await admin.query(`INSERT INTO ${schema}.authz_group_memberships (id,tenant_id,group_id,user_id,source,source_ref,expires_at,created_at,updated_at)
        VALUES ($1,NULL,$2,$3,'manual','fixture-inactive-administrator',NULL,1,1)`, [inactiveMembershipId, PLATFORM_ADMINISTRATORS_GROUP_ID, inactive.id]);
      expect((await setupStatusService.getSetupStatus(lookalike.id)).isConfigured).toBe(false);
      await runWithTenantDatabaseContext({ tenantId: tenant.id, tenantSlug: tenant.slug }, () => runtime.getRepository(AuthzGroupMembership).insert({
        id: membershipId, tenantId: tenant.id, groupId: PLATFORM_ADMINISTRATORS_GROUP_ID, userId: lookalike.id,
        source: 'manual', sourceRef: 'fixture-lookalike', expiresAt: null, createdById: null, createdAt: Date.now(), updatedAt: Date.now(),
      }));
      const result = await runWithTenantDatabaseContext({ tenantId: tenant.id, tenantSlug: tenant.slug }, () => setupStatusService.getSetupStatus(lookalike.id));
      expect(result).toMatchObject({ isConfigured: false, checks: { hasAdminUser: false }, requiredActions: ['Configure admin user'] });
      expect(getTenantDatabaseContext()).toBeUndefined();
    } finally {
      await admin.query(`DELETE FROM ${schema}.authz_group_memberships WHERE id IN ($1,$2)`, [membershipId, inactiveMembershipId]);
      for (const row of before) await admin.query(`UPDATE ${schema}.authz_group_memberships SET expires_at=$1 WHERE id=$2`, [row.expires_at, row.id]);
    }
  });

  it('derives a real tenant session from verified global identity and retains only its own global baseline on refresh', async()=>{
    await request(server).get('/api/auth/me/version').expect(401);
    const {browser,callback}=await signIn('verified-tenant','verified-tenant@example.test');
    expect(callback.status,JSON.stringify(callback.body)).toBe(302);
    const accountVersion = await browser.get('/api/auth/me/version').expect(200);
    expect(Object.keys(accountVersion.body)).toEqual(['version']);
    const user=await runtime.getRepository(User).findOneByOrFail({email:'verified-tenant@example.test'});
    const target={id:'tenant-session-a',slug:'tenant-session-a',name:'Session tenant',status:'active' as const,
      placementKey:'fixture',placementEpoch:1,createdByUserId:null,createdAt:1,updatedAt:1};
    await runtime.getRepository(Tenant).insert(target);
    await runtime.getRepository(Tenant).insert({...target,id:'tenant-session-b',slug:'tenant-session-b'});
    await runWithTenantDatabaseContext({tenantId:target.id,tenantSlug:target.slug},()=>tenantService.addMember(target.id,user.id,'member','fixture-operator'));
    vi.mocked(logger.error).mockClear();vi.mocked(logger.warn).mockClear();
    const refused=await browserPost(browser, '/api/auth/switch-tenant', {tenantSlug:'tenant-session-b'});
    expect(refused.status,JSON.stringify(refused.body)).toBe(403);
    const switched=await browserPost(browser, '/api/auth/switch-tenant', {tenantSlug:target.slug});
    expect(switched.status,JSON.stringify(switched.body)).toBe(200);
    expect(switched.body).toEqual({tenantId:target.id,tenantSlug:target.slug});
    await browser.get('/api/auth/me/version').expect(200, accountVersion.body);
    const probe=await browser.get('/tenant-permissions-probe');
    expect(probe.status,JSON.stringify(probe.body)).toBe(200);
    expect(probe.body.tenantId).toBe(target.id);expect(probe.body.platform.length).toBeGreaterThan(0);
    const refreshed=await browser.post('/api/auth/refresh').send({});
    expect(refreshed.status,JSON.stringify(refreshed.body)).toBe(200);
    expect((await browser.get('/tenant-permissions-probe')).status).toBe(200);
    const memberships=await runWithTenantDatabaseContext({tenantId:target.id,tenantSlug:target.slug},()=>
      runWithPlatformDatabaseCapability({kind:'authenticated-account',userId:user.id},()=>runtime.getRepository(AuthzGroupMembership).find()));
    expect(memberships).not.toHaveLength(0);
    expect(memberships.every(row=>row.userId===user.id)).toBe(true);
    const sessions=await runtime.getRepository(RefreshToken).findBy({userId:user.id,tenantId:target.id});
    expect(sessions).not.toHaveLength(0);expect(sessions.every(row=>row.identityProviderId===providerId)).toBe(true);
    expect(logger.error).not.toHaveBeenCalled();expect(logger.warn).not.toHaveBeenCalled();
  });

  it('enforces company SSO for existing tenant sessions, refresh and switching, with a platform recovery path', async () => {
    const { browser: existing, callback } = await signIn('sso-only-owner', 'sso-only-owner@example.test');
    expect(callback.status, callback.body.error).toBe(302);
    const user = await runtime.getRepository(User).findOneByOrFail({ email: 'sso-only-owner@example.test' });
    const tenant = await tenantService.create({ name: 'SSO-only tenant', slug: 'sso-only-tenant', ownerUserId: user.id });
    const tenantContext = { tenantId: tenant.id, tenantSlug: tenant.slug };
    const policy = { localPasswordMode: 'disabled' as const, providerSelectionMode: 'chooser' as const };
    await expect(runWithTenantDatabaseContext(tenantContext, () => tenantLoginPolicyService.upsert(tenant.id, policy, user.id)))
      .rejects.toThrow('Enable a company sign-in provider');
    const switchTenant = (browser: typeof existing) => browserPost(browser, '/api/auth/switch-tenant', { tenantSlug: tenant.slug });
    expect((await switchTenant(existing)).status).toBe(200);
    const companyCallbackPath = `/api/t/${tenant.slug}/auth/identity/callback`;
    const company = await runWithTenantDatabaseContext(tenantContext, () => identityProviderService.upsert({
      tenantId: tenant.id, key: 'identity.oidc.company-fixture', displayName: 'Company', protocol: 'oidc', isEnabled: true,
      authenticationMode: 'direct', configuration: { ...protocol.configuration(), callbackUrl: `http://localhost:5173${companyCallbackPath}` },
    }));
    const finishCompanySignIn = async (browser: typeof existing, start: request.Response) => {
      expect(start.status, start.body.error).toBe(302);
      const state = new URL(start.headers.location).searchParams.get('state');
      const parsed = state && parseSignedOidcState(state);
      if (!state || !parsed) throw new Error('Company sign-in did not issue signed state');
      protocol.setTokenClaims({ sub: 'company-owner', email: user.email, email_verified: true, nonce: parsed.nonce });
      return browser.get(companyCallbackPath).query({ state, code: 'verified-company-code' });
    };
    const returnTo = `/t/${tenant.slug}/`;
    const linked = await finishCompanySignIn(existing,
      await existing.get(`/api/auth/me/identity-providers/${company.id}/link`).query({ returnTo }));
    expect(linked.status, linked.body.error).toBe(302);
    const links = await existing.get('/api/auth/me/identity-providers').expect(200);
    expect(links.body.providers).toContainEqual(expect.objectContaining({ id: company.id, linked: true }));
    const policyCsrf = await existing.get('/api/csrf-token').expect(200);
    const updated = await existing.put(`/api/t/${tenant.slug}/tenant/login-policy`)
      .set(XSRF_HEADER_NAME, policyCsrf.body.csrfToken)
      .send(policy);
    expect(updated.status, updated.body.error).toBe(200);
    expect((await existing.get('/tenant-only-probe')).status).toBe(403);
    expect((await existing.post('/api/auth/refresh').send({})).status).toBe(403);
    const { browser: cloud } = await signIn('sso-only-owner', 'sso-only-owner@example.test');
    expect((await cloud.get('/cloud-probe')).status).toBe(200);
    expect((await switchTenant(cloud)).status).toBe(403);

    const companyBrowser = request.agent(server);
    const signedIn = await finishCompanySignIn(companyBrowser,
      await companyBrowser.get(`/api/t/${tenant.slug}/auth/providers/${company.id}/start`).query({ returnTo }));
    expect(signedIn.status, signedIn.body.error).toBe(302);
    expect((await companyBrowser.get('/cloud-probe').expect(200)).body).toMatchObject({ userId: user.id, tenantId: tenant.id });
    expect(await runtime.getRepository(User).countBy({ email: user.email })).toBe(1);
    expect((await companyBrowser.get('/tenant-only-probe')).status).toBe(200);
    expect((await companyBrowser.post('/api/auth/refresh').send({})).status).toBe(200);

    const recoveryPath = `/api/t/${tenant.slug}/tenant/login-policy/recover`;
    const deniedRecovery = await browserPost(companyBrowser, recoveryPath);
    expect(deniedRecovery.status).toBe(403);
    expect(deniedRecovery.body.error).not.toBe('Invalid CSRF token');
    const operatorEmail = 'sso-recovery@example.test';
    const { browser: initialOperator } = await signIn('sso-recovery', operatorEmail);
    const operator = await initialOperator.get('/cloud-probe').expect(200);
    await userService.updateUser(operator.body.userId, { platformRole: 'admin' });
    const originalMfaRequired = config.cloudPlatformAdminMfaRequired;
    config.cloudPlatformAdminMfaRequired = true;
    try {
      const { browser: verifiedOperator } = await signIn('sso-recovery', operatorEmail, '/login', ['pwd', 'mfa']);
      await verifiedOperator.get('/cloud-probe').expect(200);
      expect((await browserPost(verifiedOperator, recoveryPath)).status).toBe(401);
      expect((await browserPost(verifiedOperator, '/api/auth/recovery/session')).status).toBe(204);
      const restored = await browserPost(verifiedOperator, recoveryPath);
      expect(restored.status, restored.body.error).toBe(200);
      expect(restored.body).toMatchObject({ localPasswordMode: 'auto', providerSelectionMode: 'chooser' });
    } finally {
      config.cloudPlatformAdminMfaRequired = originalMfaRequired;
    }
    expect((await switchTenant(cloud)).status).toBe(200);
  }, 30_000);

  it('requires authoritative second-factor evidence on new and existing administrator sessions', async () => {
    const email = 'mfa-admin@example.test';
    const subject = 'mfa-admin';
    const saved = config.cloudPlatformAdminMfaRequired;
    const initial = await signIn(subject, email);
    const account = await initial.browser.get('/cloud-probe');
    expect(account.status).toBe(200);
    await userService.updateUser(account.body.userId, { platformRole: 'admin' });
    const previous = await signIn(subject, email, '/login', ['otp']);
    expect((await previous.browser.get('/cloud-probe')).status).toBe(200);
    config.cloudPlatformAdminMfaRequired = true;
    try {
      expect((await previous.browser.get('/cloud-probe')).status).toBe(401);
      expect((await previous.browser.post('/api/auth/refresh').send({})).status).toBe(401);

      const insufficient = await signIn(subject, email, '/login', ['hwk']);
      const refused = new URL(insufficient.callback.headers.location);
      expect(refused.pathname).toBe('/login');
      expect(refused.searchParams.get('error')).toBe('PLATFORM_ADMINISTRATOR_MFA_REQUIRED');
      expect((await insufficient.browser.get('/cloud-probe')).status).toBe(401);

      const verified = await signIn(subject, email, '/cloud/onboarding', ['pwd', 'mfa']);
      expect(new URL(verified.callback.headers.location).pathname).toBe('/cloud/onboarding');
      expect((await verified.browser.get('/cloud-probe')).status).toBe(200);
      expect((await verified.browser.post('/api/auth/refresh').send({})).status).toBe(200);
      expect((await verified.browser.get('/cloud-probe')).status).toBe(200);

      const member = await signIn('mfa-member', 'mfa-member@example.test');
      expect((await member.browser.get('/cloud-probe')).status).toBe(200);
      expect((await browserPost(member.browser, '/api/auth/recovery/session')).status).toBe(401);
      expect((await verified.browser.post('/api/auth/recovery/session').send({})).status).toBe(403);
      const recoverySession = await browserPost(verified.browser, '/api/auth/recovery/session');
      expect(recoverySession.status).toBe(204);
      const recovery = await verified.browser.get('/cloud-probe').expect(200);
      expect(recovery.body).toMatchObject({ userId: account.body.userId, authenticationMethod: 'recovery', mfaVerified: true });
      const sessions = await runtime.getRepository(RefreshToken).findBy({ userId: account.body.userId });
      const recoveryRow = sessions.find(row => JSON.parse(row.deviceInfo || '{}').recovery === 'platform_administrator');
      expect(recoveryRow).toBeDefined();
      expect(Number(recoveryRow!.expiresAt) - Number(recoveryRow!.createdAt)).toBeLessThanOrEqual(5 * 60_000);
      const expectBoundedCookie = (response: request.Response, name: string) => {
        const cookies = response.get('Set-Cookie') as unknown as string[];
        const cookie = cookies.find(value => value.startsWith(name + '='));
        expect(cookie).toBeDefined();
        const value = cookie!.slice(name.length + 1).split(';', 1)[0];
        const payload = verifyToken(decodeURIComponent(value)) as { exp?: number };
        expect(payload.exp).toBeGreaterThan(0);
        expect(payload.exp! * 1000).toBeLessThanOrEqual(Number(recoveryRow!.expiresAt));
      };
      expectBoundedCookie(recoverySession, 'accessToken');
      expectBoundedCookie(recoverySession, 'refreshToken');
      const renewed = await verified.browser.post('/api/auth/refresh').send({}).expect(200);
      expectBoundedCookie(renewed, 'accessToken');
      const target = await tenantService.create({ name: 'Recovery scope', slug: 'recovery-scope', ownerUserId: account.body.userId });
      const switched = await browserPost(verified.browser, '/api/auth/switch-tenant', { tenantSlug: target.slug });
      expect(switched.status).toBe(200);
      expectBoundedCookie(switched, 'accessToken');
      expectBoundedCookie(switched, 'refreshToken');
    } finally {
      config.cloudPlatformAdminMfaRequired = saved;
    }
  });

  it('verifies a new Microsoft mailbox and signs the linked subject back in without an email claim', async () => {
    const directoryTenant = 'e2f91b02-d9ef-4eeb-9921-114020624c73';
    const subject = 'microsoft-subject';
    const email = 'verified-mailbox@example.test';
    const providerHint = 'provider-email-hint@example.test';
    const start = vi.spyOn(genericOidcService, 'createAuthorizationRequest').mockImplementation(async (_provider, state) => ({
      url: `${microsoftIssuer}/authorize?state=${encodeURIComponent(state)}`, codeVerifier: 'fixture-verifier',
    }));
    const exchange = vi.spyOn(genericOidcService, 'exchangeCode');
    const originalMfaRequired = config.cloudPlatformAdminMfaRequired;
    vi.mocked(sendVerificationEmail).mockResolvedValue({ success: true });
    const signInMicrosoft = async (claims: OidcIdentityClaims) => {
      const browser = request.agent(server);
      const started = await browser.get(`/api/auth/cloud-signup/providers/${microsoftProviderId}/start?returnTo=%2Fcloud%2Fonboarding`).expect(302);
      exchange.mockResolvedValueOnce(claims);
      const state = new URL(started.headers.location).searchParams.get('state')!;
      const callback = await browser.get('/api/auth/identity/callback').query({ state, code: 'verified-fixture-code' }).expect(302);
      return { browser, callback };
    };
    try {
      const { browser, callback } = await signInMicrosoft({ sub: subject, tid: directoryTenant, email: providerHint, email_verified: true });
      expect(new URL(callback.headers.location).pathname).toBe('/signup/microsoft/email');
      expect(await runtime.getRepository(User).countBy({ email: providerHint })).toBe(0);
      await browser.get('/cloud-probe').expect(401);
      const prefix = '/api/auth/cloud-signup/microsoft/email';
      expect((await browserPost(browser, `${prefix}/request`, { email })).status).toBe(202);
      const link = new URL(vi.mocked(sendVerificationEmail).mock.lastCall![0].verificationUrl);
      await request(server).get(link.pathname + link.search).expect(401);
      await browser.get(link.pathname + link.search).expect(302);
      expect(await runtime.getRepository(User).countBy({ email })).toBe(0);
      await browser.post(`${prefix}/complete`).send({}).expect(403);
      const complete = await browserPost(browser, `${prefix}/complete`);
      expect(complete.status, JSON.stringify(complete.body)).toBe(200);
      expect(complete.body).toEqual({ destination: '/cloud/onboarding' });
      const account = await runtime.getRepository(User).findOneByOrFail({ email });
      expect(account.isEmailVerified).toBe(true);
      expect((await browser.get('/cloud-probe').expect(200)).body.userId).toBe(account.id);
      expect((await browserPost(browser, `${prefix}/complete`)).status).toBe(401);

      const returned = await signInMicrosoft({ sub: subject, tid: directoryTenant });
      expect(new URL(returned.callback.headers.location).pathname).toBe('/cloud/onboarding');
      expect((await returned.browser.get('/cloud-probe').expect(200)).body.userId).toBe(account.id);
      expect(await runtime.getRepository(User).countBy({ email: providerHint })).toBe(0);

      await userService.updateUser(account.id, { platformRole: 'admin' });
      config.cloudPlatformAdminMfaRequired = true;
      const unverifiedAdmin = await signInMicrosoft({ sub: subject, tid: directoryTenant });
      expect(new URL(unverifiedAdmin.callback.headers.location).searchParams.get('error')).toBe('PLATFORM_ADMINISTRATOR_MFA_REQUIRED');
      await unverifiedAdmin.browser.get('/cloud-probe').expect(401);
      const verifiedAdmin = await signInMicrosoft({ sub: subject, tid: directoryTenant, amr: ['pwd', 'mfa'] });
      expect((await verifiedAdmin.browser.get('/cloud-probe').expect(200)).body.userId).toBe(account.id);
      expect((await browserPost(verifiedAdmin.browser, '/api/auth/recovery/session')).status).toBe(204);
    } finally {
      config.cloudPlatformAdminMfaRequired = originalMfaRequired;
      start.mockRestore();
      exchange.mockRestore();
    }
  });

  it('connects a confirmed provider before organization approval without issuing tenant permissions', async () => {
    vi.mocked(sendEmailWithConfig).mockResolvedValue({success:true});
    const browser = request.agent(server);
    const email = 'connect-before-approval@example.test';
    const sent = await browser.post('/api/auth/cloud-signup/email/request').send({email});
    expect(sent.status,sent.body.error).toBe(202);
    const url = cloudSignupLink(vi.mocked(sendEmailWithConfig).mock.lastCall![4]!);
    const opened = await browser.get(url.pathname+url.search).expect(302);
    await browser.post('/api/auth/cloud-signup/email/complete').set(XSRF_HEADER_NAME,opened.get(XSRF_HEADER_NAME)!).send({}).expect(201);
    const account = (await browser.get('/cloud-probe').expect(200)).body;
    const listed = await browser.get('/api/auth/me/identity-providers').expect(200);
    expect(listed.body.providers.some((candidate:{id:string})=>candidate.id===providerId)).toBe(true);
    const csrf = await browser.get('/api/csrf-token').expect(200);
    const start = await browser.post('/api/auth/me/identity-providers/'+providerId+'/link')
      .set('Origin',new URL(config.frontendUrl).origin).set(XSRF_HEADER_NAME, csrf.body.csrfToken).send({confirm:true});
    expect(start.status,start.body.error).toBe(200);
    const state = new URL(start.body.authorizationUrl).searchParams.get('state')!;
    const parsed = parseSignedOidcState(state)!;
    expect(parsed.accountLink).toMatchObject({userId:account.userId,tenantId:null});
    expect(parsed.tenantSlug).toBeUndefined();
    protocol.setTokenClaims({sub:'confirmed-before-approval',email,email_verified:true,nonce:parsed.nonce});
    const callback = await browser.get('/api/auth/identity/callback').query({state,code:'verified-code'});
    expect(callback.status).toBe(302);
    expect(callback.headers.location).toBe(new URL('/documentation/access?view=account&linked=1',config.frontendUrl).href);
    expect((await browser.get('/cloud-probe')).body).toEqual(account);
    expect((await browser.get('/tenant-only-probe')).status).toBe(401);
    const returning = await signIn('confirmed-before-approval',email,'/login');
    expect((await returning.browser.get('/cloud-probe').expect(200)).body).toMatchObject({userId:account.userId,sessionClass:'cloud_account',authenticationMethod:'oidc'});
    expect((await returning.browser.get('/tenant-only-probe')).status).toBe(401);
    expect(await runtime.getRepository(ExternalIdentity).find()).toEqual([]);
  });

  it('renews an email-link session and binds optional passkey enrollment to that exact session under RLS', async () => {
    vi.mocked(sendEmailWithConfig).mockResolvedValue({ success: true });
    vi.mocked(generateRegistrationOptions).mockResolvedValue({ challenge: 'local-fixture-challenge' } as never);
    vi.mocked(verifyRegistrationResponse).mockResolvedValue({ verified: true, registrationInfo: { credential: {
      id: 'optional-fixture-passkey', publicKey: new Uint8Array([1, 2, 3]), counter: 0, transports: ['internal'],
    } } } as never);
    const browser = request.agent(server);
    expect((await browser.post('/api/auth/cloud-passkey/register/options').send({})).status).toBe(401);
    const email = 'link-and-passkey@example.test';
    const sent = await browser.post('/api/auth/cloud-signup/email/request').send({ email });
    expect(sent.status, sent.body.error).toBe(202);
    const url = cloudSignupLink(vi.mocked(sendEmailWithConfig).mock.lastCall![4]!);
    const redirect = await browser.get(`${url.pathname}${url.search}`)
      .set('X-Forwarded-For', '192.0.2.10').expect(302);
    const browserToken = redirect.get(XSRF_HEADER_NAME)!;
    const bootstrap = await browser.get('/api/csrf-token').set('X-Forwarded-For', '192.0.2.11').expect(200);
    expect(bootstrap.body.csrfToken).toBe(browserToken);
    expect((await browser.post('/api/auth/cloud-signup/email/complete').send({})).status).toBe(403);
    const signedIn = await browser.post('/api/auth/cloud-signup/email/complete')
      .set('X-Forwarded-For', '192.0.2.12').set(XSRF_HEADER_NAME, browserToken).send({});
    expect(signedIn.status, signedIn.body.error).toBe(201);
    const probe = await browser.get('/cloud-probe');
    expect(probe.status, probe.body.error).toBe(200);
    expect(probe.body).toMatchObject({ sessionClass: 'cloud_account', authenticationMethod: 'email_link' });
    expect(probe.body.mfaVerified).toBeUndefined();
    expect((await browser.get('/tenant-only-probe')).status).toBe(401);
    expect((await browser.post('/api/auth/refresh').send({})).status).toBe(200);
    expect((await browserPost(browser, '/api/auth/cloud-passkey/register/options')).status).toBe(200);
    const enrolled = await browserPost(browser, '/api/auth/cloud-passkey/register/complete', mockCloudPasskeyCredential);
    expect(enrolled.status, enrolled.body.error).toBe(201);
    expect((await browserPost(browser, '/api/auth/cloud-passkey/register/complete', mockCloudPasskeyCredential)).status).toBe(401);
    expect(await runtime.getRepository(CloudPasskey).countBy({ userId: probe.body.userId })).toBe(1);
    await runtime.transaction(manager => authzGroupService.ensureLegacyPlatformAdministratorMembershipWithManager(manager, probe.body.userId));
    expect((await browser.get('/cloud-probe')).status).toBe(401);
    expect((await browser.post('/api/auth/refresh').send({})).status).toBe(401);
  });
  it('enforces exact verified domain, explicit selection, approval, role isolation and removal on the real account routes', async () => {
    const { browser } = await signIn('domain-joiner', 'person@horsesbooking.com', '/login');
    const { browser: outsider } = await signIn('domain-outsider', 'other@different.example', '/login');
    const userId = (await browser.get('/cloud-probe')).body.userId;
    const a = await tenantService.create({ name: 'Horses Booking', slug: 'horses-booking' });
    const ownerId = (await outsider.get('/cloud-probe')).body.userId;
    const b = await tenantService.create({ name: 'Horses Support', slug: 'horses-support', ownerUserId: ownerId });
    for (const tenant of [a, b]) await runtime.getRepository(TenantDiscoveryDomain).insert({
      id: randomUUID(), tenantId: tenant.id, domain: 'horsesbooking.com', status: 'verified', verifiedAt: Date.now(),
      verificationTokenHash: createHash('sha256').update('domain-proof').digest('hex'), autoAcceptMembers: tenant === a, createdAt: Date.now(), updatedAt: Date.now(),
    });
    const path = '/api/auth/work-domain-organizations';
    const options = await browser.get(path);
    expect(options.status, JSON.stringify(options.body)).toBe(200);
    expect(options.body.map((item:any) => item.tenantSlug)).toEqual([a.slug, b.slug]);
    expect((await outsider.get(path)).body).toEqual([]);
    const outside = await browserPost(outsider, path, { tenantSlug: a.slug });
    expect(outside.status, JSON.stringify(outside.body)).toBe(403);
    const ambiguous = await browserPost(browser, path, { tenantSlug: a.slug, automatic: true });
    expect(ambiguous.status, JSON.stringify(ambiguous.body)).toBe(409);
    const stale = await browserPost(browser, path, { tenantSlug: a.slug });
    expect(stale.status, JSON.stringify(stale.body)).toBe(409);
    domainProof.records = [['enterpriseglue-discovery-verification=domain-proof']];
    const join = await browserPost(browser, path, { tenantSlug: a.slug });
    expect(join.status, JSON.stringify(join.body)).toBe(200);
    expect(join.body.state).toBe('accepted');
    expect((await browserPost(browser, path, { tenantSlug: a.slug })).body).toEqual({ state: 'accepted' });
    expect((await browserPost(browser, path, { tenantSlug: b.slug })).body).toEqual({ state: 'pending' });
    expect((await browser.get('/api/auth/my-tenants')).body).toEqual([expect.objectContaining({ tenantId: a.id, role: 'member' })]);
    expect((await browserPost(outsider, '/api/auth/switch-tenant', { tenantSlug: b.slug })).status).toBe(200);
    const reviewPath = '/api/t/' + b.slug + '/tenant/membership-requests';
    const pending = await outsider.get(reviewPath);
    expect(pending.body).toEqual([{ userId, email: 'person@horsesbooking.com' }]);
    const frontendUrl = config.frontendUrl;
    try {
      config.frontendUrl = 'https://app.example.test';
      vi.mocked(sendEmailWithConfig).mockClear().mockResolvedValueOnce({ success: false });
      const declined = await browserPost(outsider, reviewPath + '/' + userId, { decision: 'decline' });
      expect(declined.status, JSON.stringify(declined.body)).toBe(200);
      expect(declined.body).toEqual({ notification: 'unconfirmed' });
      expect(vi.mocked(sendEmailWithConfig)).toHaveBeenCalledTimes(1);
      expect((await browserPost(outsider, reviewPath + '/' + userId, { decision: 'decline' })).status).toBe(409);
      expect(vi.mocked(sendEmailWithConfig)).toHaveBeenCalledTimes(1);
      expect((await outsider.get(reviewPath)).body).toEqual([]);
    } finally { config.frontendUrl = frontendUrl; }
    await runWithTenantDatabaseContext({tenantSlug:a.slug,tenantId:a.id}, () => tenantService.removeMember(a.id,userId,'fixture-admin'));
    expect((await browser.get(path)).body).toEqual([]);
    expect((await browserPost(browser, path, { tenantSlug: a.slug })).status).toBe(403);
    expect((await browser.get('/api/auth/my-tenants')).body).toEqual([]);
  });

  it('lets a Cloud member register a dedicated engine only in their active organization', async () => {
    const { browser, callback } = await signIn('engine-member', 'engine-member@example.test');
    expect(callback.status).toBe(302);
    const userId = (await browser.get('/cloud-probe').expect(200)).body.userId;
    const path = '/engines-api/engines';
    const payload = {
      name: 'Member engine', type: 'operaton', baseUrl: 'https://engine.example.com/engine-rest',
      metadataDiscoveryEnabled: false, deploymentDiscoveryEnabled: false,
    };
    expect((await browserPost(browser, path, payload)).status).toBe(401);
    const first = { id: 'engine-org-a', slug: 'engine-org-a', name: 'Engine A', status: 'active' as const,
      placementKey: 'fixture', placementEpoch: 1, createdByUserId: null, createdAt: 1, updatedAt: 1 };
    const second = { ...first, id: 'engine-org-b', slug: 'engine-org-b', name: 'Engine B' };
    for (const tenant of [first, second]) {
      await runtime.getRepository(Tenant).insert(tenant);
      await runWithTenantDatabaseContext({ tenantId: tenant.id, tenantSlug: tenant.slug },
        () => tenantService.addMember(tenant.id, userId, 'member', 'fixture-operator'));
    }
    const switchTo = (tenantSlug: string) => browserPost(browser, '/api/auth/switch-tenant', { tenantSlug });
    expect((await switchTo(first.slug)).status).toBe(200);
    const platform = (await browser.get('/tenant-permissions-probe').expect(200)).body.platform;
    expect(platform).toContain('platform:engine:create-own');
    expect(platform).not.toContain('platform:engine:create');
    // This fixture synchronizes entities directly. A missing or legacy setting
    // must keep the gate until fresh bootstrap or an operator opts in.
    expect((await browserPost(browser, path, payload)).status).toBe(403);
    await owner.getRepository(PlatformSettings).save({ id: 'default', updatedAt: Date.now(), engineOnboardingMode: 'self_service' });
    const created = await browserPost(browser, path, payload);
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect(created.body).toMatchObject({ ownerId: userId, tenantId: first.id, tenancyMode: 'dedicated' });
    const detail = `${path}/${created.body.id}`;
    await browser.get(detail).expect(200);
    expect((await switchTo(second.slug)).status).toBe(200);
    expect([403, 404]).toContain((await browser.get(detail)).status);
    expect((await browser.get(path).expect(200)).body).not.toContainEqual(expect.objectContaining({ id: created.body.id }));
    await owner.getRepository(PlatformSettings).save({ id: 'default', updatedAt: Date.now(), engineConnectionPolicy: { connectionModes: ['customer_sidecar'], authTypes: ['basic'] } });
    const policy = (await browser.get('/api/auth/platform-settings').expect(200)).body;
    expect(policy.engineConnectionPolicy).toEqual({ connectionModes: ['customer_sidecar'], authTypes: ['basic'] });
    expect(policy).not.toHaveProperty('defaultGatewayBaseUrl');
    expect((await browserPost(browser, path, { ...payload, connectionMode: 'direct' })).status).toBe(403);
    expect((await browserPost(browser, path, { ...payload, connectionMode: 'customer_sidecar', authType: 'bearer' })).status).toBe(403);
    const sidecar = await browserPost(browser, path, { ...payload, connectionMode: 'customer_sidecar' });
    expect(sidecar.status, JSON.stringify(sidecar.body)).toBe(403);
    expect((await browser.get(path).expect(200)).body).toHaveLength(0);
  }, 60_000);

});
