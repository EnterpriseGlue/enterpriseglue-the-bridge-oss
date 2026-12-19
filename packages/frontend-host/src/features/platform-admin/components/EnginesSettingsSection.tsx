import React from 'react'
import { ALL_ENGINE_CONNECTIONS, EngineConnectionPolicySchema, needsCredentiallessSidecar, type EngineConnectionPolicy } from '@enterpriseglue/shared/schemas/platform-admin/platform-settings.js'
import { Button, ComboBox, Checkbox, InlineNotification, RadioButton, RadioButtonGroup, SkeletonText, Tile, Tag } from '@carbon/react'
import { EngineGatewaySettingsCard } from './EngineGatewaySettingsCard'
import { Chip, UserAvatar, Add, Edit, TrashCan, Draggable } from '@carbon/icons-react'
import { PlatformGrid, PlatformRow, PlatformCol } from './PlatformGrid'
import type {
  EngineGovernanceItem,
  EnvironmentTag,
  AccessAuthorityMode,
  EngineOnboardingMode,
  EngineRuntimeAuthorizationMode,
  PlatformSettings,
  ProjectEngineTargetPolicyMode,
} from '../../../api/platform-admin'
import { configurationOwnershipDescription, configurationOwnershipLabel } from '../identityAccessCopy'

const connectionLabels = {
  direct: 'Direct to engine',
  customer_sidecar: 'Customer gateway or sidecar',
  basic: 'Username and password',
  bearer: 'Bearer token',
  'oauth2-client-credentials': 'OAuth 2.0 client credentials',
  none: 'No EnterpriseGlue-managed credentials',
}

function ConnectionOptions({ policy, group, title, disabled, allowCredentialless, onChange }: {
  policy: EngineConnectionPolicy
  group: keyof EngineConnectionPolicy
  title: string
  disabled: boolean
  allowCredentialless: boolean
  onChange: (policy: EngineConnectionPolicy) => void
}) {
  const selected = new Set<string>(policy[group])
  return (
    <fieldset style={{ minWidth: 0 }}>
      <legend style={{ fontWeight: 600, marginBottom: 'var(--spacing-3)' }}>{title}</legend>
      {ALL_ENGINE_CONNECTIONS[group].map(value => {
        const checked = selected.has(value)
        const next = EngineConnectionPolicySchema.safeParse({
          ...policy,
          [group]: ALL_ENGINE_CONNECTIONS[group].filter(item => item === value ? !checked : selected.has(item)),
        })
        const valid = next.success && (allowCredentialless || !needsCredentiallessSidecar(next.data))
        return (
          <Checkbox
            key={value}
            id={`engine-option-${value}`}
            labelText={connectionLabels[value]}
            checked={checked}
            disabled={disabled || !valid}
            onChange={() => { if (next.success && valid) onChange(next.data) }}
          />
        )
      })}
    </fieldset>
  )
}

interface EnginesSettingsSectionProps {
  settings: PlatformSettings | undefined
  allEngines: EngineGovernanceItem[] | undefined
  enginesLoading: boolean
  selectedEngine: EngineGovernanceItem | null
  setSelectedEngine: (engine: EngineGovernanceItem | null) => void
  engineComboKey: number
  setEngineComboKey: React.Dispatch<React.SetStateAction<number>>
  onAssignOwner: (target: { id: string; name: string }) => void
  onAssignDelegate: (target: { id: string; name: string }) => void
  onEngineOnboardingModeChange: (mode: EngineOnboardingMode) => void
  onProjectEngineTargetModeChange: (mode: ProjectEngineTargetPolicyMode) => void
  onEngineAccessAuthorityChange: (mode: AccessAuthorityMode) => void
  onProjectAccessAuthorityChange: (mode: AccessAuthorityMode) => void
  onEngineRuntimeAuthorizationModeChange: (mode: EngineRuntimeAuthorizationMode) => void
  onEngineConnectionPolicyChange: (policy: NonNullable<PlatformSettings['engineConnectionPolicy']>) => void
  onCredentiallessCustomerSidecarsEnabledChange: (enabled: boolean) => void
  onSaveGatewaySettings?: (settings: { defaultGatewayBaseUrl: string | null; exampleGatewayEnginePath: string | null }) => void
  gatewaySettingsSaving?: boolean
  onDeployRoleToggle: (role: string, checked: boolean) => void
  envTags: EnvironmentTag[] | undefined
  envLoading: boolean
  onOpenCreateModal: () => void
  onOpenEditModal: (tag: EnvironmentTag) => void
  onDeleteTag: (tag: EnvironmentTag) => void
  draggedTagId: string | null
  dragOverTagId: string | null
  onDragStart: (e: React.DragEvent, tagId: string) => void
  onDragOver: (e: React.DragEvent, tagId: string) => void
  onDragLeave: () => void
  onDrop: (e: React.DragEvent, targetTagId: string) => void
  onDragEnd: () => void
  canManageSettings?: boolean
  settingsUnavailableReason?: string | null
  canManageDeploymentSettings?: boolean
  deploymentSettingsUnavailableReason?: string | null
  canManageGovernanceSettings?: boolean
  governanceSettingsUnavailableReason?: string | null
  canReadGovernance?: boolean
  canManageGovernance?: boolean
  governanceReadUnavailableReason?: string | null
  governanceManageUnavailableReason?: string | null
  settingsSaveState?: 'idle' | 'saving' | 'saved' | 'error'
}

