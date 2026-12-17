import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { scanBackendAuthzRoutes } from '@enterpriseglue/shared/authz/backend-route-scanner.js';
import { useOpenApiFixture } from '../../../../test/utils/openapi-fixture.js';
import {
  ExternalIdentitySchema,
  ExternalIdentitySnapshotSchema,
  IdentityEntitlementMappingRecordSchema,
  IdentitySyncDiagnosticSchema,
  IdentitySyncEventSchema,
  IdentitySyncRunSchema,
  NormalizedExternalIdentitySchema,
  OidcIdentityProviderConfigurationSchema,
  ProviderIdentityInputSchema,
} from '@enterpriseglue/shared/schemas/platform-admin/identity.js';
import {
  EffectiveAccessEvaluateResponseSchema,
  IdentityMappingResponseSchema,
  IdentityMappingStoredSnapshotPreviewRequestSchema,
  IdentityMappingStoredSnapshotPreviewResponseSchema,
  IdentityMappingTestRequestSchema,
  IdentityMappingTestResponseSchema,
  AuthzCheckBatchRequestSchema,
  AuthzCheckBatchResponseSchema,
  AuthzCheckRequestSchema,
  AuthzCheckResponseSchema,
  AuthzAuditQuerySchema,
  AuthzAuditLogResponseSchema,
  AuthzCreatedIdResponseSchema,
  AuthzMutationSuccessResponseSchema,
  AuthzPolicyCreateSchema,
  AuthzPolicyResponseSchema,
  AuthzPolicyUpdateSchema,
  ApiClientCreateSchema,
  CustomPermissionCreateResponseSchema,
  EngineSetCreateSchema,
  EngineSetUpdateSchema,
  ExternalEngineLifecycleRequestSchema,
  ProjectEngineTargetSyncLegacyResponseSchema,
  ProjectEngineTargetSyncLegacyRequestSchema,
  RoleAssignmentCreateResponseSchema,
  ServiceAccountCreateSchema,
  SsoSyncEventSchema,
  SsoSyncRunSchema,
} from '@enterpriseglue/shared/schemas/platform-admin/authz.js';

