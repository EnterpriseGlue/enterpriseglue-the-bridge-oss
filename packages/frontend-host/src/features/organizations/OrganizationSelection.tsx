import { useEffect, useRef, useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { parseApiError } from '../../shared/api/apiErrorUtils'
import { apiClient } from '../../shared/api/client'
import { Button, InlineNotification, Link, SkeletonText, Stack } from '@carbon/react'
import { Link as RouterLink, useLocation, useNavigate } from 'react-router-dom'
import { useAuth } from '../../shared/hooks/useAuth'
import PublicAuthShell from '../../shared/components/PublicAuthShell'
import { OrganizationList } from './OrganizationList'
import { useOrganizationSession, type OrganizationMembership } from './OrganizationSession'
import { safeOrganizationDestination, tenantSlugForPath } from './organizationPaths'

type SelectionState = { destination?: string; switchOrganization?: boolean }

import { accountEntry } from '../../enterprise/accountEntry';
import { methodPresentation } from '../../enterprise/accountPanels';
export function OrganizationSelection({ onboardingPath }: { onboardingPath?: string }) {
  const { user, logout, hasPlatformPermission, organizationChangedInAnotherTab } = useAuth()
  const { memberships, lastOrganization, openOrganization, transitioning } = useOrganizationSession()
  const navigate = useNavigate()
  const state = useLocation().state as SelectionState | null
  const destination = safeOrganizationDestination(state?.destination)
  const destinationSlug = destination ? tenantSlugForPath(destination) : undefined
  const membership = memberships.data?.find((item) => item.tenantSlug === destinationSlug)
  const checkingDestination = Boolean(destinationSlug && memberships.isFetching)
  const noAccess = Boolean(destinationSlug && !checkingDestination && !memberships.isError && memberships.data && !membership)
  const [error, setError] = useState('')
  const attempted = useRef(false)
  const canCreate = Boolean(onboardingPath && hasPlatformPermission('platform:tenants:self-create'))
  type Option = { name: string; tenantSlug: string; autoAcceptMembers: boolean; pending: boolean }
  const eligible = useQuery({ queryKey: ['work-domain-organizations', user?.id],
    queryFn: () => apiClient.get<Option[]>('/api/auth/work-domain-organizations'),
    enabled: Boolean(user?.id && onboardingPath), retry: false })
  const join = useMutation({
    mutationFn: (option: Option & { automatic?: boolean }) => apiClient.post<{ state: 'accepted' | 'pending' }>('/api/auth/work-domain-organizations', { tenantSlug: option.tenantSlug, automatic: option.automatic }),
    onSuccess: async () => { await Promise.all([eligible.refetch(), memberships.refetch()]) },
    onError: (cause: unknown, option) => {
      if (parseApiError(cause).payload?.code === 'TENANT_COMPANY_SSO_REQUIRED') navigate('/t/' + encodeURIComponent(option.tenantSlug) + '/login')
      else setError('Could not complete the membership request. Check your organizations before trying again.')
    },
  })
  const options = Array.isArray(eligible.data) ? eligible.data : []
  const checkingDomain = Boolean(user?.id && onboardingPath && eligible.isPending)
  // A domain suggestion disappears as soon as the join commits. Wait for the
  // separate membership read before treating an empty list as a new account.
  const joining = join.isPending || (join.isSuccess && memberships.isFetching)
  const waitingForMembership = join.data?.state === 'accepted' && !joining &&
    !memberships.data?.some(item => item.tenantSlug === join.variables?.tenantSlug)
  const emptyDestination = noAccess || options.length || checkingDomain || eligible.isError ||
    memberships.isFetching || !join.isIdle ? undefined
    : canCreate ? onboardingPath : hasPlatformPermission('platform:tenants:view') ? '/admin/tenants' : undefined
  const active = memberships.data?.filter((item) => item.tenantStatus === 'active') ?? []
  const matches = active.filter(item => item.verifiedDomain)
  const promptForSelection = onboardingPath && methodPresentation()?.chooseBetweenMemberships && active.length > 1
  const knownOrganization = !joining && !organizationChangedInAnotherTab && !state?.switchOrganization && !noAccess
    ? membership ?? (!destinationSlug && !promptForSelection ? (active.find((item) => item.tenantId === user?.session?.tenant.id)
      ?? (matches.length === 1 ? matches[0] : undefined)
      ?? (memberships.data?.length === 1 ? active[0] : undefined)) : undefined)
    : undefined
  const autoAttempt = useRef<string | null>(null)
  useEffect(() => {
    const option = options.length === 1 ? options[0] : undefined
    if (!join.isIdle || memberships.isFetching || !option || !option.autoAcceptMembers || option.pending || !memberships.data || memberships.data.length || destination || noAccess || state?.switchOrganization) return
    const key = user?.id + '/' + option.tenantSlug
    if (autoAttempt.current === key) return
    autoAttempt.current = key
    join.mutate({ ...option, automatic: true })
  }, [options, memberships.data, memberships.isFetching, destination, noAccess, state?.switchOrganization, user?.id, join])
  const choosingKnown = knownOrganization?.tenantStatus === 'active'
  const lastActive = active.find((item) => item.tenantId === lastOrganization)
  const preloadSlug = !choosingKnown ? lastActive?.tenantSlug : undefined

  useEffect(() => {
    if (!preloadSlug) return
    // The workspace HTML and placement route are safe to warm before
    // selection. Private workspace data still requires a tenant session.
    const preload = document.createElement('link')
    preload.rel = 'prefetch'
    preload.href = `/t/${encodeURIComponent(preloadSlug)}/`
    document.head.append(preload)
    return () => { preload.remove() }
  }, [preloadSlug])

  useEffect(() => {
    if (!memberships.data || checkingDestination || memberships.isError || attempted.current) return
    if (!memberships.data.length && emptyDestination) {
      attempted.current = true
      navigate(emptyDestination, { replace: true, state: { organizationAccessDenied: noAccess } })
      return
    }
    if (!choosingKnown || !knownOrganization) return
    attempted.current = true
    void openOrganization(knownOrganization, destination).catch(() =>
      setError('Could not open this organization. Try again or choose another organization.'),
    )
  }, [checkingDestination, choosingKnown, destination, emptyDestination, knownOrganization, memberships.data, memberships.isError, navigate, noAccess, openOrganization])

  function choose(organization: OrganizationMembership) {
    setError('')
    void openOrganization(organization, destination).catch(() =>
      setError('Could not open this organization. Try again or choose another organization.'),
    )
  }

  const loading = memberships.isPending || checkingDestination || (!memberships.isError && (
    ((checkingDomain || joining) && memberships.data?.length === 0) || (!error && !noAccess && (choosingKnown || Boolean(emptyDestination && memberships.data?.length === 0)))
  ))

  return (
    <PublicAuthShell title="Choose an organization" layout="grid" panelSize="wide">
      {loading ? <div role="status" aria-label="Finding your organization"><SkeletonText paragraph lineCount={4} /></div>
        : <Stack gap={5} className="eg-organization-picker">
          {user && <p className="cds--type-body-01">{user.email}</p>}
          {organizationChangedInAnotherTab && <InlineNotification kind="info" lowContrast hideCloseButton title="Your organization changed in another tab. Choose an organization to continue." />}
          {noAccess && <InlineNotification kind="error" lowContrast hideCloseButton title="You don’t have access to that organization"
            subtitle="Check that you signed in with the invited email address. Ask a member of the team for an invitation or choose an organization below." />}
          {membership && membership.tenantStatus !== 'active' && <InlineNotification kind="warning" lowContrast hideCloseButton title="This organization is currently unavailable" />}
          {error && <InlineNotification kind="error" lowContrast hideCloseButton title={error} />}
          {memberships.isError && <>
            <InlineNotification kind="error" lowContrast hideCloseButton title="Could not load your organizations" />
            <Button kind="secondary" onClick={() => { void memberships.refetch() }}>Retry</Button>
          </>}
          {!memberships.isError && <OrganizationList
            memberships={memberships.data ?? []} lastOrganization={lastOrganization} onChoose={choose} busy={transitioning}
          />}
          {options.map(option => <div key={option.tenantSlug}>
            <p>{option.name}</p>
            {option.pending ? <p role="status">Membership requested</p> : <Button kind="secondary" disabled={join.isPending}
              onClick={() => join.mutate(option)}>{option.autoAcceptMembers ? 'Join ' : 'Request to join '}{option.name}</Button>}
          </div>)}
          {waitingForMembership && !memberships.isError && <div>
            <p role="status">You’ve joined. Your organization hasn’t appeared yet.</p>
            <Button kind="secondary" onClick={() => void memberships.refetch()}>Refresh organizations</Button>
          </div>}
          {eligible.isError && <Button kind="ghost" onClick={() => void eligible.refetch()}>Check work-email organizations again</Button>}
          <div className="eg-organization-picker-actions">
            {accountEntry() && canCreate && onboardingPath && <Link as={RouterLink} to={onboardingPath + '?new=1'}>{accountEntry()?.requestLabel}</Link>}
            <Button kind="ghost" size="sm" type="button" onClick={() => {
              void logout().then(() => navigate('/login', { replace: true })).catch(() => setError('Could not sign out. Try again.'))
            }}>Sign out</Button>
          </div>
        </Stack>}
    </PublicAuthShell>
  )
}
