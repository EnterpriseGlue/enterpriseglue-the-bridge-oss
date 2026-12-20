import { updateEngineGatewaySettings } from './EngineGatewaySettingsService.js';
/**
 * Platform Settings Service
 * Manages global platform configuration
 */

import { getDataSource } from '@enterpriseglue/shared/db/data-source.js';
import { PlatformSettings } from '@enterpriseglue/shared/infrastructure/persistence/entities/PlatformSettings.js';
import { EngineBackstopSyncRun } from '@enterpriseglue/shared/infrastructure/persistence/entities/EngineBackstopSyncRun.js';
import { Engine } from '@enterpriseglue/shared/infrastructure/persistence/entities/Engine.js';
import {
  AccessGovernanceDriftStatusSchema,
  AccessAuthorityModeSchema,
  derivePlatformGovernanceBehavior,
  ALL_ENGINE_CONNECTIONS,
  EngineConnectionPolicySchema,
  needsCredentiallessSidecar,
  type EngineConnectionPolicy,
  EngineOnboardingModeSchema,
  EngineRuntimeAuthorizationModeSchema,
  LocalPasswordLoginModeSchema,
  ProjectEngineTargetPolicyModeSchema,
  SsoProviderSelectionModeSchema,
  type AccessAuthorityMode,
  type AccessGovernanceDriftStatus,
  type EngineOnboardingMode,
  type EngineRuntimeAuthorizationMode,
  type LocalPasswordLoginMode,
  type PlatformGovernanceBehavior,
  type ProjectEngineTargetPolicyMode,
  type SsoProviderSelectionMode,
} from '@enterpriseglue/shared/schemas/platform-admin/platform-settings.js';
import { decrypt } from '../encryption.js';
import { In, IsNull, type DataSource, type EntityManager } from 'typeorm';
import { Errors } from '@enterpriseglue/shared/middleware/errorHandler.js';
import { EngineBackstopSyncDetailSchema } from '../../schemas/platform-admin/engine-backstop.js';
import { engineBackstopConnectionCommitment, engineBackstopSyncService } from './EngineBackstopSyncService.js';
import { secretResolver } from './SecretResolver.js';
import {
  platformSettingsSectionOwnershipService,
} from './PlatformSettingsSectionOwnershipService.js';
import { validateAdminIntegrationEndpointUrl } from './AdminIntegrationEndpointPolicy.js';
import type { PlatformSettingsSection } from '@enterpriseglue/shared/infrastructure/persistence/entities/PlatformSettingsSectionOwnership.js';

const DEFAULT_PII_SCOPES = ['processDetails', 'history', 'logs', 'errors', 'audit'];
export const DEFAULT_ENGINE_ONBOARDING_MODE: EngineOnboardingMode = 'manual_allowed';
export const DEFAULT_PROJECT_ENGINE_TARGET_MODE: ProjectEngineTargetPolicyMode = 'manual_allowed';
export const DEFAULT_ACCESS_AUTHORITY_MODE: AccessAuthorityMode = 'manual';
export const DEFAULT_ENGINE_RUNTIME_AUTHORIZATION_MODE: EngineRuntimeAuthorizationMode = 'enterpriseglue_authoritative';
export const DEFAULT_LOCAL_PASSWORD_LOGIN_MODE: LocalPasswordLoginMode = 'auto';
export const DEFAULT_SSO_PROVIDER_SELECTION_MODE: SsoProviderSelectionMode = 'auto_redirect_single';

export function normalizeEngineOnboardingMode(value: unknown): EngineOnboardingMode {
  const parsed = EngineOnboardingModeSchema.safeParse(value);
  return parsed.success ? parsed.data : DEFAULT_ENGINE_ONBOARDING_MODE;
}

export function normalizeProjectEngineTargetMode(value: unknown): ProjectEngineTargetPolicyMode {
  const parsed = ProjectEngineTargetPolicyModeSchema.safeParse(value);
  return parsed.success ? parsed.data : DEFAULT_PROJECT_ENGINE_TARGET_MODE;
}

export function normalizeAccessAuthorityMode(value: unknown): AccessAuthorityMode {
  const parsed = AccessAuthorityModeSchema.safeParse(value);
  return parsed.success ? parsed.data : DEFAULT_ACCESS_AUTHORITY_MODE;
}

export function normalizeEngineRuntimeAuthorizationMode(value: unknown): EngineRuntimeAuthorizationMode {
  const parsed = EngineRuntimeAuthorizationModeSchema.safeParse(value);
  return parsed.success ? parsed.data : DEFAULT_ENGINE_RUNTIME_AUTHORIZATION_MODE;
}

export function normalizeLocalPasswordLoginMode(value: unknown): LocalPasswordLoginMode {
  const parsed = LocalPasswordLoginModeSchema.safeParse(value);
  return parsed.success ? parsed.data : DEFAULT_LOCAL_PASSWORD_LOGIN_MODE;
}