describe('provider-neutral identity shared contracts', () => {
  it('accepts only a complete Sign in with Apple private-key profile', () => {
    const apple = {
      issuerUrl: 'https://appleid.apple.com', clientId: 'ai.enterpriseglue.web', clientAuthentication: 'apple_private_key_jwt',
      appleTeamId: 'TEAMID1234', appleKeyId: 'KEYID12345', applePrivateKeyRef: 'ref:tenant-secret://v1/tenant-alpha/oidc.apple_private_key/version-1',
      callbackUrl: 'https://app.example.test/api/t/tenant-alpha/auth/identity/callback', scopes: ['name', 'email'],
    } as const;
    expect(OidcIdentityProviderConfigurationSchema.parse(apple)).toMatchObject(apple);
    expect(() => OidcIdentityProviderConfigurationSchema.parse({ ...apple, appleTeamId: undefined })).toThrow('Apple Team ID');
    expect(() => OidcIdentityProviderConfigurationSchema.parse({ ...apple, scopes: ['openid', 'email'] })).toThrow('Apple scopes');
    expect(() => OidcIdentityProviderConfigurationSchema.parse({ ...apple, clientSecretRef: 'ref:env://STATIC_APPLE_SECRET' })).toThrow('generated from the private key');
  });

  it('accepts normalized identity and adapter input without protocol payload fields', () => {
    expect(ProviderIdentityInputSchema.parse({
      providerKey: 'identity.oidc.example', subjectId: 'subject-1', claims: { groups: ['operators'] },
    })).toMatchObject({ providerKey: 'identity.oidc.example', subjectId: 'subject-1' });
    expect(NormalizedExternalIdentitySchema.parse({
      providerKey: 'identity.oidc.example', providerType: 'oidc', subjectId: 'subject-1', observedAt: 1,
      entitlements: [{ type: 'group', externalId: 'operators' }],
    })).toMatchObject({ providerType: 'oidc', entitlements: [{ type: 'group', externalId: 'operators' }] });
  });

  it('rejects raw or unbounded fields from normalized identity and diagnostics', () => {
    expect(() => NormalizedExternalIdentitySchema.parse({
      providerKey: 'identity.oidc.example', providerType: 'oidc', subjectId: 'subject-1', observedAt: 1,
      entitlements: [], rawToken: 'secret',
    })).toThrow();
    expect(() => IdentitySyncDiagnosticSchema.parse({
      providerKey: 'identity.oidc.example', status: 'failed', occurredAt: 1, rawAssertion: '<Assertion />',
    })).toThrow();
  });

  it('captures tenant and external-directory identities across persisted provider contracts', () => {
    expect(ExternalIdentitySchema.parse({
      id: 'external-1', identityKey: 'tenant-a:provider-1:subject-1', tenantId: 'tenant-a', providerId: 'provider-1', providerType: 'ldap',
      subjectId: 'directory-guid-1', directoryTenantId: 'directory-a', userId: 'user-1', emailHint: null, status: 'active', linkedAt: 1, lastSeenAt: 2, createdAt: 1, updatedAt: 2,
    }).subjectId).toBe('directory-guid-1');
    expect(ExternalIdentitySnapshotSchema.parse({
      id: 'snapshot-1', tenantId: 'tenant-a', providerId: 'provider-1', providerType: 'oidc', providerSubject: 'subject-1', subjectClaim: 'sub', providerTenantId: 'directory-a', userId: 'user-1', email: null, displayName: null, firstName: null, lastName: null, groupsJson: '[]', rolesJson: '[]', claimsJson: '{}', providerStatus: 'active', lastSeenAt: 2, lastProviderCheckAt: null, createdAt: 1, updatedAt: 2,
    }).providerTenantId).toBe('directory-a');
    expect(IdentityEntitlementMappingRecordSchema.parse({
      id: 'mapping-1', tenantId: 'tenant-a', providerId: 'provider-1', configKey: null, configKeyIdentity: null, sourceRef: null, ownershipMode: 'manual', sourceHash: null, lastAppliedAt: null, driftStatus: null, entitlementType: 'group', externalId: 'operators', matchOperator: 'exact', targetGroupId: 'group-1', syncMode: 'authoritative', isActive: true, createdAt: 1, updatedAt: 2,
    }).externalId).toBe('operators');
  });

  it('keeps legacy sync exports aligned with shared provider-neutral records', () => {
    const run = { id: 'run-1', tenantId: 'tenant-a', providerId: 'provider-1', userId: null, trigger: 'manual', status: 'success', startedAt: 1, completedAt: 2, groupMembershipsCreated: 1, groupMembershipsUpdated: 0, groupMembershipsRemoved: 0, assignmentsCreated: 0, assignmentsUpdated: 0, assignmentsRemoved: 0, errorCode: null, errorMessage: null, details: '{}' };
    expect(IdentitySyncRunSchema.parse(run)).toEqual(run);
    expect(SsoSyncRunSchema).toBe(IdentitySyncRunSchema);
    expect(SsoSyncEventSchema).toBe(IdentitySyncEventSchema);
    expect(IdentitySyncEventSchema.parse({ id: 'event-1', tenantId: 'tenant-a', providerId: 'provider-1', runId: 'run-1', severity: 'info', type: 'identity_synced', userId: null, mappingType: null, mappingId: null, resourceType: null, resourceId: null, message: 'Completed', details: '{}', createdAt: 2 }).runId).toBe('run-1');
  });

  it('keeps identity mapping and Effective Access provider lineage in shared API contracts', () => {
    expect(IdentityMappingResponseSchema.parse({
      id: 'mapping-1', providerId: 'provider-1', providerKey: 'identity.oidc.example', targetGroupId: 'group-1', targetGroupKey: 'operators',
      entitlementType: 'group', externalId: 'operations', matchOperator: 'exact', syncMode: 'authoritative', isActive: true, configKey: null, sourceRef: null, ownershipMode: 'manual',
    }).syncMode).toBe('authoritative');
    expect(EffectiveAccessEvaluateResponseSchema.parse({
      allowed: true, decision: 'allow', reason: 'Granted by group', baseAllowed: true, baseReason: 'Canonical assignment',
      sources: [{
        type: 'group_membership',
        identityEntitlementMapping: { id: 'mapping-1', providerId: 'provider-1', entitlementType: 'group', externalId: 'operations', matchOperator: 'exact', targetGroupId: 'group-1', syncMode: 'authoritative' },
      }],
    }).sources[0]?.identityEntitlementMapping?.providerId).toBe('provider-1');
  });

  it('shares identity-mapping preview contracts without a UI-local response model', () => {
    expect(IdentityMappingTestRequestSchema.parse({
      providerKey: 'identity.oidc.example', entitlementType: 'group', externalId: 'operations', matchOperator: 'exact', claims: { groups: ['operations'] },
    }).claims).toEqual({ groups: ['operations'] });
    expect(IdentityMappingTestResponseSchema.parse({
      matches: true, entitlements: [{ type: 'group', externalId: 'operations' }],
    }).matches).toBe(true);
    expect(IdentityMappingStoredSnapshotPreviewRequestSchema.parse({
      providerKey: 'identity.oidc.example', entitlementType: 'group', externalId: null, matchOperator: 'exists', limit: 100,
    }).limit).toBe(100);
    expect(IdentityMappingStoredSnapshotPreviewResponseSchema.parse({
      scanned: 10, matches: 4, nonMatches: 6, failed: 0, truncated: false, latestSnapshotAt: null, warnings: [],
    }).scanned).toBe(10);
  });

  it('shares authorization check contracts without trusting caller identity or tenancy', () => {
    expect(AuthzCheckRequestSchema.parse({
      action: 'engine.instances.read', resourceType: 'engine', resourceId: 'engine-1', userAttributes: { department: 'operations' },
    }).action).toBe('engine.instances.read');
    expect(AuthzCheckResponseSchema.parse({
      allowed: true, decision: 'allow', reason: 'Canonical assignment', policyId: 'policy-1', policyName: 'Allow operations',
    }).policyName).toBe('Allow operations');
    expect(AuthzCheckBatchRequestSchema.parse({ checks: [{ action: 'engine.instances.read' }] }).checks).toHaveLength(1);
    expect(AuthzCheckBatchResponseSchema.parse({
      results: [{ action: 'engine.instances.read', allowed: false, reason: 'Missing assignment' }],
    }).results[0]?.allowed).toBe(false);
    expect(() => AuthzCheckRequestSchema.parse({ action: '' })).toThrow();
  });

  it('shares bounded authorization mutation responses across routes and hooks', () => {
    expect(AuthzCreatedIdResponseSchema.parse({ id: 'group-1' }).id).toBe('group-1');
    expect(AuthzMutationSuccessResponseSchema.parse({ success: true }).success).toBe(true);
    expect(() => AuthzMutationSuccessResponseSchema.parse({ success: false })).toThrow();
    expect(CustomPermissionCreateResponseSchema.parse({ id: 'permission-1', key: 'custom.view' }).key).toBe('custom.view');
    expect(RoleAssignmentCreateResponseSchema.parse({ id: 'assignment-1', warnings: [] }).warnings).toEqual([]);
    expect(ProjectEngineTargetSyncLegacyResponseSchema.parse({ createdOrUpdated: 2 }).createdOrUpdated).toBe(2);
  });

  it('shares policy writes without route-local persistence fields', () => {
    expect(AuthzPolicyCreateSchema.parse({
      name: 'Deny risky production action', effect: 'deny', action: 'engine.deploy.execute',
      conditions: { resourceAttribute: { key: 'environment', operator: 'eq', value: 'production' } },
    }).effect).toBe('deny');
    expect(() => AuthzPolicyCreateSchema.parse({
      name: 'Legacy untyped condition', effect: 'allow', conditions: { environment: 'production' },
    })).toThrow();
    expect(AuthzPolicyUpdateSchema.parse({ priority: 10, isActive: false })).toMatchObject({ priority: 10, isActive: false });
    expect(() => AuthzPolicyCreateSchema.parse({ name: 'bad', effect: 'allow', priority: -1 })).toThrow();
  });

  it('shares machine-principal write contracts with the route and OpenAPI', () => {
    expect(ApiClientCreateSchema.parse({
      name: 'Identity provisioning',
      scopes: ['identity:provisioning:manage'],
    })).toMatchObject({ scopes: ['identity:provisioning:manage'] });
    expect(ServiceAccountCreateSchema.parse({
      name: 'Release service',
      description: 'Release automation',
      scopes: ['deployment:execute'],
    })).toMatchObject({ scopes: ['deployment:execute'] });
    expect(() => ApiClientCreateSchema.parse({ name: 'invalid', scopes: ['admin:all'] })).toThrow();
    expect(() => ServiceAccountCreateSchema.parse({ name: 'invalid', scopes: ['engine:register'] })).toThrow();
  });

  it('shares Engine Set selectors and writes with the route and OpenAPI', () => {
    expect(EngineSetCreateSchema.parse({
      name: 'Production engines',
      selector: { mode: 'labels', labels: { environment: 'production' }, labelMatch: 'all' },
    }).selector).toMatchObject({ mode: 'labels', labelMatch: 'all' });
    expect(EngineSetUpdateSchema.parse({
      selector: { mode: 'engine_ids', engineIds: ['engine-1'] },
      riskAcknowledged: true,
    }).selector).toMatchObject({ mode: 'engine_ids', engineIds: ['engine-1'] });
    expect(() => EngineSetCreateSchema.parse({
      name: 'invalid labels',
      selector: { mode: 'labels', labels: {} },
    })).toThrow();
  });

  it('shares deployment-target legacy synchronization input with the route and OpenAPI', () => {
    expect(ProjectEngineTargetSyncLegacyRequestSchema.parse({ projectId: 'project-1' })).toEqual({ projectId: 'project-1' });
    expect(() => ProjectEngineTargetSyncLegacyRequestSchema.parse({ projectId: '' })).toThrow();
  });

  it('shares authorization-audit query bounds with the route and OpenAPI', () => {
    expect(AuthzAuditQuerySchema.parse({ decision: 'deny', limit: '500', offset: '0' })).toMatchObject({
      decision: 'deny', limit: 500, offset: 0,
    });
    expect(() => AuthzAuditQuerySchema.parse({ limit: '501' })).toThrow();
  });

  it('keeps the authorization-audit API view explicit and persistence-safe', () => {
    expect(AuthzAuditLogResponseSchema.parse({
      id: 'audit-1', tenantId: null, userId: 'user-1', action: 'authz.check',
      resourceType: null, resourceId: null, decision: 'allow', reason: 'role assignment',
      policyId: null, context: '{}', ipAddress: null, userAgent: null, timestamp: 1,
    }).context).toBe('{}');
    expect(() => AuthzAuditLogResponseSchema.parse({
      id: 'audit-1', tenantId: null, userId: 'user-1', action: 'authz.check',
      resourceType: null, resourceId: null, decision: 'allow', reason: 'role assignment',
      policyId: null, context: '{}', ipAddress: null, userAgent: null, timestamp: 1, createdAt: 1,
    })).toThrow();
  });

  it('shares bounded external-engine lifecycle notes with the route and OpenAPI', () => {
    expect(ExternalEngineLifecycleRequestSchema.parse({ reason: '  maintenance window  ' })).toEqual({ reason: 'maintenance window' });
    expect(() => ExternalEngineLifecycleRequestSchema.parse({ reason: 'x'.repeat(501) })).toThrow();
  });

  it('keeps the public policy response aligned with the service view', () => {
    expect(AuthzPolicyResponseSchema.parse({
      id: 'policy-1', tenantId: null, name: 'Deny risky production action', effect: 'deny', priority: 10,
      conditions: { resourceAttribute: { key: 'environment', operator: 'eq', value: 'production' } }, isActive: true,
      configKey: null, sourceRef: null, ownershipMode: 'manual', driftStatus: null,
    }).conditions).toEqual({ resourceAttribute: { key: 'environment', operator: 'eq', value: 'production' } });
    expect(() => AuthzPolicyResponseSchema.parse({
      id: 'policy-1', tenantId: null, name: 'Deny', effect: 'deny', priority: 10, conditions: {}, isActive: true, createdAt: 1,
    })).toThrow();
  });
});


