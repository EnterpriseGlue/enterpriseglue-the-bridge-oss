import { Router, type RequestHandler } from 'express';
import { timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { In } from 'typeorm';
import { config } from '@enterpriseglue/shared/config/index.js';
import { shouldUseSecureCookies } from '@enterpriseglue/shared/config/index.js';
import { isDocumentationAccessEnabled } from '@enterpriseglue/shared/utils/documentation-identity.js';
import { requireAuth, requireCloudAccountOrTenantAuth, requireAdmin } from '@enterpriseglue/shared/middleware/auth.js';
import { requireServiceAccountScope } from '@enterpriseglue/shared/middleware/apiClientAuth.js';
import { asyncHandler, Errors } from '@enterpriseglue/shared/middleware/errorHandler.js';
import { requireTenantRole, resolveTenantContext } from '@enterpriseglue/shared/middleware/tenant.js';
import { validateBody } from '@enterpriseglue/shared/middleware/validate.js';
import { requireAction } from '@enterpriseglue/shared/middleware/requireAction.js';
import { identityFlowLimiter } from '@enterpriseglue/shared/middleware/rateLimiter.js';
import { tenantDiscoveryService } from '@enterpriseglue/shared/services/platform-admin/TenantDiscoveryService.js';
import { tenantService } from '@enterpriseglue/shared/services/platform-admin/TenantService.js';
import { tenantWorkloadLifecycleService } from '@enterpriseglue/shared/services/platform-admin/TenantWorkloadLifecycleService.js';
import { managedEngineWorkloadRegistrationService } from '@enterpriseglue/shared/services/platform-admin/ManagedEngineWorkloadRegistrationService.js';
import { tenantCloudIdentityService } from '@enterpriseglue/shared/services/platform-admin/TenantCloudIdentityService.js';
import { platformCloudIdentityService } from '@enterpriseglue/shared/services/platform-admin/PlatformCloudIdentityService.js';
import { sendCloudOrganizationNotification, sendMembershipDecisionEmail, organizationNotificationAccepted } from '@enterpriseglue/shared/services/email/cloud-organization.js';
import { CloudOrganizationNotificationSchema, NotificationReceiptQuery } from '@enterpriseglue/shared/schemas/platform-admin/cloud-organization-notification.js';
import { tenantReleaseWorkAssignmentService } from '@enterpriseglue/shared/services/platform-admin/TenantReleaseWorkAssignmentService.js';
import { tenantReleaseActivationService } from '@enterpriseglue/shared/services/platform-admin/TenantReleaseActivationService.js';
import { TenantReleaseActivationRequestSchema, SignedTenantReleaseActivationReceiptSchema } from '@enterpriseglue/shared/schemas/platform-admin/tenant-release-activation.js';
import { releaseEffectSettlementService } from '@enterpriseglue/shared/services/platform-admin/ReleaseEffectSettlementService.js';
import {
  ReleaseEffectCohortEpochSchema,
  ReleaseEffectCohortMutationRequestSchema,
  ReleaseEffectReleaseIdSchema,
  ReleaseEffectSettlementStatusSchema,
} from '@enterpriseglue/shared/schemas/platform-admin/release-effect-settlement.js';
import { tenantIdentityProviderSecretService } from '@enterpriseglue/shared/services/platform-admin/TenantIdentityProviderSecretService.js';
import { ServiceAccountScopes } from '@enterpriseglue/shared/services/platform-admin/ServiceAccountService.js';
import { tenantLoginPolicyService } from '@enterpriseglue/shared/services/platform-admin/TenantLoginPolicyService.js';
import { authSessionService } from '@enterpriseglue/shared/services/AuthSessionService.js';
import { getDataSource } from '@enterpriseglue/shared/db/data-source.js';
import { User } from '@enterpriseglue/shared/infrastructure/persistence/entities/User.js';
import { RefreshToken } from '@enterpriseglue/shared/infrastructure/persistence/entities/RefreshToken.js';
import { runWithPlatformDatabaseCapability } from '@enterpriseglue/shared/services/platform-database-context.js';
import { Tenant } from '@enterpriseglue/shared/infrastructure/persistence/entities/Tenant.js';
import { logAudit } from '@enterpriseglue/shared/services/audit.js';
import {
  TenantCreateRequestSchema,
  TenantDiscoveryDomainCreateRequestSchema,
  TenantDiscoveryDomainSchema,
  TenantDiscoveryDomainVerifyRequestSchema,
  TenantDiscoveryExchangeRequestSchema,
  TenantDiscoveryExchangeResponseSchema,
  TenantDiscoveryRequestSchema,
  TenantDiscoveryResponseSchema,
  TenantDomainCreateRequestSchema,
  TenantDomainSchema,
  TenantDomainVerifyRequestSchema,
  TenantLoginPolicySchema,
  TenantMemberSchema,
  TenantMemberUpsertRequestSchema,
  NativeTenantMembershipSchema,
  NativeTenantSchema,
  PlatformCloudIdentityActionSchema,
  PlatformCloudIdentityRequestSchema,
  PlatformCloudIdentityResponseSchema,
  TenantCloudIdentityResponseSchema,
  TenancyCapabilitiesSchema,
  TenantUpdateRequestSchema,
  TenantWorkloadAliasReconcileRequestSchema,
  TenantWorkloadCreateRequestSchema,
  TenantWorkloadEpochRequestSchema,
  TenantReleaseWorkAssignmentRequestSchema,
  TenantReleaseWorkAssignmentResponseSchema,
  TenantWorkloadSecretBreakGlassRequestSchema,
  SignedTenantWorkloadReceiptSchema,
} from '@enterpriseglue/shared/schemas/platform-admin/tenant.js';
import {
  ManagedEngineWorkloadRegistrationRequestSchema,
  ManagedEngineWorkloadDecommissionRequestSchema,
  SignedManagedEngineWorkloadReceiptSchema,
} from '@enterpriseglue/shared/schemas/platform-admin/managed-engine-workload.js';

const router = Router();
const tenantIdSchema = z.string().min(1).max(160);

const requireRequestedPlatformCloudAction: RequestHandler = (req, res, next) => {
  const action = PlatformCloudIdentityActionSchema.parse(req.body.action);
  if (req.user?.sessionClass === 'cloud_account' && !['platform.tenants.self_create', 'platform.tenants.read'].includes(action)) {
    return next(Errors.forbidden('Cloud account sessions cannot manage platform tenants'));
  }
  return requireAction(action)(req, res, next);
};

const requireDirectPlatformTenantMutation: RequestHandler = (_req, _res, next) => {
  if (config.tenancyCloudRequired) {
    return next(Errors.withCode(
      'CLOUD_CONTROL_PLANE_REQUIRED',
      'Direct platform tenant mutation is disabled in cloud-required mode',
      503,
    ));
  }
  return next();
};

function requiredHeader(req: { headers: Record<string, unknown> }, name: string): string {
  const value = req.headers[name];
  if (typeof value !== 'string' || !value.trim()) throw Errors.validation(`${name} header is required`);
  return value.trim();
}

function tenancyCapabilities(includeShardIdentity: boolean) {
  const placementAssertionVersions = [
    ...(config.tenantPlacementKey ? ['v1' as const] : []),
    ...(config.tenantPlacementV2JwksJson ? ['v2' as const] : []),
    ...(config.tenantPlacementV2JwksJson && config.tenantPlacementReleaseId ? ['v3' as const] : []),
  ];
  const workloadConfigured = Boolean(
    config.tenantPlacementV2ShardId
    && config.tenantWorkloadReceiptPrivateKey
    && config.tenantWorkloadReceiptKeyId
    && config.tenantWorkloadReceiptIssuer,
  );
  return TenancyCapabilitiesSchema.parse({
    mode: config.tenancyMode,
    rootTenantAliasesEnabled: config.tenancyMode !== 'pooled',
    tenantScopedLoginRequired: config.tenancyMode === 'pooled',
    databaseIsolation: config.tenancyMode === 'pooled' ? 'postgres_rls' : 'application',
    customDomainsEnabled: config.tenancyMode === 'pooled',
    organizationDiscoveryEnabled: config.tenancyMode === 'pooled',
    documentationAccessEnabled: isDocumentationAccessEnabled(),
    cloudPlatformAdminMfaRequired: config.cloudPlatformAdminMfaRequired,
    signedPlacementAssertionsEnabled: placementAssertionVersions.length > 0,
    placementAssertionVersions,
    placementV2Required: config.tenancyCloudRequired,
    workloadTenantLifecycleEnabled: config.tenancyMode === 'pooled' && workloadConfigured,
    tenantSecretBrokerEnabled: Boolean(config.tenantSecretBrokerUrl && config.tenantSecretBrokerTokenRef),
    tenantSecretWriteOnlyAdminEnabled: Boolean(config.tenantSecretBrokerUrl && config.tenantSecretBrokerTokenRef),
    tenantSecretBreakGlassEnabled: includeShardIdentity && workloadConfigured && config.tenantSecretBreakGlassEnabled,
    shardId: includeShardIdentity ? config.tenantPlacementV2ShardId || null : null,
    workloadReceipt: includeShardIdentity && config.tenantWorkloadReceiptKeyId && config.tenantWorkloadReceiptIssuer
      ? { algorithm: 'ES256', keyId: config.tenantWorkloadReceiptKeyId, issuer: config.tenantWorkloadReceiptIssuer }
      : null,
  });
}

router.get('/api/tenancy/capabilities', (_req, res) => {
  res.json(tenancyCapabilities(false));
});

const workloadScope = requireServiceAccountScope(ServiceAccountScopes.TENANT_LIFECYCLE);

function requireTenantReleaseController(req: { headers: Record<string, unknown> }, _res: unknown, next: (error?: unknown) => void): void {
  try {
    const expected = config.tenantReleaseControllerToken;
    const authorization = typeof req.headers.authorization === 'string' ? req.headers.authorization : '';
    const supplied = authorization.startsWith('Bearer ') ? authorization.slice(7).trim() : '';
    if (!expected || !supplied) throw Errors.unauthorized('Tenant release controller bearer token required');
    const expectedBytes = Buffer.from(expected);
    const suppliedBytes = Buffer.from(supplied);
    if (expectedBytes.length !== suppliedBytes.length || !timingSafeEqual(expectedBytes, suppliedBytes)) {
      throw Errors.unauthorized('Tenant release controller bearer token required');
    }
    next();
  } catch (error) { next(error); }
}

router.get('/api/workloads/tenancy/capabilities', workloadScope, (_req, res) => {
  res.json(tenancyCapabilities(true));
});

// A separate path is essential. An older host must never interpret a
// receipt lookup as a request to send another message.
router.post('/api/workloads/cloud/organization-notifications/receipt', requireTenantReleaseController,
  validateBody(NotificationReceiptQuery), asyncHandler(async (req, res) => {
    if (Object.keys(req.query).length || !config.tenantPlacementReleaseId ||
        req.get('x-enterpriseglue-release-id') !== config.tenantPlacementReleaseId) {
      throw Errors.validation('Receipt lookup requires the exact serving Cloud release');
    }
    res.set('Cache-Control', 'no-store');
    if (!await organizationNotificationAccepted(req.body)) throw Errors.notFound('Notification receipt');
    res.set('X-EnterpriseGlue-Notification', 'provider-accepted')
      .set('X-EnterpriseGlue-Notification-Attempt', req.body.attemptId).status(204).end();
  }));

router.post('/api/workloads/cloud/organization-notifications', requireTenantReleaseController,
  validateBody(CloudOrganizationNotificationSchema), asyncHandler(async (req, res) => {
    if (Object.keys(req.query).length || !config.tenantPlacementReleaseId ||
        req.get('x-enterpriseglue-release-id') !== config.tenantPlacementReleaseId) {
      throw Errors.validation('Notification requires the exact serving Cloud release');
    }
    const attempt = req.get('x-enterpriseglue-notification-attempt');
    if (attempt !== undefined && !z.uuid().safeParse(attempt).success) throw Errors.validation('Invalid notification attempt');
    await sendCloudOrganizationNotification(req.body, attempt);
    if (attempt) {
      // Only a committed pair of records can acknowledge a named dispatch.
      if (!await organizationNotificationAccepted({ ...req.body, attemptId: attempt })) {
        throw Errors.serviceUnavailable('Notification receipt unavailable');
      }
      res.set('Cache-Control', 'no-store').set('X-EnterpriseGlue-Notification', 'provider-accepted')
        .set('X-EnterpriseGlue-Notification-Attempt', attempt);
    }
    res.status(204).end();
  }));

router.post('/api/workloads/tenants', workloadScope, validateBody(TenantWorkloadCreateRequestSchema), asyncHandler(async (req, res) => {
  const idempotencyKey = requiredHeader(req, 'idempotency-key');
  const correlationId = requiredHeader(req, 'x-correlation-id');
  const placementKey = req.body.placementKey || config.tenantPlacementV2ShardId || 'local';
  if (config.tenantPlacementV2ShardId && placementKey !== config.tenantPlacementV2ShardId) {
    throw Errors.validation('Tenant placementKey must match this shard identity');
  }
  const requestBody = { ...req.body, placementKey };
  const receipt = await tenantWorkloadLifecycleService.execute({
    actorId: req.serviceAccount!.id,
    command: 'create',
    idempotencyKey,
    correlationId,
    request: requestBody,
    mutate: async (manager) => {
      const tenant = await tenantService.create(requestBody, manager);
      return {
        tenantId: tenant.id,
        tenantSlug: tenant.slug,
        tenantStatus: tenant.status,
        placementEpoch: Number(tenant.placementEpoch),
      };
    },
  });
  res.status(receipt.idempotent ? 200 : 201).json(SignedTenantWorkloadReceiptSchema.parse(receipt));
}));

router.post('/api/workloads/tenants/:tenantId/suspend', workloadScope, validateBody(TenantWorkloadEpochRequestSchema), asyncHandler(async (req, res) => {
  const tenantId = tenantIdSchema.parse(req.params.tenantId);
  const idempotencyKey = requiredHeader(req, 'idempotency-key');
  const correlationId = requiredHeader(req, 'x-correlation-id');
  const receipt = await tenantWorkloadLifecycleService.execute({
    actorId: req.serviceAccount!.id,
    command: 'suspend',
    idempotencyKey,
    correlationId,
    request: { tenantId, ...req.body },
    mutate: async (manager) => {
      const tenant = await tenantService.update(tenantId, {
        status: 'suspended', expectedPlacementEpoch: req.body.expectedPlacementEpoch,
      }, manager);
      return {
        tenantId: tenant.id, tenantSlug: tenant.slug, tenantStatus: tenant.status,
        placementEpoch: Number(tenant.placementEpoch),
      };
    },
  });
  res.json(SignedTenantWorkloadReceiptSchema.parse(receipt));
}));

router.post('/api/workloads/tenants/:tenantId/resume', workloadScope, validateBody(TenantWorkloadEpochRequestSchema), asyncHandler(async (req, res) => {
  const tenantId = tenantIdSchema.parse(req.params.tenantId);
  const idempotencyKey = requiredHeader(req, 'idempotency-key');
  const correlationId = requiredHeader(req, 'x-correlation-id');
  const receipt = await tenantWorkloadLifecycleService.execute({
    actorId: req.serviceAccount!.id,
    command: 'resume',
    idempotencyKey,
    correlationId,
    request: { tenantId, ...req.body },
    mutate: async (manager) => {
      const tenant = await tenantService.update(tenantId, {
        status: 'active', expectedPlacementEpoch: req.body.expectedPlacementEpoch,
      }, manager);
      return {
        tenantId: tenant.id, tenantSlug: tenant.slug, tenantStatus: tenant.status,
        placementEpoch: Number(tenant.placementEpoch),
      };
    },
  });
  res.json(SignedTenantWorkloadReceiptSchema.parse(receipt));
}));

router.post('/api/workloads/tenants/:tenantId/managed-engines', workloadScope, validateBody(ManagedEngineWorkloadRegistrationRequestSchema), asyncHandler(async (req, res) => {
  const tenantId = tenantIdSchema.parse(req.params.tenantId);
  const receipt = await managedEngineWorkloadRegistrationService.execute({
    actorId: req.serviceAccount!.id,
    tenantId,
    idempotencyKey: requiredHeader(req, 'idempotency-key'),
    correlationId: requiredHeader(req, 'x-correlation-id'),
    request: req.body,
  });
  await logAudit({
    tenantId,
    userId: req.serviceAccount!.id,
    action: receipt.idempotent ? 'engine.managed_workload_registration.replay' : 'engine.managed_workload_registration.create',
    resourceType: 'engine',
    resourceId: receipt.payload.engineId ?? receipt.payload.engineRef,
    details: {
      operationId: receipt.payload.operationId,
      engineRef: receipt.payload.engineRef,
      correlationId: receipt.payload.correlationId,
      credentialsIncluded: false,
    },
  });
  res.status(receipt.idempotent ? 200 : 201).json(SignedManagedEngineWorkloadReceiptSchema.parse(receipt));
}));

router.post('/api/workloads/tenants/:tenantId/managed-engines/:engineRef/decommission', workloadScope, validateBody(ManagedEngineWorkloadDecommissionRequestSchema), asyncHandler(async (req, res) => {
  const tenantId = tenantIdSchema.parse(req.params.tenantId);
  const engineRef = z.string().min(1).max(255).parse(req.params.engineRef);
  if (engineRef !== req.body.engineRef) throw Errors.validation('Path engineRef must match the request body');
  const receipt = await managedEngineWorkloadRegistrationService.decommission({
    actorId: req.serviceAccount!.id,
    tenantId,
    idempotencyKey: requiredHeader(req, 'idempotency-key'),
    correlationId: requiredHeader(req, 'x-correlation-id'),
    request: req.body,
  });
  await logAudit({
    tenantId,
    userId: req.serviceAccount!.id,
    action: receipt.idempotent ? 'engine.managed_workload_decommission.replay' : 'engine.managed_workload_decommission.apply',
    resourceType: 'engine',
    resourceId: receipt.payload.engineId ?? receipt.payload.engineRef,
    details: {
      operationId: receipt.payload.operationId,
      engineRef: receipt.payload.engineRef,
      correlationId: receipt.payload.correlationId,
      state: receipt.payload.state,
      credentialsRetired: receipt.payload.state === 'decommissioned',
    },
  });
  res.json(SignedManagedEngineWorkloadReceiptSchema.parse(receipt));
}));

router.put('/api/workloads/tenants/:tenantId/release-assignment', requireTenantReleaseController, validateBody(TenantReleaseWorkAssignmentRequestSchema), asyncHandler(async (req, res) => {
  const tenantId = tenantIdSchema.parse(req.params.tenantId);
  res.setHeader('cache-control', 'no-store');
  res.json(TenantReleaseWorkAssignmentResponseSchema.parse(await tenantReleaseWorkAssignmentService.assign({
    tenantId,
    releaseId: req.body.releaseId,
    assignmentEpoch: req.body.assignmentEpoch,
    expectedPlacementEpoch: req.body.expectedPlacementEpoch,
  })));
}));

router.post('/api/workloads/tenants/:tenantId/release-assignment-operations', requireTenantReleaseController, validateBody(TenantReleaseActivationRequestSchema), asyncHandler(async (req, res) => {
  if (Object.keys(req.query).length) throw Errors.validation('Release activation operations do not accept query parameters');
  const receipt = await tenantReleaseActivationService.execute({
    tenantId: tenantIdSchema.parse(req.params.tenantId), ...req.body,
    idempotencyKey: requiredHeader(req, 'idempotency-key'),
    correlationId: requiredHeader(req, 'x-correlation-id'),
  });
  res.setHeader('cache-control', 'no-store');
  res.json(SignedTenantReleaseActivationReceiptSchema.parse(receipt));
}));

function releaseEffectCohortPath(req: { params: Record<string, unknown> }) {
  return {
    releaseId: ReleaseEffectReleaseIdSchema.parse(req.params.releaseId),
    cohortEpoch: ReleaseEffectCohortEpochSchema.parse(req.params.cohortEpoch),
  };
}

router.put('/api/workloads/releases/:releaseId/effect-cohorts/:cohortEpoch', requireTenantReleaseController, validateBody(ReleaseEffectCohortMutationRequestSchema), asyncHandler(async (req, res) => {
  if (Object.keys(req.query).length) throw Errors.validation('Release effect cohort operations do not accept query parameters');
  const result = await releaseEffectSettlementService.open({
    ...releaseEffectCohortPath(req),
    expectedRevision: req.body.expectedRevision,
  });
  res.setHeader('cache-control', 'no-store');
  res.json(ReleaseEffectSettlementStatusSchema.parse(result));
}));

router.post('/api/workloads/releases/:releaseId/effect-cohorts/:cohortEpoch/close', requireTenantReleaseController, validateBody(ReleaseEffectCohortMutationRequestSchema), asyncHandler(async (req, res) => {
  if (Object.keys(req.query).length) throw Errors.validation('Release effect cohort operations do not accept query parameters');
  const result = await releaseEffectSettlementService.close({
    ...releaseEffectCohortPath(req),
    expectedRevision: req.body.expectedRevision,
  });
  res.setHeader('cache-control', 'no-store');
  res.json(ReleaseEffectSettlementStatusSchema.parse(result));
}));

router.get('/api/workloads/releases/:releaseId/effect-cohorts/:cohortEpoch', requireTenantReleaseController, asyncHandler(async (req, res) => {
  if (Object.keys(req.query).length) throw Errors.validation('Release effect cohort operations do not accept query parameters');
  const result = await releaseEffectSettlementService.status(releaseEffectCohortPath(req));
  res.setHeader('cache-control', 'no-store');
  res.json(ReleaseEffectSettlementStatusSchema.parse(result));
}));

router.post('/api/workloads/releases/:releaseId/effect-cohorts/:cohortEpoch/verify', requireTenantReleaseController, validateBody(ReleaseEffectCohortMutationRequestSchema), asyncHandler(async (req, res) => {
  if (Object.keys(req.query).length) throw Errors.validation('Release effect cohort operations do not accept query parameters');
  const result = await releaseEffectSettlementService.verify({
    ...releaseEffectCohortPath(req),
    expectedRevision: req.body.expectedRevision,
  });
  res.setHeader('cache-control', 'no-store');
  res.json(ReleaseEffectSettlementStatusSchema.parse(result));
}));

router.put('/api/workloads/tenants/:tenantId/routing-aliases', workloadScope, validateBody(TenantWorkloadAliasReconcileRequestSchema), asyncHandler(async (req, res) => {
  const tenantId = tenantIdSchema.parse(req.params.tenantId);
  const idempotencyKey = requiredHeader(req, 'idempotency-key');
  const correlationId = requiredHeader(req, 'x-correlation-id');
  const receipt = await tenantWorkloadLifecycleService.execute({
    actorId: req.serviceAccount!.id,
    command: 'reconcile_aliases',
    idempotencyKey,
    correlationId,
    request: { tenantId, ...req.body },
    mutate: async (manager) => {
      const result = await tenantService.reconcileRoutingAliases(
        tenantId, req.body.aliases, req.body.expectedPlacementEpoch, manager,
      );
      return {
        tenantId: result.tenant.id,
        tenantSlug: result.tenant.slug,
        tenantStatus: result.tenant.status,
        placementEpoch: Number(result.tenant.placementEpoch),
        routingAliases: result.aliases.map((alias) => alias.hostname),
      };
    },
  });
  res.json(SignedTenantWorkloadReceiptSchema.parse(receipt));
}));

router.post('/api/workloads/tenants/:tenantId/identity-provider-secret-reference', workloadScope, validateBody(TenantWorkloadSecretBreakGlassRequestSchema), asyncHandler(async (req, res) => {
  if (!config.tenantSecretBreakGlassEnabled) throw Errors.forbidden('Tenant secret break-glass recovery is disabled');
  const tenantId = tenantIdSchema.parse(req.params.tenantId);
  const idempotencyKey = requiredHeader(req, 'idempotency-key');
  const correlationId = requiredHeader(req, 'x-correlation-id');
  const receipt = await tenantWorkloadLifecycleService.execute({
    actorId: req.serviceAccount!.id,
    command: 'set_secret_reference_break_glass',
    idempotencyKey,
    correlationId,
    request: { tenantId, ...req.body },
    mutate: async (manager) => {
      const tenant = await manager.getRepository(Tenant).findOneBy({ id: tenantId });
      if (!tenant) throw Errors.notFound('Tenant');
      if (Number(tenant.placementEpoch) !== req.body.expectedPlacementEpoch) {
        throw Errors.conflict('Tenant placement epoch changed; refresh the tenant before retrying');
      }
      await tenantIdentityProviderSecretService.setBreakGlassReference({
        tenantId,
        providerKey: req.body.providerKey,
        purpose: req.body.purpose,
        reference: req.body.reference,
        enableProvider: req.body.enableProvider,
        store: manager,
      });
      return {
        tenantId: tenant.id,
        tenantSlug: tenant.slug,
        tenantStatus: tenant.status,
        placementEpoch: Number(tenant.placementEpoch),
      };
    },
  });
  await logAudit({
    tenantId,
    userId: req.serviceAccount!.id,
    action: 'identity.provider.secret.break_glass_reference_set',
    resourceType: 'identity_provider',
    resourceId: req.body.providerKey,
    details: {
      purpose: req.body.purpose,
      providerEnabled: req.body.enableProvider,
      correlationId,
      operationId: receipt.payload.operationId,
      secretMaterialIncluded: false,
    },
  });
  res.json(SignedTenantWorkloadReceiptSchema.parse(receipt));
}));

router.post('/api/auth/tenant-discovery', identityFlowLimiter, validateBody(TenantDiscoveryRequestSchema), asyncHandler(async (req, res) => {
  res.json(TenantDiscoveryResponseSchema.parse(await tenantDiscoveryService.request(req.body.email)));
}));

router.post('/api/auth/tenant-discovery/exchange', identityFlowLimiter, validateBody(TenantDiscoveryExchangeRequestSchema), asyncHandler(async (req, res) => {
  res.json(TenantDiscoveryExchangeResponseSchema.parse({
    tenants: await tenantDiscoveryService.exchange(req.body.token),
  }));
}));

router.get('/api/auth/work-domain-organizations', requireCloudAccountOrTenantAuth, asyncHandler(async (req, res) => {
  if (req.user!.recovery) throw Errors.forbidden('Sign in with your work account.');
  res.setHeader('Cache-Control', 'no-store');
  res.json(await tenantService.domainMembershipOptions(req.user!.userId));
}));

router.post('/api/auth/work-domain-organizations', requireCloudAccountOrTenantAuth,
  validateBody(z.object({ tenantSlug: z.string().min(1).max(63), automatic: z.boolean().optional() }).strict()), asyncHandler(async (req, res) => {
    if (req.user!.recovery) throw Errors.forbidden('Sign in with your work account.');
    res.json(await tenantService.joinByWorkDomain(req.user!.userId, req.body.tenantSlug, undefined, req.body.automatic));
  }));

router.get('/api/auth/my-tenants', requireCloudAccountOrTenantAuth, asyncHandler(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const userId = req.user!.userId;
  const memberships = await tenantService.listForUser(userId);
  if (req.query.includeSelectionHints !== 'true' || memberships.length < 2) {
    res.json(z.array(NativeTenantMembershipSchema).parse(memberships));
    return;
  }
  const dataSource = await getDataSource();
  const activeIds = memberships.filter((membership) => membership.tenantStatus === 'active').map((membership) => membership.tenantId);
  const [user, latest] = await runWithPlatformDatabaseCapability({ kind: 'authenticated-account', userId }, () =>
    Promise.all([
      dataSource.getRepository(User).findOneBy({ id: userId, isActive: true }),
      activeIds.length ? dataSource.getRepository(RefreshToken).findOne({
        where: { userId, tenantId: In(activeIds) },
        select: ['tenantId'],
        order: { createdAt: 'DESC', id: 'DESC' },
      }) : null,
    ]),
  );
  const domain = user?.isEmailVerified ? user.email.slice(user.email.lastIndexOf('@') + 1) : null;
  const matches = domain ? await tenantService.findByDiscoveryDomain(domain) : [];
  const domainTenant = matches.length === 1 ? matches[0].id : null;
  res.json(z.array(NativeTenantMembershipSchema).parse(memberships.map((membership) => ({
    ...membership,
    verifiedDomain: membership.tenantId === domainTenant,
    lastUsed: membership.tenantId === latest?.tenantId,
  }))));
}));

