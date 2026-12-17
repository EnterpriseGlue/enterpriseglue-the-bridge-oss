import type {
  EngineAccessDirectory,
  EngineDirectRoles,
} from '@enterpriseglue/shared/schemas/platform-admin/authz.js'

export type IdentityType = EngineDirectRoles['principalType']
export type EngineAccessRole = EngineAccessDirectory['roles'][number]
export type EngineGrant = EngineAccessDirectory['assignments'][number]
export type Identity = { type: IdentityType; id: string; name: string; email?: string | null }
export type GrantPath = { grant: EngineGrant; group?: string }
export type DirectoryRow = Identity & { paths: GrantPath[] }

export const identityNames: Record<IdentityType, string> = {
  user: 'Person',
  group: 'Group',
  api_client: 'API client',
  service_account: 'Service account',
}
export const roleTasks: Record<string, string> = {
  'system.engine.runtime_viewer': 'Monitor running work',
  'system.engine.runtime_investigator': 'Investigate incidents and read variable values',
  'system.engine.variable_operator': 'Correct variable values',
  'system.engine.deployer': 'Deploy workflows',
  'system.engine.operator': 'Operate running processes',
}
export const roleSummaries: Record<string, string> = {
  'system.engine.runtime_viewer': 'Inspect runtime state and variable metadata. Values stay hidden.',
  'system.engine.runtime_investigator': 'Read runtime state and variable values.',
  'system.engine.variable_operator': 'Read and edit variable values.',
  'system.engine.deployer': 'Deploy workflows and view deployments.',
  'system.engine.operator':
    'Deploy workflows, start, cancel and modify processes, retry or delete instances and read variable values.',
}
export const permissionLabels: Record<string, string> = {
  'engine:variables:value:view': 'Read variable values',
  'engine:variables:metadata:view': 'View variable names and types',
  'engine:variables:edit': 'Edit variable values',
  'engine:deploy': 'Deploy workflows',
  'engine:instance:delete': 'Delete process instances',
  'engine:instance:retry': 'Retry instances',
  'engine:process:start': 'Start processes',
  'engine:process:cancel': 'Cancel processes',
  'engine:process:modify': 'Modify processes',
  'engine:members:manage': 'Manage members',
  'engine:delegate:manage': 'Appoint a delegate',
  'engine:delete': 'Delete engine',
}
export function capabilityLabel(key: string) {
  return permissionLabels[key] || key.split(':').slice(1).join(' · ')
}
export function activeGrant(grant: EngineGrant) {
  return grant.expiresAt == null || grant.expiresAt > Date.now()
}
export function sourceLabel({ grant, group }: GrantPath) {
  const engineSet =
    grant.scopeType === 'engine_set' ? 'Engine set · ' + (grant.resourceDisplayName || 'Unnamed set') : ''
  if (group)
    return ['Via ' + group, engineSet || (grant.scopeId === null ? 'All engines' : '')]
      .filter(Boolean)
      .join(' · ')
  if (engineSet) return engineSet
  if (grant.scopeId === null) return 'All engines'
  if (grant.source === 'system' && ['system.engine.owner', 'system.engine.delegate'].includes(grant.roleId))
    return 'Ownership'
  return {
    manual: 'Direct',
    sso: 'SSO mapping',
    legacy: 'Migrated membership',
    api: 'API',
    system: 'System',
    bootstrap: 'Bootstrap',
    config: 'Configuration',
    automation: 'Automation',
  }[grant.source]
}
export function sourceGuidance({ grant, group }: GrantPath): string {
  if (group) return 'This person receives the role through group membership.'
  if (grant.scopeType === 'engine_set') return 'Manage this grant on the engine set.'
  if (grant.scopeId === null) return 'This assignment applies to all engines in its scope.'
  if (grant.roleId === 'system.engine.owner')
    return 'Use the accountable owner appointment on People to transfer ownership.'
  if (grant.roleId === 'system.engine.delegate')
    return 'Use Manage delegate on People to change this appointment.'
  if (grant.source === 'sso') return 'Change the identity mapping to update this role.'
  if (grant.source === 'config') return 'Update the configuration that manages this grant.'
  if (grant.editable) return 'Use Edit roles to change this direct assignment.'
  return 'This assignment is read-only with your current access.'
}

export function directoryRows(data: EngineAccessDirectory): DirectoryRow[] {
  const identities = new Map<string, DirectoryRow>()
  function add(who: Identity, path?: GrantPath) {
    const key = who.type + ':' + who.id
    const row = identities.get(key) || { ...who, paths: [] }
    if (path && !row.paths.some((p) => p.grant.id === path.grant.id && p.group === path.group))
      row.paths.push(path)
    identities.set(key, row)
  }
  for (const slot of [data.owner, data.delegate]) if (slot) add({ ...slot, type: 'user' })
  for (const grant of data.assignments) {
    if (!activeGrant(grant)) continue
    const label = grant.principalDisplayName
    const email = grant.principalType === 'user' && label?.includes('@') ? label : null
    const display = grant.principalSecondary?.split(' · ')[0]
    const name = email && display && display !== grant.principalId ? display : label
    add(
      {
        type: grant.principalType,
        id: grant.principalId,
        name: name && name !== grant.principalId ? name : 'Identity unavailable',
        email,
      },
      { grant },
    )
    if (grant.principalType === 'group')
      for (const member of data.groupMembers.filter((m) => m.groupId === grant.principalId)) {
        add({ ...member, type: 'user' }, { grant, group: label || 'Group' })
      }
  }
  return [...identities.values()].sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
}

export function samePrincipal(grant: EngineGrant, identity: Identity) {
  return grant.principalType === identity.type && grant.principalId === identity.id
}
