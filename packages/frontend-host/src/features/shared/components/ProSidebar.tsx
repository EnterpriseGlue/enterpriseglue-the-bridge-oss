import React from 'react'
import { createPortal } from 'react-dom'
import { useNavigate, useLocation } from 'react-router-dom'
import { Sidebar, Menu, MenuItem, SubMenu } from 'react-pro-sidebar'
import {
  DecisionTree,
  DecisionNode,
  Activity,
  BatchJob,
  Time,
  PlayFilled,
  PauseFilled,
  Checkmark,
  Warning,
  Error as ErrorIcon,
  Chat,
} from '@carbon/icons-react'
import { Dropdown, Checkbox, TextInput, DatePicker, DatePickerInput, TimePicker, Modal, Button, Link } from '@carbon/react'
import { useQuery } from '@tanstack/react-query'
import { useFeatureFlag } from '../../../shared/hooks/useFeatureFlag'
import { useLayoutStore } from '../stores/layoutStore'
import { EngineSelector, engineDisplayName, useEngineSelection } from '../../../components/EngineSelector'
import { useDashboardThemeStore } from '../../../stores/dashboardThemeStore'
import { useProcessesFilterStore } from '../../mission-control/shared/stores/processesFilterStore'
import { useDecisionsFilterStore } from '../../mission-control/shared/stores/decisionsFilterStore'
import { useAuth } from '../../../shared/hooks/useAuth'
import { isMultiTenantEnabled } from '../../../enterprise/extensionRegistry'
import { listProcessDefinitions } from '../../mission-control/processes-overview/api/processDefinitions'
import { listDecisionDefinitions } from '../../mission-control/decisions-overview/api/decisions'
import { DefinitionFilter, SidebarFilters } from './DefinitionFilter'
import { STATE_COLORS } from './viewer/viewerConstants'
import {
  hasMissionControlSectionAccess,
  hasMissionControlUiAccess,
  MISSION_CONTROL_BATCHES_ENGINE_PERMISSIONS,
  MISSION_CONTROL_CLEANUP_ENGINE_PERMISSIONS,
  MISSION_CONTROL_DECISIONS_ENGINE_PERMISSIONS,
  MISSION_CONTROL_PROCESSES_ENGINE_PERMISSIONS,
} from '../../../shared/auth/permissions'
import { useNativePluginNavigationV1 } from '../../../plugins/nativePluginRuntime'