router.post('/api/auth/switch-tenant', requireCloudAccountOrTenantAuth, validateBody(z.object({ tenantSlug: z.string().min(1).max(63) })), asyncHandler(async (req, res) => {
  if (config.tenancyMode !== 'pooled') throw Errors.conflict('Tenant switching is available only in pooled mode');
  const tenant = await tenantService.getBySlug(req.body.tenantSlug);
  if (!tenant || tenant.status !== 'active') throw Errors.notFound('Tenant');
  if (!await tenantService.hasMembership(req.user!.userId, tenant.id)) throw Errors.forbidden('Tenant membership is required');
  const user = await (await getDataSource()).getRepository(User).findOneByOrFail({ id: req.user!.userId, isActive: true });
  const session = await authSessionService.switchTenant(user, {
    principal: req.user!,
    refreshToken: req.cookies?.refreshToken,
    tenantId: tenant.id,
    tenantSlug: tenant.slug,
    userAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : null,
    ipAddress: req.ip,
  });
  const cookieOptions = { httpOnly: true, secure: shouldUseSecureCookies(), sameSite: 'lax' as const, path: '/' };
  res.cookie('accessToken', session.accessToken, { ...cookieOptions, maxAge: session.expiresIn * 1000 });
  res.cookie('refreshToken', session.refreshToken, { ...cookieOptions, maxAge: config.jwtRefreshTokenExpires * 1000 });
  res.json({ tenantId: tenant.id, tenantSlug: tenant.slug });
}));