describe('Provider membership and SAML signing policy OpenAPI contracts', () => {
  const generateOpenApi = useOpenApiFixture();
  const filePath = 'packages/backend-host/src/modules/platform-admin/routes/identity-providers.ts';
  const content = readFileSync(new URL(`../../../../../${filePath}`, import.meta.url), 'utf8');
  const routes = scanBackendAuthzRoutes([{ filePath, content }]).routes.filter(({ route, method }) =>
    method !== 'DELETE' && /^\/api\/identity\/providers(?:\/:key)?$/.test(route));

  it('covers provider reads and writes at the platform, tenant and compatibility mounts', () => {
    const { paths } = generateOpenApi();
    expect(routes.map(({ method, route }) => `${method} ${route}`).sort()).toEqual([
      'GET /api/identity/providers', 'GET /api/identity/providers/:key',
      'POST /api/identity/providers', 'PUT /api/identity/providers/:key',
    ]);
    // routes/index.ts prepends /api again inside the canonical tenant router.
    for (const prefix of ['/api', '/api/t/{tenantSlug}', '/t/{tenantSlug}/api']) {
      const scope = prefix === '/api' ? 'platform' : 'tenant';
      for (const { method, normalizedRoute, authenticated } of routes) {
        const path = prefix + normalizedRoute.slice('/api'.length);
        const operation = paths[path]?.[method.toLowerCase()];
        expect(operation, `${method} ${path}`).toBeDefined();
        expect(authenticated).toBe(true);
        const permission = method === 'GET' ? 'read' : 'manage';
        expect(operation['x-enterpriseglue-authz'].actionId).toBe(`${scope}.sso.providers.${permission}`);
        for (const [, name] of path.matchAll(/\{(\w+)\}/g)) {
          expect(operation.parameters).toContainEqual(expect.objectContaining({ name, in: 'path', required: true }));
        }
        const result = operation.responses[method === 'POST' ? '201' : '200'].content['application/json'].schema;
        const record = method === 'GET' && path.endsWith('/providers') ? result.items : result;
        expect(record.properties.configurationJson.type).toBe('string');
        if (method === 'GET') continue;

        const body = operation.requestBody.content['application/json'].schema;
        const variants = method === 'POST'
          ? body.oneOf.map((item: typeof body) => item.properties.configuration)
          : body.properties.configuration.anyOf;
        expect(variants).toHaveLength(3);
        for (const variant of variants) {
          expect(variant.properties.allowVerifiedEmailLinking.type).toBe('boolean');
          expect(variant.properties.roleMappingMode.enum).toEqual(['combine', 'existing_only']);
        }
        const saml = variants.filter((schema: typeof body) => schema.properties.requireSignedResponse);
        expect(saml).toHaveLength(1);
        expect(saml[0].properties.requireSignedResponse.type).toBe('boolean');
        expect(saml[0].required).toContain('signingCertificateRef');
        expect(saml[0].required).not.toContain('requireSignedResponse');
        expect(saml[0].properties).not.toHaveProperty('wantAssertionsSigned');
      }
    }
  });
});

