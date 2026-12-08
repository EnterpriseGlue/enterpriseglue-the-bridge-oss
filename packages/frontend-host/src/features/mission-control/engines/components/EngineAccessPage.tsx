import React from 'react'
import {
  Button,
  InlineLoading,
  InlineNotification,
  Modal,
  Search,
  Select,
  SelectItem,
  Tag,
} from '@carbon/react'
import { Chip } from '@carbon/icons-react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { EngineAccessDirectory } from '@enterpriseglue/shared/schemas/platform-admin/authz.js'
import { PageLayout, PageHeader, PAGE_GRADIENTS } from '../../../../shared/components/PageLayout'
import { apiClient } from '../../../../shared/api/client'
import { getUiErrorMessage } from '../../../../shared/api/apiErrorUtils'
import { useActionDecision } from '../../../../shared/auth/guards'
import { useAuth } from '../../../../shared/hooks/useAuth'
import { useToast } from '../../../../shared/notifications/ToastProvider'
import type { EngineActionPermissions } from '../EnginesPage'
import EngineMembersModal from './EngineMembersModal'
import { EngineAccessEditor, RoleComparison } from './EngineAccessEditor'
import { CheckEngineAccess, EnginePendingAccess, GovernanceEditor } from './EngineAccessPanels'
import {
  directoryRows,
  identityNames,
  sourceLabel,
  sourceGuidance,
  type Identity,
  type DirectoryRow,
} from './engineAccessPresentation'