export default function ProSidebar() {
  const navigate = useNavigate()
  const { pathname, search } = useLocation()
  const { sidebarOpen, sidebarCollapsed, setSidebarOpen, setSidebarCollapsed } = useLayoutStore()
  const { futuristicMode } = useDashboardThemeStore()
  const { user, permissions } = useAuth()
  const [compactViewport, setCompactViewport] = React.useState(() =>
    typeof window !== 'undefined'
      ? window.matchMedia('(max-width: 65.99rem)').matches
      : false
  )

  React.useEffect(() => {
    const mediaQuery = window.matchMedia('(max-width: 65.99rem)')
    const updateViewport = (event: MediaQueryListEvent | MediaQueryList) => {
      setCompactViewport(event.matches)
    }
    updateViewport(mediaQuery)
    mediaQuery.addEventListener('change', updateViewport)
    return () => mediaQuery.removeEventListener('change', updateViewport)
  }, [])

  const missionControlAllowed = hasMissionControlUiAccess(permissions, user)
  const canViewProcessesMenu = hasMissionControlSectionAccess(permissions, user, MISSION_CONTROL_PROCESSES_ENGINE_PERMISSIONS)
  const canViewDecisionsMenu = hasMissionControlSectionAccess(permissions, user, MISSION_CONTROL_DECISIONS_ENGINE_PERMISSIONS)
  const canViewBatchesMenu = hasMissionControlSectionAccess(permissions, user, MISSION_CONTROL_BATCHES_ENGINE_PERMISSIONS)
  const canViewCleanup = hasMissionControlSectionAccess(permissions, user, MISSION_CONTROL_CLEANUP_ENGINE_PERMISSIONS)
  const isMultiTenant = isMultiTenantEnabled()

  const tenantSlugMatch = pathname.match(/^\/t\/([^/]+)(?:\/|$)/)
  const rawTenantSlug = tenantSlugMatch?.[1] ? decodeURIComponent(tenantSlugMatch[1]) : null
  const tenantSlug = rawTenantSlug && /^[a-zA-Z0-9_-]+$/.test(rawTenantSlug) ? rawTenantSlug : null
  const tenantPrefix = tenantSlug ? `/t/${encodeURIComponent(tenantSlug)}` : ''
  const effectivePathname = tenantSlug ? (pathname.replace(/^\/t\/[^/]+/, '') || '/') : pathname
  const toTenantPath = (p: string) => (tenantSlug ? `${tenantPrefix}${p}` : p)
  const engineContextAvailable = !isMultiTenant || tenantSlug !== null
  const missionControlPluginNavItems = useNativePluginNavigationV1()
    .filter((item) => item.parentDestination === 'mission-control')
    .sort((left, right) =>
      (left.order ?? 100) - (right.order ?? 100) ||
      left.pluginId.localeCompare(right.pluginId) ||
      left.id.localeCompare(right.id)
    )
  const pluginItemPath = (item: (typeof missionControlPluginNavItems)[number]) =>
    item.scope === 'tenant' ? toTenantPath(item.path) : item.path

  const isValidTime = (value: string) => {
    if (!value) return true
    return /^([01]\d|2[0-3]):[0-5]\d$/.test(value)
  }

  const formatDate = (d?: Date) => {
    if (!d || isNaN(d.getTime())) return ''
    const yyyy = d.getFullYear()
    const mm = String(d.getMonth() + 1).padStart(2, '0')
    const dd = String(d.getDate()).padStart(2, '0')
    return `${yyyy}-${mm}-${dd}`
  }
  
  // Ensure sidebar is always "open" (we only use collapsed state now)
  React.useEffect(() => {
    if (!sidebarOpen) {
      setSidebarOpen(true)
    }
  }, [sidebarOpen, setSidebarOpen])

  // Persistent state for expanded submenus
  const [expandedMenus, setExpandedMenus] = React.useState<Record<string, boolean>>(() => {
    const saved = localStorage.getItem('sidebar-expanded-menus')
    return saved ? JSON.parse(saved) : {
      voyager: true,
      missionControl: true,
    }
  })

  // Save to localStorage whenever expandedMenus changes
  React.useEffect(() => {
    localStorage.setItem('sidebar-expanded-menus', JSON.stringify(expandedMenus))
  }, [expandedMenus])

  const toggleMenu = (menuKey: string) => {
    setExpandedMenus(prev => ({ ...prev, [menuKey]: !prev[menuKey] }))
  }

  // Modal state for time filters
  const [processTimeModalOpen, setProcessTimeModalOpen] = React.useState(false)
  const [decisionTimeModalOpen, setDecisionTimeModalOpen] = React.useState(false)

  // Mission Control feature flags
  const isMissionControlEnabled = useFeatureFlag('missionControl')
  const isProcessesEnabled = useFeatureFlag('missionControl.processes')
  const isBatchesEnabled = useFeatureFlag('missionControl.batches')
  const isDecisionsEnabled = useFeatureFlag('missionControl.decisions')

  // Only render sidebar within Mission Control routes
  const inMissionControl = effectivePathname.startsWith('/mission-control')
  const onProcessesPage = effectivePathname.startsWith('/mission-control/processes')
  const onDecisionsPage = effectivePathname.startsWith('/mission-control/decisions')
  // Overview pages (filters should only be visible here, not on detail routes)
  const processView = new URLSearchParams(search).get('view')
  const onProcessesOverviewPage = effectivePathname === '/mission-control/processes' && processView !== 'incidents' && processView !== 'instances'
  const onDecisionsOverviewPage = effectivePathname === '/mission-control/decisions'
  const definitionOverview = onProcessesOverviewPage || onDecisionsOverviewPage

  // Keep Mission Control navigation discoverable as a compact icon rail at
  // phone, tablet, and 200%-zoom-equivalent widths. A permanently expanded
  // sidebar left too little room for the contextual incident surface.
  const effectiveCollapsed = inMissionControl
    ? compactViewport
    : sidebarCollapsed

  React.useEffect(() => {
    if (!inMissionControl) return
    if (!compactViewport && sidebarCollapsed) setSidebarCollapsed(false)
  }, [compactViewport, inMissionControl, sidebarCollapsed, setSidebarCollapsed])
  
  // Processes filter store
  const {
    selectedProcess,
    selectedVersion,
    flowNode, setFlowNode,
    flowNodes,
    selectedStates, setSelectedStates,
    searchValue, setSearchValue,
    dateFrom, dateTo, timeFrom, timeTo,
    setDateRange, setTimeFrom, setTimeTo,
    reset: resetProcessFilters
  } = useProcessesFilterStore()

  // Decisions filter store
  const {
    selectedDefinition,
    selectedVersion: selectedDecisionVersion,
    selectedStates: decisionSelectedStates,
    searchValue: decisionSearchValue,
    dateFrom: decisionDateFrom,
    dateTo: decisionDateTo,
    timeFrom: decisionTimeFrom,
    timeTo: decisionTimeTo,
    setSelectedVersion: setSelectedDecisionVersion,
    setSelectedStates: setDecisionSelectedStates,
    setSearchValue: setDecisionSearchValue,
    setDateRange: setDecisionDateRange,
    setTimeFrom: setDecisionTimeFrom,
    setTimeTo: setDecisionTimeTo,
    reset: resetDecisionFilters,
  } = useDecisionsFilterStore()

  const engineSelection = useEngineSelection(engineContextAvailable && inMissionControl)
  const { selectedEngineId, isEmpty, isRequestedEngineUnavailable } = engineSelection
  const engineIsUnavailable = isEmpty || isRequestedEngineUnavailable

  const engine = engineSelection.engines?.find(item => item.id === selectedEngineId)
  const kind = onDecisionsPage ? 'decision' : 'process'
  // The compact drawer unmounts its fields when closed. Keep picker text in this sidebar only.
  const [processQuery, setProcessQuery] = React.useState('')
  const [decisionQuery, setDecisionQuery] = React.useState('')
  React.useEffect(() => {
    setProcessQuery('')
    setDecisionQuery('')
  }, [engineSelection.scope, selectedEngineId])

  const definitions = useQuery({
    queryKey: ['mission-control', kind === 'process' ? 'defs' : 'decision-defs', selectedEngineId],
    queryFn: async () => kind === 'process'
      ? listProcessDefinitions(selectedEngineId || undefined)
      : listDecisionDefinitions(selectedEngineId || undefined),
    enabled: (onProcessesPage || onDecisionsPage) && !!selectedEngineId,
  })

  const selected = kind === 'process' ? selectedProcess : selectedDefinition
  // Apply the key and version together so instance queries never see a new key with the old version.
  const selectDefinition = React.useCallback((selection: typeof selected) => {
    const version = selection?.version ?? null
    if (kind === 'process') {
      useProcessesFilterStore.setState({ selectedProcess: selection, selectedVersion: version, flowNode: '', flowNodes: [] })
    } else {
      useDecisionsFilterStore.setState({ selectedDefinition: selection, selectedVersion: version })
    }
  }, [kind])

  React.useEffect(() => {
    if (!definitionOverview || !selected) return
    if (engineIsUnavailable || (definitions.isSuccess && !definitions.data.some(item => item.key === selected.key))) {
      selectDefinition(null)
    }
  }, [definitionOverview, definitions.data, definitions.isSuccess, engineIsUnavailable, selected, selectDefinition])

  // Status filter options
  const statusOptions = [
    { id: 'active', label: 'Active' },
    { id: 'incidents', label: 'Incidents' },
    { id: 'suspended', label: 'Suspended' },
    { id: 'completed', label: 'Completed' },
    { id: 'canceled', label: 'Canceled' }
  ]

  const handleStatusToggle = (statusId: string) => {
    const status = statusOptions.find(s => s.id === statusId)
    if (!status) return
    const isSelected = selectedStates.some(s => s.id === statusId)
    if (isSelected) {
      setSelectedStates(selectedStates.filter(s => s.id !== statusId))
    } else {
      setSelectedStates([...selectedStates, status])
    }
  }

  const getStatusIcon = (statusId: string) => {
    switch (statusId) {
      case 'active':
        return PlayFilled
      case 'incidents':
        return Warning
      case 'suspended':
        return PauseFilled
      case 'completed':
        return Checkmark
      case 'canceled':
        return ErrorIcon
      default:
        return null
    }
  }

  // Decisions status filter options
  const decisionStatusOptions = [
    { id: 'evaluated', label: 'Evaluated' },
    { id: 'failed', label: 'Failed' },
  ]

  const handleDecisionStatusToggle = (statusId: string) => {
    const status = decisionStatusOptions.find(s => s.id === statusId)
    if (!status) return
    const isSelected = decisionSelectedStates.some(s => s.id === statusId)
    if (isSelected) {
      setDecisionSelectedStates(decisionSelectedStates.filter(s => s.id !== statusId))
    } else {
      setDecisionSelectedStates([...decisionSelectedStates, status])
    }
  }

  const handleReset = () => {
    if (onProcessesPage) {
      setProcessQuery('')
      resetProcessFilters()
    }
    if (onDecisionsPage) {
      setDecisionQuery('')
      resetDecisionFilters()
    }
  }

  if (!inMissionControl || !isMissionControlEnabled || !missionControlAllowed) {
    return null
  }

  return (
    <Sidebar
      collapsed={effectiveCollapsed}
      width={definitionOverview ? '272px' : '205px'}
      collapsedWidth="48px"
      rootStyles={{
        // Sidebar inherits g100 from root Theme - use CSS tokens
        backgroundColor: 'var(--cds-background)',
        borderRight: '1px solid var(--cds-border-subtle-01)',
        height: '100%',
      }}
    >
      <Menu
        transitionDuration={200}
        menuItemStyles={{
          button: ({ level, active, disabled, isSubmenu }) => ({
            color: 'var(--cds-text-primary)',
            // Only show background on leaf items (not submenus)
            backgroundColor: active && !isSubmenu ? 'var(--cds-layer-active)' : 'transparent',
            borderLeft: active 
              ? '4px solid var(--cds-interactive-01)'
              : '4px solid transparent',
            fontSize: '14px',
            fontWeight: level === 0 ? 600 : 400,
            fontFamily: 'IBM Plex Sans, sans-serif',
            letterSpacing: '0.16px',
            paddingLeft: level === 0 ? '12px' : level === 1 ? '28px' : '44px',
            paddingRight: '8px',
            paddingTop: effectiveCollapsed ? '8px' : '12px',
            paddingBottom: effectiveCollapsed ? '8px' : '12px',
            lineHeight: '1.5',
            height: 'auto',
            minHeight: effectiveCollapsed ? '40px' : '48px',
            whiteSpace: 'normal',
            wordBreak: 'break-word',
            '&:hover': {
              backgroundColor: 'var(--cds-layer-hover)',
            },
          }),
          subMenuContent: {
            backgroundColor: 'var(--cds-background) !important',
          },
        }}
        closeOnClick={effectiveCollapsed}
      > 
        {isProcessesEnabled && canViewProcessesMenu && (
          <MenuItem
            icon={<DecisionTree size={effectiveCollapsed ? 20 : 16} />}
            active={effectivePathname.startsWith('/mission-control/processes')}
            onClick={() => navigate(toTenantPath('/mission-control/processes'))}
            title="Processes"
          >
            Processes
          </MenuItem>
        )}
        {isDecisionsEnabled && canViewDecisionsMenu && (
          <MenuItem
            icon={<DecisionNode size={effectiveCollapsed ? 20 : 16} />}
            active={effectivePathname.startsWith('/mission-control/decisions')}
            onClick={() => navigate(toTenantPath('/mission-control/decisions'))}
            title="Decisions"
          >
            Decisions
          </MenuItem>
        )}
        {(canViewCleanup || canViewBatchesMenu) && <SubMenu label="Operations" defaultOpen icon={<Activity size={16} />}>
        {canViewCleanup && <MenuItem
          icon={<Activity size={16} />}
          active={effectivePathname === '/mission-control/monitoring'}
          onClick={() => navigate(toTenantPath('/mission-control/monitoring'))}
          title="Monitoring">Monitoring</MenuItem>}
        {canViewBatchesMenu && <MenuItem
          icon={<Activity size={16} />}
          active={effectivePathname === '/mission-control/jobs'}
          onClick={() => navigate(toTenantPath('/mission-control/jobs'))}
          title="Jobs">Jobs</MenuItem>}
        {isBatchesEnabled && canViewBatchesMenu && (
          <MenuItem
            icon={<BatchJob size={effectiveCollapsed ? 20 : 16} />}
            active={effectivePathname.startsWith('/mission-control/batches')}
            onClick={() => navigate(toTenantPath('/mission-control/batches'))}
            title="Batches"
          >
            Batches
          </MenuItem>
        )}
        {canViewCleanup && (
          <MenuItem
            icon={<Time size={effectiveCollapsed ? 20 : 16} />}
            active={effectivePathname === '/mission-control/history-cleanup'}
            onClick={() => navigate(toTenantPath('/mission-control/history-cleanup'))}
            title="History cleanup"
          >
            History cleanup
          </MenuItem>
        )}
        </SubMenu>}
        {missionControlPluginNavItems.map((item) => {
          const Icon = item.icon ?? Chat
          return (
            <MenuItem
              key={`native:mission-control:${item.pluginId}:${item.id}`}
              icon={<Icon size={effectiveCollapsed ? 20 : 16} />}
              active={effectivePathname.startsWith(item.path)}
              onClick={() => navigate(pluginItemPath(item))}
              title={item.label}
            >
              {item.label}
            </MenuItem>
          )
        })}
      </Menu>

      {definitionOverview && (
        <SidebarFilters
          key={kind + (effectiveCollapsed ? '-compact' : '')}
          compact={effectiveCollapsed}
          timeModalOpen={processTimeModalOpen || decisionTimeModalOpen}
          onReset={handleReset}
        >
          {/* Engine Dropdown */}
          <div style={{ marginBottom: '12px' }}>
            <span style={{ fontSize: '12px', color: 'var(--cds-text-secondary)', display: 'block', marginBottom: '4px' }}>
              Engine
            </span>
            <EngineSelector enabled={engineContextAvailable} size="sm" label="" style={{ width: '100%' }} />
          </div>

          <DefinitionFilter
            key={JSON.stringify([engineSelection.scope, selectedEngineId])}
            kind={kind}
            search={kind === 'process' ? processQuery : decisionQuery}
            setSearch={kind === 'process' ? setProcessQuery : setDecisionQuery}
            scope={engineSelection.scope}
            engineId={selectedEngineId}
            engineName={engine && engineDisplayName(engine)}
            definitions={definitions.data}
            failed={definitions.isError}
            selected={selectedEngineId ? selected : null}
            version={onProcessesOverviewPage ? selectedVersion : selectedDecisionVersion}
            onSelect={selectDefinition}
            onVersion={onProcessesOverviewPage ? version => {
              if (version !== selectedVersion) useProcessesFilterStore.setState({ selectedVersion: version, flowNode: '' })
            } : setSelectedDecisionVersion}
          />

          {onProcessesOverviewPage ? (
            <>
              {/* Node Dropdown - g10 light variant on dark sidebar */}
              <div style={{ marginBottom: '12px' }}>
                <span style={{ fontSize: '12px', color: 'var(--cds-text-secondary)', display: 'block', marginBottom: '4px' }}>
                  Node
                </span>
                <Dropdown
                  id="sidebar-node-filter"
                  titleText=""
                  label="All nodes"
                  items={[{ id: '', name: 'All nodes' }, ...flowNodes]}
                  selectedItem={flowNodes.find(n => n.id === flowNode) || { id: '', name: 'All nodes' }}
                  itemToString={(item: any) => {
                    if (!item || item.id === '') return 'All nodes'
                    return item.name || item.type?.replace(/([a-z])([A-Z])/g, '$1 $2') || item.id
                  }}
                  onChange={({ selectedItem }: any) => setFlowNode(selectedItem?.id || '')}
                  size="sm"
                  disabled={!selectedProcess || flowNodes.length === 0}
                  light
                />
              </div>

              {/* Search Input - g10 light variant on dark sidebar */}
              <div style={{ marginBottom: '12px' }}>
                <span style={{ fontSize: '12px', color: 'var(--cds-text-secondary)', display: 'block', marginBottom: '4px' }}>
                  Search
                </span>
                <TextInput
                  id="sidebar-search"
                  labelText=""
                  placeholder="Search..."
                  value={searchValue}
                  onChange={(e: any) => setSearchValue(e.target.value)}
                  size="sm"
                  light
                />
              </div>

              {/* Start time range - compact link */}
              <div style={{ marginBottom: '12px' }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <span style={{ fontSize: '12px', color: 'var(--cds-text-secondary)' }}>
                    Start time
                  </span>
                  <Link
                    href="#"
                    size="sm"
                    onClick={(e: React.MouseEvent) => {
                      e.preventDefault()
                      setProcessTimeModalOpen(true)
                    }}
                  >
                    {dateFrom || dateTo || timeFrom || timeTo ? 'Edit' : 'Set'}
                  </Link>
                </div>
                {(dateFrom || dateTo || timeFrom || timeTo) && (
                  <div style={{ fontSize: '11px', color: 'var(--cds-text-secondary)', marginTop: '4px' }}>
                    {dateFrom && `From: ${dateFrom} ${timeFrom || '00:00'}`}
                    {dateFrom && dateTo && <br />}
                    {dateTo && `To: ${dateTo} ${timeTo || '23:59'}`}
                  </div>
                )}
              </div>

              {/* Status Checkboxes - stay g100 */}
              <div style={{ marginBottom: '8px' }}>
                <span style={{
                  fontSize: '12px',
                  fontWeight: 400,
                  color: 'var(--cds-text-secondary)',
                  display: 'block',
                  marginBottom: '8px',
                }}>
                  Status
                </span>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                  {statusOptions.map(status => (
                    <Checkbox
                      key={status.id}
                      id={`sidebar-status-${status.id}`}
                      labelText={(() => {
                        const Icon = getStatusIcon(status.id)
                        const color = (STATE_COLORS as any)?.[status.id]?.bg || 'var(--cds-icon-secondary)'
                        return (
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                            {Icon ? (
                              <span
                                style={{
                                  width: 16,
                                  height: 16,
                                  borderRadius: 9999,
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  justifyContent: 'center',
                                  background: color,
                                  flexShrink: 0,
                                }}
                              >
                                <Icon size={status.id === 'active' || status.id === 'completed' ? 14 : 12} style={{ color: '#ffffff' }} />
                              </span>
                            ) : null}
                            <span>{status.label}</span>
                          </span>
                        )
                      })()}
                      checked={selectedStates.some(s => s.id === status.id)}
                      onChange={() => handleStatusToggle(status.id)}
                    />
                  ))}
                </div>
              </div>
            </>
          ) : (
            <>
              {/* Search Input */}
              <div style={{ marginBottom: '12px' }}>
                <span style={{ fontSize: '12px', color: 'var(--cds-text-secondary)', display: 'block', marginBottom: '4px' }}>
                  Search
                </span>
                <TextInput
                  id="sidebar-decision-search"
                  labelText=""
                  placeholder="Search..."
                  value={decisionSearchValue}
                  onChange={(e: any) => setDecisionSearchValue(e.target.value)}
                  size="sm"
                  light
                />
              </div>

              {/* Evaluation time range - compact link */}
              <div style={{ marginBottom: '12px' }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <span style={{ fontSize: '12px', color: 'var(--cds-text-secondary)' }}>
                    Evaluation time
                  </span>
                  <Link
                    href="#"
                    size="sm"
                    onClick={(e: React.MouseEvent) => {
                      e.preventDefault()
                      setDecisionTimeModalOpen(true)
                    }}
                  >
                    {decisionDateFrom || decisionDateTo || decisionTimeFrom || decisionTimeTo ? 'Edit' : 'Set'}
                  </Link>
                </div>
                {(decisionDateFrom || decisionDateTo || decisionTimeFrom || decisionTimeTo) && (
                  <div style={{ fontSize: '11px', color: 'var(--cds-text-secondary)', marginTop: '4px' }}>
                    {decisionDateFrom && `From: ${decisionDateFrom} ${decisionTimeFrom || '00:00'}`}
                    {decisionDateFrom && decisionDateTo && <br />}
                    {decisionDateTo && `To: ${decisionDateTo} ${decisionTimeTo || '23:59'}`}
                  </div>
                )}
              </div>

              {/* Status Checkboxes */}
              <div style={{ marginBottom: '8px' }}>
                <span style={{
                  fontSize: '12px',
                  fontWeight: 400,
                  color: 'var(--cds-text-secondary)',
                  display: 'block',
                  marginBottom: '8px',
                }}>
                  Status
                </span>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                  {decisionStatusOptions.map(status => (
                    <Checkbox
                      key={status.id}
                      id={`sidebar-decision-status-${status.id}`}
                      labelText={status.label}
                      checked={decisionSelectedStates.some(s => s.id === status.id)}
                      onChange={() => handleDecisionStatusToggle(status.id)}
                    />
                  ))}
                </div>
              </div>
            </>
          )}
        </SidebarFilters>
      )}

      {/* Processes Time Filter Modal — portalled to escape react-pro-sidebar z-index:3 stacking context */}
      {createPortal(
      <Modal
        open={processTimeModalOpen}
        onRequestClose={() => setProcessTimeModalOpen(false)}
        onRequestSubmit={() => setProcessTimeModalOpen(false)}
        modalHeading="Filter by Start Time"
        primaryButtonText="Apply"
        secondaryButtonText="Clear"
        onSecondarySubmit={() => {
          setDateRange('', '')
          setTimeFrom('')
          setTimeTo('')
          setProcessTimeModalOpen(false)
        }}
        size="sm"
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
          <DatePicker
            datePickerType="single"
            dateFormat="Y-m-d"
            allowInput
            value={dateFrom || ''}
            onChange={(...args: any[]) => {
              const selectedDates = (args?.[0] || []) as Date[]
              const from = formatDate(selectedDates[0])
              setDateRange(from, dateTo)
            }}
          >
            <DatePickerInput
              id="mc-process-modal-date-from"
              labelText="From date"
              placeholder="yyyy-mm-dd"
              size="md"
            />
          </DatePicker>

          <TimePicker
            id="mc-process-modal-time-from"
            labelText="From time"
            placeholder="hh:mm"
            value={timeFrom}
            onChange={(e: any) => setTimeFrom(e.target.value)}
            size="md"
            maxLength={5}
            pattern="([01]\\d|2[0-3]):[0-5]\\d"
            invalid={!isValidTime(timeFrom)}
            invalidText="Use hh:mm (24h)"
          />

          <DatePicker
            datePickerType="single"
            dateFormat="Y-m-d"
            allowInput
            value={dateTo || ''}
            onChange={(...args: any[]) => {
              const selectedDates = (args?.[0] || []) as Date[]
              const to = formatDate(selectedDates[0])
              setDateRange(dateFrom, to)
            }}
          >
            <DatePickerInput
              id="mc-process-modal-date-to"
              labelText="To date"
              placeholder="yyyy-mm-dd"
              size="md"
            />
          </DatePicker>

          <TimePicker
            id="mc-process-modal-time-to"
            labelText="To time"
            placeholder="hh:mm"
            value={timeTo}
            onChange={(e: any) => setTimeTo(e.target.value)}
            size="md"
            maxLength={5}
            pattern="([01]\\d|2[0-3]):[0-5]\\d"
            invalid={!isValidTime(timeTo)}
            invalidText="Use hh:mm (24h)"
          />
        </div>
      </Modal>,
      document.body
      )}

      {/* Decisions Time Filter Modal — portalled to escape react-pro-sidebar z-index:3 stacking context */}
      {createPortal(
      <Modal
        open={decisionTimeModalOpen}
        onRequestClose={() => setDecisionTimeModalOpen(false)}
        onRequestSubmit={() => setDecisionTimeModalOpen(false)}
        modalHeading="Filter by Evaluation Time"
        primaryButtonText="Apply"
        secondaryButtonText="Clear"
        onSecondarySubmit={() => {
          setDecisionDateRange('', '')
          setDecisionTimeFrom('')
          setDecisionTimeTo('')
          setDecisionTimeModalOpen(false)
        }}
        size="sm"
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
          <DatePicker
            datePickerType="single"
            dateFormat="Y-m-d"
            allowInput
            value={decisionDateFrom || ''}
            onChange={(...args: any[]) => {
              const selectedDates = (args?.[0] || []) as Date[]
              const from = formatDate(selectedDates[0])
              setDecisionDateRange(from, decisionDateTo)
            }}
          >
            <DatePickerInput
              id="mc-decision-modal-date-from"
              labelText="From date"
              placeholder="yyyy-mm-dd"
              size="md"
            />
          </DatePicker>

          <TimePicker
            id="mc-decision-modal-time-from"
            labelText="From time"
            placeholder="hh:mm"
            value={decisionTimeFrom}
            onChange={(e: any) => setDecisionTimeFrom(e.target.value)}
            size="md"
            maxLength={5}
            pattern="([01]\\d|2[0-3]):[0-5]\\d"
            invalid={!isValidTime(decisionTimeFrom)}
            invalidText="Use hh:mm (24h)"
          />

          <DatePicker
            datePickerType="single"
            dateFormat="Y-m-d"
            allowInput
            value={decisionDateTo || ''}
            onChange={(...args: any[]) => {
              const selectedDates = (args?.[0] || []) as Date[]
              const to = formatDate(selectedDates[0])
              setDecisionDateRange(decisionDateFrom, to)
            }}
          >
            <DatePickerInput
              id="mc-decision-modal-date-to"
              labelText="To date"
              placeholder="yyyy-mm-dd"
              size="md"
            />
          </DatePicker>

          <TimePicker
            id="mc-decision-modal-time-to"
            labelText="To time"
            placeholder="hh:mm"
            value={decisionTimeTo}
            onChange={(e: any) => setDecisionTimeTo(e.target.value)}
            size="md"
            maxLength={5}
            pattern="([01]\\d|2[0-3]):[0-5]\\d"
            invalid={!isValidTime(decisionTimeTo)}
            invalidText="Use hh:mm (24h)"
          />
        </div>
      </Modal>,
      document.body
      )}
    </Sidebar>
  )
}
