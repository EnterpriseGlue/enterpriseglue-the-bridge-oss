import React from 'react'
import { Button, InlineNotification, Modal, Select, SelectItem, TextArea, TextInput } from '@carbon/react'
import { useMutation, useQuery } from '@tanstack/react-query'
import type { EngineAccessDirectory } from '@enterpriseglue/shared/schemas/platform-admin/authz.js'
import { platformAdminApi } from '../../../../api/platform-admin/admin'
import { apiClient } from '../../../../shared/api/client'
import { getUiErrorMessage } from '../../../../shared/api/apiErrorUtils'
import { useEvaluateAccess } from '../../../platform-admin/hooks/useAuthzApi'
import { PrincipalChooser } from './EngineAccessEditor'
import { capabilityLabel, type Identity } from './engineAccessPresentation'
import {
  approveEngineAccessRequest,
  assignEngineDelegate,
  denyEngineAccessRequest,
  getEngineAccessRequests,
  getEngineMembers,
  reissueManualEngineInvitation,
} from '../api/engines'
import EngineMembersModal from './EngineMembersModal'
import type { EngineActionPermissions } from '../EnginesPage'
import InvitationRevealPanel from '../../../../shared/components/InvitationRevealPanel'
import type { InvitationRevealData } from '../../../../shared/utils/invitationFlow'

export function GovernanceEditor({
  slot,
  engine,
  scope,
  data,
  admin,
  onClose,
  onSaved,
}: {
  slot: 'owner' | 'delegate'
  engine: { id: string; name: string }
  scope: string
  data: EngineAccessDirectory
  admin: boolean
  onClose: () => void
  onSaved: () => Promise<void>
}) {
  const [who, setWho] = React.useState<Identity | null>(null)
  const [remove, setRemove] = React.useState(false),
    [review, setReview] = React.useState(false)
  const [reason, setReason] = React.useState('')
  const [appointments] = React.useState({ owner: data.owner, delegate: data.delegate })
  const existing = appointments[slot]
  const title =
    slot === 'owner'
      ? existing
        ? 'Transfer ownership'
        : 'Assign owner'
      : existing
        ? 'Manage delegate'
        : 'Assign delegate'
  const mutation = useMutation({
    mutationFn: async () => {
      const id = encodeURIComponent(engine.id)
      const expected = {
        ownerId: appointments.owner?.id || null,
        delegateId: appointments.delegate?.id || null,
      }
      if (admin && slot === 'owner')
        await platformAdminApi.assignEngineOwner(engine.id, {
          userId: who!.id,
          reason: reason.trim(),
          expected,
        })
      else if (admin)
        await platformAdminApi.assignEngineDelegate(engine.id, {
          userId: remove ? null : who!.id,
          reason: reason.trim(),
          expected,
        })
      else if (slot === 'owner')
        await apiClient.post('/engines-api/engines/' + id + '/transfer-ownership', {
          newOwnerEmail: who!.email,
          reason: reason.trim(),
          expected,
        })
      else await assignEngineDelegate(engine.id, remove ? null : who!.email!, reason.trim(), expected)
    },
    onSuccess: async () => {
      await onSaved()
      onClose()
    },
  })
  const valid =
    reason.trim() &&
    (remove || (who && who.id !== existing?.id && (slot === 'owner' || who.id !== data.owner?.id)))
  return (
    <Modal
      open
      size="sm"
      modalLabel={engine.name}
      modalHeading={review ? 'Review ownership change' : title}
      primaryButtonText={review ? 'Confirm change' : 'Review change'}
      secondaryButtonText={review ? 'Back' : 'Cancel'}
      primaryButtonDisabled={!valid || mutation.isPending}
      onSecondarySubmit={() => {
        if (!mutation.isPending) {
          if (review) setReview(false)
          else onClose()
        }
      }}
      onRequestClose={() => !mutation.isPending && onClose()}
      onRequestSubmit={() => (review ? mutation.mutate() : setReview(true))}
    >
      <div className="eg-access-form">
        <p>
          Current {slot}: {existing?.name || 'Unassigned'}
        </p>
        {review ? (
          <>
            <p>
              New {slot}: {remove ? 'Unassigned' : who?.name}
            </p>
            <p>Reason: {reason}</p>
          </>
        ) : (
          <>
            {slot === 'delegate' && existing && (
              <Select
                id="delegate-operation"
                labelText="Change"
                value={remove ? 'remove' : 'assign'}
                onChange={(e) => setRemove(e.target.value === 'remove')}
              >
                <SelectItem value="assign" text="Assign another delegate" />
                <SelectItem value="remove" text="Remove the delegate" />
              </Select>
            )}
            {!remove && (
              <PrincipalChooser
                type="user"
                engineId={engine.id}
                initial={who}
                scope={scope}
                onSelect={setWho}
              />
            )}
            <TextArea
              id="governance-reason"
              labelText="Reason for this change"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          </>
        )}
        {slot === 'owner' && appointments.delegate && (
          <InlineNotification
            kind="warning"
            title="The delegate appointment will end"
            subtitle={appointments.delegate.name + ' will lose this appointment when ownership changes.'}
            hideCloseButton
          />
        )}
        {mutation.isError && (
          <p role="alert">{getUiErrorMessage(mutation.error, 'Ownership change failed.')}</p>
        )}
      </div>
    </Modal>
  )
}