type Panel = {
  kind: 'assign' | 'compare' | 'check' | 'details' | 'members' | 'owner' | 'delegate'
  person?: DirectoryRow
}
const tabLabels = {
  people: 'People',
  roles: 'Roles and permissions',
  pending: 'Invitations & requests',
  activity: 'Activity',
}
const activityNames: Record<string, string> = {
  'engine.member.added': 'Added engine member',
  'engine.member.invited': 'Invited engine member',
  'engine.member.invite.reissued': 'Reissued invitation',
  'engine.access.roles.update': 'Updated direct roles',
  'admin.engine.assign_owner': 'Assigned ownership',
  'admin.engine.assign_delegate': 'Changed delegate',
  'engine.ownership.transfer': 'Transferred ownership',
  'engine.delegate.update': 'Changed delegate',
}
export function EngineAccessPage({
  engine,
  scope,
  caps,
  onBack,
  manual,
}: {
  engine: { id: string; name: string }
  scope: string
  caps: EngineActionPermissions
  onBack: () => void
  manual: boolean
}) {
  const { refreshPermissions } = useAuth()
  const qc = useQueryClient(),
    { notify } = useToast()
  const admin = useActionDecision('platform.governance.engine-access.manage', { type: 'platform' }).allowed
  const canCheck = useActionDecision('platform.authz.evaluate', { type: 'platform' }).allowed
  const canReadPlatform = useActionDecision('platform.authz.assignments.read', { type: 'platform' }).allowed
  const [tab, setTab] = React.useState<keyof typeof tabLabels>(
    !admin && !canReadPlatform && !caps.canViewMembers && caps.canViewProjectAccess ? 'pending' : 'people',
  )
  const [panel, setPanel] = React.useState<Panel | null>(null),
    [term, setTerm] = React.useState(''),
    [type, setType] = React.useState('all')
  const directoryVisible = admin || caps.canViewMembers || canReadPlatform || caps.canManageMembers
  const query = useQuery({
    queryKey: ['engine-access-directory', scope, engine.id],
    enabled: directoryVisible,
    queryFn: () =>
      apiClient.get<EngineAccessDirectory>('/api/authz/engines/' + encodeURIComponent(engine.id) + '/access'),
  })
  const data = query.data
  const identities = React.useMemo(() => (data ? directoryRows(data) : []), [data])
  const visible = identities.filter(
    (p) =>
      (type === 'all' || p.type === type) &&
      [
        p.name,
        p.email,
        identityNames[p.type],
        ...p.paths.map((path) => path.grant.roleName + ' ' + sourceLabel(path)),
      ]
        .join(' ')
        .toLowerCase()
        .includes(term.trim().toLowerCase()),
  )
  const close = () => {
    setPanel(null)
    if (directoryVisible) void query.refetch()
  }
  const saved = async () => {
    await Promise.all([
      refreshPermissions(),
      query.refetch(),
      qc.invalidateQueries({ queryKey: ['engines'] }),
      qc.invalidateQueries({ queryKey: ['engine-members', engine.id] }),
      qc.invalidateQueries({ queryKey: ['platform-admin', 'authz'] }),
    ])
    notify({ kind: 'success', title: 'Engine access updated' })
  }
  function governance(slot: 'owner' | 'delegate') {
    if (!data) return null
    const person = data[slot],
      owner = slot === 'owner'
    const allowed =
      manual &&
      !data.manualAccessReason &&
      (admin || (owner ? caps.canTransferOwnership && !!person : caps.canManageDelegate))
    return (
      <article>
        <h3>{owner ? 'Accountable owner' : 'Delegate'}</h3>
        <strong>{person?.name || (owner ? 'No owner assigned' : 'No delegate assigned (optional)')}</strong>
        {person?.email && <small>{person.email}</small>}
        {allowed ? (
          <Button kind="ghost" size="sm" onClick={() => setPanel({ kind: slot })}>
            {owner
              ? person
                ? 'Transfer ownership'
                : 'Assign owner'
              : person
                ? 'Manage delegate'
                : 'Assign delegate'}
          </Button>
        ) : (
          <small>
            {data.manualAccessReason ||
              (owner
                ? 'Managed by the engine owner or a platform governance administrator.'
                : 'The engine owner or a platform governance administrator can appoint a delegate.')}
          </small>
        )}
      </article>
    )
  }
  return (
    <PageLayout>
      <div className="eg-engine-access">
        <nav aria-label="Breadcrumb">
          <button className="eg-access-link" onClick={onBack}>
            Engines
          </button>{' '}
          / {engine.name}
        </nav>
        <PageHeader icon={Chip} title="Engine access" subtitle={engine.name} gradient={PAGE_GRADIENTS.blue} />
        <nav aria-label="Engine access sections" className="eg-access-tabs">
          {(Object.keys(tabLabels) as (keyof typeof tabLabels)[]).map((t) => (
            <button key={t} aria-current={tab === t ? 'page' : undefined} onClick={() => setTab(t)}>
              {tabLabels[t]}
            </button>
          ))}
        </nav>
        {manual &&
          !caps.canManageMembers &&
          !data?.canEdit &&
          (caps.canUpdateMemberRoles ||
            caps.canRemoveMembers ||
            caps.canAddMembers ||
            caps.canInviteMembers) && (
            <Button size="sm" kind="tertiary" onClick={() => setPanel({ kind: 'members' })}>
              Manage engine membership
            </Button>
          )}
        {panel?.kind === 'members' && (
          <EngineMembersModal
            open
            engine={engine}
            canManage={caps.canManageMembers}
            {...{
              canViewMembers: caps.canViewMembers,
              canLookupMembers: caps.canLookupMembers,
              canInviteMembers: caps.canInviteMembers,
              canAddMembers: caps.canAddMembers,
              canUpdateMemberRoles: caps.canUpdateMemberRoles,
              canRemoveMembers: caps.canRemoveMembers,
            }}
            onClose={close}
          />
        )}
        {tab === 'pending' ? (
          <EnginePendingAccess engine={engine} scope={scope} caps={caps} manual={manual} />
        ) : query.isLoading ? (
          <InlineLoading description="Loading engine access" />
        ) : query.isError ? (
          <InlineNotification
            kind="error"
            title="Unable to load engine access"
            subtitle={getUiErrorMessage(query.error, 'Engine access is unavailable.')}
            hideCloseButton
          />
        ) : !data ? (
          <p>You need engine member visibility to view this section.</p>
        ) : (
          <>
            {tab === 'people' && (
              <>
                <section className="eg-access-ownership" aria-label="Ownership">
                  {governance('owner')}
                  {governance('delegate')}
                </section>
                {data.manualAccessReason && (
                  <InlineNotification
                    kind="info"
                    title="Access is source-managed"
                    subtitle={data.manualAccessReason}
                    hideCloseButton
                  />
                )}
                {data.canViewDirectory ? (
                  <section aria-label="People with access" className="eg-access-directory">
                    <div className="eg-access-toolbar">
                      <h2>
                        People with access{' '}
                        <Tag type="gray" size="sm">
                          {identities.length}
                        </Tag>
                      </h2>
                      <Search
                        size="md"
                        labelText="Search names, emails or roles"
                        placeholder="Search names, emails or roles"
                        value={term}
                        onChange={(e) => setTerm(e.target.value)}
                      />
                      <Select
                        id="directory-type"
                        size="md"
                        labelText="Identity type"
                        hideLabel
                        value={type}
                        onChange={(e) => setType(e.target.value)}
                      >
                        <SelectItem value="all" text="All identities" />
                        {Object.entries(identityNames).map(([v, n]) => (
                          <SelectItem key={v} value={v} text={n} />
                        ))}
                      </Select>
                      <Button size="md" kind="ghost" onClick={() => setPanel({ kind: 'compare' })}>
                        Compare roles
                      </Button>
                      {canCheck && (
                        <Button size="md" kind="tertiary" onClick={() => setPanel({ kind: 'check' })}>
                          Check access
                        </Button>
                      )}
                      {data.canEdit && manual && (
                        <Button size="md" onClick={() => setPanel({ kind: 'assign' })}>
                          Assign access
                        </Button>
                      )}
                    </div>
                    <table className="eg-access-people">
                      <thead>
                        <tr>
                          <th>Identity</th>
                          <th>Roles on this engine</th>
                          <th>Granted through</th>
                          <th>Actions</th>
                        </tr>
                      </thead>
                      <tbody>
                        {visible.map((p) => {
                          const roles = [...new Set(p.paths.map((v) => v.grant.roleId))]
                          const sources = (id: string) =>
                            [...new Set(p.paths.filter((v) => v.grant.roleId === id).map(sourceLabel))].join(
                              ' + ',
                            )
                          const editable =
                            manual &&
                            data.canEdit &&
                            p.paths.some((path) => !path.group && path.grant.editable)
                          return (
                            <tr key={p.type + p.id}>
                              <td>
                                <button
                                  className="eg-access-name"
                                  onClick={() => setPanel({ kind: 'details', person: p })}
                                >
                                  {p.name}
                                </button>
                                <small>{p.email || identityNames[p.type]}</small>
                              </td>
                              <td>
                                {roles.map((id) => (
                                  <div key={id}>
                                    <Tag type="blue" size="sm">
                                      {p.paths.find((v) => v.grant.roleId === id)?.grant.roleName || id}
                                    </Tag>
                                    <small className="eg-access-mobile-source">{sources(id)}</small>
                                  </div>
                                ))}
                              </td>
                              <td>
                                {roles.map((id) => (
                                  <div key={id}>{sources(id)}</div>
                                ))}
                              </td>
                              <td>
                                <button
                                  className="eg-access-link"
                                  onClick={() =>
                                    setPanel({ kind: editable ? 'assign' : 'details', person: p })
                                  }
                                >
                                  {editable ? 'Edit roles' : 'View access'}
                                </button>
                              </td>
                            </tr>
                          )
                        })}
                        {!visible.length && (
                          <tr>
                            <td colSpan={4}>
                              {identities.length
                                ? 'No identities match your search.'
                                : 'No engine assignments to show.'}
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </section>
                ) : (
                  <p>Engine member visibility is required to see people and role assignments.</p>
                )}
              </>
            )}
            {tab === 'roles' &&
              (data.canViewDirectory ? (
                <RoleComparison roles={data.roles} />
              ) : (
                <p>Engine member visibility is required to see role permissions.</p>
              ))}
            {tab === 'activity' && (
              <section>
                <h2>Access activity</h2>
                {data.activity === null ? (
                  <p>Audit viewing permission is required.</p>
                ) : data.activity.length ? (
                  data.activity.map((a) => (
                    <div key={a.id} className="eg-access-line">
                      <span>
                        {activityNames[a.action] || a.action} · {a.actor || 'System'}
                      </span>
                      <time dateTime={new Date(a.at).toISOString()}>{new Date(a.at).toLocaleString()}</time>
                    </div>
                  ))
                ) : (
                  <p>No recorded access changes for this engine.</p>
                )}
              </section>
            )}
          </>
        )}
        {data && panel?.kind === 'assign' && (
          <EngineAccessEditor
            engineId={engine.id}
            name={engine.name}
            scope={scope}
            data={data}
            initial={panel.person}
            onClose={close}
            onSaved={saved}
          />
        )}
        {data && panel?.kind === 'compare' && (
          <Modal
            open
            passiveModal
            size="lg"
            modalHeading="Compare roles"
            modalLabel={engine.name}
            onRequestClose={close}
          >
            <RoleComparison roles={data.roles} />
          </Modal>
        )}
        {data && panel?.kind === 'check' && (
          <CheckEngineAccess
            engine={engine}
            data={data}
            scope={scope}
            initial={panel.person}
            onClose={close}
          />
        )}
        {data && (panel?.kind === 'owner' || panel?.kind === 'delegate') && (
          <GovernanceEditor
            slot={panel.kind}
            engine={engine}
            scope={scope}
            data={data}
            admin={admin}
            onClose={close}
            onSaved={saved}
          />
        )}
        {panel?.kind === 'details' && panel.person && (
          <Modal
            open
            passiveModal
            size="md"
            modalLabel={engine.name}
            modalHeading={panel.person.name}
            onRequestClose={close}
          >
            <div className="eg-access-form">
              <p>
                {identityNames[panel.person.type]} · {panel.person.email || panel.person.id}
              </p>
              <h3>How access is granted</h3>
              {panel.person.paths.map((path) => (
                <div key={path.grant.id + path.group}>
                  <b>{path.grant.roleName || path.grant.roleId}</b>
                  <p>{sourceLabel(path)}</p>
                  <p>{sourceGuidance(path)}</p>
                  {path.grant.expiresAt && (
                    <small>Expires {new Date(path.grant.expiresAt).toLocaleString()}</small>
                  )}
                </div>
              ))}
              {canCheck && panel.person.type === 'user' && (
                <Button
                  size="sm"
                  kind="tertiary"
                  onClick={() => setPanel({ kind: 'check', person: panel.person })}
                >
                  Check access
                </Button>
              )}
              {data?.canEdit && manual && (
                <Button
                  size="sm"
                  kind="secondary"
                  onClick={() => setPanel({ kind: 'assign', person: panel.person })}
                >
                  Edit direct roles
                </Button>
              )}
            </div>
          </Modal>
        )}
      </div>
    </PageLayout>
  )
}