describe('SSO redirect OpenAPI contracts', () => {
  const generateOpenApi = useOpenApiFixture();
  const filePath = 'packages/backend-host/src/modules/auth/routes/identity-oidc.ts';
  const content = readFileSync(new URL(`../../../../../${filePath}`, import.meta.url), 'utf8');
  const routes = scanBackendAuthzRoutes([{ filePath, content }]).routes.filter(({ route }) =>
    /\/auth\/(?:identity\/(?:[^/]+\/start|callback)|(?:onboarding\/|cloud-signup\/)?providers\/(?:[^/]+\/start|saml\/callback)|me\/identity-providers\/[^/]+\/link)$/.test(route));

  it('discovers all eight starts and six callbacks', () => {
    expect(routes.filter(({ route }) => route.endsWith('/callback'))).toHaveLength(6);
    expect(routes).toHaveLength(14);
  });

  it.each(routes)('documents $method $route with its cache and authentication contract', ({ method, route, normalizedRoute, authenticated }) => {
    const operation = generateOpenApi().paths[normalizedRoute]?.[method.toLowerCase()];
    expect(operation, `${method} ${normalizedRoute}`).toBeDefined();
    expect(operation['x-enterpriseglue-authz-exemption'].kind).toBe(authenticated ? 'auth-only' : 'public');
    if (method === 'POST' && route.endsWith('/link')) {
      expect(authenticated).toBe(true);
      expect(operation.security).toEqual([{ AccessTokenCookie: [] }]);
      expect(operation.parameters).toContainEqual(expect.objectContaining({ in: 'path', name: 'providerId', required: true }));
      expect(operation.requestBody.content['application/json'].schema.required).toContain('confirm');
      expect(operation.responses['200'].headers['Cache-Control'].schema.enum).toEqual(['no-store']);
      expect(operation.responses['200'].content['application/json'].schema.required).toContain('authorizationUrl');
      for (const code of ['400','401','403','404']) expect(operation.responses).toHaveProperty(code);
      return;
    }
    expect(operation.responses['302'].headers).toMatchObject({
      'Cache-Control': { schema: { enum: ['no-store'] } },
      Location: { schema: { type: 'string', format: 'uri' } },
    });
    for (const [, name] of route.matchAll(/:([A-Za-z]+)/g)) {
      expect(operation.parameters).toContainEqual(expect.objectContaining({ in: 'path', name, required: true }));
    }
    if (route.includes('/onboarding/')) expect(operation.security).toEqual([{ OnboardingTokenCookie: [] }]);
    if (route.endsWith('/link')) expect(operation.security).toEqual([{ BearerAuth: [] }, { AccessTokenCookie: [] }]);

    if (!route.endsWith('/callback')) {
      expect(operation.parameters).toContainEqual(expect.objectContaining({ in: 'query', name: 'returnTo' }));
      return;
    }

    expect(operation.responses).toHaveProperty('400');
    expect(operation.responses).toHaveProperty('401');
    if (method === 'GET') {
      expect(operation.parameters).toEqual(expect.arrayContaining(
        ['code', 'state', 'error'].map(name => expect.objectContaining({ in: 'query', name })),
      ));
      return;
    }

    const form = operation.requestBody.content['application/x-www-form-urlencoded'].schema;
    expect(operation.requestBody.required).toBe(true);
    if (route.endsWith('/saml/callback')) {
      expect(form.required).toEqual(['SAMLResponse', 'RelayState']);
    } else {
      expect(form.anyOf).toEqual(expect.arrayContaining([
        expect.objectContaining({ required: ['code', 'state'], properties: expect.objectContaining({ user: expect.any(Object) }) }),
        expect.objectContaining({ required: ['error'] }),
      ]));
      expect(operation.responses).toHaveProperty('413');
    }
  });
});