const ALL_ROLES = ['owner', 'delegate', 'operator', 'deployer']

const ENGINE_ONBOARDING_MODE_ITEMS: Array<{ id: EngineOnboardingMode; label: string; description: string }> = [
  {
    id: 'manual_allowed',
    label: 'Manual and API registration',
    description: 'Register engines here or through the external API.',
  },
  {
    id: 'external_only',
    label: 'External registration only',
    description: 'Engine lifecycle is owned by external systems; manual create and delete actions are hidden and rejected.',
  },
  {
    id: 'hybrid',
    label: 'Hybrid ownership',
    description: 'Keep manual registrations alongside external records. Externally managed fields stay read-only.',
  },
]

function registrationSummary(mode: EngineOnboardingMode) {
  if (mode === 'external_only') return 'External registration only'
  const channel = mode === 'hybrid_self_service' || mode === 'hybrid' ? 'Hybrid ownership' : 'Manual and API registration'
  const access = mode === 'self_service' || mode === 'hybrid_self_service' ? 'All workspace members' : 'Explicit permission required'
  return channel + ' · ' + access
}

const PROJECT_ENGINE_TARGET_MODE_ITEMS: Array<{ id: ProjectEngineTargetPolicyMode; label: string; description: string }> = [
  {
    id: 'manual_allowed',
    label: 'Manual target management',
    description: 'Project owners and platform admins can manage local deployment targets. Targets managed by an external system cannot be changed here.',
  },
  {
    id: 'external_only',
    label: 'External targets only',
    description: 'Project-engine target relationships are managed by external systems; manual changes and legacy sync are blocked.',
  },
  {
    id: 'hybrid',
    label: 'Hybrid target ownership',
    description: 'Manual and externally managed targets can coexist. Each target shows where its settings must be changed.',
  },
]

const ACCESS_AUTHORITY_MODE_ITEMS: Array<{ id: AccessAuthorityMode; label: string; description: string }> = [
  {
    id: 'manual',
    label: 'Manual access',
    description: 'Manual platform assignments provide access. Admins can review SSO grants separately when troubleshooting.',
  },
  {
    id: 'transition_to_sso',
    label: 'Transition to SSO',
    description: 'Manual and SSO grants are shown together so admins can preview and remove duplicate manual assignments.',
  },
  {
    id: 'sso_managed',
    label: 'SSO-managed access',
    description: 'Access remains visible for review, but manual membership and scoped role-assignment changes are disabled. Changes must come from SSO mappings or managed configuration.',
  },
]

const ENGINE_RUNTIME_AUTHORIZATION_MODE_ITEMS: Array<{ id: EngineRuntimeAuthorizationMode; label: string; description: string }> = [
  {
    id: 'enterpriseglue_authoritative',
    label: 'EnterpriseGlue only',
    description: 'EnterpriseGlue makes every runtime authorization decision. Access granted directly in the engine does not grant access in EnterpriseGlue.',
  },
  {
    id: 'mirrored_engine_backstop',
    label: 'EnterpriseGlue with engine read-access backup',
    description: 'EnterpriseGlue remains the source of truth and copies only reviewed group read access to compatible engines.',
  },
]

function ModeOptionLabel({ label, description }: { label: string; description: string }) {
  return (
    <span style={{ display: 'grid', gap: 'var(--spacing-1)', paddingBlock: 'var(--spacing-1)' }}>
      <span>{label}</span>
      <span style={{ color: 'var(--cds-text-secondary)', fontSize: '0.75rem', lineHeight: 1.35 }}>{description}</span>
    </span>
  )
}

