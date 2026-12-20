import { Entity, Column, PrimaryColumn } from 'typeorm';
import { ALL_ENGINE_CONNECTIONS, createEngineConnectionPolicySchema, type EngineConnectionPolicy } from '../../../schemas/mission-control/engine-connection-policy.js';
import type { EngineOnboardingMode } from '../../../schemas/platform-admin/platform-settings.js';

const EngineConnectionPolicySchema = createEngineConnectionPolicySchema();

@Entity({ name: 'platform_settings', schema: 'main' })
export class PlatformSettings {
  @PrimaryColumn({ type: 'text', default: 'default' })
  id!: string;

  @Column({ name: 'sso_proxy_catalogue_json', type: 'text', nullable: true })
  ssoProxyCatalogueJson!: string | null;

  @Column({ name: 'sso_connection_json', type: 'text', nullable: true })
  ssoConnectionJson!: string | null;

  @Column({ name: 'default_environment_tag_id', type: 'text', nullable: true })
  defaultEnvironmentTagId!: string | null;

  @Column({ name: 'sync_push_enabled', type: 'boolean', default: true })
  syncPushEnabled!: boolean;

  @Column({ name: 'sync_pull_enabled', type: 'boolean', default: false })
  syncPullEnabled!: boolean;

  @Column({ name: 'sync_both_enabled', type: 'boolean', default: false })
  syncBothEnabled!: boolean;

  @Column({ name: 'git_project_token_sharing_enabled', type: 'boolean', default: false })
  gitProjectTokenSharingEnabled!: boolean;

  @Column({ name: 'default_deploy_roles', type: 'text', default: '["owner","delegate","operator"]' })
  defaultDeployRoles!: string;

  @Column({ name: 'engine_onboarding_mode', type: 'text', default: 'manual_allowed' })
  engineOnboardingMode!: EngineOnboardingMode;

  @Column({ name: 'project_engine_target_mode', type: 'text', default: 'manual_allowed' })
  projectEngineTargetMode!: 'manual_allowed' | 'external_only' | 'hybrid';

  @Column({ name: 'engine_access_authority', type: 'text', default: 'manual' })
  engineAccessAuthority!: 'manual' | 'transition_to_sso' | 'sso_managed';

  @Column({ name: 'project_access_authority', type: 'text', default: 'manual' })
  projectAccessAuthority!: 'manual' | 'transition_to_sso' | 'sso_managed';

  @Column({ name: 'engine_runtime_authorization_mode', type: 'text', default: 'enterpriseglue_authoritative' })
  engineRuntimeAuthorizationMode!: 'enterpriseglue_authoritative' | 'mirrored_engine_backstop';

  @Column({ name: 'access_governance_source_ref', type: 'text', nullable: true })
  accessGovernanceSourceRef!: string | null;

  @Column({ name: 'access_governance_ownership_mode', type: 'text', default: 'manual' })
  accessGovernanceOwnershipMode!: 'manual' | 'config_locked' | 'config_warn';

  @Column({ name: 'access_governance_source_hash', type: 'text', nullable: true })
  accessGovernanceSourceHash!: string | null;

  @Column({ name: 'access_governance_last_applied_at', type: 'bigint', nullable: true })
  accessGovernanceLastAppliedAt!: number | null;

  @Column({ name: 'access_governance_drift_status', type: 'text', nullable: true })
  accessGovernanceDriftStatus!: string | null;

  @Column({
    name: 'engine_connection_policy', type: 'text', nullable: true,
    transformer: {
      to: (policy: EngineConnectionPolicy | null) => {
        if (!policy) return null;
        const { connectionModes, authTypes } = EngineConnectionPolicySchema.parse(policy);
        // Keep unrestricted installations compatible with a downgrade.
        return connectionModes.length === ALL_ENGINE_CONNECTIONS.connectionModes.length
          && authTypes.length === ALL_ENGINE_CONNECTIONS.authTypes.length ? null : JSON.stringify(policy);
      },
      from: (value: string | null) => value == null ? null : EngineConnectionPolicySchema.parse(JSON.parse(value)),
    },
  })
  engineConnectionPolicy!: EngineConnectionPolicy | null;

  @Column({ name: 'credentialless_customer_sidecars_enabled', type: 'boolean', default: false })
  credentiallessCustomerSidecarsEnabled!: boolean;

  @Column({ name: 'invite_allow_all_domains', type: 'boolean', default: true })
  inviteAllowAllDomains!: boolean;

  @Column({ name: 'invite_allowed_domains', type: 'text', default: '[]' })
  inviteAllowedDomains!: string;

  @Column({ name: 'local_password_login_mode', type: 'text', default: 'auto' })
  localPasswordLoginMode!: 'auto' | 'enabled' | 'disabled';