export function CheckEngineAccess({
  engine,
  data,
  initial,
  scope,
  onClose,
}: {
  engine: { id: string; name: string }
  data: EngineAccessDirectory
  initial?: Identity
  scope: string
  onClose: () => void
}) {
  const [who, setWho] = React.useState<Identity | null>(initial || null),
    [permission, setPermission] = React.useState('')
  const [kind, setKind] = React.useState('engine'),
    [key, setKey] = React.useState(''),
    [tenant, setTenant] = React.useState('')
  const check = useEvaluateAccess()
  const permissions = [...new Set(data.roles.flatMap((r) => r.permissions))].sort()
  return (
    <Modal
      open
      size="sm"
      modalLabel={engine.name}
      modalHeading="Check access"
      primaryButtonText="Check access"
      secondaryButtonText="Close"
      primaryButtonDisabled={!who || !permission || (kind !== 'engine' && !key.trim()) || check.isPending}
      onRequestClose={onClose}
      onSecondarySubmit={onClose}
      onRequestSubmit={() =>
        check.mutate({
          userId: who!.id,
          permission,
          ...(kind === 'engine'
            ? { resourceType: 'engine', resourceId: engine.id }
            : {
                resourceType: 'engine_runtime_resource',
                runtimeResource: {
                  engineId: engine.id,
                  resourceKind: kind as 'process_definition' | 'decision_definition',
                  resourceKey: key.trim(),
                  runtimeTenantId: tenant.trim() || undefined,
                },
              }),
        })
      }
    >
      <div className="eg-access-form">
        {initial ? (
          <p>{initial.name}</p>
        ) : (
          <PrincipalChooser
            type="user"
            engineId={engine.id}
            initial={who}
            scope={scope}
            onSelect={(id) => {
              setWho(id)
              check.reset()
            }}
          />
        )}
        <Select
          id="check-permission"
          labelText="Capability"
          value={permission}
          onChange={(e) => {
            setPermission(e.target.value)
            check.reset()
          }}
        >
          <SelectItem value="" text="Select a capability" />
          {permissions.map((p) => (
            <SelectItem key={p} value={p} text={capabilityLabel(p)} />
          ))}
        </Select>
        <Select
          id="check-scope"
          labelText="Check on"
          value={kind}
          onChange={(e) => {
            setKind(e.target.value)
            check.reset()
          }}
        >
          <SelectItem value="engine" text="Whole engine" />
          <SelectItem value="process_definition" text="Process definition" />
          <SelectItem value="decision_definition" text="Decision definition" />
        </Select>
        {kind !== 'engine' && (
          <>
            <TextInput
              id="check-key"
              labelText="Definition key"
              value={key}
              onChange={(e) => {
                setKey(e.target.value)
                check.reset()
              }}
            />
            <TextInput
              id="check-tenant"
              labelText="Runtime tenant (optional)"
              value={tenant}
              onChange={(e) => {
                setTenant(e.target.value)
                check.reset()
              }}
            />
          </>
        )}
        {check.data && (
          <InlineNotification
            kind={check.data.allowed ? 'success' : 'warning'}
            title={check.data.allowed ? 'Allowed' : 'Denied'}
            subtitle={check.data.reason}
            hideCloseButton
          />
        )}
        {check.isError && <p role="alert">{getUiErrorMessage(check.error, 'Unable to verify access.')}</p>}
      </div>
    </Modal>
  )
}