router.get('/api/platform/tenants', requireAuth, requireAdmin, requireAction('platform.tenants.read'), asyncHandler(async (_req, res) => {
  res.json(z.array(NativeTenantSchema).parse(await tenantService.list()));
}));

router.post('/api/platform/tenants', requireAuth, requireAdmin, requireAction('platform.tenants.manage'), requireDirectPlatformTenantMutation, validateBody(TenantCreateRequestSchema), asyncHandler(async (req, res) => {
  const tenant = await tenantService.create(req.body);
  res.status(201).json(NativeTenantSchema.parse(tenant));
}));

router.patch('/api/platform/tenants/:tenantId', requireAuth, requireAdmin, requireAction('platform.tenants.manage'), requireDirectPlatformTenantMutation, validateBody(TenantUpdateRequestSchema), asyncHandler(async (req, res) => {
  const tenant = await tenantService.update(tenantIdSchema.parse(req.params.tenantId), req.body);
  res.json(NativeTenantSchema.parse(tenant));
}));

router.post('/api/platform/cloud-identity', requireCloudAccountOrTenantAuth, validateBody(PlatformCloudIdentityRequestSchema), requireRequestedPlatformCloudAction, asyncHandler(async (req, res) => {
  const shardId = config.tenantPlacementV2ShardId;
  if (!shardId) throw Errors.serviceUnavailable('Platform cloud identity signing');
  const action = PlatformCloudIdentityActionSchema.parse(req.body.action);
  if (action === 'platform.tenants.self_create' && !config.cloudAccountIdentityEnabled) {
    throw Errors.notFound('Cloud account onboarding');
  }
  const requester = req.body.includeRequester === true ? await platformCloudIdentityService.organizationRequester(req.user!) : undefined;
  res.setHeader('cache-control', 'no-store');
  res.json(PlatformCloudIdentityResponseSchema.parse({
    ...platformCloudIdentityService.issue({ userId: req.user!.userId, shardId, action, ...(requester ? { requester } : {}) }),
    action,
  }));
}));

