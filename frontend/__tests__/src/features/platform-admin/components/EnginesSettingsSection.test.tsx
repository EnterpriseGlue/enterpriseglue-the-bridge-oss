import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ComponentProps } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { EnginesSettingsSection } from '@src/features/platform-admin/components/EnginesSettingsSection';
import type { PlatformSettings } from '@src/api/platform-admin';

const baseSettings: PlatformSettings = {
  defaultEnvironmentTagId: null,
  syncPushEnabled: true,
  syncPullEnabled: false,
  syncBothEnabled: false,
  gitProjectTokenSharingEnabled: false,
  emailPlatformName: 'EnterpriseGlue',
  defaultDeployRoles: ['owner', 'delegate', 'operator'],
  engineOnboardingMode: 'external_only',
  projectEngineTargetMode: 'hybrid',
  engineAccessAuthority: 'manual',
  projectAccessAuthority: 'manual',
  engineRuntimeAuthorizationMode: 'enterpriseglue_authoritative',
  accessGovernanceSourceRef: null,
  accessGovernanceOwnershipMode: 'manual',
  accessGovernanceSourceHash: null,
  accessGovernanceLastAppliedAt: null,
  accessGovernanceDriftStatus: null,
  governanceBehavior: {
    manualEngineAccessMutationsAllowed: true,
    manualProjectAccessMutationsAllowed: true,
    manualEngineRegistrationAllowed: false,
    manualProjectEngineTargetMutationsAllowed: true,
    governanceSettingsMutations: 'allowed',
  },
  inviteAllowAllDomains: true,
  inviteAllowedDomains: [],
  localPasswordLoginMode: 'auto',
  ssoProviderSelectionMode: 'auto_redirect_single',
  ssoBroadEntitlementMappingsEnabled: false,
  ssoAllEnginesAssignmentMappingsEnabled: true,
  ssoEngineOwnerAssignmentMappingsEnabled: false,
  ssoEngineDelegateAssignmentMappingsEnabled: false,
  ssoRegexClaimMappingsEnabled: false,
  ssoSecretViewMappingsEnabled: false,
  ssoUnredactedAuditMappingsEnabled: false,
  ssoPermanentDeleteMappingsEnabled: false,
  credentiallessCustomerSidecarsEnabled: false,
  piiRegexEnabled: false,
  piiExternalProviderEnabled: false,
  piiExternalProviderType: null,
  piiExternalProviderEndpoint: null,
  piiExternalProviderAuthHeader: null,
  piiExternalProviderAuthToken: null,
  piiExternalProviderProjectId: null,
  piiExternalProviderRegion: null,
  piiRedactionStyle: '<TYPE>',
  piiScopes: ['processDetails', 'history', 'logs', 'errors', 'audit'],
  piiMaxPayloadSizeBytes: 262144,
  sectionOwnership: [],
};

