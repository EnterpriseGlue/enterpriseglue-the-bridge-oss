import React from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { safeRelativePath, sanitizePathParam } from '../shared/utils/sanitize'
import { useQuery } from '@tanstack/react-query'
import {
  Button,
  ClickableTile,
  Column,
  Dropdown,
  Grid,
  InlineNotification,
  SkeletonText,
  StructuredListBody,
  StructuredListCell,
  StructuredListHead,
  StructuredListRow,
  StructuredListWrapper,
  Tile,
} from '@carbon/react'
import { UserAvatar, Document, FolderOpen, Chip, Activity, Checkmark, Time, WarningAlt } from '@carbon/icons-react'
import { useDashboardFilterStore } from '../stores/dashboardFilterStore'
import { apiClient } from '../shared/api/client'
import { configuredDocumentationOrigin } from '../utils/documentationAccess'
import { fetchList } from '../shared/api/fetchList';
import { EngineSelector, useEngineSelection } from '../components/EngineSelector'
import { useAuth } from '../shared/hooks/useAuth'
import { AccountPanel } from '../enterprise/accountPanels'
import { canReadDashboard, dashboardContextQuery, dashboardStatsQuery } from '../features/dashboard/dashboardQueries'
import { EnginePermission, hasAssignedEngineAccess, hasEnginesUiAccess, hasMissionControlUiAccess, hasStarbaseUiAccess, PlatformPermission } from '../shared/auth/permissions'
import { getTenancyCapabilities } from '../services/tenancy'
import { evaluateActionSnapshot } from '../shared/auth/guards'
import type { ProjectOverviewProject } from '@enterpriseglue/shared/schemas/starbase/project.js'
import type { ProcessInstance } from '@enterpriseglue/shared/schemas/mission-control/process.js'
import { PageHeader, PageLayout, PAGE_GRADIENTS } from '../shared/components/PageLayout'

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

function DashboardKpiColumn({ children }: { children: React.ReactNode }) {
  return <Column sm={4} md={2} lg={4}>{children}</Column>
}

function DashboardChartColumn({ children }: { children: React.ReactNode }) {
  return <Column sm={4} md={4} lg={5}>{children}</Column>
}

function DashboardSummary({ active, incidents, completed, total }: { active: number; incidents: number; completed: number; total: number }) {
  return (
    <section className="eg-dashboard-summary" aria-labelledby="dashboard-summary-title">
      <h2 id="dashboard-summary-title">Summary</h2>
      <dl>
        <div><dt>Running</dt><dd>{active}</dd></div>
        <div><dt>Incidents</dt><dd>{incidents}</dd></div>
        <div><dt>Completed</dt><dd>{completed}</dd></div>
        <div><dt>Total</dt><dd>{total}</dd></div>
      </dl>
    </section>
  )
}

function DashboardTile({ children, onClick }: { children: React.ReactNode; onClick?: () => void }) {
  return onClick ? (
    <ClickableTile className="eg-dashboard-tile" onClick={onClick}>{children}</ClickableTile>
  ) : (
    <Tile className="eg-dashboard-tile">{children}</Tile>
  )
}

function DashboardChartTile({ children }: { children: React.ReactNode }) {
  return <Tile className="eg-dashboard-chart-tile">{children}</Tile>
}

