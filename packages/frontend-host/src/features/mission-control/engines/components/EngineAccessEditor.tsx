import React from 'react'
import { useQuery, useMutation } from '@tanstack/react-query'
import {
  Button,
  Checkbox,
  ComboBox,
  InlineNotification,
  Modal,
  Select,
  SelectItem,
  TextInput,
} from '@carbon/react'
import type {
  EngineAccessDirectory,
  EngineDirectRoles,
} from '@enterpriseglue/shared/schemas/platform-admin/authz.js'
import { apiClient } from '../../../../shared/api/client'
import { fetchList } from '../../../../shared/api/fetchList'
import { getUiErrorMessage } from '../../../../shared/api/apiErrorUtils'
import { lookupEngineMember } from '../api/engines'
import { useUserSearch } from '../../../platform-admin/hooks/useAdminApi'
import UserLookupEmailField from '../../../../shared/components/UserLookupEmailField'
import {
  activeGrant,
  capabilityLabel,
  directoryRows,
  identityNames,
  roleSummaries,
  roleTasks,
  samePrincipal,
  sourceLabel,
  type Identity,
  type IdentityType,
  type EngineAccessRole,
} from './engineAccessPresentation'

export function PrincipalChooser({
  type,
  engineId,
  initial,
  scope,
  onSelect,
}: {
  type: IdentityType
  engineId: string
  initial?: Identity | null
  scope: string
  onSelect: (identity: Identity | null) => void
}) {
  const [query, setQuery] = React.useState(initial?.email || '')
  const [user, setUser] = React.useState<{ id: string; email: string } | null>(
    initial?.email ? { id: initial.id, email: initial.email } : null,
  )
  const users = useUserSearch(type === 'user' ? query.trim() : '')
  const email = query.trim().toLowerCase()
  const exact = useQuery({
    queryKey: ['engine-access-lookup', scope, engineId, email],
    enabled:
      type === 'user' &&
      !user &&
      /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) &&
      !users.data?.some((item) => item.email.toLowerCase() === email),
    queryFn: () => lookupEngineMember(engineId, { email, role: 'operator' }),
    retry: false,
  })
  const suggestions = users.data?.length ? users.data : exact.data?.user ? [exact.data.user] : []
  const endpoints = { group: 'groups', api_client: 'api-clients', service_account: 'service-accounts' }
  const options = useQuery({
    queryKey: ['engine-access-candidates', scope, type],
    enabled: type !== 'user',
    queryFn: () =>
      fetchList<{ id: string; name: string; isArchived?: boolean; isActive?: boolean }>(
        '/api/authz/' + endpoints[type as keyof typeof endpoints],
      ),
  })
  return (
    <>
      {type === 'user' ? (
        <UserLookupEmailField
          id="engine-access-person"
          labelText="Person"
          placeholder="Search existing users by email"
          value={query}
          searchValue={query}
          suggestionItems={suggestions}
          selectedItem={user}
          onChange={(value) => {
            setQuery(value)
            setUser(null)
            onSelect(null)
          }}
          onSelect={(u) => {
            setQuery(u.email)
            setUser(u)
            onSelect({
              type,
              id: u.id,
              email: u.email,
              name: [u.firstName, u.lastName].filter(Boolean).join(' ') || u.email,
            })
          }}
        />
      ) : options.isError ? (
        <TextInput
          id="engine-access-known-principal"
          labelText={identityNames[type] + ' ID'}
          defaultValue={initial?.id}
          helperText="Enter the existing ID if you cannot browse this directory."
          onChange={(event) => {
            const id = event.target.value.trim()
            onSelect(id ? { type, id, name: id } : null)
          }}
        />
      ) : (
        <ComboBox
          id="engine-access-principal"
          initialSelectedItem={options.data?.find((item) => item.id === initial?.id)}
          titleText={identityNames[type]}
          placeholder="Search by name"
          items={(options.data || []).filter((i) => !i.isArchived && i.isActive !== false)}
          itemToString={(i) => i?.name || ''}
          onChange={({ selectedItem }) =>
            onSelect(selectedItem ? { type, id: selectedItem.id, name: selectedItem.name } : null)
          }
        />
      )}
      {type === 'user' && users.isError && !suggestions.length && !user && (
        <p role="alert">
          {type === 'user'
            ? 'Enter the full email address to look up an engine member.'
            : 'This directory is unavailable with your current access.'}
        </p>
      )}
    </>
  )
}