const tenantScope = [resolveTenantContext({ required: true }), requireAuth] as const;

router.get('/api/t/:tenantSlug/tenant/cloud-identity', ...tenantScope, requireTenantRole(), asyncHandler(async (req, res) => {
  const tenant = req.tenant!;
  if (tenant.placementAssertionVersion !== 'v3' || !tenant.placementKey || !tenant.releaseId || !tenant.assignmentEpoch || !tenant.placementEpoch) {
    throw Errors.serviceUnavailable('Release-aware tenant cloud identity is unavailable');
  }
  res.setHeader('cache-control', 'no-store');
  res.json(TenantCloudIdentityResponseSchema.parse({ ...tenantCloudIdentityService.issue({
    userId: req.user!.userId,
    tenantId: tenant.tenantId,
    tenantSlug: tenant.tenantSlug,
    tenantRole: req.tenantRole!,
    shardId: tenant.placementKey,
    releaseId: tenant.releaseId,
    placementEpoch: tenant.placementEpoch,
    assignmentEpoch: tenant.assignmentEpoch,
  }), tenantRole: req.tenantRole }));
}));

router.get('/api/t/:tenantSlug/tenant', ...tenantScope, requireAction('tenant.settings.read'), asyncHandler(async (req, res) => {
  const tenant = await tenantService.getById(req.tenant!.tenantId);
  if (!tenant) throw Errors.notFound('Tenant');
  res.json(NativeTenantSchema.parse(tenant));
}));