  @Column({ name: 'sso_provider_selection_mode', type: 'text', default: 'auto_redirect_single' })
  ssoProviderSelectionMode!: 'auto_redirect_single' | 'chooser' | 'progressive';

  @Column({ name: 'sso_all_engines_assignment_mappings_enabled', type: 'boolean', default: true })
  ssoAllEnginesAssignmentMappingsEnabled!: boolean;

  @Column({ name: 'sso_engine_owner_assignment_mappings_enabled', type: 'boolean', default: false })
  ssoEngineOwnerAssignmentMappingsEnabled!: boolean;

  @Column({ name: 'sso_engine_delegate_assignment_mappings_enabled', type: 'boolean', default: false })
  ssoEngineDelegateAssignmentMappingsEnabled!: boolean;

  @Column({ name: 'sso_regex_claim_mappings_enabled', type: 'boolean', default: false })
  ssoRegexClaimMappingsEnabled!: boolean;

  @Column({ name: 'sso_broad_entitlement_mappings_enabled', type: 'boolean', default: false })
  ssoBroadEntitlementMappingsEnabled!: boolean;

  @Column({ name: 'sso_secret_view_mappings_enabled', type: 'boolean', default: false })
  ssoSecretViewMappingsEnabled!: boolean;

  @Column({ name: 'sso_unredacted_audit_mappings_enabled', type: 'boolean', default: false })
  ssoUnredactedAuditMappingsEnabled!: boolean;

  @Column({ name: 'sso_permanent_delete_mappings_enabled', type: 'boolean', default: false })
  ssoPermanentDeleteMappingsEnabled!: boolean;

  @Column({ name: 'pii_regex_enabled', type: 'boolean', default: false })
  piiRegexEnabled!: boolean;

  @Column({ name: 'pii_external_provider_enabled', type: 'boolean', default: false })
  piiExternalProviderEnabled!: boolean;

  @Column({ name: 'pii_external_provider_type', type: 'text', nullable: true })
  piiExternalProviderType!: string | null;

  @Column({ name: 'pii_external_provider_endpoint', type: 'text', nullable: true })
  piiExternalProviderEndpoint!: string | null;

  @Column({ name: 'pii_external_provider_auth_header', type: 'text', nullable: true })
  piiExternalProviderAuthHeader!: string | null;

  @Column({ name: 'pii_external_provider_auth_token', type: 'text', nullable: true })
  piiExternalProviderAuthToken!: string | null;

  @Column({ name: 'pii_external_provider_project_id', type: 'text', nullable: true })
  piiExternalProviderProjectId!: string | null;

  @Column({ name: 'pii_external_provider_region', type: 'text', nullable: true })
  piiExternalProviderRegion!: string | null;

  @Column({ name: 'pii_redaction_style', type: 'text', default: '<TYPE>' })
  piiRedactionStyle!: string;

  @Column({ name: 'pii_scopes', type: 'text', default: '["processDetails","history","logs","errors","audit"]' })
  piiScopes!: string;

  @Column({ name: 'pii_max_payload_size_bytes', type: 'integer', default: 262144 })
  piiMaxPayloadSizeBytes!: number;

  @Column({ name: 'email_platform_name', type: 'text', default: 'EnterpriseGlue' })
  emailPlatformName!: string;

  @Column({ name: 'logo_url', type: 'text', nullable: true })
  logoUrl!: string | null;

  @Column({ name: 'login_logo_url', type: 'text', nullable: true })
  loginLogoUrl!: string | null;

  @Column({ name: 'login_title_vertical_offset', type: 'integer', default: 0 })
  loginTitleVerticalOffset!: number;

  @Column({ name: 'login_title_color', type: 'text', nullable: true })
  loginTitleColor!: string | null;

  @Column({ name: 'logo_title', type: 'text', nullable: true })
  logoTitle!: string | null;

  @Column({ name: 'logo_scale', type: 'integer', default: 100 })
  logoScale!: number;

  @Column({ name: 'title_font_url', type: 'text', nullable: true })
  titleFontUrl!: string | null;

  @Column({ name: 'title_font_weight', type: 'text', default: '600' })
  titleFontWeight!: string;

  @Column({ name: 'title_font_size', type: 'integer', default: 14 })
  titleFontSize!: number;

  @Column({ name: 'title_vertical_offset', type: 'integer', default: 0 })
  titleVerticalOffset!: number;

  @Column({ name: 'menu_accent_color', type: 'text', nullable: true })
  menuAccentColor!: string | null;

  @Column({ name: 'favicon_url', type: 'text', nullable: true })
  faviconUrl!: string | null;

  @Column({ name: 'updated_at', type: 'bigint' })
  updatedAt!: number;

  @Column({ name: 'updated_by_id', type: 'text', nullable: true })
  updatedById!: string | null;
}