export function RoleComparison({ roles, selected = [] }: { roles: EngineAccessRole[]; selected?: string[] }) {
  const keys = [...new Set(roles.flatMap((r) => r.permissions))].sort((a, b) =>
    capabilityLabel(a).localeCompare(capabilityLabel(b)),
  )
  return (
    <div className="eg-access-matrix" tabIndex={0} role="region" aria-label="Role comparison">
      <table>
        <caption>Engine role permissions</caption>
        <thead>
          <tr>
            <th scope="col">Capability</th>
            {roles.map((r) => (
              <th key={r.id} scope="col">
                {r.name}
                {selected.includes(r.id) && <small>Selected</small>}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {keys.map((p) => (
            <tr key={p}>
              <th scope="row">{capabilityLabel(p)}</th>
              {roles.map((r) => (
                <td key={r.id}>{r.permissions.includes(p) ? 'Yes' : '—'}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

type Props = {
  engineId: string
  name: string
  scope: string
  data: EngineAccessDirectory
  initial?: Identity
  onClose: () => void
  onSaved: () => Promise<void>
}
export function EngineAccessEditor({ engineId, name, scope, data, initial, onClose, onSaved }: Props) {
  const [step, setStep] = React.useState<'person' | 'choose' | 'review'>(initial ? 'choose' : 'person')
  const [compare, setCompare] = React.useState(false)
  const [byTask, setByTask] = React.useState(!initial)
  const [type, setType] = React.useState<IdentityType>(initial?.type || 'user')
  const [who, setWho] = React.useState<Identity | null>(initial || null)
  // Freeze the grant revision for the duration of this edit, including comparison and review.
  const [snapshot] = React.useState(data)
  const directFor = (id: Identity | null) =>
    id ? snapshot.assignments.filter((g) => g.editable && samePrincipal(g, id)) : []
  const activeFor = (id: Identity | null) => [
    ...new Set(
      directFor(id)
        .filter(activeGrant)
        .map((g) => g.roleId),
    ),
  ]
  const [selected, setSelected] = React.useState<string[]>(() => activeFor(initial || null))
  const baseline = activeFor(who)
  const added = selected.filter((id) => !baseline.includes(id)),
    removed = baseline.filter((id) => !selected.includes(id))
  const paths = who
    ? directoryRows(snapshot).find((row) => row.type === who.type && row.id === who.id)?.paths || []
    : []
  const independent = paths.filter((p) => p.group || !p.grant.editable)
  const labels = (ids: string[]) =>
    ids.map((id) => snapshot.roles.find((r) => r.id === id)?.name || id).join(', ')
  const caps = (ids: string[]) =>
    new Set(
      snapshot.roles
        .filter((r) => ids.includes(r.id) || independent.some((p) => p.grant.roleId === r.id))
        .flatMap((r) => r.permissions),
    )
  const before = caps(baseline),
    after = caps(selected)
  const candidates = snapshot.roles.filter(
    (r) =>
      (r.grantable && (!['api_client', 'service_account'].includes(type) || r.machineEligible)) ||
      baseline.includes(r.id),
  )
  const save = useMutation({
    mutationFn: async () => {
      if (!who) throw new Error('Choose an identity')
      const body: EngineDirectRoles = {
        principalType: who.type,
        principalId: who.id,
        roleIds: selected,
        expected: directFor(who).map((g) => ({ id: g.id, updatedAt: g.updatedAt })),
      }
      await apiClient.put('/api/authz/engines/' + encodeURIComponent(engineId) + '/direct-roles', body)
    },
    onSuccess: async () => {
      await onSaved()
      onClose()
    },
  })
  // Carbon registers the Escape handler when the modal opens.
  const dismiss = React.useRef(onClose)
  React.useLayoutEffect(() => {
    dismiss.current = () => {
      if (save.isPending) return
      if (compare) setCompare(false)
      else onClose()
    }
  }, [compare, save.isPending, onClose])
  function back() {
    if (save.isPending) return
    if (compare) setCompare(false)
    else if (step === 'review') setStep('choose')
    else if (step === 'choose' && !initial) setStep('person')
    else onClose()
  }
  return (
    <Modal
      open
      size={compare ? 'lg' : 'md'}
      modalLabel={name + (who ? ' · ' + who.name : '')}
      modalHeading={
        compare
          ? 'Compare roles'
          : step === 'person'
            ? 'Assign access'
            : step === 'choose'
              ? 'Choose access'
              : 'Review access changes'
      }
      primaryButtonText={
        compare
          ? 'Back to selection'
          : step === 'person'
            ? 'Choose access'
            : step === 'choose'
              ? 'Review changes'
              : 'Save changes'
      }
      secondaryButtonText={
        compare ? undefined : step === 'person' || (step === 'choose' && initial) ? 'Cancel' : 'Back'
      }
      primaryButtonDisabled={
        !compare && (!who || save.isPending || (step !== 'person' && !added.length && !removed.length))
      }
      onRequestClose={() => dismiss.current()}
      onSecondarySubmit={compare ? undefined : back}
      onRequestSubmit={() => {
        if (compare) setCompare(false)
        else if (step === 'person') setStep('choose')
        else if (step === 'choose') setStep('review')
        else save.mutate()
      }}
    >
      {compare ? (
        <RoleComparison roles={snapshot.roles} selected={selected} />
      ) : (
        <div className="eg-access-form">
          <Button size="sm" kind="ghost" onClick={() => setCompare(true)}>
            Compare roles
          </Button>
          {step === 'person' && (
            <>
              <Select
                id="engine-principal-type"
                labelText="Identity type"
                value={type}
                onChange={(e) => {
                  setType(e.target.value as IdentityType)
                  setWho(null)
                  setSelected([])
                }}
              >
                {Object.entries(identityNames).map(([v, n]) => (
                  <SelectItem key={v} value={v} text={n} />
                ))}
              </Select>
              <PrincipalChooser
                key={type}
                initial={who}
                engineId={engineId}
                type={type}
                scope={scope}
                onSelect={(id) => {
                  setWho(id)
                  setSelected(activeFor(id))
                }}
              />
            </>
          )}
          {step === 'choose' && (
            <>
              <div className="eg-access-switch">
                {[true, false].map((t) => (
                  <Button
                    key={String(t)}
                    size="sm"
                    kind={byTask === t ? 'secondary' : 'tertiary'}
                    aria-pressed={byTask === t}
                    onClick={() => setByTask(t)}
                  >
                    {t ? 'By task' : 'By role'}
                  </Button>
                ))}
              </div>
              <fieldset>
                <legend>{byTask ? 'What work do they need to do?' : 'Direct roles on this engine'}</legend>
                {candidates.map((r) => (
                  <div key={r.id} className="eg-access-choice">
                    <Checkbox
                      id={'role-' + r.id}
                      checked={selected.includes(r.id)}
                      onChange={(_, { checked }) =>
                        setSelected((prev) => (checked ? [...prev, r.id] : prev.filter((id) => id !== r.id)))
                      }
                      labelText={byTask ? roleTasks[r.id] || r.name : r.name}
                    />
                    <p>
                      {byTask && roleTasks[r.id] ? r.name + ' · ' : ''}
                      {roleSummaries[r.id] || r.description}
                    </p>
                  </div>
                ))}
                {!candidates.length && <p>No roles are available for this identity.</p>}
              </fieldset>
            </>
          )}
          {step === 'review' && (
            <>
              {added.length > 0 && (
                <p>
                  <strong>Grant directly</strong>
                  <br />
                  {labels(added)}
                </p>
              )}
              {removed.length > 0 && (
                <p>
                  <strong>Remove directly</strong>
                  <br />
                  {labels(removed)}
                </p>
              )}
              <p>
                <strong>Capabilities added by these roles</strong>
                <br />
                {[...after]
                  .filter((p) => !before.has(p))
                  .map(capabilityLabel)
                  .join(', ') || 'None'}
              </p>
              <p>
                <strong>Capabilities removed from these roles</strong>
                <br />
                {[...before]
                  .filter((p) => !after.has(p))
                  .map(capabilityLabel)
                  .join(', ') || 'None'}
              </p>
              <p>Other scopes and access policies can also affect effective access.</p>
            </>
          )}
          {step !== 'person' && independent.length > 0 && (
            <div>
              <strong>Granted independently</strong>
              <ul>
                {independent.map((p) => (
                  <li key={p.grant.id + p.group}>
                    {p.grant.roleName || p.grant.roleId} · {sourceLabel(p)}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {save.isError && (
            <InlineNotification
              kind="error"
              title="Changes could not be saved"
              subtitle={getUiErrorMessage(save.error, 'Reopen this person to review current access.')}
              hideCloseButton
            />
          )}
        </div>
      )}
    </Modal>
  )
}