router.get('/api/t/:tenantSlug/tenant/login-policy', ...tenantScope, requireAction('tenant.settings.manage'), asyncHandler(async (req, res) => {
  const policy = await tenantLoginPolicyService.get(req.tenant!.tenantId);
  res.json(TenantLoginPolicySchema.parse(policy || {
    localPasswordMode: 'auto',
    providerSelectionMode: 'chooser',
  }));
}));

router.put('/api/t/:tenantSlug/tenant/login-policy', ...tenantScope, requireAction('tenant.settings.manage'), validateBody(TenantLoginPolicySchema), asyncHandler(async (req, res) => {
  res.json(TenantLoginPolicySchema.parse(await tenantLoginPolicyService.upsert(
    req.tenant!.tenantId,
    req.body,
    req.user!.userId,
  )));
}));

router.post('/api/t/:tenantSlug/tenant/login-policy/recover', ...tenantScope,
  requireAction('platform.tenants.manage', { resourceResolver: 'platform.self' }), asyncHandler(async (req, res) => {
    if (!config.tenancyCloudRequired) throw Errors.notFound('Company SSO recovery');
    if (req.user!.recovery !== 'platform_administrator') throw Errors.forbidden('Use platform administrator recovery to reset the sign-in policy');
    const tenantId = req.tenant!.tenantId;
    const previous = await tenantLoginPolicyService.get(tenantId);
    const policy = await tenantLoginPolicyService.upsert(tenantId, {
      localPasswordMode: 'auto', providerSelectionMode: previous?.providerSelectionMode ?? 'chooser',
    }, req.user!.userId);
    await logAudit({ tenantId, userId: req.user!.userId, action: 'identity.tenant.login_policy.recover',
      resourceType: 'tenant', resourceId: tenantId, details: { previousLocalPasswordMode: previous?.localPasswordMode ?? null } });
    res.json(TenantLoginPolicySchema.parse(policy));
  }));