export function EnginesSettingsSection({
  settings,
  allEngines,
  enginesLoading,
  selectedEngine,
  setSelectedEngine,
  engineComboKey,
  setEngineComboKey,
  onAssignOwner,
  onAssignDelegate,
  onEngineOnboardingModeChange,
  onProjectEngineTargetModeChange,
  onEngineAccessAuthorityChange,
  onProjectAccessAuthorityChange,
  onEngineRuntimeAuthorizationModeChange,
  onEngineConnectionPolicyChange,
  onCredentiallessCustomerSidecarsEnabledChange,
  onSaveGatewaySettings,
  gatewaySettingsSaving = false,
  onDeployRoleToggle,
  envTags,
  envLoading,
  onOpenCreateModal,
  onOpenEditModal,
  onDeleteTag,
  draggedTagId,
  dragOverTagId,
  onDragStart,
  onDragOver,
  onDragLeave,
  onDrop,
  onDragEnd,
  canManageSettings = true,
  settingsUnavailableReason,
  canManageDeploymentSettings = canManageSettings,
  deploymentSettingsUnavailableReason,
  canManageGovernanceSettings = canManageSettings,
  governanceSettingsUnavailableReason,
  canReadGovernance = true,
  canManageGovernance = true,
  governanceReadUnavailableReason,
  governanceManageUnavailableReason,
  settingsSaveState = 'idle',
}: EnginesSettingsSectionProps) {
  const connectionPolicy = settings?.engineConnectionPolicy ?? ALL_ENGINE_CONNECTIONS
  const connectionProps = {
    policy: connectionPolicy,
    disabled: !settings || !canManageDeploymentSettings || settingsSaveState === 'saving',
    allowCredentialless: settings?.credentiallessCustomerSidecarsEnabled === true,
    onChange: onEngineConnectionPolicyChange,
  }
  const deployRoles = Array.isArray(settings?.defaultDeployRoles) ? settings.defaultDeployRoles : []
  const savedMode = settings?.engineOnboardingMode ?? 'manual_allowed'
  const [pendingMode, setPendingMode] = React.useState<EngineOnboardingMode>()
  React.useEffect(() => setPendingMode(undefined), [savedMode, canManageGovernanceSettings])
  const selectedMode = pendingMode ?? savedMode
  const selfService = selectedMode === 'self_service' || selectedMode === 'hybrid_self_service'
  const channel = selectedMode === 'hybrid_self_service' ? 'hybrid' : selectedMode === 'self_service' ? 'manual_allowed' : selectedMode
  const registrationMode = (channel: EngineOnboardingMode, allowMembers: boolean): EngineOnboardingMode => {
    if (!allowMembers || channel === 'external_only') return channel
    return channel === 'hybrid' ? 'hybrid_self_service' : 'self_service'
  }
  const registrationPending = selectedMode !== savedMode
  const registrationDisabled = !settings || !canManageGovernanceSettings || settingsSaveState === 'saving'
  const selectedProjectEngineTargetMode = settings?.projectEngineTargetMode || 'manual_allowed'
  const selectedEngineAccessAuthority = settings?.engineAccessAuthority || 'manual'
  const selectedProjectAccessAuthority = settings?.projectAccessAuthority || 'manual'
  const engineRuntimeAuthorizationMode = settings?.engineRuntimeAuthorizationMode || 'enterpriseglue_authoritative'
  const settingsDisabledReason = settingsUnavailableReason || 'Missing permission platform:settings:manage'
  const deploymentSettingsDisabledReason = deploymentSettingsUnavailableReason || settingsDisabledReason
  const governanceSettingsDisabledReason = governanceSettingsUnavailableReason || settingsDisabledReason
  const governanceAssignDisabledReason = governanceManageUnavailableReason || 'Missing permission platform:governance:manage'
  const environmentOrderingLocked = Boolean(envTags?.some((tag) => tag.sourceRef && tag.ownershipMode === 'config_locked'))
  const canReorderEnvironments = canManageSettings && !environmentOrderingLocked
  const canAssignGovernance = canReadGovernance && canManageGovernance

  return (
    <PlatformGrid style={{ paddingInline: 0, alignItems: 'stretch' }}>
      <PlatformRow>
        <PlatformCol sm={4} md={8} lg={16} style={{ marginInlineStart: 0, marginInlineEnd: 0 }}>
          <Tile style={{ marginBottom: 'var(--spacing-5)' }}>
            <h3 style={{ marginBottom: 'var(--spacing-2)', fontSize: '16px', fontWeight: 600 }}>Engine connections</h3>
            <p style={{ marginBottom: 'var(--spacing-4)', color: 'var(--cds-text-secondary)', fontSize: '0.875rem' }}>
              Choose the routes and authentication methods users can select. Keep at least one valid option in each group.
              These settings apply to new connections and changes to existing endpoints, routes or authentication methods.
              {canManageDeploymentSettings && ' Connection changes save automatically.'}
            </p>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 16rem), 1fr))', gap: 'var(--spacing-5)' }}>
              <ConnectionOptions {...connectionProps} group="connectionModes" title="Connection routes" />
              <ConnectionOptions {...connectionProps} group="authTypes" title="Authentication methods" />
            </div>
            <p style={{ marginTop: 'var(--spacing-4)', color: 'var(--cds-text-secondary)', fontSize: '0.875rem' }}>
              Direct connections require credentials. To use a gateway or sidecar without credentials, also allow peer-authenticated customer sidecars below.
            </p>
            {!canManageDeploymentSettings
              ? <p style={{ marginTop: 'var(--spacing-3)' }}>{deploymentSettingsDisabledReason}</p>
              : !connectionPolicy.connectionModes.includes('direct') && (
                <p style={{ marginTop: 'var(--spacing-3)' }}>
                  {settings?.defaultGatewayBaseUrl
                    ? 'Users must enter a path under the configured gateway. Full URL overrides are disabled for new engines.'
                    : 'Users supply their gateway or sidecar URL. Use network controls to limit which endpoints EnterpriseGlue can reach.'}
                </p>
              )}
          </Tile>
          {settings?.defaultGatewayBaseUrl !== undefined && onSaveGatewaySettings && (
            <EngineGatewaySettingsCard
              baseUrl={settings.defaultGatewayBaseUrl}
              examplePath={settings.exampleGatewayEnginePath ?? null}
              canManage={canManageDeploymentSettings}
              unavailableReason={deploymentSettingsDisabledReason}
              saving={gatewaySettingsSaving}
              onSave={onSaveGatewaySettings}
            />
          )}
          {(canManageGovernanceSettings || canManageDeploymentSettings) && settingsSaveState !== 'idle' && (
            <div
              aria-live="polite"
              style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 'var(--spacing-3)', marginBottom: 'var(--spacing-4)' }}
            >
              <Tag type={settingsSaveState === 'error' ? 'red' : settingsSaveState === 'saving' ? 'blue' : 'green'}>
                {settingsSaveState === 'error' ? 'Not saved' : settingsSaveState === 'saving' ? 'Saving' : 'Last update saved'}
              </Tag>
            </div>
          )}
          {!canManageGovernanceSettings && (
            <InlineNotification
              kind="warning"
              title="Engine governance modes are read-only"
              subtitle={governanceSettingsDisabledReason}
              hideCloseButton
              lowContrast
              style={{ marginBottom: 'var(--spacing-4)' }}
            />
          )}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(19rem, 1fr))', gap: 'var(--spacing-5)', marginBottom: '1rem', alignItems: 'start' }}>
            <Tile>
              <div style={{ display: 'flex', alignItems: 'flex-start', gap: 'var(--spacing-3)', marginBottom: 'var(--spacing-5)' }}>
                <Chip size={20} style={{ color: 'var(--color-text-secondary)', marginTop: 2 }} />
                <div>
                  <h3 style={{ margin: '0 0 var(--spacing-1) 0', fontSize: '16px', fontWeight: 600 }}>Registration ownership</h3>
                  <p style={{ margin: 0, fontSize: '13px', color: 'var(--color-text-secondary)' }}>
                    {canManageGovernanceSettings ? 'Registration changes take effect after you select Save registration.' : 'Who may register engines and connect projects to them.'}
                  </p>
                </div>
              </div>
              <div style={{ display: 'grid', gap: 'var(--spacing-6)' }}>
                <RadioButtonGroup
                  name="engine-onboarding-mode"
                  legendText="Registration channel"
                  valueSelected={channel}
                  onChange={value => setPendingMode(registrationMode(value as EngineOnboardingMode, selfService))}
                  orientation="vertical"
                  disabled={registrationDisabled}
                >
                  {ENGINE_ONBOARDING_MODE_ITEMS.map((item) => <RadioButton key={item.id} id={`engine-onboarding-mode-${item.id}`} value={item.id} disabled={registrationDisabled} labelText={<ModeOptionLabel label={item.label} description={item.description} />} />)}
                </RadioButtonGroup>
                {channel !== 'external_only' && (
                  <RadioButtonGroup
                    name="engine-registration-access"
                    legendText="Who can add engines?"
                    valueSelected={selfService ? 'members' : 'permission'}
                    onChange={value => setPendingMode(registrationMode(channel, value === 'members'))}
                    orientation="vertical"
                    disabled={registrationDisabled}
                  >
                    <RadioButton id="engine-registration-members" value="members" labelText={<ModeOptionLabel label="All workspace members" description="Members can register and own a dedicated engine using their own direct connection." />} />
                    <RadioButton id="engine-registration-permission" value="permission" labelText={<ModeOptionLabel label="Require explicit permission" description="Only people with engine creation permission can register engines. Assign it manually or through an SSO group." />} />
                  </RadioButtonGroup>
                )}
                {registrationPending && (
                  <div>
                    <p style={{ marginBottom: 'var(--spacing-3)' }}>Current policy · {registrationSummary(savedMode)}</p>
                    <p role="status" style={{ marginBottom: 'var(--spacing-4)' }}>
                      <strong style={{ display: 'block' }}>Unsaved registration change</strong>
                      {channel === 'external_only' ? 'Manual registration and deletion will be unavailable to everyone.'
                        : !connectionPolicy.connectionModes.includes('direct') ? 'Only registry administrators can add gateway connections while direct connections are disabled.'
                          : selfService ? 'Workspace members will be able to add dedicated engines. Gateway connections require registry approval.'
                            : 'Members without explicit creation permission will lose the option to add engines.'}
                      {' '}Existing owners and access grants will stay the same.
                    </p>
                    <Button size="sm" disabled={registrationDisabled} onClick={() => onEngineOnboardingModeChange(selectedMode)}>Save registration</Button>
                    <Button size="sm" kind="ghost" disabled={registrationDisabled} onClick={() => setPendingMode(undefined)}>Cancel</Button>
                  </div>
                )}
                <RadioButtonGroup
                  name="project-engine-target-mode"
                  legendText={canManageGovernanceSettings ? 'Project deployment targets (auto-save)' : 'Project deployment targets'}
                  valueSelected={selectedProjectEngineTargetMode}
                  onChange={(value) => onProjectEngineTargetModeChange(value as ProjectEngineTargetPolicyMode)}
                  orientation="vertical"
                  disabled={!canManageGovernanceSettings}
                >
                  {PROJECT_ENGINE_TARGET_MODE_ITEMS.map((item) => <RadioButton key={item.id} id={`project-engine-target-mode-${item.id}`} value={item.id} disabled={!canManageGovernanceSettings} labelText={<ModeOptionLabel label={item.label} description={item.description} />} />)}
                </RadioButtonGroup>
              </div>
            </Tile>

            <Tile>
              <div style={{ display: 'flex', alignItems: 'flex-start', gap: 'var(--spacing-3)', marginBottom: 'var(--spacing-5)' }}>
                <Chip size={20} style={{ color: 'var(--color-text-secondary)', marginTop: 2 }} />
                <div>
                  <h3 style={{ margin: '0 0 var(--spacing-1) 0', fontSize: '16px', fontWeight: 600 }}>Access ownership</h3>
                  <p style={{ margin: 0, fontSize: '13px', color: 'var(--color-text-secondary)' }}>
                    Where user and group access changes must originate.{canManageGovernanceSettings && ' Access changes save automatically.'}
                  </p>
                </div>
              </div>
              <div style={{ display: 'grid', gap: 'var(--spacing-6)' }}>
                <RadioButtonGroup
                  name="engine-access-authority"
                  legendText="Engine access"
                  valueSelected={selectedEngineAccessAuthority}
                  onChange={(value) => onEngineAccessAuthorityChange(value as AccessAuthorityMode)}
                  orientation="vertical"
                  disabled={!canManageGovernanceSettings}
                >
                  {ACCESS_AUTHORITY_MODE_ITEMS.map((item) => <RadioButton key={item.id} id={`engine-access-authority-${item.id}`} value={item.id} disabled={!canManageGovernanceSettings} labelText={<ModeOptionLabel label={item.label} description={item.description} />} />)}
                </RadioButtonGroup>
                <RadioButtonGroup
                  name="project-access-authority"
                  legendText="Project access"
                  valueSelected={selectedProjectAccessAuthority}
                  onChange={(value) => onProjectAccessAuthorityChange(value as AccessAuthorityMode)}
                  orientation="vertical"
                  disabled={!canManageGovernanceSettings}
                >
                  {ACCESS_AUTHORITY_MODE_ITEMS.map((item) => <RadioButton key={item.id} id={`project-access-authority-${item.id}`} value={item.id} disabled={!canManageGovernanceSettings} labelText={<ModeOptionLabel label={item.label} description={item.description} />} />)}
                </RadioButtonGroup>
              </div>
            </Tile>

            <Tile>
              <div style={{ display: 'flex', alignItems: 'flex-start', gap: 'var(--spacing-3)', marginBottom: 'var(--spacing-5)' }}>
                <Chip size={20} style={{ color: 'var(--color-text-secondary)', marginTop: 2 }} />
                <div>
                  <h3 style={{ margin: '0 0 var(--spacing-1) 0', fontSize: '16px', fontWeight: 600 }}>Runtime enforcement</h3>
                  <p style={{ margin: 0, fontSize: '13px', color: 'var(--color-text-secondary)' }}>
                    How the engine enforces runtime access.{canManageGovernanceSettings && ' Mode changes save automatically.'}
                  </p>
                </div>
              </div>
              <RadioButtonGroup
                name="engine-runtime-authorization-mode"
                legendText="Authorization mode"
                valueSelected={engineRuntimeAuthorizationMode}
                onChange={(value) => onEngineRuntimeAuthorizationModeChange(value as EngineRuntimeAuthorizationMode)}
                orientation="vertical"
                disabled={!canManageGovernanceSettings}
              >
                {ENGINE_RUNTIME_AUTHORIZATION_MODE_ITEMS.map((item) => <RadioButton key={item.id} id={`engine-runtime-authorization-mode-${item.id}`} value={item.id} disabled={!canManageGovernanceSettings} labelText={<ModeOptionLabel label={item.label} description={item.description} />} />)}
              </RadioButtonGroup>
              <div style={{ marginTop: 'var(--spacing-5)' }}>
                {engineRuntimeAuthorizationMode === 'mirrored_engine_backstop' ? (
                  <InlineNotification
                    lowContrast
                    kind="info"
                    title="Engine read-access backup is on"
                    subtitle="EnterpriseGlue still makes every authorization decision. It copies only reviewed group read access to compatible engines. Open the engine’s authorization backup panel to review the latest synchronization."
                    hideCloseButton
                  />
                ) : (
                  <InlineNotification
                    lowContrast
                    kind="info"
                    title="EnterpriseGlue checks every request"
                    subtitle="Access configured directly in an engine does not grant EnterpriseGlue access. Before you turn on engine read-access backup, complete one successful synchronization."
                    hideCloseButton
                  />
                )}
              </div>
              <div style={{ marginTop: 'var(--spacing-6)' }}>
                <Checkbox
                  id="credentialless-customer-sidecars-enabled"
                  labelText="Allow peer-authenticated customer sidecars without engine credentials"
                  checked={settings?.credentiallessCustomerSidecarsEnabled === true}
                  onChange={(_event, { checked }) => onCredentiallessCustomerSidecarsEnabledChange(Boolean(checked))}
                  disabled={connectionProps.disabled || needsCredentiallessSidecar(connectionPolicy)}
                  title={!canManageDeploymentSettings ? deploymentSettingsDisabledReason : undefined}
                />
                <p style={{ margin: 'var(--spacing-2) 0 0 1.75rem', color: 'var(--color-text-secondary)', fontSize: '0.875rem' }}>
                  For customer-managed sidecars authenticated with peer-to-peer service tokens. The sidecar does not store engine credentials; EnterpriseGlue still makes every authorization decision.
                </p>
              </div>
            </Tile>
          </div>
        </PlatformCol>
      </PlatformRow>
      <PlatformRow>
        <PlatformCol sm={4} md={4} lg={8} style={{ display: 'flex', flexDirection: 'column', marginInlineStart: 0 }}>
          <Tile style={{ flex: 1 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--spacing-3)', marginBottom: 'var(--spacing-4)' }}>
              <Chip size={20} style={{ color: 'var(--color-text-secondary)' }} />
              <div>
                <h3 style={{ margin: '0 0 var(--spacing-1) 0', fontSize: '16px', fontWeight: 600 }}>Engine governance</h3>
                <p style={{ margin: 0, fontSize: '13px', color: 'var(--color-text-secondary)' }}>
                  Assign owners or delegates to workflow engines
                </p>
              </div>
            </div>

            {!canReadGovernance && (
              <InlineNotification
                kind="error"
                title="Engine governance unavailable"
                subtitle={governanceReadUnavailableReason || 'Missing permission platform:governance:read'}
                hideCloseButton
                lowContrast
              />
            )}

            {canReadGovernance && !canManageGovernance && (
              <InlineNotification
                kind="warning"
                title="Engine governance is read-only"
                subtitle={governanceAssignDisabledReason}
                hideCloseButton
                lowContrast
                style={{ marginBottom: 'var(--spacing-4)' }}
              />
            )}

            {canReadGovernance && (
            <div style={{ display: 'flex', gap: 'var(--spacing-4)', alignItems: 'flex-end' }}>
              <div style={{ flex: 1, maxWidth: '400px' }}>
                <ComboBox
                  key={`engine-combo-${engineComboKey}`}
                  id="engine-combobox"
                  titleText="Select Engine"
                  placeholder="Find an engine..."
                  items={allEngines || []}
                  itemToString={(item: EngineGovernanceItem | null) => item?.name || ''}
                  selectedItem={selectedEngine}
                  onChange={({ selectedItem }) => {
                    setSelectedEngine(selectedItem ?? null)
                  }}
                  shouldFilterItem={({ item, inputValue }) =>
                    !inputValue || item.name.toLowerCase().includes(inputValue.toLowerCase())
                  }
                  size="md"
                />
              </div>

              <div style={{ display: 'flex', gap: 'var(--spacing-2)' }}>
                <Button
                  kind="tertiary"
                  size="md"
                  disabled={!selectedEngine || !canAssignGovernance}
                  title={!canAssignGovernance ? governanceAssignDisabledReason : undefined}
                  onClick={() => selectedEngine && onAssignOwner({ id: selectedEngine.id, name: selectedEngine.name })}
                >
                  Assign Owner
                </Button>
                <Button
                  kind="tertiary"
                  size="md"
                  disabled={!selectedEngine || !canAssignGovernance}
                  title={!canAssignGovernance ? governanceAssignDisabledReason : undefined}
                  onClick={() => selectedEngine && onAssignDelegate({ id: selectedEngine.id, name: selectedEngine.name })}
                >
                  Assign Delegate
                </Button>
              </div>
            </div>
            )}

            {canReadGovernance && selectedEngine && (
              <Tile style={{ marginTop: 'var(--spacing-4)' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--spacing-3)', marginBottom: 'var(--spacing-3)' }}>
                  <Chip size={20} style={{ color: 'var(--cds-interactive-01, #0f62fe)' }} />
                  <span style={{ fontSize: '16px', fontWeight: 600 }}>{selectedEngine.name}</span>
                  <Tag type="gray" size="sm">
                    {selectedEngine.type}
                  </Tag>
                  <Button
                    kind="ghost"
                    size="sm"
                    onClick={() => {
                      setSelectedEngine(null)
                      setEngineComboKey((k) => k + 1)
                    }}
                    style={{ marginLeft: 'auto' }}
                  >
                    Clear
                  </Button>
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 'var(--spacing-3)' }}>
                  <div>
                    <div style={{ fontSize: '12px', color: 'var(--color-text-secondary)', marginBottom: '4px' }}>Owner</div>
                    <div style={{ fontSize: '14px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                      <UserAvatar size={16} />
                      {selectedEngine.ownerName || selectedEngine.ownerEmail || (
                        <span style={{ color: 'var(--color-text-secondary)', fontStyle: 'italic' }}>Not assigned</span>
                      )}
                    </div>
                  </div>
                  <div>
                    <div style={{ fontSize: '12px', color: 'var(--color-text-secondary)', marginBottom: '4px' }}>Delegate</div>
                    <div style={{ fontSize: '14px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                      <UserAvatar size={16} />
                      {selectedEngine.delegateName || selectedEngine.delegateEmail || (
                        <span style={{ color: 'var(--color-text-secondary)', fontStyle: 'italic' }}>Not assigned</span>
                      )}
                    </div>
                  </div>
                  <div>
                    <div style={{ fontSize: '12px', color: 'var(--color-text-secondary)', marginBottom: '4px' }}>Created</div>
                    <div style={{ fontSize: '14px' }}>{new Date(selectedEngine.createdAt).toLocaleDateString()}</div>
                  </div>
                </div>
              </Tile>
            )}
          </Tile>
        </PlatformCol>

        <PlatformCol sm={4} md={4} lg={8} style={{ display: 'flex', flexDirection: 'column', marginInlineEnd: 0 }}>
          <Tile style={{ flex: 1 }}>
            <h3 style={{ margin: '0 0 var(--spacing-2) 0', fontSize: '16px', fontWeight: 600 }}>Default Engine Deploy Permissions</h3>
            <p style={{ margin: '0 0 var(--spacing-4) 0', fontSize: '14px', color: 'var(--color-text-secondary)' }}>
              Project roles that can deploy to engines by default.
            </p>
            {!canManageDeploymentSettings && (
              <InlineNotification
                kind="warning"
                title="Default deploy permissions are read-only"
                subtitle={deploymentSettingsDisabledReason}
                hideCloseButton
                lowContrast
                style={{ marginBottom: 'var(--spacing-4)' }}
              />
            )}

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--spacing-3)' }}>
              {ALL_ROLES.map((role) => {
                const isChecked = deployRoles.includes(role)
                return (
                  <Checkbox
                    key={role}
                    id={`deploy-role-${role}`}
                    labelText={role.charAt(0).toUpperCase() + role.slice(1)}
                    checked={isChecked}
                    onChange={(_, { checked }) => {
                      if (canManageDeploymentSettings) onDeployRoleToggle(role, checked)
                    }}
                    disabled={!canManageDeploymentSettings}
                  />
                )
              })}
            </div>
          </Tile>
        </PlatformCol>
      </PlatformRow>

      <PlatformRow>
        <PlatformCol sm={4} md={8} lg={16} style={{ marginInlineStart: 0, marginInlineEnd: 0 }}>
          <Tile style={{ marginTop: '1rem' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 'var(--spacing-4)' }}>
              <div>
                <h3 style={{ margin: '0 0 var(--spacing-2) 0', fontSize: '16px', fontWeight: 600 }}>Engine Environments</h3>
                <p style={{ margin: 0, fontSize: '14px', color: 'var(--color-text-secondary)' }}>
                  Define deployment environments like Dev, Test, Staging, Production.
                </p>
              </div>
              <Button
                kind="tertiary"
                size="sm"
                renderIcon={Add}
                disabled={!canManageSettings}
                title={!canManageSettings ? settingsDisabledReason : undefined}
                onClick={onOpenCreateModal}
              >
                Add
              </Button>
            </div>
            {!canManageSettings && (
              <InlineNotification
                kind="warning"
                title="Engine environments are read-only"
                subtitle={settingsDisabledReason}
                hideCloseButton
                lowContrast
                style={{ marginBottom: 'var(--spacing-4)' }}
              />
            )}
            {canManageSettings && environmentOrderingLocked && (
              <InlineNotification
                kind="info"
                title="Environment ordering is managed by configuration"
                subtitle="Reordering is disabled while one or more environment tags are configuration-locked. Manual tags can still be added or edited."
                hideCloseButton
                lowContrast
                style={{ marginBottom: 'var(--spacing-4)' }}
              />
            )}

            {envLoading ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--spacing-3)' }}>
                <SkeletonText width="220px" />
                <SkeletonText width="260px" />
                <SkeletonText width="240px" />
                <SkeletonText width="200px" />
              </div>
            ) : Array.isArray(envTags) && envTags.length > 0 ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--spacing-2)' }}>
                {envTags.map((tag) => {
                  const configLocked = Boolean(tag.sourceRef && tag.ownershipMode === 'config_locked')
                  const tagDisabledReason = configLocked
                    ? configurationOwnershipDescription(tag.ownershipMode, tag.sourceRef)
                    : settingsDisabledReason
                  return (
                  <div
                    key={tag.id}
                    draggable={canReorderEnvironments}
                    onDragStart={(e) => {
                      if (canReorderEnvironments) onDragStart(e, tag.id)
                    }}
                    onDragOver={(e) => {
                      if (canReorderEnvironments) onDragOver(e, tag.id)
                    }}
                    onDragLeave={() => {
                      if (canReorderEnvironments) onDragLeave()
                    }}
                    onDrop={(e) => {
                      if (canReorderEnvironments) onDrop(e, tag.id)
                    }}
                    onDragEnd={() => {
                      if (canReorderEnvironments) onDragEnd()
                    }}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      padding: 'var(--spacing-3)',
                      background:
                        dragOverTagId === tag.id
                          ? 'var(--cds-layer-accent-01, #e0e0e0)'
                          : draggedTagId === tag.id
                            ? 'var(--cds-layer-02, #f4f4f4)'
                            : 'var(--cds-layer-02, #ffffff)',
                      borderRadius: '4px',
                      border:
                        dragOverTagId === tag.id
                          ? '2px dashed var(--cds-interactive-01, #0f62fe)'
                          : '1px solid var(--cds-border-subtle-01, #e0e0e0)',
                      gap: 'var(--spacing-3)',
                      cursor: canReorderEnvironments ? 'grab' : 'default',
                      opacity: draggedTagId === tag.id ? 0.5 : 1,
                      transition: 'all 0.15s ease',
                    }}
                  >
                    <Draggable size={16} style={{ color: 'var(--color-text-secondary)', flexShrink: 0, cursor: canReorderEnvironments ? 'grab' : 'default' }} />
                    <div style={{ width: 12, height: 12, borderRadius: '50%', background: tag.color ?? 'var(--cds-border-strong-01)', flexShrink: 0 }} />
                    <span style={{ flex: 1, fontWeight: 500, fontSize: '14px' }}>{tag.name}</span>
                    <Tag type={tag.manualDeployAllowed ? 'green' : 'red'} size="sm">
                      {tag.manualDeployAllowed ? 'Manual OK' : 'CI/CD Only'}
                    </Tag>
                    {tag.ownershipMode !== 'manual' && (
                      <Tag
                        type={tag.ownershipMode === 'config_warn' ? 'warm-gray' : 'purple'}
                        size="sm"
                        title={configurationOwnershipDescription(tag.ownershipMode, tag.sourceRef)}
                      >
                        {configurationOwnershipLabel(tag.ownershipMode)}
                      </Tag>
                    )}
                    {tag.driftStatus === 'drifted' && <Tag type="red" size="sm">Drifted</Tag>}
                    <Button
                      kind="ghost"
                      size="sm"
                      hasIconOnly
                      renderIcon={Edit}
                      iconDescription="Edit"
                      disabled={!canManageSettings || configLocked}
                      title={!canManageSettings || configLocked ? tagDisabledReason : undefined}
                      onClick={() => onOpenEditModal(tag)}
                    />
                    <Button
                      kind="ghost"
                      size="sm"
                      hasIconOnly
                      renderIcon={TrashCan}
                      iconDescription="Delete"
                      disabled={!canManageSettings || configLocked}
                      title={!canManageSettings || configLocked ? tagDisabledReason : undefined}
                      onClick={() => onDeleteTag(tag)}
                    />
                  </div>
                  )
                })}
              </div>
            ) : (
              <p style={{ color: 'var(--color-text-secondary)', fontSize: '14px', margin: 0 }}>No environments configured yet.</p>
            )}
          </Tile>
        </PlatformCol>
      </PlatformRow>
    </PlatformGrid>
  )
}