export function EnginePendingAccess({
  engine,
  caps,
  scope,
  manual,
}: {
  engine: { id: string; name: string }
  caps: EngineActionPermissions
  scope: string
  manual: boolean
}) {
  const [inviting, setInviting] = React.useState(false),
    [reveal, setReveal] = React.useState<InvitationRevealData | null>(null)
  const invites = useQuery({
    queryKey: ['engine-invitations', scope, engine.id],
    enabled: caps.canViewMembers,
    queryFn: () => getEngineMembers(engine.id),
  })
  const requests = useQuery({
    queryKey: ['engine-project-requests', scope, engine.id],
    enabled: caps.canViewProjectAccess,
    queryFn: () => getEngineAccessRequests(engine.id),
  })
  const change = useMutation({
    mutationFn: async ({
      id,
      kind,
      email,
    }: {
      id: string
      kind: 'approve' | 'deny' | 'reissue'
      email?: string
    }) => {
      if (kind === 'reissue') {
        const result = await reissueManualEngineInvitation(engine.id, id)
        if (!result.inviteUrl || !result.oneTimePassword)
          throw new Error('The invitation response was incomplete.')
        setReveal({ email: email!, inviteUrl: result.inviteUrl, oneTimePassword: result.oneTimePassword })
        await invites.refetch()
      } else {
        await (kind === 'approve' ? approveEngineAccessRequest : denyEngineAccessRequest)(engine.id, id)
        await requests.refetch()
      }
    },
  })
  return (
    <div className="eg-access-form">
      {!caps.canViewMembers && (
        <section>
          <h2>Invitations</h2>
          <p>Engine member visibility is required to view invitations.</p>
        </section>
      )}
      {!caps.canViewProjectAccess && (
        <section>
          <h2>Project access requests</h2>
          <p>Project request visibility is required to view requests for this engine.</p>
        </section>
      )}
      {caps.canViewMembers && (
        <section>
          <h2>Invitations</h2>
          {manual && caps.canLookupMembers && caps.canInviteMembers && (
            <Button size="sm" onClick={() => setInviting(true)}>
              Invite user
            </Button>
          )}
          {invites.isLoading ? (
            <p>Loading invitations…</p>
          ) : invites.isError ? (
            <p role="alert">Invitations could not be loaded.</p>
          ) : (
            !invites.data?.pendingInvites.length && <p>No pending invitations.</p>
          )}
          {invites.data?.pendingInvites.map((i) => (
            <div className="eg-access-line" key={i.invitationId}>
              <span>
                {i.email} · {i.role} · {i.status}
              </span>
              {manual &&
                caps.canInviteMembers &&
                i.deliveryMethod === 'manual' &&
                i.status !== 'onboarding' && (
                  <Button
                    size="sm"
                    kind="ghost"
                    disabled={change.isPending}
                    onClick={() => change.mutate({ id: i.invitationId, kind: 'reissue', email: i.email })}
                  >
                    Reissue invitation
                  </Button>
                )}
            </div>
          ))}
        </section>
      )}
      {caps.canViewProjectAccess && (
        <section>
          <h2>Project access requests</h2>
          {requests.isLoading ? (
            <p>Loading requests…</p>
          ) : requests.isError ? (
            <p role="alert">Requests could not be loaded.</p>
          ) : (
            !requests.data?.length && <p>No pending requests.</p>
          )}
          {requests.data?.map((r) => (
            <div key={r.id} className="eg-access-line">
              <span>
                Project {r.projectId} · {r.status}
              </span>
              {r.status === 'pending' && (
                <div>
                  {caps.canApproveProjectAccess && (
                    <Button
                      size="sm"
                      disabled={change.isPending}
                      onClick={() => change.mutate({ id: r.id, kind: 'approve' })}
                    >
                      Approve
                    </Button>
                  )}
                  {caps.canDenyProjectAccess && (
                    <Button
                      size="sm"
                      kind="secondary"
                      disabled={change.isPending}
                      onClick={() => change.mutate({ id: r.id, kind: 'deny' })}
                    >
                      Deny
                    </Button>
                  )}
                </div>
              )}
            </div>
          ))}
        </section>
      )}
      {inviting && (
        <EngineMembersModal
          open
          inviteOnly
          engine={engine}
          canManage={caps.canManageMembers}
          canViewMembers={caps.canViewMembers}
          canLookupMembers={caps.canLookupMembers}
          canInviteMembers={caps.canInviteMembers}
          onClose={() => {
            setInviting(false)
            void invites.refetch()
          }}
        />
      )}
      {reveal && (
        <Modal open passiveModal modalHeading="Invitation ready" onRequestClose={() => setReveal(null)}>
          <InvitationRevealPanel data={reveal} />
        </Modal>
      )}
      {change.isError && (
        <p role="alert">{getUiErrorMessage(change.error, 'Unable to complete this change.')}</p>
      )}
    </div>
  )
}
