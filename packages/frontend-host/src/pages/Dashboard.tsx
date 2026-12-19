import React from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { safeRelativePath, sanitizePathParam } from '../shared/utils/sanitize'
import { useQuery } from '@tanstack/react-query'
import {
  Button,
  ClickableTile,
  InlineNotification,
  SkeletonText,
  StructuredListBody,
  StructuredListCell,
  StructuredListHead,
  StructuredListRow,
  StructuredListWrapper,
  Tile,
} from '@carbon/react'
import { UserAvatar, Document, FolderOpen, Chip, Activity, ArrowRight, FlowModeler, Table, Warning } from '@carbon/icons-react'
import { apiClient } from '../shared/api/client'
import { configuredDocumentationOrigin } from '../utils/documentationAccess'
import { fetchList } from '../shared/api/fetchList';
import { engineDisplayName, EngineSelector, useEngineSelection } from '../components/EngineSelector'
import { useAuth } from '../shared/hooks/useAuth'
import { AccountPanel } from '../enterprise/accountPanels'
import { canReadDashboard, dashboardContextQuery, dashboardStatsQuery } from '../features/dashboard/dashboardQueries'
import { hasAssignedEngineAccess, hasEnginesUiAccess, hasMissionControlUiAccess, hasStarbaseUiAccess, PlatformPermission } from '../shared/auth/permissions'
import { getTenancyCapabilities } from '../services/tenancy'
import { evaluateActionSnapshot } from '../shared/auth/guards'
import type { ProjectOverviewProject } from '@enterpriseglue/shared/schemas/starbase/project.js'
import { PageHeader, PageLayout, PAGE_GRADIENTS } from '../shared/components/PageLayout'

import { elapsed, filePath, readableEngine, useRecentFiles, workScope } from '../features/dashboard/workHistory'
import { getEngineEnvironmentTags } from '../features/mission-control/engines/api/engines'
import { engineActivity, openProcesses } from '../features/dashboard/engineActivity'
import { ProcessMetricsPanel } from '../features/dashboard/ProcessMetricsPanel'
import { DeploymentChanges } from '../features/dashboard/DeploymentChanges'
import { withEngineContext } from '../features/mission-control/shared/engineContext'

type DashboardBarTone = 'blue' | 'purple' | 'orange' | 'green' | 'red' | 'gray'
type DashboardBarDatum = { label: string; value: number; tone: DashboardBarTone }