router.get('/api/t/:tenantSlug/tenant/domains', ...tenantScope, requireAction('tenant.settings.manage'), asyncHandler(async (req, res) => {
  res.json(z.array(TenantDomainSchema).parse(await tenantService.listDomains(req.tenant!.tenantId)));
}));

router.post('/api/t/:tenantSlug/tenant/domains', ...tenantScope, requireAction('tenant.settings.manage'), validateBody(TenantDomainCreateRequestSchema), asyncHandler(async (req, res) => {
  const result = await tenantService.createDomain(req.tenant!.tenantId, req.body.hostname);
  res.status(201).json({
    domain: TenantDomainSchema.parse(result.domain),
    verificationToken: result.verificationToken,
    dnsRecord: { name: `_enterpriseglue.${result.domain.hostname}`, type: 'TXT', value: `enterpriseglue-verification=${result.verificationToken}` },
  });
}));

router.post('/api/t/:tenantSlug/tenant/domains/:domainId/verify', ...tenantScope, requireAction('tenant.settings.manage'), validateBody(TenantDomainVerifyRequestSchema), asyncHandler(async (req, res) => {
  res.json(TenantDomainSchema.parse(await tenantService.verifyDomain(
    req.tenant!.tenantId,
    z.string().min(1).parse(req.params.domainId),
    req.body.verificationToken,
  )));
}));