function DashboardChartLoading({ label }: { label: string }) {
  return (
    <DashboardChartColumn>
      <DashboardChartTile>
        <div aria-busy="true" aria-label={label} role="group">
          <SkeletonText heading width="45%" />
          <SkeletonText paragraph lineCount={4} />
        </div>
      </DashboardChartTile>
    </DashboardChartColumn>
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
  const { timePeriod, setTimePeriod } = useDashboardFilterStore()
  const { hasPlatformPermission, hasAnyEnginePermission, permissions, user } = useAuth()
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

  const startedAfter = React.useMemo(() => {
    const d = new Date()
    d.setDate(d.getDate() - timePeriod)
    return d.toISOString()
  }, [timePeriod])

  // Fetch dashboard context for role-based visibility
  const contextQuery = useQuery({ ...dashboardContextQuery(scope), enabled: canViewDashboard })
  const ctx = contextQuery.data
  const canViewActiveUsers = Boolean(ctx?.canViewActiveUsers) ||
    hasPlatformPermission(PlatformPermission.USERS_VIEW) ||
    hasPlatformPermission(PlatformPermission.USER_VIEW) ||
    hasPlatformPermission(PlatformPermission.USER_MANAGE)
  const hasRuntime = Boolean(selectedEngineId && hasMissionControlUiAccess(permissions))
  const canViewProcessData = hasRuntime && (Boolean(ctx?.canViewProcessData) || hasAnyEnginePermission([EnginePermission.INSTANCE_VIEW]))
  const canViewMetrics = canViewProcessData && (Boolean(ctx?.canViewMetrics) || hasAnyEnginePermission([EnginePermission.INSTANCE_VIEW]))
  const selectedEngineHasScopedRuntimeAccess = Boolean(hasRuntime && selectedEngineId && ctx?.runtimeScopedEngineIds?.includes(selectedEngineId))

  // Fetch dashboard stats
  const statsQuery = useQuery({ ...dashboardStatsQuery(scope), enabled: canViewDashboard })

  // Fetch users
  const usersQuery = useQuery({
    queryKey: ['dashboard-users', scope],
    queryFn: () => fetchList<any>('/api/users'),
    enabled: canViewDashboard && canViewActiveUsers,
  })

  // Fetch process instances
  const instancesQuery = useQuery({
    queryKey: ['dashboard-instances', scope, selectedEngineId, timePeriod],
    queryFn: () => fetchList<ProcessInstance>('/mission-control-api/process-instances', {
      active: true,
      completed: true,
      canceled: true,
      withIncidents: true,
      suspended: true,
      engineId: selectedEngineId || undefined,
      startedAfter: timePeriod ? startedAfter : undefined,
    }),
    enabled: canViewDashboard && !!selectedEngineId && canViewProcessData,
  })

  // Compute stats
  const connectedEngines = engines.length
  const totalUsers = usersQuery.data?.length || 0
  const instances = instancesQuery.data || []
  const runtimeLoading = isResolving || (Boolean(selectedEngineId) && instancesQuery.isLoading)
  const runtimeReady = !enginesFailed && !isResolving && (!selectedEngineId || instancesQuery.isSuccess)

  const totalProjects = statsQuery.data?.totalProjects || 0
  const needsProject = statsQuery.isSuccess && totalProjects === 0
  const needsEngine = canAddEngine && !isResolving && !enginesFailed && connectedEngines === 0
  const canCreateProject = evaluateActionSnapshot(permissions, 'project.projects.create', { type: 'platform' }).allowed ||
    hasPlatformPermission(PlatformPermission.PROJECT_CREATE)
  const projectDashboard = !showEngineSummary && hasStarbaseUiAccess(permissions)
  const recentProjects = useQuery({
    queryKey: ['dashboard-projects', scope, permissions?.authorizationVersion],
    queryFn: () => fetchList<ProjectOverviewProject>('/starbase-api/projects'),
    enabled: canViewDashboard && projectDashboard && totalProjects > 0,
    staleTime: 30_000,
    select: projects => [...projects].sort((a, b) => b.createdAt - a.createdAt).slice(0, 5),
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

  const instanceStates = React.useMemo(() => ({
    active: instances.filter(i => i.state === 'ACTIVE' && !i.hasIncident).length,
    incidents: instances.filter(i => i.state === 'INCIDENT' || i.hasIncident).length,
    suspended: instances.filter(i => i.state === 'SUSPENDED').length,
    completed: instances.filter(i => i.state === 'COMPLETED').length,
    canceled: instances.filter(i => i.state === 'CANCELED').length,
  }), [instances])

  const metrics = React.useMemo(() => {
    const completedEnded = instances.filter(i => i.state === 'COMPLETED')
    const canceledEnded = instances.filter(i => i.state === 'CANCELED')
    const totalEnded = completedEnded.length + canceledEnded.length

    const completedWithTimes = completedEnded.filter(i => i.startTime && i.endTime)
    const durations = completedWithTimes
      .map((i) => new Date(i.endTime!).getTime() - new Date(i.startTime!).getTime())
      .filter((ms) => Number.isFinite(ms) && ms > 0)
    const avgMs = durations.length > 0
      ? durations.reduce((sum, ms) => sum + ms, 0) / durations.length
      : 0

    const successRate = totalEnded > 0 ? (completedEnded.length / totalEnded) * 100 : null
    const errorRate = totalEnded > 0 ? (canceledEnded.length / totalEnded) * 100 : null

    return { avgDurationMs: avgMs, completedCount: durations.length, successRate, errorRate }
  }, [instances])

  // Format duration in appropriate units
  const formatDuration = (ms: number): string => {
    if (ms <= 0) return 'N/A'
    if (ms < 1000) return '<1s'
    const hours = ms / 3600000
    const minutes = ms / 60000
    const seconds = ms / 1000
    if (hours >= 1) return `${hours.toFixed(1)}h`
    if (minutes >= 1) return `${minutes.toFixed(0)}m`
    return `${seconds.toFixed(0)}s`
  }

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
  const processStateData: DashboardBarDatum[] = [
    { label: 'Active', value: instanceStates.active, tone: 'green' },
    { label: 'Incidents', value: instanceStates.incidents, tone: 'red' },
    { label: 'Suspended', value: instanceStates.suspended, tone: 'orange' },
    { label: 'Completed', value: instanceStates.completed, tone: 'blue' },
    { label: 'Canceled', value: instanceStates.canceled, tone: 'gray' },
  ]

  return (
    <PageLayout padding="0" className={projectDashboard ? 'eg-dashboard-page eg-dashboard-page--projects' : 'eg-dashboard-page'}>
      <PageHeader
        icon={projectDashboard ? FolderOpen : Activity}
        title="Dashboard"
        subtitle={projectDashboard ? 'Your Starbase projects and files' : 'Real-time overview of your platform activity'}
        actions={!showEngineSummary && canCreateProject && statsQuery.isSuccess && totalProjects > 0 && (
          <Button size="sm" onClick={() => safeNavigate(toTenantPath('/starbase'), { state: { openCreateProject: true } })}>New project</Button>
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
        {enginesFailed && (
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
        {canViewProcessData && instancesQuery.isError && (
          <div className="eg-dashboard-recovery">
          <InlineNotification kind="warning" title="Process metrics are unavailable" subtitle="Process instances could not be loaded for the selected engine and time period." lowContrast hideCloseButton />
          <Button kind="tertiary" size="sm" disabled={instancesQuery.isFetching} onClick={() => { void instancesQuery.refetch() }}>Retry process metrics</Button>
          </div>
        )}
        {canViewProcessData && <div className="eg-dashboard-controls" role="group" aria-label="Process activity filters">
          <EngineSelector size="sm" label="Engine" showLabel enabled={canViewDashboard} />
          <Dropdown
            id="time-period"
            label="Time period"
            titleText="Time period"
            aria-label="Time period"
            size="sm"
            items={[{ id: 7, label: 'Last 7 days' }, { id: 30, label: 'Last 30 days' }, { id: 90, label: 'Last 90 days' }]}
            itemToString={(item: any) => item?.label || ''}
            selectedItem={{ id: timePeriod, label: `Last ${timePeriod} days` }}
            onChange={({ selectedItem }: any) => setTimePeriod(selectedItem?.id || 7)}
          />
        </div>}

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

      <Grid fullWidth narrow className="eg-dashboard-kpi-grid" aria-label="Platform key performance indicators">
        {canViewActiveUsers && (
          <DashboardKpiColumn><DashboardTile onClick={() => safeNavigate(toTenantPath('/admin/users'))}><DashboardKpi label="Active Users" loading={usersQuery.isLoading} value={usersQuery.isError ? '—' : totalUsers} icon={UserAvatar} /></DashboardTile></DashboardKpiColumn>
        )}
        <DashboardKpiColumn><DashboardTile onClick={() => safeNavigate(toTenantPath('/starbase'))}><DashboardKpi label="Projects" loading={statsQuery.isLoading} value={statsQuery.data?.totalProjects ?? '—'} icon={FolderOpen} tone="purple" /></DashboardTile></DashboardKpiColumn>
        {!showEngineSummary && <DashboardKpiColumn><DashboardTile onClick={() => safeNavigate(toTenantPath('/starbase'))}><DashboardKpi label="Files" loading={statsQuery.isLoading} value={statsQuery.data?.totalFiles ?? '—'} icon={Document} /></DashboardTile></DashboardKpiColumn>}
        {showEngineSummary && <DashboardKpiColumn><DashboardTile onClick={canOpenEngines ? () => safeNavigate(toTenantPath('/engines')) : undefined}><DashboardKpi label="Engines" loading={isResolving} value={enginesFailed ? '—' : connectedEngines} icon={Chip} /></DashboardTile></DashboardKpiColumn>}
        {canViewProcessData && (
          <DashboardKpiColumn><DashboardTile onClick={() => safeNavigate(toTenantPath('/mission-control/processes'))}><DashboardKpi label="Instances" loading={runtimeLoading} value={runtimeReady ? instances.length : '—'} icon={Activity} tone="green" /></DashboardTile></DashboardKpiColumn>
        )}
        {canViewMetrics && (runtimeLoading || runtimeReady) && (
          <>
            <DashboardKpiColumn><DashboardTile><DashboardKpi label="Avg Duration" loading={runtimeLoading} value={formatDuration(metrics.avgDurationMs)} icon={Time} /></DashboardTile></DashboardKpiColumn>
            <DashboardKpiColumn><DashboardTile><DashboardKpi label="Success Rate" loading={runtimeLoading} icon={Checkmark}
              value={metrics.successRate === null ? '—' : `${metrics.successRate.toFixed(0)}%`}
              tone={metrics.successRate === null ? 'gray' : metrics.successRate >= 80 ? 'green' : metrics.successRate >= 50 ? 'orange' : 'red'}
            /></DashboardTile></DashboardKpiColumn>
            <DashboardKpiColumn><DashboardTile><DashboardKpi label="Failure Rate" loading={runtimeLoading} icon={WarningAlt}
              value={metrics.errorRate === null ? '—' : `${metrics.errorRate.toFixed(1)}%`}
              tone={metrics.errorRate === null ? 'gray' : metrics.errorRate > 20 ? 'red' : metrics.errorRate > 10 ? 'orange' : 'green'}
            /></DashboardTile></DashboardKpiColumn>
          </>
        )}
      </Grid>

      <Grid fullWidth narrow className="eg-dashboard-chart-grid">
        {projectDashboard && recentProjects.isLoading && <DashboardChartLoading label="Loading recent projects" />}
        {projectDashboard && !!recentProjects.data?.length && (
          <DashboardChartColumn>
            <DashboardChartTile>
              <section className="eg-dashboard-projects" aria-labelledby="recent-projects">
                <h2 id="recent-projects">Recent projects</h2>
                {recentProjects.data.map(project => (
                  <button type="button" key={project.id}
                    onClick={() => safeNavigate(toTenantPath('/starbase/project/' + encodeURIComponent(project.id)), { state: { name: project.name } })}>
                    <FolderOpen size={20} aria-hidden />
                    <span>{project.name}</span>
                    {project.filesCount != null && <small>{project.filesCount} {project.filesCount === 1 ? 'file' : 'files'}</small>}
                  </button>
                ))}
                <Button size="sm" kind="ghost" onClick={() => safeNavigate(toTenantPath('/starbase'))}>View all projects</Button>
              </section>
            </DashboardChartTile>
          </DashboardChartColumn>
        )}
        {statsQuery.isLoading && <DashboardChartLoading label="Loading file structure" />}
        {hasFilesToReport && (
          <DashboardChartColumn><DashboardChartTile><AccessibleBarChart id="file-structure" title="File Structure" data={fileChartData} totalLabel={`Total: ${totalFiles} files`} /></DashboardChartTile></DashboardChartColumn>
        )}
        {runtimeLoading && canViewProcessData && <DashboardChartLoading label="Loading process states" />}
        {canViewProcessData && runtimeReady && (
          <DashboardChartColumn><DashboardChartTile><AccessibleBarChart id="process-states" title="Process States" data={processStateData} /></DashboardChartTile></DashboardChartColumn>
        )}
        {runtimeLoading && canViewMetrics && <DashboardChartLoading label="Loading process summary" />}
        {canViewMetrics && runtimeReady && (
          <DashboardChartColumn><DashboardChartTile><DashboardSummary active={instanceStates.active} incidents={instanceStates.incidents} completed={instanceStates.completed} total={instances.length} /></DashboardChartTile></DashboardChartColumn>
        )}
      </Grid>
      </div>
    </PageLayout>
  )
}