function AccessibleBarChart({
  id,
  title,
  data,
  totalLabel,
}: {
  id: string
  title: string
  data: DashboardBarDatum[]
  totalLabel?: string
}) {
  const max = Math.max(...data.map((item) => item.value), 1)
  return (
    <section className="eg-dashboard-chart" aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`}>{title}</h2>
      <div className="eg-dashboard-chart__plot" role="list" aria-label={`${title} values`}>
        {data.map((item) => {
          const percentage = (item.value / max) * 100
          return (
            <div key={item.label} className="eg-dashboard-chart__row" role="listitem">
              <div className="eg-dashboard-chart__label">
                <span>{item.label}</span>
                <strong>{item.value}</strong>
              </div>
              <div className="eg-dashboard-chart__track" aria-hidden="true">
                <span
                  className={`eg-dashboard-chart__bar eg-dashboard-chart__bar--${item.tone}`}
                  style={{ '--eg-dashboard-bar-size': `${percentage}%` } as React.CSSProperties}
                />
              </div>
            </div>
          )
        })}
      </div>
      {totalLabel ? <p className="eg-dashboard-chart__total">{totalLabel}</p> : null}
      <details className="eg-dashboard-chart__data">
        <summary>View data table</summary>
        <StructuredListWrapper aria-label={`${title} data table`}>
          <StructuredListHead>
            <StructuredListRow head>
              <StructuredListCell head>Category</StructuredListCell>
              <StructuredListCell head>Count</StructuredListCell>
            </StructuredListRow>
          </StructuredListHead>
          <StructuredListBody>
            {data.map((item) => (
              <StructuredListRow key={item.label}>
                <StructuredListCell>{item.label}</StructuredListCell>
                <StructuredListCell>{item.value}</StructuredListCell>
              </StructuredListRow>
            ))}
          </StructuredListBody>
        </StructuredListWrapper>
      </details>
    </section>
  )
}

function DashboardKpi({ label, value, icon: Icon, tone = 'blue', loading = false }: {
  label: string
  value: React.ReactNode
  icon: React.ComponentType<{ size?: number; className?: string }>
  tone?: DashboardBarTone
  loading?: boolean
}) {
  return (
    <div className="eg-dashboard-kpi" aria-busy={loading}>
      <Icon size={24} className={`eg-dashboard-kpi__icon eg-dashboard-kpi__icon--${tone}`} />
      <span className="eg-dashboard-kpi__label">{label}</span>
      {loading
        ? <div className="eg-dashboard-kpi__value"><SkeletonText width="3rem" /></div>
        : <strong className="eg-dashboard-kpi__value">{value}</strong>}
    </div>
  )
}

function DashboardTile({ children, onClick }: { children: React.ReactNode; onClick?: () => void }) {
  return onClick ? (
    <ClickableTile className="eg-dashboard-tile" onClick={onClick}>{children}</ClickableTile>
  ) : (
    <Tile className="eg-dashboard-tile">{children}</Tile>
  )
}

function DashboardUnauthorized() {
  return (
    <PageLayout padding="0" className="eg-dashboard-page">
      <div className="eg-dashboard-content">
        <InlineNotification kind="warning" title="Dashboard unavailable" subtitle="You don’t have permission to view this dashboard." lowContrast hideCloseButton />
      </div>
    </PageLayout>
  )
}

function DashboardError({ onRetry }: { onRetry: () => void }) {
  return (
    <PageLayout padding="0" className="eg-dashboard-page">
      <PageHeader
        icon={Activity}
        title="Dashboard"
        subtitle={getTenancyCapabilities().mode === 'pooled' ? 'Overview of your organization’s activity' : 'Real-time overview of your platform activity'}
        gradient={PAGE_GRADIENTS.blue}
        variant="productive"
      />
      <div className="eg-dashboard-content">
        <div style={{ display: 'grid', gap: 'var(--spacing-3)', justifyItems: 'start' }}>
          <InlineNotification
            kind="error"
            title="Dashboard context could not be loaded"
            subtitle="No dashboard data is shown because its authorization context is unavailable. Try again after checking the platform connection."
            lowContrast
            hideCloseButton
          />
          <Button kind="primary" size="sm" onClick={onRetry}>Retry</Button>
        </div>
      </div>
    </PageLayout>
  )
}

export default function Dashboard() {
  const location = useLocation()
  const navigate = useNavigate()
  const { hasPlatformPermission, permissions, user } = useAuth()
  const canViewDashboard = canReadDashboard(permissions)
  const canAddEngine = evaluateActionSnapshot(permissions, 'engine.inventory.create', { type: 'platform' }).allowed
  const canOpenEngines = hasEnginesUiAccess(permissions)
  const hasEngineAccess = hasAssignedEngineAccess(permissions)
  const showEngineSummary = hasEngineAccess || canAddEngine
  const { engines, selectedEngineId, scope, isResolving, isError: enginesFailed, refetch: retryEngines } = useEngineSelection(canViewDashboard && hasEngineAccess)

  const tenantSlugMatch = location.pathname.match(/^\/t\/([^/]+)(?:\/|$)/)
  const tenantSlug = tenantSlugMatch?.[1] ? sanitizePathParam(decodeURIComponent(tenantSlugMatch[1])) : null
  const tenantPrefix = tenantSlug ? `/t/${encodeURIComponent(tenantSlug)}` : ''
  const toTenantPath = React.useCallback((p: string) => {
    const safe = safeRelativePath(p)
    if (!tenantSlug) return safe
    const combined = `${tenantPrefix}${safe}`
    return safeRelativePath(combined, safe)
  }, [tenantSlug, tenantPrefix])
  const safeNavigate = React.useCallback((path: string, options?: { state?: any; replace?: boolean }) => {
    try {
      const url = new URL(path, window.location.origin)
      if (url.origin !== window.location.origin) return
      navigate(url.pathname + url.search + url.hash, options)
    } catch { /* invalid URL — do not navigate */ }
  }, [navigate])

  const navigateToProcesses = (path: string) => safeNavigate(toTenantPath(path))

  // Fetch dashboard context for role-based visibility
  const contextQuery = useQuery({ ...dashboardContextQuery(scope), enabled: canViewDashboard })
  const ctx = contextQuery.data
  const canViewActiveUsers = Boolean(ctx?.canViewActiveUsers) ||
    hasPlatformPermission(PlatformPermission.USERS_VIEW) ||
    hasPlatformPermission(PlatformPermission.USER_VIEW) ||
    hasPlatformPermission(PlatformPermission.USER_MANAGE)
  const hasRuntime = hasEngineAccess && hasMissionControlUiAccess(permissions)
  const canViewProcessData = hasRuntime && readableEngine(permissions, selectedEngineId)
  const selectedEngineHasScopedRuntimeAccess = canViewProcessData && selectedEngineId && ctx?.runtimeScopedEngineIds?.includes(selectedEngineId)
  const work = workScope(user, permissions, location.pathname)
  const starbase = hasStarbaseUiAccess(permissions)
  const files = useRecentFiles(canViewDashboard && starbase && contextQuery.isSuccess ? work : null, permissions)

  // Fetch dashboard stats
  const statsQuery = useQuery({ ...dashboardStatsQuery(scope), enabled: canViewDashboard })

  // Fetch users
  const usersQuery = useQuery({
    queryKey: ['dashboard-users', scope],
    queryFn: () => fetchList<any>('/api/users'),
    enabled: canViewDashboard && canViewActiveUsers,
  })

  const connectedEngines = engines.length
  const totalUsers = usersQuery.data?.length || 0
  const selected = permissions?.engines?.find(engine => engine.resourceId === selectedEngineId)
  const currentEngine = engines.find(engine => engine.id === selectedEngineId)
  const tags = useQuery({
    queryKey: ['dashboard-environments', scope],
    queryFn: getEngineEnvironmentTags,
    enabled: canViewDashboard && canViewProcessData && !!currentEngine?.environmentTagId && contextQuery.isSuccess,
    staleTime: 60_000, retry: false,
  })
  const environment = tags.isSuccess && currentEngine?.environmentTagId
    ? tags.data.find(tag => tag.id === currentEngine.environmentTagId)?.name : undefined
  const incidentsAllowed = !selected?.actionAvailability?.restrictions?.['engine.runtime.process-instances.incidents.read']
  const diagramAllowed = !selected?.actionAvailability?.restrictions?.['engine.runtime.process-definitions.read']
  const activity = useQuery({
    queryKey: ['dashboard-activity', scope, permissions?.authorizationVersion, selectedEngineId, incidentsAllowed],
    queryFn: () => engineActivity(selectedEngineId!, incidentsAllowed),
    enabled: canViewDashboard && contextQuery.isSuccess && canViewProcessData && !isResolving && !enginesFailed,
    refetchInterval: 60_000, retry: false,
  })
  const live = activity.isSuccess && !enginesFailed && !isResolving ? activity.data : undefined
  const totalProjects = statsQuery.data?.totalProjects || 0
  const needsProject = statsQuery.isSuccess && totalProjects === 0
  const needsEngine = canAddEngine && !isResolving && !enginesFailed && connectedEngines === 0
  const canCreateProject = evaluateActionSnapshot(permissions, 'project.projects.create', { type: 'platform' }).allowed ||
    hasPlatformPermission(PlatformPermission.PROJECT_CREATE)
  const projectDashboard = !showEngineSummary && starbase
  const recentProjects = useQuery({
    queryKey: ['dashboard-projects', scope, permissions?.authorizationVersion],
    queryFn: () => fetchList<ProjectOverviewProject>('/starbase-api/projects'),
    enabled: canViewDashboard && starbase && totalProjects > 0 && !files.length,
    staleTime: 30_000,
    select: projects => [...projects].sort((a, b) => b.createdAt - a.createdAt).slice(0, 3),
  })
  const firstProjectGuide = useQuery({
    queryKey: ['documentation', 'first-project-guide'],
    enabled: Boolean(tenantSlug && needsProject && canCreateProject && getTenancyCapabilities().documentationAccessEnabled),
    retry: false,
    queryFn: async () => {
      const configuration = await apiClient.get<{ documentationOrigin: string }>('/api/auth/documentation/configuration')
      return new URL('/docs/first-project', configuredDocumentationOrigin(configuration.documentationOrigin)).href
    },
  })
  const canManageTenantSettings = evaluateActionSnapshot(permissions, 'tenant.settings.manage', {
    type: 'tenant', id: user?.session?.tenant.id || null,
  }).allowed
  const offerProject = needsProject && canCreateProject
  const offerEngine = needsEngine
  const showDefaultGettingStarted = offerProject || offerEngine

  if (!canViewDashboard) {
    return <DashboardUnauthorized />
  }

  if (contextQuery.isError) {
    return <DashboardError onRetry={() => { void contextQuery.refetch() }} />
  }

  const fileTypes = statsQuery.data?.fileTypes || { bpmn: 0, dmn: 0, form: 0 }
  const totalFiles = statsQuery.data?.totalFiles || 0
  const hasFilesToReport = totalFiles > 0
  const fileChartData = ([
    { label: 'BPMN', value: fileTypes.bpmn, tone: 'blue' },
    { label: 'DMN', value: fileTypes.dmn, tone: 'purple' },
    { label: 'Forms', value: fileTypes.form, tone: 'orange' },
  ] satisfies DashboardBarDatum[]).filter((item) => item.value > 0)
  return (
    <PageLayout padding="0" className={projectDashboard ? 'eg-dashboard-page eg-dashboard-page--projects' : 'eg-dashboard-page'}>
      <PageHeader
        icon={projectDashboard ? FolderOpen : Activity}
        title="Dashboard"
        subtitle={projectDashboard ? 'Your Starbase projects and files' : undefined}
        actions={canCreateProject && statsQuery.isSuccess && totalProjects > 0 && (
          <Button size="sm" kind={files.length ? 'tertiary' : 'primary'} onClick={() => safeNavigate(toTenantPath('/starbase'), { state: { openCreateProject: true } })}>New project</Button>
        )}
        gradient={PAGE_GRADIENTS.blue}
        variant="productive"
      />
      <div className="eg-dashboard-content">
        {statsQuery.isError && (
          <div className="eg-dashboard-recovery">
          <InlineNotification kind="error" title="Project statistics are unavailable" subtitle="Project and file totals could not be loaded. Other available dashboard data is still shown." lowContrast hideCloseButton />
          <Button kind="tertiary" size="sm" disabled={statsQuery.isFetching} onClick={() => { void statsQuery.refetch() }}>Retry project statistics</Button>
          </div>
        )}
        {hasEngineAccess && enginesFailed && (
          <div className="eg-dashboard-recovery">
          <InlineNotification kind="error" title="Engine summary is unavailable" subtitle="Connected engine totals could not be loaded. Other available dashboard data is still shown." lowContrast hideCloseButton />
          <Button kind="tertiary" size="sm" onClick={() => { void retryEngines() }}>Retry engine summary</Button>
          </div>
        )}
        {usersQuery.isError && (
          <div className="eg-dashboard-recovery">
          <InlineNotification kind="warning" title="Active user total is unavailable" subtitle="The user directory could not be loaded for this dashboard view." lowContrast hideCloseButton />
          <Button kind="tertiary" size="sm" disabled={usersQuery.isFetching} onClick={() => { void usersQuery.refetch() }}>Retry user total</Button>
          </div>
        )}
      {(showDefaultGettingStarted || (tenantSlug && statsQuery.isSuccess)) && (
        <AccountPanel
          name="workspace"
          props={{
            tenantSlug,
            needsProject,
            needsEngine,
            accountId: user?.id,
            tenantId: user?.session?.tenant.id,
            firstName: user?.firstName,
            projectCount: statsQuery.isSuccess ? totalProjects : undefined,
            diagramCount: statsQuery.isSuccess ? fileTypes.bpmn : undefined,
            guideUrl: firstProjectGuide.data,
            openProjects: () => safeNavigate(toTenantPath('/starbase')),
            canCreateProject,
            canConnectProject: evaluateActionSnapshot(permissions, 'project.create.git.create', { type: 'platform' }).allowed,
            canManageTenantSettings,
            openCreateProject: (connectToGit = false) => safeNavigate(toTenantPath('/starbase'), {
              state: { openCreateProject: true, connectToGit },
            }),
          }}
          fallback={showDefaultGettingStarted && (
            <Tile className="eg-dashboard-get-started">
              <div className="eg-dashboard-get-started__content">
                <div>
                  <h2>Get started</h2>
                  <p>
                    {offerProject && offerEngine
                      ? 'Create a project to organize your processes, then add an engine to run them.'
                      : offerProject ? 'Create your first project to organize your processes and decisions.'
                        : 'Add an engine to run and monitor your processes.'}
                  </p>
                </div>
                <div className="eg-dashboard-get-started__actions">
                  {offerProject && (
                    <Button
                      kind="primary"
                      size="sm"
                      onClick={() => safeNavigate(toTenantPath('/starbase'), { state: { openCreateProject: true } })}
                    >
                      Create project
                    </Button>
                  )}
                  {offerProject && firstProjectGuide.data && (
                    <Button as="a" href={firstProjectGuide.data} target="_blank" rel="noopener noreferrer" kind="ghost" size="sm">
                      Read the first-project guide
                    </Button>
                  )}
                  {offerEngine && (
                    <Button
                      kind="secondary"
                      size="sm"
                      onClick={() => safeNavigate(toTenantPath('/engines'), { state: { openNewEngine: true } })}
                    >
                      Add engine
                    </Button>
                  )}
                  {connectedEngines > 0 && !canViewProcessData && (
                    <Button kind="tertiary" size="sm" onClick={() => safeNavigate(toTenantPath('/engines'))}>
                      Request access
                    </Button>
                  )}
                </div>
              </div>
            </Tile>
          )}
        />
      )}

      {selectedEngineHasScopedRuntimeAccess && (
        <InlineNotification
          kind="info"
          lowContrast
          hideCloseButton
          title="Showing the processes you can access"
          subtitle="Your dashboard includes activity for the processes shared with you on this engine."
        />
      )}


      <div className="eg-work-grid">
        {starbase && totalProjects > 0 && (
          <Tile className="eg-work-panel">
            <header><h2>{files.length ? 'Continue working' : 'Recent projects'}</h2>
              {files.length > 0 && <span>Last opened</span>}
            </header>
            {files.length ? files.map((file, index) => (
              <button type="button" key={file.id} className="eg-work-row"
                onClick={() => safeNavigate(toTenantPath(filePath(file.id)), { state: { resumeWork: true } })}>
                {file.type === 'bpmn' ? <FlowModeler size={22} aria-hidden /> : file.type === 'dmn'
                  ? <Table size={22} aria-hidden /> : <Document size={22} aria-hidden />}
                <span>{file.name}<small>{file.selection || file.projectName || file.type.toUpperCase()} · {elapsed(file.opened)}</small></span>
                <strong className={index === 0 ? 'eg-resume' : undefined}>
                  {index === 0 ? 'Resume' : 'Open'} <ArrowRight size={18} aria-hidden />
                </strong>
              </button>
            )) : recentProjects.isLoading ? <SkeletonText paragraph lineCount={3} /> : recentProjects.isError ? (
              <Button kind="ghost" size="sm" onClick={() => void recentProjects.refetch()}>Retry projects</Button>
            ) : recentProjects.data?.map(project => (
              <button type="button" className="eg-work-row" key={project.id}
                onClick={() => safeNavigate(toTenantPath('/starbase/project/' + encodeURIComponent(project.id)), { state: { name: project.name } })}>
                <FolderOpen size={22} aria-hidden /><span>{project.name}</span>
                <strong>Open <ArrowRight size={18} aria-hidden /></strong>
              </button>
            ))}
            <footer>
              <Button kind="ghost" size="sm" onClick={() => safeNavigate(toTenantPath('/starbase'))}>View all projects</Button>
            </footer>
          </Tile>
        )}
        {hasRuntime && !enginesFailed && (
          <Tile className="eg-work-panel eg-dashboard-controls">
            <header role="group" aria-label="Process activity filters">
              {engines.length === 1 && currentEngine ? <h2>{engineDisplayName(currentEngine)}</h2> : <>
                <h2 className="cds--visually-hidden">Engine activity</h2>
                <EngineSelector size="sm" label="Engine" enabled={canViewDashboard} />
              </>}
              {environment && <span className="eg-work-environment">{environment}</span>}
            </header>
            {isResolving || activity.isLoading || contextQuery.isLoading ? <div aria-busy="true" aria-label="Loading engine activity"><SkeletonText paragraph lineCount={3} /></div> :
              !canViewProcessData || !selectedEngineId ? <p>Choose an engine with process access.</p> :
              !live ? <>
                <InlineNotification kind="warning" title="Engine activity is unavailable" lowContrast hideCloseButton />
                <Button kind="ghost" size="sm" onClick={() => void activity.refetch()}>Retry engine activity</Button>
              </> : <>
                <div className="eg-engine-overview">
                  <div className="eg-work-status" aria-live="polite">
                    <button type="button" onClick={() => openProcesses(navigateToProcesses, selectedEngineId, 'running')}>
                      <strong>{live.running}</strong> Running now
                    </button>
                    <button type="button" onClick={() => openProcesses(navigateToProcesses, selectedEngineId, 'incidents',
                      { group: incidentsAllowed && diagramAllowed ? live.groups[0] : undefined })}>
                      <strong className={live.affected ? 'eg-metrics-alert' : undefined}>{live.affected}</strong> With incidents
                    </button>
                  </div>
                </div>
                {live.unavailable && <p role="status">Incident groups are unavailable.</p>}
                {live.groups.map(group => {
                  const definition = group.process + ' v' + group.version
                  return <button key={group.id} className="eg-work-row" type="button" onClick={() =>
                    openProcesses(navigateToProcesses, selectedEngineId, 'incidents', { group: diagramAllowed ? group : undefined })}>
                    <Warning size={22} aria-hidden className="eg-work-warning" />
                    <span>{group.activity || definition}
                      <small>{group.affected} affected {group.affected === 1 ? 'instance' : 'instances'}
                        {group.oldest != null && <> · <span>Oldest {elapsed(group.oldest, 'duration')}</span></>}
                        {group.activity && <> · {definition}</>}
                      </small></span>
                    <strong>{diagramAllowed ? 'View model' : 'View instances'} <ArrowRight size={18} aria-hidden /></strong>
                  </button>
                })}
                {live.groups.length < 3 && <DeploymentChanges key={selectedEngineId} files={files} engineId={selectedEngineId} scope={work} />}
                <footer>
                  <time dateTime={new Date(activity.dataUpdatedAt).toISOString()}>
                    Updated {new Date(activity.dataUpdatedAt).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}
                  </time>
                  {incidentsAllowed && live.affected > 0 && <Button kind="ghost" size="sm"
                    onClick={() => openProcesses(navigateToProcesses, selectedEngineId, 'incidents')}>View all incidents</Button>}
                  <Button kind="ghost" size="sm" onClick={() => safeNavigate(toTenantPath(withEngineContext('/mission-control/processes', selectedEngineId)))}>View processes</Button>
                </footer>
              </>}
          </Tile>
        )}
      </div>
      {ctx?.canViewMetrics && canViewProcessData && currentEngine && selectedEngineId && !enginesFailed && !isResolving && (
        <ProcessMetricsPanel key={JSON.stringify([scope, selectedEngineId, permissions?.authorizationVersion])}
          name={engineDisplayName(currentEngine)} engineId={selectedEngineId} scope={scope}
          incidentsAllowed={incidentsAllowed && diagramAllowed} revision={permissions?.authorizationVersion} />
      )}
      <div className="eg-work-links">
        {starbase && <DashboardTile onClick={() => safeNavigate(toTenantPath('/starbase'))}><DashboardKpi label="Projects" loading={statsQuery.isLoading} value={statsQuery.data?.totalProjects ?? '—'} icon={FolderOpen} /></DashboardTile>}
        {showEngineSummary && canOpenEngines && <DashboardTile onClick={() => safeNavigate(toTenantPath('/engines'))}><DashboardKpi label="Engines" loading={isResolving} value={enginesFailed ? '—' : connectedEngines} icon={Chip} /></DashboardTile>}
        {canViewActiveUsers && <DashboardTile onClick={() => safeNavigate(toTenantPath('/admin/users'))}><DashboardKpi label="Active Users" loading={usersQuery.isLoading} value={usersQuery.isError ? '—' : totalUsers} icon={UserAvatar} /></DashboardTile>}
      </div>
      {!starbase && !hasRuntime && !showEngineSummary && !canViewActiveUsers && (
        <p>You don’t have access to any workspace resources yet.</p>
      )}
      {starbase && hasFilesToReport && <details className="eg-work-files">
        <summary>File types · {totalFiles} files</summary>
        <AccessibleBarChart id="file-structure" title="File Structure" data={fileChartData} totalLabel={`Total: ${totalFiles} files`} />
      </details>}
      </div>
    </PageLayout>
  )
}