router.get('/api/t/:tenantSlug/tenant/discovery-domains', ...tenantScope, requireAction('tenant.settings.manage'), asyncHandler(async (req, res) => {
  res.json(z.array(TenantDiscoveryDomainSchema).parse(await tenantService.listDiscoveryDomains(req.tenant!.tenantId)));
}));

router.post('/api/t/:tenantSlug/tenant/discovery-domains', ...tenantScope, requireAction('tenant.settings.manage'), validateBody(TenantDiscoveryDomainCreateRequestSchema), asyncHandler(async (req, res) => {
  const result = await tenantService.createDiscoveryDomain(req.tenant!.tenantId, req.body.domain);
  res.status(201).json({
    domain: TenantDiscoveryDomainSchema.parse(result.domain),
    verificationToken: result.verificationToken,
    dnsRecord: {
      name: `_enterpriseglue-discovery.${result.domain.domain}`,
      type: 'TXT',
      value: `enterpriseglue-discovery-verification=${result.verificationToken}`,
    },
  });
}));

router.post('/api/t/:tenantSlug/tenant/discovery-domains/:domainId/verify', ...tenantScope, requireAction('tenant.settings.manage'), validateBody(TenantDiscoveryDomainVerifyRequestSchema), asyncHandler(async (req, res) => {
  res.json(TenantDiscoveryDomainSchema.parse(await tenantService.verifyDiscoveryDomain(
    req.tenant!.tenantId,
    z.string().min(1).parse(req.params.domainId),
    req.body.verificationToken,
  )));
}));