describe('EnginesSettingsSection', () => {
  function renderSection(overrides: Partial<ComponentProps<typeof EnginesSettingsSection>> = {}) {
    const props: ComponentProps<typeof EnginesSettingsSection> = {
      settings: baseSettings,
      allEngines: [],
      enginesLoading: false,
      selectedEngine: null,
      setSelectedEngine: vi.fn(),
      engineComboKey: 0,
      setEngineComboKey: vi.fn(),
      onAssignOwner: vi.fn(),
      onAssignDelegate: vi.fn(),
      onEngineOnboardingModeChange: vi.fn(),
      onProjectEngineTargetModeChange: vi.fn(),
      onEngineAccessAuthorityChange: vi.fn(),
      onProjectAccessAuthorityChange: vi.fn(),
      onEngineRuntimeAuthorizationModeChange: vi.fn(),
      onEngineConnectionPolicyChange: vi.fn(),
      onCredentiallessCustomerSidecarsEnabledChange: vi.fn(),
      onDeployRoleToggle: vi.fn(),
      envTags: [],
      envLoading: false,
      onOpenCreateModal: vi.fn(),
      onOpenEditModal: vi.fn(),
      onDeleteTag: vi.fn(),
      draggedTagId: null,
      dragOverTagId: null,
      onDragStart: vi.fn(),
      onDragOver: vi.fn(),
      onDragLeave: vi.fn(),
      onDrop: vi.fn(),
      onDragEnd: vi.fn(),
      ...overrides,
    };
    render(<EnginesSettingsSection {...props} />);
    return props;
  }

  it('renders engine onboarding mode from platform settings', () => {
    renderSection();

    expect(screen.getByText(/Connection changes save automatically/)).toBeVisible();
    expect(screen.getByText(/Registration changes take effect after/)).toBeVisible();
    expect(screen.queryByText('Changes save automatically.')).not.toBeInTheDocument();
    expect(screen.queryByText('Unsaved registration change')).not.toBeInTheDocument();
    expect(screen.getByText('Registration ownership')).toBeInTheDocument();
    expect(screen.getByText('Access ownership')).toBeInTheDocument();
    expect(screen.getByText('Runtime enforcement')).toBeInTheDocument();
    expect(screen.getByText('External registration only')).toBeInTheDocument();
    expect(screen.getByText('Hybrid target ownership')).toBeInTheDocument();
    expect(screen.getByText('Keep manual registrations alongside external records. Externally managed fields stay read-only.')).toBeInTheDocument();
    expect(screen.getAllByText('Admins can review SSO grants separately when troubleshooting.', { exact: false })).toHaveLength(2);
    expect(screen.getByText('Access granted directly in the engine does not grant access in EnterpriseGlue.', { exact: false })).toBeInTheDocument();
  });

  it('allows administrators to require explicit permission without switching to external-only registration', async () => {
    const user = userEvent.setup();
    const props = renderSection({ settings: { ...baseSettings, engineOnboardingMode: 'self_service' } });
    expect(screen.getByRole('radio', { name: /Manual and API registration/ })).toBeChecked();
    await user.click(screen.getByRole('radio', { name: /Require explicit permission/ }));
    expect(props.onEngineOnboardingModeChange).not.toHaveBeenCalled();
    expect(screen.getByText(/Existing owners and access grants/)).toBeVisible();
    expect(screen.getByText('Unsaved registration change')).toBeVisible();
    expect(screen.getByText(/Current policy · Manual and API registration · All workspace members/)).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(props.onEngineOnboardingModeChange).not.toHaveBeenCalled();
    expect(screen.getByRole('radio', { name: /All workspace members/ })).toBeChecked();
    expect(screen.queryByText('Unsaved registration change')).not.toBeInTheDocument();
    await user.click(screen.getByRole('radio', { name: /Require explicit permission/ }));
    await user.click(screen.getByRole('button', { name: 'Save registration' }));
    expect(props.onEngineOnboardingModeChange).toHaveBeenCalledWith('manual_allowed');
  });

  it('preserves the hybrid channel when opening registration to members', async () => {
    const user = userEvent.setup();
    const props = renderSection({ settings: { ...baseSettings, engineOnboardingMode: 'hybrid' } });
    expect(screen.getByRole('radio', { name: /Require explicit permission/ })).toBeChecked();
    await user.click(screen.getByRole('radio', { name: /All workspace members/ }));
    await user.click(screen.getByRole('button', { name: 'Save registration' }));
    expect(props.onEngineOnboardingModeChange).toHaveBeenCalledWith('hybrid_self_service');
  });

  it('starts with all routes and methods checked and lets admins restrict either group', async () => {
    const user = userEvent.setup();
    const props = renderSection();
    const all = { connectionModes: ['direct', 'customer_sidecar'], authTypes: ['basic', 'bearer', 'oauth2-client-credentials', 'none'] };
    for (const name of ['Direct to engine', 'Customer gateway or sidecar', 'Username and password',
      'Bearer token', 'OAuth 2.0 client credentials', 'No EnterpriseGlue-managed credentials']) {
      expect(screen.getByRole('checkbox', { name })).toBeChecked();
    }
    await user.click(screen.getByRole('checkbox', { name: 'Direct to engine' }));
    expect(props.onEngineConnectionPolicyChange).toHaveBeenCalledWith({ ...all, connectionModes: ['customer_sidecar'] });
    await user.click(screen.getByRole('checkbox', { name: 'Username and password' }));
    expect(props.onEngineConnectionPolicyChange).toHaveBeenCalledWith({ ...all, authTypes: ['bearer', 'oauth2-client-credentials', 'none'] });
    expect(props.onCredentiallessCustomerSidecarsEnabledChange).not.toHaveBeenCalled();
  });

  it('keeps at least one usable choice in each group', () => {
    renderSection({ settings: { ...baseSettings, engineConnectionPolicy: { connectionModes: ['customer_sidecar'], authTypes: ['basic', 'none'] } } });
    expect(screen.getByRole('checkbox', { name: 'Customer gateway or sidecar' })).toBeDisabled();
    expect(screen.getByRole('checkbox', { name: 'Username and password' })).toBeDisabled();
    expect(screen.getByRole('checkbox', { name: 'Bearer token' })).toBeEnabled();
  });

  it('keeps both groups read-only when deployment settings are locked', () => {
    renderSection({ canManageDeploymentSettings: false, settings: { ...baseSettings, engineConnectionPolicy: { connectionModes: ['customer_sidecar'], authTypes: ['basic'] } } });
    expect(screen.getByRole('checkbox', { name: 'Direct to engine' })).not.toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Direct to engine' })).toBeDisabled();
    expect(screen.getByRole('checkbox', { name: 'Bearer token' })).toBeDisabled();
  });

  it('announces engine governance save progress and completion', () => {
    renderSection({ settingsSaveState: 'saving' });
    expect(screen.getByText('Saving')).toBeInTheDocument();
  });

  it('offers mirrored backstop mode and sends the selected setting to the platform page', async () => {
    const user = userEvent.setup();
    const onEngineRuntimeAuthorizationModeChange = vi.fn();
    renderSection({ onEngineRuntimeAuthorizationModeChange });

    await user.click(screen.getByRole('radio', { name: /EnterpriseGlue with engine read-access backup/ }));

    expect(onEngineRuntimeAuthorizationModeChange).toHaveBeenCalledWith('mirrored_engine_backstop');
  });

  it('explains synchronization-record behavior when engine read-access backup is enabled', () => {
    renderSection({ settings: { ...baseSettings, engineRuntimeAuthorizationMode: 'mirrored_engine_backstop' } });

    expect(screen.getByText('Engine read-access backup is on')).toBeInTheDocument();
    expect(screen.getByText(/It copies only reviewed group read access to compatible engines/)).toBeInTheDocument();
  });

  it('renders governance controls read-only when configuration owns the settings', () => {
    renderSection({
      canManageSettings: true,
      canManageGovernanceSettings: false,
      governanceSettingsUnavailableReason: 'Managed by config_bundle:acme.authz',
    });

    expect(screen.getByText('Engine governance modes are read-only')).toBeInTheDocument();
    expect(screen.getByText('Managed by config_bundle:acme.authz')).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /External registration only/ })).toBeDisabled();
    expect(screen.queryByRole('radio', { name: /Require explicit permission/ })).not.toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /Hybrid target ownership/ })).toBeDisabled();
    expect(screen.getAllByRole('radio', { name: /Manual access/ }).every((control) => control.hasAttribute('disabled'))).toBe(true);
    expect(screen.getByRole('radio', { name: /EnterpriseGlue only/ })).toBeDisabled();
  });

  it('keeps engine governance visible but honors the server-calculated read-only decision', () => {
    renderSection({
      settings: { ...baseSettings, engineAccessAuthority: 'sso_managed' },
      selectedEngine: {
        id: 'engine-1',
        name: 'Payments',
        type: 'operaton',
        ownerEmail: null,
        ownerName: null,
        delegateEmail: null,
        delegateName: null,
        createdAt: 1,
      },
      canReadGovernance: true,
      canManageGovernance: false,
      governanceManageUnavailableReason: 'Engine access is SSO-managed. Owners and delegates must come from an SSO mapping.',
    });

    expect(screen.getByText('Engine governance is read-only')).toBeInTheDocument();
    expect(screen.getByText(/Owners and delegates must come from an SSO mapping/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Assign Owner' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Assign Delegate' })).toBeDisabled();
    expect(screen.getByText('Payments')).toBeInTheDocument();
  });

  it('shows environment provenance and locks only configuration-owned tag mutations', () => {
    renderSection({
      envTags: [
        {
          id: 'env-configured', name: 'Configured', color: '#0f62fe', manualDeployAllowed: false,
          sortOrder: 0, isDefault: true, configKey: 'environment.production', sourceRef: 'config_bundle:headless.admin',
          ownershipMode: 'config_locked', sourceHash: 'hash', lastAppliedAt: 1, driftStatus: 'in_sync',
          configGeneration: 1, createdAt: 1, updatedAt: 1,
        },
        {
          id: 'env-manual', name: 'Manual', color: '#24a148', manualDeployAllowed: true,
          sortOrder: 1, isDefault: false, configKey: null, sourceRef: null, ownershipMode: 'manual',
          sourceHash: null, lastAppliedAt: null, driftStatus: null, configGeneration: 0, createdAt: 1, updatedAt: 1,
        },
      ],
    });

    expect(screen.getByText('Managed by configuration')).toBeInTheDocument();
    expect(screen.getByText('Environment ordering is managed by configuration')).toBeInTheDocument();
    const editButtons = screen.getAllByRole('button', { name: 'Edit' });
    const deleteButtons = screen.getAllByRole('button', { name: 'Delete' });
    expect(editButtons[0]).toBeDisabled();
    expect(deleteButtons[0]).toBeDisabled();
    expect(editButtons[1]).toBeEnabled();
    expect(deleteButtons[1]).toBeEnabled();
  });
});