function requireLocalPasswordLoginMode(value: unknown): LocalPasswordLoginMode {
  const parsed = LocalPasswordLoginModeSchema.safeParse(value);
  if (!parsed.success) throw Errors.validation('Invalid local password login mode');
  return parsed.data;
}

export function normalizeSsoProviderSelectionMode(value: unknown): SsoProviderSelectionMode {
  const parsed = SsoProviderSelectionModeSchema.safeParse(value);
  return parsed.success ? parsed.data : DEFAULT_SSO_PROVIDER_SELECTION_MODE;
}

function requireSsoProviderSelectionMode(value: unknown): SsoProviderSelectionMode {
  const parsed = SsoProviderSelectionModeSchema.safeParse(value);
  if (!parsed.success) throw Errors.validation('Invalid SSO provider selection mode');
  return parsed.data;
}

export function normalizeAccessGovernanceDriftStatus(value: unknown): AccessGovernanceDriftStatus | null {
  const parsed = AccessGovernanceDriftStatusSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export interface PlatformSettingsData {
  defaultEnvironmentTagId: string | null;
  syncPushEnabled: boolean;
  syncPullEnabled: boolean;
  syncBothEnabled: boolean;
  gitProjectTokenSharingEnabled: boolean;
  defaultDeployRoles: string[];
  engineOnboardingMode: EngineOnboardingMode;
  projectEngineTargetMode: ProjectEngineTargetPolicyMode;
  engineAccessAuthority: AccessAuthorityMode;
  projectAccessAuthority: AccessAuthorityMode;
  engineRuntimeAuthorizationMode: EngineRuntimeAuthorizationMode;
  accessGovernanceSourceRef: string | null;
  accessGovernanceOwnershipMode: 'manual' | 'config_locked' | 'config_warn';
  accessGovernanceSourceHash: string | null;
  accessGovernanceLastAppliedAt: number | null;
  accessGovernanceDriftStatus: AccessGovernanceDriftStatus | null;
  governanceBehavior: PlatformGovernanceBehavior;
  engineConnectionPolicy: EngineConnectionPolicy;
  credentiallessCustomerSidecarsEnabled: boolean;
  inviteAllowAllDomains: boolean;
  inviteAllowedDomains: string[];
  localPasswordLoginMode: LocalPasswordLoginMode;
  ssoProviderSelectionMode: SsoProviderSelectionMode;
  ssoAllEnginesAssignmentMappingsEnabled: boolean;
  ssoEngineOwnerAssignmentMappingsEnabled: boolean;
  ssoEngineDelegateAssignmentMappingsEnabled: boolean;
  ssoRegexClaimMappingsEnabled: boolean;
  ssoBroadEntitlementMappingsEnabled: boolean;
  ssoSecretViewMappingsEnabled: boolean;
  ssoUnredactedAuditMappingsEnabled: boolean;
  ssoPermanentDeleteMappingsEnabled: boolean;
  piiRegexEnabled: boolean;
  piiExternalProviderEnabled: boolean;
  piiExternalProviderType: string | null;
  piiExternalProviderEndpoint: string | null;
  piiExternalProviderAuthHeader: string | null;
  piiExternalProviderAuthToken: string | null;
  piiExternalProviderProjectId: string | null;
  piiExternalProviderRegion: string | null;
  piiRedactionStyle: string;
  piiScopes: string[];
  piiMaxPayloadSizeBytes: number;
  emailPlatformName: string;
  sectionOwnership: import('./PlatformSettingsSectionOwnershipService.js').PlatformSettingsSectionOwnershipState[];
}

function settingsSectionsForUpdate(data: Record<string, unknown>): PlatformSettingsSection[] {
  const sections: PlatformSettingsSection[] = [];
  const contains = (...keys: string[]): boolean => keys.some((key) => data[key] !== undefined);
  if (contains('defaultEnvironmentTagId', 'emailPlatformName')) sections.push('general');
  if (contains('syncPushEnabled', 'syncPullEnabled', 'syncBothEnabled', 'gitProjectTokenSharingEnabled')) sections.push('git_sync');
  if (contains('defaultDeployRoles', 'engineConnectionPolicy', 'credentiallessCustomerSidecarsEnabled', 'defaultGatewayBaseUrl', 'exampleGatewayEnginePath')) sections.push('deployment');
  if (contains('inviteAllowAllDomains', 'inviteAllowedDomains')) sections.push('invitations');
  if (contains(
    'piiRegexEnabled', 'piiExternalProviderEnabled', 'piiExternalProviderType',
    'piiExternalProviderEndpoint', 'piiExternalProviderAuthHeader', 'piiExternalProviderAuthToken',
    'piiExternalProviderProjectId', 'piiExternalProviderRegion', 'piiRedactionStyle',
    'piiScopes', 'piiMaxPayloadSizeBytes',
  )) sections.push('pii');
  if (contains(
    'engineOnboardingMode', 'projectEngineTargetMode', 'engineAccessAuthority',
    'projectAccessAuthority', 'engineRuntimeAuthorizationMode',
  )) sections.push('governance');
  if (contains('localPasswordLoginMode', 'ssoProviderSelectionMode')) sections.push('login');
  return sections;
}

export class PlatformSettingsService {
  private readonly DEFAULT_ID = 'default';

  constructor(private readonly currentBackstopCommitments: (input: { engineId: string; tenantId?: string | null }) => Promise<{ sourceHash: string; desiredHash: string; connectionCommitment: string }> =
    (input) => engineBackstopSyncService.currentProjectionCommitments(input)) {}

  private async hasCurrentMirroredBackstopCertification(store: DataSource | EntityManager): Promise<boolean> {
    const runs = await store.getRepository(EngineBackstopSyncRun).find({
      where: { status: 'succeeded', rollbackOfRunId: IsNull(), observedOfRunId: IsNull() },
      order: { completedAt: 'DESC', id: 'DESC' },
      take: 100,
    });
    for (const run of runs) {
      if (!run.encryptedDetailedSnapshot || run.detailedSnapshotExpiresAt !== null) continue;
      let detail;
      try {
        detail = EngineBackstopSyncDetailSchema.parse(JSON.parse(decrypt(run.encryptedDetailedSnapshot)));
      } catch {
        continue;
      }
      if (!('ownershipForRunId' in detail) || detail.ownershipForRunId !== run.id || detail.ownedGrants.length === 0) continue;
      const engine = await store.getRepository(Engine).findOne({
        where: { id: run.engineId, lifecycleStatus: 'active', type: In(['camunda7', 'operaton']) },
      });
      if (!engine || engineBackstopConnectionCommitment(engine) !== detail.connectionCommitment) continue;
      try {
        const current = await this.currentBackstopCommitments({ engineId: run.engineId, tenantId: run.tenantId });
        if (current.connectionCommitment !== detail.connectionCommitment
          || current.sourceHash !== run.sourceHash
          || current.desiredHash !== run.desiredHash) continue;
      } catch {
        continue;
      }
      const latestObservation = await store.getRepository(EngineBackstopSyncRun).findOne({
        where: { observedOfRunId: run.id },
        order: { createdAt: 'DESC', id: 'DESC' },
      });
      if (latestObservation?.status === 'out_of_sync') continue;
      return true;
    }
    return false;
  }

  /**
   * Get platform settings
   */
  async get(): Promise<PlatformSettingsData> {
    const dataSource = await getDataSource();
    const settingsRepo = dataSource.getRepository(PlatformSettings);
    const settings = await settingsRepo.findOneBy({ id: this.DEFAULT_ID });
    const sectionOwnership = await platformSettingsSectionOwnershipService.list(dataSource);

    if (!settings) {
      // Return defaults
      return {
        defaultEnvironmentTagId: null,
        syncPushEnabled: true,
        syncPullEnabled: false,
        syncBothEnabled: false,
        gitProjectTokenSharingEnabled: false,
        defaultDeployRoles: ['owner', 'delegate', 'operator'],
        engineOnboardingMode: DEFAULT_ENGINE_ONBOARDING_MODE,
        projectEngineTargetMode: DEFAULT_PROJECT_ENGINE_TARGET_MODE,
        engineAccessAuthority: DEFAULT_ACCESS_AUTHORITY_MODE,
        projectAccessAuthority: DEFAULT_ACCESS_AUTHORITY_MODE,
        engineRuntimeAuthorizationMode: DEFAULT_ENGINE_RUNTIME_AUTHORIZATION_MODE,
        accessGovernanceSourceRef: null,
        accessGovernanceOwnershipMode: 'manual',
        accessGovernanceSourceHash: null,
        accessGovernanceLastAppliedAt: null,
        accessGovernanceDriftStatus: null,
        governanceBehavior: derivePlatformGovernanceBehavior({
          engineOnboardingMode: DEFAULT_ENGINE_ONBOARDING_MODE,
          projectEngineTargetMode: DEFAULT_PROJECT_ENGINE_TARGET_MODE,
          engineAccessAuthority: DEFAULT_ACCESS_AUTHORITY_MODE,
          projectAccessAuthority: DEFAULT_ACCESS_AUTHORITY_MODE,
          accessGovernanceOwnershipMode: 'manual',
        }),
        engineConnectionPolicy: ALL_ENGINE_CONNECTIONS,
        credentiallessCustomerSidecarsEnabled: false,
        inviteAllowAllDomains: true,
        inviteAllowedDomains: [],
        localPasswordLoginMode: DEFAULT_LOCAL_PASSWORD_LOGIN_MODE,
        ssoProviderSelectionMode: DEFAULT_SSO_PROVIDER_SELECTION_MODE,
        ssoAllEnginesAssignmentMappingsEnabled: true,
        ssoEngineOwnerAssignmentMappingsEnabled: false,
        ssoEngineDelegateAssignmentMappingsEnabled: false,
        ssoRegexClaimMappingsEnabled: false,
        ssoBroadEntitlementMappingsEnabled: false,
        ssoSecretViewMappingsEnabled: false,
        ssoUnredactedAuditMappingsEnabled: false,
        ssoPermanentDeleteMappingsEnabled: false,
        piiRegexEnabled: false,
        piiExternalProviderEnabled: false,
        piiExternalProviderType: null,
        piiExternalProviderEndpoint: null,
        piiExternalProviderAuthHeader: null,
        piiExternalProviderAuthToken: null,
        piiExternalProviderProjectId: null,
        piiExternalProviderRegion: null,
        piiRedactionStyle: '<TYPE>',
        piiScopes: [...DEFAULT_PII_SCOPES],
        piiMaxPayloadSizeBytes: 262144,
        emailPlatformName: 'EnterpriseGlue',
        sectionOwnership,
      };
    }

    const engineOnboardingMode = normalizeEngineOnboardingMode(settings.engineOnboardingMode);
    const projectEngineTargetMode = normalizeProjectEngineTargetMode(settings.projectEngineTargetMode);
    const engineAccessAuthority = normalizeAccessAuthorityMode(settings.engineAccessAuthority);
    const projectAccessAuthority = normalizeAccessAuthorityMode(settings.projectAccessAuthority);
    const accessGovernanceOwnershipMode = ['config_locked', 'config_warn'].includes(String(settings.accessGovernanceOwnershipMode))
      ? settings.accessGovernanceOwnershipMode as 'config_locked' | 'config_warn'
      : 'manual';

    const configuredRuntimeAuthorizationMode = normalizeEngineRuntimeAuthorizationMode(settings.engineRuntimeAuthorizationMode);
    const engineRuntimeAuthorizationMode = configuredRuntimeAuthorizationMode === 'mirrored_engine_backstop'
      && !await this.hasCurrentMirroredBackstopCertification(dataSource)
      ? DEFAULT_ENGINE_RUNTIME_AUTHORIZATION_MODE
      : configuredRuntimeAuthorizationMode;

    return {
      defaultEnvironmentTagId: settings.defaultEnvironmentTagId,
      syncPushEnabled: settings.syncPushEnabled,
      syncPullEnabled: settings.syncPullEnabled,
      syncBothEnabled: settings.syncBothEnabled ?? false,
      gitProjectTokenSharingEnabled: settings.gitProjectTokenSharingEnabled ?? false,
      defaultDeployRoles: JSON.parse(settings.defaultDeployRoles),
      engineOnboardingMode,
      projectEngineTargetMode,
      engineAccessAuthority,
      projectAccessAuthority,
      engineRuntimeAuthorizationMode,
      accessGovernanceSourceRef: settings.accessGovernanceSourceRef ?? null,
      accessGovernanceOwnershipMode,
      accessGovernanceSourceHash: settings.accessGovernanceSourceHash ?? null,
      accessGovernanceLastAppliedAt: settings.accessGovernanceLastAppliedAt === null || settings.accessGovernanceLastAppliedAt === undefined
        ? null
        : Number(settings.accessGovernanceLastAppliedAt),
      accessGovernanceDriftStatus: normalizeAccessGovernanceDriftStatus(
        settings.accessGovernanceDriftStatus,
      ),
      governanceBehavior: derivePlatformGovernanceBehavior({
        engineOnboardingMode,
        projectEngineTargetMode,
        engineAccessAuthority,
        projectAccessAuthority,
        accessGovernanceOwnershipMode,
      }),
      engineConnectionPolicy: EngineConnectionPolicySchema.parse(settings.engineConnectionPolicy ?? ALL_ENGINE_CONNECTIONS),
      credentiallessCustomerSidecarsEnabled: settings.credentiallessCustomerSidecarsEnabled ?? false,
      inviteAllowAllDomains: settings.inviteAllowAllDomains ?? true,
      inviteAllowedDomains: (() => {
        try {
          return JSON.parse(String(settings.inviteAllowedDomains || '[]'));
        } catch {
          return [];
        }
      })(),
      localPasswordLoginMode: normalizeLocalPasswordLoginMode(settings.localPasswordLoginMode),
      ssoProviderSelectionMode: normalizeSsoProviderSelectionMode(settings.ssoProviderSelectionMode),
      ssoAllEnginesAssignmentMappingsEnabled: settings.ssoAllEnginesAssignmentMappingsEnabled ?? true,
      ssoEngineOwnerAssignmentMappingsEnabled: settings.ssoEngineOwnerAssignmentMappingsEnabled ?? false,
      ssoEngineDelegateAssignmentMappingsEnabled: settings.ssoEngineDelegateAssignmentMappingsEnabled ?? false,
      ssoRegexClaimMappingsEnabled: settings.ssoRegexClaimMappingsEnabled ?? false,
      ssoBroadEntitlementMappingsEnabled: settings.ssoBroadEntitlementMappingsEnabled ?? false,
      ssoSecretViewMappingsEnabled: settings.ssoSecretViewMappingsEnabled ?? false,
      ssoUnredactedAuditMappingsEnabled: settings.ssoUnredactedAuditMappingsEnabled ?? false,
      ssoPermanentDeleteMappingsEnabled: settings.ssoPermanentDeleteMappingsEnabled ?? false,
      piiRegexEnabled: settings.piiRegexEnabled ?? false,
      piiExternalProviderEnabled: settings.piiExternalProviderEnabled ?? false,
      piiExternalProviderType: settings.piiExternalProviderType ?? null,
      piiExternalProviderEndpoint: settings.piiExternalProviderEndpoint ?? null,
      piiExternalProviderAuthHeader: settings.piiExternalProviderAuthHeader ?? null,
      piiExternalProviderAuthToken: null,
      piiExternalProviderProjectId: settings.piiExternalProviderProjectId ?? null,
      piiExternalProviderRegion: settings.piiExternalProviderRegion ?? null,
      piiRedactionStyle: settings.piiRedactionStyle ?? '<TYPE>',
      piiScopes: (() => {
        try {
          return JSON.parse(String(settings.piiScopes || '[]'));
        } catch {
          return [...DEFAULT_PII_SCOPES];
        }
      })(),
      piiMaxPayloadSizeBytes: Number(settings.piiMaxPayloadSizeBytes ?? 262144),
      emailPlatformName: settings.emailPlatformName || 'EnterpriseGlue',
      sectionOwnership,
    };
  }

  /**
   * Get platform settings including decrypted secrets (internal use only)
   */
  async getWithSecrets(): Promise<PlatformSettingsData> {
    const dataSource = await getDataSource();
    const settingsRepo = dataSource.getRepository(PlatformSettings);
    const settings = await settingsRepo.findOneBy({ id: this.DEFAULT_ID });
    if (!settings) return this.get();

    const base = await this.get();
    const token = settings.piiExternalProviderAuthToken ?? null;
    return {
      ...base,
      piiExternalProviderAuthToken: token ? secretResolver.resolveStored(String(token)) : null,
    };
  }

  /**
   * Update platform settings
   */
  async update(
    data: Partial<{
      defaultEnvironmentTagId: string | null;
      syncPushEnabled: boolean;
      syncPullEnabled: boolean;
      syncBothEnabled: boolean;
      gitProjectTokenSharingEnabled: boolean;
      defaultDeployRoles: string[];
      engineOnboardingMode: EngineOnboardingMode;
      projectEngineTargetMode: ProjectEngineTargetPolicyMode;
      engineAccessAuthority: AccessAuthorityMode;
      projectAccessAuthority: AccessAuthorityMode;
      engineRuntimeAuthorizationMode: EngineRuntimeAuthorizationMode;
      engineConnectionPolicy: EngineConnectionPolicy;
      credentiallessCustomerSidecarsEnabled: boolean;
      defaultGatewayBaseUrl: string | null;
      exampleGatewayEnginePath: string | null;
      inviteAllowAllDomains: boolean;
      inviteAllowedDomains: string[];
      localPasswordLoginMode: LocalPasswordLoginMode;
      ssoProviderSelectionMode: SsoProviderSelectionMode;
      ssoAllEnginesAssignmentMappingsEnabled: boolean;
      ssoEngineOwnerAssignmentMappingsEnabled: boolean;
      ssoEngineDelegateAssignmentMappingsEnabled: boolean;
      ssoRegexClaimMappingsEnabled: boolean;
      ssoBroadEntitlementMappingsEnabled: boolean;
      ssoSecretViewMappingsEnabled: boolean;
      ssoUnredactedAuditMappingsEnabled: boolean;
      ssoPermanentDeleteMappingsEnabled: boolean;
      piiRegexEnabled: boolean;
      piiExternalProviderEnabled: boolean;
      piiExternalProviderType: string | null;
      piiExternalProviderEndpoint: string | null;
      piiExternalProviderAuthHeader: string | null;
      piiExternalProviderAuthToken: string | null;
      piiExternalProviderProjectId: string | null;
      piiExternalProviderRegion: string | null;
      piiRedactionStyle: string;
      piiScopes: string[];
      piiMaxPayloadSizeBytes: number;
      emailPlatformName: string;
    }>,
    updatedById: string,
    options?: {
      store?: DataSource | EntityManager;
      sourceRef?: string | null;
      ownershipMode?: 'manual' | 'config_locked' | 'config_warn';
      sourceHash?: string | null;
      lastAppliedAt?: number | null;
      driftStatus?: AccessGovernanceDriftStatus | null;
      bypassOwnership?: boolean;
      sectionOwnership?: {
        sections: PlatformSettingsSection[];
        scopeKey: string;
        sourceRef: string;
        ownershipMode: 'manual' | 'config_locked' | 'config_warn';
        sourceHash: string;
        appliedAt: number;
        expectedGeneration?: number;
      };
    },
  ): Promise<void> {
    if (!options?.store) {
      const rootDataSource = await getDataSource();
      if (typeof rootDataSource.transaction === 'function') {
        await rootDataSource.transaction(async (manager) => this.update(data, updatedById, { ...options, store: manager }));
      } else {
        // Narrow compatibility for repository-only test adapters. Every real
        // TypeORM DataSource supplies transaction(), so production mutations
        // remain ownership-claimed and settings-written atomically.
        await this.update(data, updatedById, { ...options, store: rootDataSource });
      }
      return;
    }
    const dataSource = options.store;
    const settingsRepo = dataSource.getRepository(PlatformSettings);
    const now = Date.now();
    const existing = await settingsRepo.findOneBy({ id: this.DEFAULT_ID });
    const effectivePiiEndpoint = data.piiExternalProviderEndpoint !== undefined
      ? data.piiExternalProviderEndpoint
      : existing?.piiExternalProviderEndpoint || null;
    const effectivePiiEnabled = data.piiExternalProviderEnabled !== undefined
      ? data.piiExternalProviderEnabled
      : existing?.piiExternalProviderEnabled || false;
    if (effectivePiiEndpoint) {
      validateAdminIntegrationEndpointUrl(effectivePiiEndpoint, 'PII provider endpoint');
    } else if (effectivePiiEnabled) {
      throw Errors.validation('PII provider endpoint is required when the external provider is enabled');
    }
    const sections = settingsSectionsForUpdate(data);
    if (options.sectionOwnership) {
      await platformSettingsSectionOwnershipService.claimConfiguration(dataSource, options.sectionOwnership);
    } else if (!options.bypassOwnership) {
      await platformSettingsSectionOwnershipService.claimManualMutation(dataSource, sections);
    }
    const governanceKeys = [
      'engineOnboardingMode',
      'projectEngineTargetMode',
      'engineAccessAuthority',
      'projectAccessAuthority',
      'engineRuntimeAuthorizationMode',
    ] as const;
    const changesGovernance = governanceKeys.some((key) => data[key] !== undefined);
    const existingOwnershipMode = existing?.accessGovernanceOwnershipMode || 'manual';
    if (changesGovernance && !options?.bypassOwnership && existingOwnershipMode === 'config_locked') {
      throw Errors.forbidden('Engine and access governance settings are managed by configuration');
    }

    if (data.engineRuntimeAuthorizationMode === 'mirrored_engine_backstop') {
      if (!await this.hasCurrentMirroredBackstopCertification(dataSource)) {
        throw new Error('mirrored_engine_backstop requires at least one active Camunda 7 or Operaton engine with a current, retained, non-empty ownership receipt and no newer out-of-sync observation');
      }
    }

    // Prepare update data
    const updateData: Record<string, any> = {
      updatedAt: now,
      updatedById,
    };
    if (changesGovernance && existingOwnershipMode === 'config_warn' && !options?.bypassOwnership) {
      updateData.accessGovernanceDriftStatus = 'drifted';
    }
    if (options?.sourceRef !== undefined) updateData.accessGovernanceSourceRef = options.sourceRef;
    if (options?.ownershipMode !== undefined) updateData.accessGovernanceOwnershipMode = options.ownershipMode;
    if (options?.sourceHash !== undefined) updateData.accessGovernanceSourceHash = options.sourceHash;
    if (options?.lastAppliedAt !== undefined) updateData.accessGovernanceLastAppliedAt = options.lastAppliedAt;
    if (options?.driftStatus !== undefined) updateData.accessGovernanceDriftStatus = options.driftStatus;

    if (data.defaultEnvironmentTagId !== undefined) {
      updateData.defaultEnvironmentTagId = data.defaultEnvironmentTagId;
    }
    if (data.syncPushEnabled !== undefined) {
      updateData.syncPushEnabled = data.syncPushEnabled;
    }
    if (data.syncPullEnabled !== undefined) {
      updateData.syncPullEnabled = data.syncPullEnabled;
    }
    if (data.syncBothEnabled !== undefined) {
      updateData.syncBothEnabled = data.syncBothEnabled;
    }
    if (data.gitProjectTokenSharingEnabled !== undefined) {
      updateData.gitProjectTokenSharingEnabled = data.gitProjectTokenSharingEnabled;
    }
    if (data.defaultDeployRoles !== undefined) {
      updateData.defaultDeployRoles = JSON.stringify(data.defaultDeployRoles);
    }
    if (data.engineOnboardingMode !== undefined) {
      updateData.engineOnboardingMode = data.engineOnboardingMode;
    }
    if (data.projectEngineTargetMode !== undefined) {
      updateData.projectEngineTargetMode = data.projectEngineTargetMode;
    }
    if (data.engineAccessAuthority !== undefined) {
      updateData.engineAccessAuthority = data.engineAccessAuthority;
    }
    if (data.projectAccessAuthority !== undefined) {
      updateData.projectAccessAuthority = data.projectAccessAuthority;
    }
    if (data.engineRuntimeAuthorizationMode !== undefined) {
      updateData.engineRuntimeAuthorizationMode = data.engineRuntimeAuthorizationMode;
    }
    if (needsCredentiallessSidecar(data.engineConnectionPolicy ?? existing?.engineConnectionPolicy)
        && !(data.credentiallessCustomerSidecarsEnabled ?? existing?.credentiallessCustomerSidecarsEnabled)) {
      throw Errors.validation('Allow peer-authenticated customer sidecars before making no credentials the only authentication method');
    }
    if (data.engineConnectionPolicy !== undefined) {
      updateData.engineConnectionPolicy = EngineConnectionPolicySchema.parse(data.engineConnectionPolicy);
    }
    if (data.credentiallessCustomerSidecarsEnabled !== undefined) {
      updateData.credentiallessCustomerSidecarsEnabled = data.credentiallessCustomerSidecarsEnabled;
    }
    if (data.inviteAllowAllDomains !== undefined) {
      updateData.inviteAllowAllDomains = data.inviteAllowAllDomains;
    }
    if (data.inviteAllowedDomains !== undefined) {
      updateData.inviteAllowedDomains = JSON.stringify(data.inviteAllowedDomains);
    }
    if (data.localPasswordLoginMode !== undefined) {
      updateData.localPasswordLoginMode = requireLocalPasswordLoginMode(data.localPasswordLoginMode);
    }
    if (data.ssoProviderSelectionMode !== undefined) {
      updateData.ssoProviderSelectionMode = requireSsoProviderSelectionMode(data.ssoProviderSelectionMode);
    }
    if (data.ssoAllEnginesAssignmentMappingsEnabled !== undefined) {
      updateData.ssoAllEnginesAssignmentMappingsEnabled = data.ssoAllEnginesAssignmentMappingsEnabled;
    }
    if (data.ssoEngineOwnerAssignmentMappingsEnabled !== undefined) {
      updateData.ssoEngineOwnerAssignmentMappingsEnabled = data.ssoEngineOwnerAssignmentMappingsEnabled;
    }
    if (data.ssoEngineDelegateAssignmentMappingsEnabled !== undefined) {
      updateData.ssoEngineDelegateAssignmentMappingsEnabled = data.ssoEngineDelegateAssignmentMappingsEnabled;
    }
    if (data.ssoRegexClaimMappingsEnabled !== undefined) {
      updateData.ssoRegexClaimMappingsEnabled = data.ssoRegexClaimMappingsEnabled;
    }
    if (data.ssoBroadEntitlementMappingsEnabled !== undefined) {
      updateData.ssoBroadEntitlementMappingsEnabled = data.ssoBroadEntitlementMappingsEnabled;
    }
    if (data.ssoSecretViewMappingsEnabled !== undefined) {
      updateData.ssoSecretViewMappingsEnabled = data.ssoSecretViewMappingsEnabled;
    }
    if (data.ssoUnredactedAuditMappingsEnabled !== undefined) {
      updateData.ssoUnredactedAuditMappingsEnabled = data.ssoUnredactedAuditMappingsEnabled;
    }
    if (data.ssoPermanentDeleteMappingsEnabled !== undefined) {
      updateData.ssoPermanentDeleteMappingsEnabled = data.ssoPermanentDeleteMappingsEnabled;
    }
    if (data.piiRegexEnabled !== undefined) {
      updateData.piiRegexEnabled = data.piiRegexEnabled;
    }
    if (data.piiExternalProviderEnabled !== undefined) {
      updateData.piiExternalProviderEnabled = data.piiExternalProviderEnabled;
    }
    if (data.piiExternalProviderType !== undefined) {
      updateData.piiExternalProviderType = data.piiExternalProviderType;
    }
    if (data.piiExternalProviderEndpoint !== undefined) {
      updateData.piiExternalProviderEndpoint = data.piiExternalProviderEndpoint;
    }
    if (data.piiExternalProviderAuthHeader !== undefined) {
      updateData.piiExternalProviderAuthHeader = data.piiExternalProviderAuthHeader;
    }
    if (data.piiExternalProviderAuthToken !== undefined) {
      updateData.piiExternalProviderAuthToken = secretResolver.normalizeForStorage(data.piiExternalProviderAuthToken);
    }
    if (data.piiExternalProviderProjectId !== undefined) {
      updateData.piiExternalProviderProjectId = data.piiExternalProviderProjectId;
    }
    if (data.piiExternalProviderRegion !== undefined) {
      updateData.piiExternalProviderRegion = data.piiExternalProviderRegion;
    }
    if (data.piiRedactionStyle !== undefined) {
      updateData.piiRedactionStyle = data.piiRedactionStyle;
    }
    if (data.piiScopes !== undefined) {
      updateData.piiScopes = JSON.stringify(data.piiScopes);
    }
    if (data.piiMaxPayloadSizeBytes !== undefined) {
      updateData.piiMaxPayloadSizeBytes = data.piiMaxPayloadSizeBytes;
    }
    if (data.emailPlatformName !== undefined) {
      updateData.emailPlatformName = data.emailPlatformName;
    }

    if (!existing) {
      // Insert new record
      await settingsRepo.insert({
        id: this.DEFAULT_ID,
        defaultEnvironmentTagId: data.defaultEnvironmentTagId ?? null,
        syncPushEnabled: data.syncPushEnabled ?? true,
        syncPullEnabled: data.syncPullEnabled ?? false,
        syncBothEnabled: data.syncBothEnabled ?? false,
        gitProjectTokenSharingEnabled: data.gitProjectTokenSharingEnabled ?? false,
        defaultDeployRoles: JSON.stringify(data.defaultDeployRoles ?? ['owner', 'delegate', 'operator']),
        engineOnboardingMode: data.engineOnboardingMode ?? DEFAULT_ENGINE_ONBOARDING_MODE,
        projectEngineTargetMode: data.projectEngineTargetMode ?? DEFAULT_PROJECT_ENGINE_TARGET_MODE,
        engineAccessAuthority: data.engineAccessAuthority ?? DEFAULT_ACCESS_AUTHORITY_MODE,
        projectAccessAuthority: data.projectAccessAuthority ?? DEFAULT_ACCESS_AUTHORITY_MODE,
        engineRuntimeAuthorizationMode: data.engineRuntimeAuthorizationMode ?? DEFAULT_ENGINE_RUNTIME_AUTHORIZATION_MODE,
        accessGovernanceSourceRef: options?.sourceRef ?? null,
        accessGovernanceOwnershipMode: options?.ownershipMode ?? 'manual',
        accessGovernanceSourceHash: options?.sourceHash ?? null,
        accessGovernanceLastAppliedAt: options?.lastAppliedAt ?? null,
        accessGovernanceDriftStatus: options?.driftStatus !== undefined
          ? options.driftStatus
          : options?.sourceRef ? 'in_sync' : null,
        engineConnectionPolicy: data.engineConnectionPolicy ?? ALL_ENGINE_CONNECTIONS,
        credentiallessCustomerSidecarsEnabled: data.credentiallessCustomerSidecarsEnabled ?? false,
        inviteAllowAllDomains: data.inviteAllowAllDomains ?? true,
        inviteAllowedDomains: JSON.stringify(data.inviteAllowedDomains ?? []),
        localPasswordLoginMode: data.localPasswordLoginMode ?? DEFAULT_LOCAL_PASSWORD_LOGIN_MODE,
        ssoProviderSelectionMode: data.ssoProviderSelectionMode ?? DEFAULT_SSO_PROVIDER_SELECTION_MODE,
        ssoAllEnginesAssignmentMappingsEnabled: data.ssoAllEnginesAssignmentMappingsEnabled ?? true,
        ssoEngineOwnerAssignmentMappingsEnabled: data.ssoEngineOwnerAssignmentMappingsEnabled ?? false,
        ssoEngineDelegateAssignmentMappingsEnabled: data.ssoEngineDelegateAssignmentMappingsEnabled ?? false,
        ssoRegexClaimMappingsEnabled: data.ssoRegexClaimMappingsEnabled ?? false,
        ssoBroadEntitlementMappingsEnabled: data.ssoBroadEntitlementMappingsEnabled ?? false,
        ssoSecretViewMappingsEnabled: data.ssoSecretViewMappingsEnabled ?? false,
        ssoUnredactedAuditMappingsEnabled: data.ssoUnredactedAuditMappingsEnabled ?? false,
        ssoPermanentDeleteMappingsEnabled: data.ssoPermanentDeleteMappingsEnabled ?? false,
        piiRegexEnabled: data.piiRegexEnabled ?? false,
        piiExternalProviderEnabled: data.piiExternalProviderEnabled ?? false,
        piiExternalProviderType: data.piiExternalProviderType ?? null,
        piiExternalProviderEndpoint: data.piiExternalProviderEndpoint ?? null,
        piiExternalProviderAuthHeader: data.piiExternalProviderAuthHeader ?? null,
        piiExternalProviderAuthToken: secretResolver.normalizeForStorage(data.piiExternalProviderAuthToken),
        piiExternalProviderProjectId: data.piiExternalProviderProjectId ?? null,
        piiExternalProviderRegion: data.piiExternalProviderRegion ?? null,
        piiRedactionStyle: data.piiRedactionStyle ?? '<TYPE>',
        piiScopes: JSON.stringify(data.piiScopes ?? DEFAULT_PII_SCOPES),
        piiMaxPayloadSizeBytes: data.piiMaxPayloadSizeBytes ?? 262144,
        emailPlatformName: data.emailPlatformName ?? 'EnterpriseGlue',
        updatedAt: now,
        updatedById,
      });
    } else {
      // Update existing
      await settingsRepo.update({ id: this.DEFAULT_ID }, updateData);
    }
    // Write the platform row first so concurrent first saves share the
    // platform settings transaction and its write lock.
    if (data.defaultGatewayBaseUrl !== undefined || data.exampleGatewayEnginePath !== undefined) {
      await updateEngineGatewaySettings(dataSource, data);
    }
  }

  /**
   * Get the default deploy roles
   */
  async getDefaultDeployRoles(): Promise<string[]> {
    const settings = await this.get();
    return settings.defaultDeployRoles;
  }

  /**
   * Check if a role can deploy by default
   */
  async canRoleDeploy(role: string): Promise<boolean> {
    const deployRoles = await this.getDefaultDeployRoles();
    return deployRoles.includes(role);
  }
}

// Export singleton instance
export const platformSettingsService = new PlatformSettingsService();