router.delete('/api/t/:tenantSlug/tenant/discovery-domains/:domainId', ...tenantScope, requireAction('tenant.settings.manage'), asyncHandler(async (req, res) => {
  await tenantService.disableDiscoveryDomain(req.tenant!.tenantId, z.string().min(1).parse(req.params.domainId));
  res.status(204).end();
}));

router.put('/api/t/:tenantSlug/tenant/discovery-domains/:domainId/membership', ...tenantScope, requireAction('tenant.members.manage'),
  validateBody(z.object({ autoAcceptMembers: z.boolean() }).strict()), asyncHandler(async (req, res) => {
    await tenantService.setDomainMembershipPolicy(req.tenant!.tenantId, z.string().min(1).parse(req.params.domainId), req.body.autoAcceptMembers);
    await logAudit({ tenantId: req.tenant!.tenantId, userId: req.user!.userId, action: 'tenant.domain.membership_policy',
      resourceType: 'discovery_domain', resourceId: String(req.params.domainId), details: { autoAcceptMembers: req.body.autoAcceptMembers } });
    res.status(204).end();
  }));

router.get('/api/t/:tenantSlug/tenant/membership-requests', ...tenantScope, requireAction('tenant.members.manage'), asyncHandler(async (req, res) => {
  res.json(await tenantService.pendingDomainMemberships(req.tenant!.tenantId));
}));

router.post('/api/t/:tenantSlug/tenant/membership-requests/:userId', ...tenantScope, requireAction('tenant.members.manage'),
  validateBody(z.object({ decision: z.enum(['approve', 'decline']) }).strict()), asyncHandler(async (req, res) => {
    const userId = z.string().min(1).parse(req.params.userId);
    if (req.body.decision === 'approve') await tenantService.joinByWorkDomain(userId, req.tenant!.tenantSlug, req.user!.userId);
    else await tenantService.declineDomainMembership(req.tenant!.tenantId, userId);
    // The durable decision commits before contacting the provider. A second
    // decision fails the pending-state check and cannot send another message.
    const received = await sendMembershipDecisionEmail(req.tenant!.tenantId, userId, req.body.decision).catch(() => false);
    const notification = received ? 'submitted' : 'unconfirmed';
    await logAudit({ tenantId: req.tenant!.tenantId, userId: req.user!.userId, action: 'tenant.domain.membership_decided',
      resourceType: 'user', resourceId: userId, details: { decision: req.body.decision, notification } });
    res.json({ notification });
  }));

router.get('/api/t/:tenantSlug/tenant/members', ...tenantScope, requireAction('tenant.members.manage'), asyncHandler(async (req, res) => {
  res.json(z.array(TenantMemberSchema).parse(await tenantService.listMembers(req.tenant!.tenantId)));
}));

router.put('/api/t/:tenantSlug/tenant/members/:userId', ...tenantScope, requireAction('tenant.members.manage'), validateBody(TenantMemberUpsertRequestSchema.omit({ userId: true })), asyncHandler(async (req, res) => {
  const userId = z.string().min(1).parse(req.params.userId);
  await tenantService.addMember(req.tenant!.tenantId, userId, req.body.role, req.user!.userId);
  res.status(204).end();
}));

router.delete('/api/t/:tenantSlug/tenant/members/:userId', ...tenantScope, requireAction('tenant.members.manage'), asyncHandler(async (req, res) => {
  const userId = z.string().min(1).parse(req.params.userId);
  await tenantService.removeMember(req.tenant!.tenantId, userId, req.user!.userId);
  res.status(204).end();
}));

export default router;
