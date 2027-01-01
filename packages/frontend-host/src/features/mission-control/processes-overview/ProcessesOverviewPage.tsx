import React from 'react'
import { getBrowserSessionRevision } from '../../../utils/browserSession'
import { ContextJobs } from '../jobs/ContextJobs'
import { useLocation, useSearchParams } from 'react-router-dom'
import { useTenantNavigate } from '../../../shared/hooks/useTenantNavigate'
import { sanitizePathParam } from '../../../shared/utils/sanitize'
import { Play, Migrate, Launch, Information } from '@carbon/icons-react'
import actionStyles from '../shared/components/InstanceActions.module.css'
import { CancelIcon, ResumeIcon, RetryIcon, SuspendIcon } from '../shared/components/RuntimeActionIcons'
import {
  ActionableNotification, BreadcrumbItem, Button, InlineNotification, Modal, TextArea, TextInput,
  DismissibleTag, SelectableTag, Toggletip, ToggletipButton, ToggletipContent,
} from '@carbon/react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { BreadcrumbBar } from '../../shared/components/BreadcrumbBar'
import { TableSearchBar } from '../../../shared/components/ui/TableSearchBar'
import { SplitPane, Pane } from 'react-split-pane'
import { useLinkedProcessFilters } from '../shared/processFilterLink'
import { useProcessesFilterStore, useProcessStatusSummary } from '../shared/stores/processesFilterStore'
import { DiagramStatus, type StatusCounts } from '../../shared/components/viewer/DiagramStatus'
import { processStatuses, statusAppearance } from '../../shared/components/viewer/ProcessStatus'
import type { InstanceState } from '../../shared/components/viewer/viewerConstants'
import { hasBpmnDiagramLayout } from '../../shared/components/viewer/viewerUtils'
import { ProcessesDataTable } from './components/ProcessesDataTable'
import { ProcessLoadError } from './components/ProcessLoadError'
import { useAlert } from '../../../shared/hooks/useAlert'
import AlertModal from '../../../shared/components/AlertModal'
import { useModal } from '../../../shared/hooks/useModal'
import { InstanceDetailsModal, RetryModal, BulkOperationModals } from './components/modals'
import { PageLoader } from '../../../shared/components/PageLoader'
import {
  useProcessesData,
  useProcessesModalData,
  useBulkOperations,
  useRetryModal,
  useSplitPaneState,
} from './hooks'
import { EngineAccessError, isEngineAccessError } from '../shared/components/EngineAccessError'
import { RuntimeCollectionEmptyState } from '../shared/components/RuntimeCollectionEmptyState'
import { apiClient } from '../../../shared/api/client'
import { fetchList } from '../../../shared/api/fetchList';
import { useStarbaseEditBridge } from '../shared/useStarbaseEditBridge'
import { BridgeAccessNotice } from '../../../shared/auth/BridgeAccessNotice'
import { useSelectedEngine } from '../../../components/EngineSelector'
import { LoadingState } from '../../shared/components/LoadingState'
import { evaluateActionSnapshot, summarizeBulkActionUnavailableReasons, WhyUnavailableLink } from '../../../shared/auth/guards'
import type { UiAuthzDecision } from '@enterpriseglue/shared/authz/permission-actions.js'
import { AuthContext } from '../../../contexts/AuthContext'
import { type ProcessInstanceIncident } from '@enterpriseglue/shared/schemas/mission-control/process.js'
import type { ProcessEditTarget } from '@enterpriseglue/shared/schemas/mission-control/edit-target.js'
import { withEngineContext } from '../shared/engineContext'
import { hasRuntimeDefinitionLink, useRuntimeDefinitionLink } from '../shared/useRuntimeDefinitionLink'
import { RuntimeDefinitionLinkNotice } from '../shared/components/RuntimeDefinitionLinkNotice'
import { useStartProcess } from './hooks/useStartProcess'

const SPLIT_PANE_STORAGE_KEY = 'processes-split-pane-size-v2'
const DEFAULT_SPLIT_SIZE = '75%'
const Viewer = React.lazy(() => import('../../shared/components/Viewer'))

function deniedReason(decision: UiAuthzDecision): string | null {
  if (decision.allowed) return null
  return decision.reason || 'Action unavailable'
}

type BulkProcessAction = 'retry' | 'activate' | 'suspend' | 'delete' | 'migrate'

type BulkProcessInstance = {
  id?: string
  state?: string | null
  hasIncident?: boolean
  processDefinitionKey?: string | null
  version?: number | string | null
  runtimeActionDecisions?: {
    suspension?: { allowed: boolean; reason?: string }
    retry?: { allowed: boolean; reason?: string }
    terminate?: { allowed: boolean; reason?: string }
    migration?: { allowed: boolean; reason?: string }
  }
}

type BulkProcessEligibility = {
  allowed: boolean
  deniedCount: number
  firstDeniedDecision: UiAuthzDecision | null
  firstDeniedReason: string | null
  summary: string | null
}

function normalizedInstanceState(instance: BulkProcessInstance): string {
  return String(instance?.state || '').toUpperCase()
}

function isRunningInstance(instance: BulkProcessInstance): boolean {
  const state = normalizedInstanceState(instance)
  return state === 'ACTIVE' || state === 'SUSPENDED'
}

function stateReason(instance: BulkProcessInstance): string {
  const state = normalizedInstanceState(instance)
  if (state === 'ACTIVE') return 'instance is already active'
  if (state === 'SUSPENDED') return 'instance is already suspended'
  if (state === 'COMPLETED') return 'instance is completed'
  if (state === 'CANCELED' || state === 'CANCELLED') return 'instance is canceled'
  return state ? `instance state is ${state.toLowerCase()}` : 'instance state is unknown'
}

function actionPastTense(action: BulkProcessAction): string {
  if (action === 'retry') return 'retried'
  if (action === 'activate') return 'resumed'
  if (action === 'suspend') return 'suspended'
  if (action === 'delete') return 'canceled'
  return 'migrated'
}

function runtimeDecisionFor(
  instance: BulkProcessInstance,
  runtimeAction: 'suspension' | 'retry' | 'terminate' | 'migration',
  fallback: UiAuthzDecision,
): UiAuthzDecision {
  const runtimeDecision = instance.runtimeActionDecisions?.[runtimeAction]
  if (!runtimeDecision) {
    return {
      ...fallback,
      allowed: false,
      state: 'disabled',
      reason: 'Action decision unavailable for this runtime resource',
    }
  }
  return {
    ...fallback,
    allowed: runtimeDecision.allowed,
    state: runtimeDecision.allowed ? 'allowed' : 'disabled',
    reason: runtimeDecision.allowed
      ? 'Allowed for this runtime resource'
      : runtimeDecision.reason || 'Action unavailable for this runtime resource',
  }
}

export function getBulkProcessActionEligibility(
  action: BulkProcessAction,
  selectedInstances: BulkProcessInstance[],
  options: {
    currentKey?: string | null
    diagnosticDecision?: UiAuthzDecision | null
    getActionDecision?: (instance: BulkProcessInstance) => UiAuthzDecision | null
  } = {}
): BulkProcessEligibility {
  if (selectedInstances.length === 0) {
    return { allowed: false, deniedCount: 0, firstDeniedDecision: null, firstDeniedReason: null, summary: null }
  }

  const baselineProcessKey = selectedInstances
    .map((instance) => instance.processDefinitionKey || options.currentKey || null)
    .find(Boolean) || null
  const baselineVersion = selectedInstances
    .map((instance) => instance.version)
    .find((version) => version !== undefined && version !== null)

  const summary = summarizeBulkActionUnavailableReasons(
    selectedInstances,
    (instance) => {
      const actionDecision = options.getActionDecision?.(instance)
      if (actionDecision && !actionDecision.allowed) return actionDecision.reason || 'Action unavailable'
      if ((action === 'delete' || action === 'migrate' || action === 'retry') && !isRunningInstance(instance)) {
        return stateReason(instance)
      }
      if (action === 'activate' && normalizedInstanceState(instance) !== 'SUSPENDED') {
        return stateReason(instance)
      }
      if (action === 'suspend' && normalizedInstanceState(instance) !== 'ACTIVE') {
        return stateReason(instance)
      }
      if (action === 'retry' && !instance.hasIncident) {
        return 'instance has no incident'
      }
      if (action === 'migrate') {
        const processKey = instance.processDefinitionKey || options.currentKey || null
        if (baselineProcessKey && processKey && processKey !== baselineProcessKey) {
          return 'instance belongs to a different process definition'
        }
        if (
          baselineVersion !== undefined &&
          baselineVersion !== null &&
          instance.version !== undefined &&
          instance.version !== null &&
          instance.version !== baselineVersion
        ) {
          return 'instance has a different source version'
        }
      }
      return null
    },
    {
      actionPastTense: actionPastTense(action),
      getDiagnosticDecision: (instance, reason) => (options.getActionDecision?.(instance) || options.diagnosticDecision)
        ? {
            ...(options.getActionDecision?.(instance) || options.diagnosticDecision)!,
            allowed: false,
            diagnostics: (options.getActionDecision?.(instance) || options.diagnosticDecision)?.diagnostics ?? {
              explainUrl: '/admin/access-control?tab=effective-access',
              remediation: ['Ask a platform administrator to review effective access.'],
            },
            reason,
            state: 'disabled',
          }
        : null,
      itemLabelSingular: 'instance',
      itemLabelPlural: 'instances',
    }
  )

  return {
    allowed: summary.allowed,
    deniedCount: summary.deniedCount,
    firstDeniedDecision: summary.firstDeniedDecision,
    firstDeniedReason: summary.firstDeniedReason,
    summary: summary.reason,
  }
}

export default function ProcessesOverviewPage() {
  const { tenantNavigate, toTenantPath } = useTenantNavigate()
  const location = useLocation() as any
  const [searchParams, setSearchParams] = useSearchParams()
  const definitionLinkPending = hasRuntimeDefinitionLink(searchParams.toString())
  const queryClient = useQueryClient()
  const { alertState, showAlert, closeAlert } = useAlert()
  const selectedEngineId = useSelectedEngine()
  const filterLinkPending = useLinkedProcessFilters(selectedEngineId)

  const withSelectedEngine = React.useCallback(
    (path: string) => withEngineContext(path, selectedEngineId),
    [selectedEngineId],
  )
  const navigateWithSelectedEngine = React.useCallback(
    (path: string) => tenantNavigate(withSelectedEngine(path)),
    [tenantNavigate, withSelectedEngine],
  )
  const authContext = React.useContext(AuthContext)
  const selectedEngineResource = React.useMemo(
    () => ({ type: 'engine' as const, id: selectedEngineId ?? null }),
    [selectedEngineId]
  )
  const permissionSnapshot = authContext?.permissions ?? null
  const instanceRetryDecision = evaluateActionSnapshot(permissionSnapshot, 'engine.runtime.process-instances.retry', selectedEngineResource)
  const startProcessDecision = evaluateActionSnapshot(permissionSnapshot, 'engine.runtime.process-definitions.start', selectedEngineResource)
  const bulkRetryDecision = evaluateActionSnapshot(permissionSnapshot, 'engine.runtime.batches.jobs.retry', selectedEngineResource)
  const bulkDeleteDecision = evaluateActionSnapshot(permissionSnapshot, 'engine.runtime.batches.process-instances.delete', selectedEngineResource)
  const bulkSuspendDecision = evaluateActionSnapshot(permissionSnapshot, 'engine.runtime.batches.process-instances.suspend', selectedEngineResource)
  const bulkActivateDecision = evaluateActionSnapshot(permissionSnapshot, 'engine.runtime.batches.process-instances.activate', selectedEngineResource)
  const notifyDeniedAction = React.useCallback((decision: UiAuthzDecision) => {
    if (decision.allowed) return false
    showAlert(decision.reason || 'Action unavailable', 'warning')
    return true
  }, [showAlert])

  // Split pane state with localStorage persistence
  const { size: splitSize, handleChange: handleSplitChange } = useSplitPaneState({
    storageKey: SPLIT_PANE_STORAGE_KEY,
    defaultSize: DEFAULT_SPLIT_SIZE,
  })


  // Filter store
  const {
    selectedProcess, setSelectedProcess,
    selectedVersion, setSelectedVersion,
    flowNode, setFlowNode,
    setFlowNodes,
    selectedStates, focusedState, sortOrder,
    searchValue,
    dateFrom,
    dateTo,
    timeFrom,
    timeTo,
    startWindow, finish,
  } = useProcessesFilterStore()

  // Derived boolean flags from selectedStates
  const active = selectedStates.some(s => s.id === 'active')
  const incidents = selectedStates.some(s => s.id === 'incidents')
  const completed = selectedStates.some(s => s.id === 'completed')
  const suspendedFlag = selectedStates.some(s => s.id === 'suspended')
  const canceled = selectedStates.some(s => s.id === 'canceled')

  // If no process is selected, version/node filters are not meaningful.
  // Clear them immediately to avoid showing stale cached results (instQ can be disabled while
  // waiting for a processDefinitionId that can never be resolved without a process).
  React.useEffect(() => {
    if (selectedProcess) return
    if (selectedVersion !== null) setSelectedVersion(null)
    if (flowNode) setFlowNode('')
  }, [selectedProcess])

  // Advanced filter state (currently hidden)
  const [advancedOpen, setAdvancedOpen] = React.useState(false)
  const [varName, setVarName] = React.useState('')
  const [varType, setVarType] = React.useState<'String'|'Boolean'|'Long'|'Double'|'JSON'>('String')
  const [varOp, setVarOp] = React.useState<'equals'|'notEquals'|'like'|'greaterThan'|'lessThan'|'greaterThanOrEquals'|'lessThanOrEquals'>('equals')
  const [varValue, setVarValue] = React.useState('')
  const [isResetting, setIsResetting] = React.useState(false)

  // Local UI state
  const currentEngineIdRef = React.useRef(selectedEngineId)
  const interactionScope = JSON.stringify([selectedEngineId, definitionLinkPending ? searchParams.toString() : null])
  const lastRenderedEngineIdRef = React.useRef(interactionScope)
  const engineRevisionRef = React.useRef(0)
  if (lastRenderedEngineIdRef.current !== interactionScope) {
    lastRenderedEngineIdRef.current = interactionScope
    engineRevisionRef.current += 1
  }
  currentEngineIdRef.current = selectedEngineId
  const [engineSelection, setEngineSelection] = React.useState<{
    engineId: string | null
    selectedMap: Record<string, boolean>
  }>({ engineId: selectedEngineId ?? null, selectedMap: {} })
  const engineSelectedMap = !definitionLinkPending && engineSelection.engineId === (selectedEngineId ?? null)
    ? engineSelection.selectedMap
    : {}
  const setSelectedMap = React.useCallback<React.Dispatch<React.SetStateAction<Record<string, boolean>>>>((update) => {
    const originEngineId = selectedEngineId ?? null
    const originEngineRevision = engineRevisionRef.current
    setEngineSelection((previous) => {
      // Ignore completions from callbacks captured before an engine switch.
      if (
        (currentEngineIdRef.current ?? null) !== originEngineId
        || engineRevisionRef.current !== originEngineRevision
      ) return previous
      const currentMap = previous.engineId === originEngineId ? previous.selectedMap : {}
      const nextMap = typeof update === 'function' ? update(currentMap) : update
      return { engineId: originEngineId, selectedMap: nextMap }
    })
  }, [selectedEngineId])
  const [hoveredRowId, setHoveredRowId] = React.useState<string | null>(null)
  const [retryingMap, setRetryingMap] = React.useState<Record<string, boolean>>({})
  const [retryModalInstanceId, setRetryModalInstanceId] = React.useState<string | null>(null)
  const [retryModalEngineId, setRetryModalEngineId] = React.useState<string | null>(null)
  const [retryModalEngineRevision, setRetryModalEngineRevision] = React.useState<number | null>(null)

  // Modal hooks
  const terminateModal = useModal<{ instanceId: string; engineId: string; engineRevision: number }>()
  const bulkRetryModal = useModal()
  const bulkSuspendModal = useModal()
  const bulkActivateModal = useModal()
  const bulkDeleteModal = useModal()
  const detailsModal = useModal<{ instanceId: string; engineId: string; engineRevision: number }>()

  const previousInteractionEngineIdRef = React.useRef(interactionScope)
  React.useEffect(() => {
    if (previousInteractionEngineIdRef.current === interactionScope) return
    setEngineSelection({ engineId: selectedEngineId ?? null, selectedMap: {} })
    setRetryModalInstanceId(null)
    setRetryModalEngineId(null)
    setRetryModalEngineRevision(null)
    detailsModal.closeModal()
    terminateModal.closeModal()
    bulkRetryModal.closeModal()
    bulkSuspendModal.closeModal()
    bulkActivateModal.closeModal()
    bulkDeleteModal.closeModal()
    previousInteractionEngineIdRef.current = interactionScope
  }, [
    bulkActivateModal.closeModal,
    bulkDeleteModal.closeModal,
    bulkRetryModal.closeModal,
    bulkSuspendModal.closeModal,
    detailsModal.closeModal,
    selectedEngineId,
    interactionScope,
    terminateModal.closeModal,
  ])

  // Data fetching hooks
  const processesData = useProcessesData({
    selectedProcess,
    selectedVersion,
    setSelectedVersion,
    active: focusedState ? focusedState === 'active' : active,
    suspended: focusedState ? focusedState === 'suspended' : suspendedFlag,
    incidents: focusedState ? focusedState === 'incidents' : incidents,
    completed: focusedState ? focusedState === 'completed' : completed,
    canceled: focusedState ? focusedState === 'canceled' : canceled,
    flowNode,
    dateFrom,
    dateTo,
    timeFrom,
    timeTo,
    startWindow, finish,
    accessKey: JSON.stringify([authContext?.user?.id, authContext?.user?.session?.tenant.id,
      permissionSnapshot?.authorizationVersion, getBrowserSessionRevision()]),
    varName,
    varType,
    varOp,
    varValue,
    advancedOpen,
    search: searchValue.trim(),
    sortOrder,
    // Both collection routes filter against live runtime-resource lineage.
    // Navigation snapshots intentionally omit that lineage.
    processDefinitionsEnabled: true,
    processInstancesEnabled: true,
    definitionLinkPending: definitionLinkPending || filterLinkPending,
  })

  const { page, setPage, total, countQ, canCount, countSupported, offset, hasNext, continuation, coverage } = processesData
  const shown = processesData.instQ.data?.length ?? 0
  const measured = canCount && countQ?.data?.kind === 'observed'
  const incomplete = coverage === 'liveOnly' || (total !== undefined &&
    (total < offset + shown || (hasNext && total === 0) || (continuation === 'more' && total === offset + shown)))
  const missingDefinition = !!selectedVersion && !processesData.defIdForVersion
  const listUnavailable = missingDefinition || processesData.instQ.isError || processesData.instQ.isLoading
  const countKnown = total !== undefined && !incomplete && !listUnavailable
  const countText = countKnown ? total.toLocaleString() : undefined
  const narrowForCount = !countSupported || (countQ?.data?.kind === 'unavailable' &&
    ['filter', 'inconsistent'].includes(countQ.data.reason))
  const showCountAction = canCount && !countKnown && !narrowForCount && !countQ.isFetching
  function instanceCountStatus() {
    if (countText && !measured) {
      const range = shown ? `${offset + 1}–${offset + shown} of ${countText}` : ''
      if (!canCount || !countQ.data) return range
      return [range, `Counted at ${new Date(countQ.data.countedAt).toLocaleTimeString()}`].filter(Boolean).join(' · ')
    }
    const parts = shown ? [`${shown} shown`] : []
    if (coverage === 'liveOnly') parts.push('Live only · History unavailable')
    else if (countKnown && countQ.data) parts.push(`Last measured ${countText} at ${new Date(countQ.data.countedAt).toLocaleTimeString()}`)
    else if (narrowForCount) parts.push('Total unavailable · Narrow the filter')
    else if (countQ.isFetching) parts.push('Counting…')
    else if (canCount && !countQ.isPending) parts.push('Total unavailable')
    return parts.join(' · ')
  }
  const pageScope = JSON.stringify([processesData.filterKey, page])
  React.useEffect(() => {
    setSelectedMap({})
  }, [pageScope, setSelectedMap])
  const selectedMap = React.useMemo(() => Object.fromEntries(
    (processesData.instQ.data || []).filter(row => engineSelectedMap[row.id]).map(row => [row.id, true])
  ), [engineSelectedMap, processesData.instQ.data])

  const modalData = useProcessesModalData({
    detailsModalInstanceId: detailsModal.data
      && detailsModal.data.engineId === selectedEngineId
      && detailsModal.data.engineRevision === engineRevisionRef.current
      ? detailsModal.data.instanceId
      : null,
    detailsModalOpen: detailsModal.isOpen,
    retryModalInstanceId: retryModalEngineId === selectedEngineId
      && retryModalEngineRevision === engineRevisionRef.current
      ? retryModalInstanceId
      : null,
    engineId: selectedEngineId,
    variablesEnabled: true,
    activityHistoryEnabled: true,
    jobsEnabled: true,
    externalTasksEnabled: true,
  })

  const bulkOps = useBulkOperations({
    selectedMap,
    setSelectedMap,
    instQRefetch: () => processesData.instQ.refetch(),
    showAlert: (msg: string, kind: 'error' | 'warning' | 'info' | 'success') => showAlert(msg, kind as any),
    engineId: selectedEngineId ?? null,
  })

  const retryModalState = useRetryModal({
    retryModalInstanceId,
    allRetryItems: modalData.allRetryItems,
    retryJobsQData: modalData.retryJobsQ.data,
  })

  // Destructure data from hooks
  const { defItems, versions, currentKey, defIdForVersion, xmlQ, countsByStateQ, previewCountQ, instQ, defsQ, defIdQ } = processesData

  const applyDefinitionLink = React.useCallback((selection: import('../shared/useRuntimeDefinitionLink').LinkedDefinition) => {
    useProcessesFilterStore.setState({ selectedProcess: { id: selection.key, key: selection.key, label: selection.label, version: selection.version },
      selectedVersion: selection.version, flowNode: selection.node, focusedState: null })
  }, [])
  const clearDefinitionLink = React.useCallback(() => {
    useProcessesFilterStore.setState({ selectedProcess: null, selectedVersion: null, flowNode: '', focusedState: null })
  }, [])
  const definitionLink = useRuntimeDefinitionLink({ kind: 'process', engineId: selectedEngineId, definitions: defsQ.data,
    ready: defsQ.isSuccess && !defsQ.isFetching, failed: defsQ.isError, apply: applyDefinitionLink, clearSelection: clearDefinitionLink })

  // If we were navigated here from a link pill, auto-select the node (activity id)
  React.useEffect(() => {
    if (definitionLinkPending) return
    const nodeId = searchParams.get('node')
    if (!nodeId) return

    setFlowNode(nodeId)

    // Clear the URL parameter after applying
    const next = new URLSearchParams(searchParams)
    next.delete('node')
    setSearchParams(next, { replace: true })
  }, [searchParams, setFlowNode, setSearchParams, definitionLinkPending])

  const fromInstanceId = location?.state?.fromInstanceId as string | undefined || searchParams.get('fromInstance') || undefined

  const processEditTargetQ = useQuery({
    queryKey: ['mission-control', 'process-edit-target', selectedEngineId, selectedProcess?.key, selectedVersion, defIdForVersion],
    queryFn: () => apiClient.get<ProcessEditTarget>('/mission-control-api/process-definitions/edit-target', {
      engineId: selectedEngineId,
      key: selectedProcess?.key,
      version: selectedVersion,
      processDefinitionId: defIdForVersion,
    }),
    // The endpoint resolves the selected process definition before checking
    // access. Do not gate it with the runtime-resource-free UI snapshot.
    enabled: !definitionLinkPending && !!selectedEngineId && !!selectedProcess?.key && selectedVersion !== null,
    retry: false,
    staleTime: 15_000,
  })

  const processEditTarget = processEditTargetQ.data || null
  const showEditButton = Boolean(
    selectedProcess &&
    selectedVersion !== null &&
    processEditTarget?.canShowEditButton &&
    processEditTarget?.fileId
  )

  const starbaseBridge = useStarbaseEditBridge({ engineId: selectedEngineId, kind: 'process',
    definitionKey: selectedProcess?.key, definitionId: defIdForVersion, version: selectedVersion,
    editTarget: processEditTarget, isFetching: processEditTargetQ.isFetching, viewKey: selectedProcess?.key || undefined });

  // Viewer API for managing BPMN diagram
  const [viewerApi, setViewerApi] = React.useState<any>(null)

  // The viewer caches its canvas width. Keep a linked node on screen if
  // the sidebar collapses or the device rotates after the model has loaded.
  React.useEffect(() => {
    const container = viewerApi?.getContainerRef?.().current
    if (!container || !flowNode || typeof ResizeObserver === 'undefined') return
    let width = container.clientWidth
    const resize = new ResizeObserver(() => {
      if (!container.clientWidth || width === container.clientWidth) return
      width = container.clientWidth
      viewerApi.fitViewport()
    })
    resize.observe(container)
    return () => resize.disconnect()
  }, [viewerApi, flowNode])

  // Flow nodes extracted from the diagram for the filter dropdown
  const [diagramFlowNodes, setDiagramFlowNodes] = React.useState<Array<{ id: string; name: string; type: string; x: number }>>([])

  // Extract flow nodes - called after diagram is ready (via onDiagramReset)
  const extractFlowNodes = React.useCallback(() => {
    if (viewerApi) {
      const elements = viewerApi.getAllElements()
      setDiagramFlowNodes(elements)
      setFlowNodes(elements)
    }
  }, [viewerApi, setFlowNodes])

  // When a node is selected (e.g. from URL deep-link), focus it in the diagram
  React.useEffect(() => {
    if (!viewerApi) return
    if (!flowNode) return

    try {
      viewerApi.focus(flowNode)
      viewerApi.selectElement(flowNode)
    } catch {}
  }, [viewerApi, flowNode])

  // Extract flow nodes when viewerApi becomes available or changes
  // This ensures nodes are listed even when navigating back to the page
  React.useEffect(() => {
    if (viewerApi) {
      // Small delay to ensure the diagram is fully rendered
      const timer = setTimeout(() => {
        const elements = viewerApi.getAllElements()
        setDiagramFlowNodes(elements)
        setFlowNodes(elements)
      }, 100)
      return () => clearTimeout(timer)
    } else {
      setDiagramFlowNodes([])
      setFlowNodes([])
    }
  }, [viewerApi, setFlowNodes])

  // Handle element click on diagram - toggle selection
  const handleElementClick = React.useCallback((elementId: string, elementName: string, elementType: string) => {
    // If clicking the same element, deselect it
    if (flowNode === elementId) {
      setFlowNode('')
    } else {
      setFlowNode(elementId)
    }
  }, [flowNode, setFlowNode])

  // Handle canvas click (click on empty space) - deselect any selected node
  const handleCanvasClick = React.useCallback(() => {
    if (flowNode) {
      setFlowNode('')
    }
  }, [flowNode, setFlowNode])

  const [revision, imported] = React.useReducer(n => n + 1, 0)
  const handleDiagramReset = React.useCallback(() => {
    // At phone widths leave room for the original viewer controls. The canvas
    // uses screen coordinates for zoom and diagram coordinates for its viewbox.
    const container = viewerApi?.getContainerRef?.().current
    if (flowNode && container?.clientWidth && container.clientWidth < 480) {
      const { canvas } = viewerApi.getInternals()
      canvas.zoom('fit-viewport', 'auto')
      canvas.zoom(canvas.zoom() * 0.78)
    }
    // Import replaces the SVG even when the linked activity hasn't changed.
    if (flowNode) viewerApi?.selectElement(flowNode)
    imported()
    extractFlowNodes()
  }, [extractFlowNodes, viewerApi, flowNode])

  const finishFiltered = Boolean(finish?.dateFrom || finish?.dateTo)
  const diagramLimited = countsByStateQ.data?.coverage === 'unavailable'
  const counts = finishFiltered || diagramLimited || countsByStateQ.isPlaceholderData || countsByStateQ.isError ? undefined : countsByStateQ.data
  const badges = React.useMemo(() => {
    const visible: StatusCounts = {}
    if (counts) {
      for (const { id } of processStatuses) {
        if (selectedStates.some(s => s.id === id)) visible[id] = counts[id]
      }
    }
    return visible
  }, [counts, selectedStates])
  const summary = counts?.summary
  // The engine summary covers the definition and start window, before node and text filters.
  const showIncidentSummary = incidents && !flowNode && !searchValue.trim() && (!focusedState || focusedState === 'incidents')
    && summary && summary.incidents > 0
  React.useLayoutEffect(() => {
    useProcessStatusSummary.setState({ summary, incidents: badges.incidents })
    return () => useProcessStatusSummary.setState({ summary: undefined, incidents: undefined })
  }, [summary, badges.incidents])
  const selectBadge = (id: string, state: InstanceState) => {
    if (finish && (finish.dateFrom || finish.dateTo) && state !== 'completed' && state !== 'canceled') {
      showAlert('Clear Finished time to view live instances.', 'info')
      return
    }
    const clear = focusedState === state && flowNode === id
    useProcessesFilterStore.setState({ focusedState: clear ? null : state, flowNode: clear ? '' : id })
  }

  // Utility functions for formatting
  function fmt(ts?: string|null) {
    if (!ts) return '--'
    const d = new Date(ts)
    return isNaN(d.getTime()) ? '--' : d.toISOString().replace('T',' ').slice(0,19)
  }
  function fmtDateOnly(ts?: string|null) {
    if (!ts) return '--'
    const d = new Date(ts)
    return isNaN(d.getTime()) ? '--' : d.toISOString().slice(0,10)
  }
  function formatNumberComma(value: number) {
    const rounded = Math.round(value * 10) / 10
    if (rounded === Math.floor(rounded)) return Math.floor(rounded).toString()
    return rounded.toFixed(1).replace('.', ',')
  }
  function formatDuration(ms?: number) {
    if (ms === undefined || ms === null || isNaN(ms)) return '--'
    if (ms < 1000) return `${Math.round(ms)} ms`
    if (ms < 60_000) return `${formatNumberComma(ms / 1000)} sec`
    if (ms < 3_600_000) return `${formatNumberComma(ms / 60_000)} min`
    if (ms < 86_400_000) return `${formatNumberComma(ms / 3_600_000)} h`
    return `${formatNumberComma(ms / 86_400_000)} d`
  }

  const rows = React.useMemo(() => {
    const list = instQ.data || []
    // Filter by selected process if one is chosen
    const filtered = selectedProcess
      ? list.filter(i => i.processDefinitionKey === selectedProcess.key)
      : list
    return filtered.map(i => ({
      id: i.id,
      state: '',
      name: (() => {
        const key = i.processDefinitionKey || currentKey
        if (!key) return '--'
        const match = (defsQ.data || []).find(d => d.key === key)
        return match?.name || key
      })(),
      key: i.id,
      version: (i as any).version ? `${(i as any).version}` : (selectedVersion ? `${selectedVersion}` : ''),
      start: fmtDateOnly(i.startTime),
      startFull: fmt(i.startTime),
      duration: (() => {
        const start = i.startTime ? new Date(i.startTime).getTime() : NaN
        const end = i.endTime ? new Date(i.endTime).getTime() : Date.now()
        const dur = isNaN(start) || isNaN(end) ? undefined : (end - start)
        return formatDuration(dur)
      })(),
      parent: (() => {
        const parentId = (i as any).superProcessInstanceId as string | null | undefined
        if (!parentId || parentId === i.id) return 'None'
        return parentId
      })(),
      ops: ''
    }))
  }, [instQ.data, currentKey, selectedVersion, defsQ.data, selectedProcess])

  // Build a map of process key -> name for the data table
  const processNameMap = React.useMemo(() => {
    const map: Record<string, string> = {}
    for (const d of defsQ.data || []) {
      if (d.key && d.name) {
        map[d.key] = d.name
      }
    }
    return map
  }, [defsQ.data])

  const tableHeaders = [
    { key: 'state', header: '' },
    { key: 'name', header: 'Name' },
    { key: 'key', header: 'Instance Key' },
    { key: 'version', header: 'Version' },
    { key: 'start', header: 'Start Date' },
    { key: 'duration', header: 'Duration' },
    { key: 'parent', header: 'Parent Instance' },
    { key: 'ops', header: 'Actions' },
  ]

  const selectedInstances = React.useMemo(() => {
    const ids = new Set(Object.keys(selectedMap).filter((k) => selectedMap[k]))
    return (instQ.data || []).filter((i) => ids.has(i.id))
  }, [instQ.data, selectedMap])

  const selectedCount = selectedInstances.length
  const hasSelection = selectedCount > 0
  const retryModalDecision = React.useMemo(() => {
    const instance = (instQ.data || []).find((candidate) => candidate.id === retryModalInstanceId)
    return instance ? runtimeDecisionFor(instance, 'retry', instanceRetryDecision) : instanceRetryDecision
  }, [instQ.data, instanceRetryDecision, retryModalInstanceId])

  const migrateSameProcess = React.useMemo(() => {
    if (!hasSelection) return false
    const keys = selectedInstances
      .map((i: any) => i?.processDefinitionKey || currentKey)
      .filter(Boolean) as string[]
    return new Set(keys).size <= 1
  }, [currentKey, hasSelection, selectedInstances])

  const migrateSameVersion = React.useMemo(() => {
    if (!hasSelection) return false
    const vers = selectedInstances.map((i: any) => i?.version).filter((v: any) => v !== undefined && v !== null)
    return new Set(vers).size <= 1
  }, [hasSelection, selectedInstances])

  const retryEligibility = React.useMemo(
    () => getBulkProcessActionEligibility('retry', selectedInstances, {
      diagnosticDecision: bulkRetryDecision,
      getActionDecision: (instance) => runtimeDecisionFor(instance, 'retry', bulkRetryDecision),
    }),
    [bulkRetryDecision, selectedInstances]
  )
  const activateEligibility = React.useMemo(
    () => getBulkProcessActionEligibility('activate', selectedInstances, {
      diagnosticDecision: bulkActivateDecision,
      getActionDecision: (instance) => runtimeDecisionFor(instance, 'suspension', bulkActivateDecision),
    }),
    [bulkActivateDecision, selectedInstances]
  )
  const suspendEligibility = React.useMemo(
    () => getBulkProcessActionEligibility('suspend', selectedInstances, {
      diagnosticDecision: bulkSuspendDecision,
      getActionDecision: (instance) => runtimeDecisionFor(instance, 'suspension', bulkSuspendDecision),
    }),
    [bulkSuspendDecision, selectedInstances]
  )
  const deleteEligibility = React.useMemo(
    () => getBulkProcessActionEligibility('delete', selectedInstances, {
      diagnosticDecision: bulkDeleteDecision,
      getActionDecision: (instance) => runtimeDecisionFor(instance, 'terminate', bulkDeleteDecision),
    }),
    [bulkDeleteDecision, selectedInstances]
  )
  const migrateEligibility = React.useMemo(
    () => getBulkProcessActionEligibility('migrate', selectedInstances, {
      currentKey,
      getActionDecision: (instance) => runtimeDecisionFor(instance, 'migration', {
        actionId: 'engine.runtime.migrations.execute-direct',
        resourceType: 'engine_runtime_resource',
        allowed: false,
        state: 'disabled',
        reason: 'Action decision unavailable for this runtime resource',
      }),
    }),
    [currentKey, selectedInstances]
  )

  const canRetry = hasSelection && retryEligibility.allowed && !bulkOps.bulkRetryBusy
  const canActivate = hasSelection && activateEligibility.allowed && !bulkOps.bulkActivateBusy
  const canSuspend = hasSelection && suspendEligibility.allowed && !bulkOps.bulkSuspendBusy
  const canDelete = hasSelection && deleteEligibility.allowed && !bulkOps.bulkDeleteBusy
  const canMigrate = hasSelection && migrateEligibility.allowed && migrateSameProcess && migrateSameVersion
  const retryTitle = retryEligibility.summary || 'Retry failed jobs (Batch)'
  const activateTitle = activateEligibility.summary || 'Resume (Batch)'
  const suspendTitle = suspendEligibility.summary || 'Suspend (Batch)'
  const deleteTitle = deleteEligibility.summary || 'Cancel (Batch)'
  const migrateTitle = migrateEligibility.summary || 'Migrate'
  const startProcess = useStartProcess({ engineId: selectedEngineId, target: !definitionLinkPending && selectedProcess?.key && selectedVersion && defIdForVersion
    ? { id: defIdForVersion, key: selectedProcess.key, version: selectedVersion } : null, allowed: startProcessDecision.allowed,
    onStarted: async (receipt, check) => {
      const result = await instQ.refetch()
      check()
      showAlert(result.isError ? `Process instance ${receipt.id} started; refresh the instance list.` : `Process instance started ${receipt.id}`, result.isError ? 'warning' : 'info')
    } })
  const startTitle = !startProcessDecision.allowed ? startProcessDecision.reason || 'Action unavailable'
    : startProcess.blocked ? 'Check the previous start outcome before trying again.'
    : !startProcess.available ? 'Select a single process version to start.' : `Start process instance (v${selectedVersion})`
  const bulkDeleteDiagnosticDecision = deleteEligibility.firstDeniedDecision
  const bulkSuspendDiagnosticDecision = suspendEligibility.firstDeniedDecision
  const bulkMigrateDiagnosticDecision = migrateEligibility.firstDeniedDecision
  const bulkActivateDiagnosticDecision = activateEligibility.firstDeniedDecision
  const bulkRetryDiagnosticDecision = retryEligibility.firstDeniedDecision
  const firstBulkDiagnosticDecision = bulkDeleteDiagnosticDecision ||
    bulkSuspendDiagnosticDecision ||
    bulkMigrateDiagnosticDecision ||
    bulkActivateDiagnosticDecision ||
    bulkRetryDiagnosticDecision

  const actionBtnStyle: React.CSSProperties = {
    background: 'transparent',
    border: 'none',
    color: hasSelection ? 'var(--cds-text-on-color)' : 'var(--cds-text-primary)',
    display: 'inline-flex',
    alignItems: 'center',
    gap: '0.5rem',
    padding: '0 1rem',
    fontSize: 'var(--cds-body-compact-01-font-size, 0.875rem)',
    lineHeight: 'var(--cds-body-compact-01-line-height, 1.28572)',
    height: '2rem',
  }

  const getActionBtnStyle = (enabled: boolean): React.CSSProperties => ({
    ...actionBtnStyle,
    cursor: enabled ? 'pointer' : 'not-allowed',
    opacity: enabled ? 1 : 0.5,
  })

  // Destructure action functions from bulkOps hook
  const { callAction } = bulkOps

  const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
  async function retryInstance(id: string, body?: any) {
    setRetryingMap((prev) => ({ ...prev, [id]: true }))
    try {
      const retryBody = { ...(body || {}), engineId: selectedEngineId }
      await apiClient.post(`/mission-control-api/process-instances/${id}/retry`, retryBody, { credentials: 'include' })
      // Poll incidents a few times to see if the failure clears
      const engineQs = selectedEngineId ? `?engineId=${encodeURIComponent(selectedEngineId)}` : ''
      for (let attempt = 0; attempt < 5; attempt++) {
        await sleep(1000)
        try {
          const incidents = await fetchList<ProcessInstanceIncident>(`/mission-control-api/process-instances/${id}/incidents${engineQs}`, undefined, { credentials: 'include' })
          const stillHas = Array.isArray(incidents) && incidents.length > 0
          if (!stillHas) {
            await instQ.refetch()
            return
          }
        } catch {
          // Ignore polling errors; we will refresh at the end
        }
      }
      await instQ.refetch()
    } finally {
      setRetryingMap((prev) => {
        const next = { ...prev }
        delete next[id]
        return next
      })
    }
  }


  const onRowClick = (rowId: string) => {
    if (selectedEngineId) detailsModal.openModal({
      instanceId: rowId,
      engineId: selectedEngineId,
      engineRevision: engineRevisionRef.current,
    })
  }

  // Destructure modal data from hooks
  const { varsQ, histQ, retryJobsQ, retryExtTasksQ, allRetryItems } = modalData
  const {
    retrySelectionMap, setRetrySelectionMap,
    retryDueMode, setRetryDueMode,
    retryDueInput, setRetryDueInput,
    retryModalBusy, setRetryModalBusy,
    retryModalError, setRetryModalError,
    retryModalSuccess, setRetryModalSuccess,
  } = retryModalState

  // Show skeleton while initial data is loading (after all hooks have been called)
  const isInitialLoading = defsQ.isLoading || (!!currentKey && defIdQ.isLoading)

  // A temporary 503 for a selected engine does not mean no engine is configured.
  const engineAccessError = isEngineAccessError(defsQ.error)
  if (engineAccessError?.status === 403 || (engineAccessError?.status === 503 && !selectedEngineId)
    || (defsQ.error as { status?: number } | null)?.status === 404) {
    return <EngineAccessError status={engineAccessError?.status ?? 404} />
  }

  if (definitionLink.active) return <RuntimeDefinitionLinkNotice error={definitionLink.error} onClear={definitionLink.clear} />

  const diagramFailure = defIdQ.error ? defIdQ : xmlQ.error ? xmlQ : null

  return (
    <PageLoader isLoading={isInitialLoading} skeletonType="processes">
      <div style={{
      height: 'calc(100vh - var(--header-height))',
      overflow: 'hidden',
      margin: 0,
      padding: 0,
      display: 'flex',
      flexDirection: 'column',
    }}>
      {/* Breadcrumb Bar - shared component */}
      <BreadcrumbBar
        rightActions={(selectedProcess || showEditButton) ? (
          <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--spacing-2)' }}>
            {selectedProcess && (
              <Button
                kind="primary"
                size="sm"
                renderIcon={Play}
                onClick={startProcess.open}
                disabled={!startProcess.available || startProcess.pending || startProcess.blocked}
                title={startTitle}
              >
                Start
              </Button>
            )}
            {showEditButton ? (
              <Button
                kind="ghost"
                size="sm"
                renderIcon={Launch}
                onClick={starbaseBridge.open}
                disabled={!starbaseBridge.available || starbaseBridge.isPending}
                title={starbaseBridge.unavailableReason || 'Edit deployed version in Starbase'}
              >
                Edit
              </Button>
            ) : null}
          </div>
        ) : null}
      >
        <BreadcrumbItem>
          <a href={toTenantPath(withSelectedEngine('/mission-control'))} onClick={(e) => { e.preventDefault(); navigateWithSelectedEngine('/mission-control'); }}>
            Mission Control
          </a>
        </BreadcrumbItem>
        {fromInstanceId && (
          <BreadcrumbItem>
            <a
              href={toTenantPath(withSelectedEngine(`/mission-control/processes/instances/${encodeURIComponent(sanitizePathParam(fromInstanceId))}`))}
              onClick={(e) => {
                e.preventDefault()
                navigateWithSelectedEngine(`/mission-control/processes/instances/${encodeURIComponent(sanitizePathParam(fromInstanceId))}`)
              }}
            >
              Instance {sanitizePathParam(fromInstanceId).substring(0, 8)}...
            </a>
          </BreadcrumbItem>
        )}
        <BreadcrumbItem isCurrentPage={!selectedProcess}>
          {selectedProcess ? (
            <a href={toTenantPath(withSelectedEngine('/mission-control/processes'))} onClick={(e) => { e.preventDefault(); setSelectedProcess(null); }}>
              Processes
            </a>
          ) : (
            'Processes'
          )}
        </BreadcrumbItem>
        {selectedProcess && (
          <BreadcrumbItem isCurrentPage>
            {`${selectedProcess.label || selectedProcess.key}${selectedVersion ? ` (v${selectedVersion})` : ''}`}
          </BreadcrumbItem>
        )}
      </BreadcrumbBar>
      <BridgeAccessNotice title="Starbase edit unavailable" decision={starbaseBridge.decision} error={starbaseBridge.error} />
      {defsQ.error && (
        <ActionableNotification
          inline
          lowContrast
          role="alert"
          kind="error"
          title="Process definitions could not be loaded"
          actionButtonLabel="Retry definitions"
          onActionButtonClick={() => void defsQ.refetch()}
          hideCloseButton
          closeOnEscape={false}
          style={{ margin: 'var(--spacing-3) var(--spacing-5) 0' }}
        />
      )}
      {defsQ.isSuccess && selectedEngineId && defItems.length === 0 && (
        <RuntimeCollectionEmptyState kind="process_definitions" style={{ margin: 'var(--spacing-3) var(--spacing-5) 0' }} />
      )}

      <ContextJobs engineId={selectedEngineId} version={selectedVersion != null ? defIdForVersion : undefined}>
      {/* SplitPane wrapper - needed because react-split-pane uses absolute positioning */}
      <div style={{ flex: 1, position: 'relative', minHeight: 0 }}>
        <SplitPane
          direction="vertical"
          dividerClassName="eg-split-divider"
          dividerSize={5}
          onResize={(sizes) => handleSplitChange(sizes[0])}
          style={{
            position: 'absolute',
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
          }}
        >
        {/* Reserve room for recovery at high zoom without changing the saved split. */}
        <Pane size={splitSize} minSize={200} style={{
          overflow: 'hidden', isolation: 'isolate',
          maxHeight: instQ.isError ? 'max(0px, calc(100% - 12.5rem - 5px))' : undefined,
        }}>
        <div style={{ background: 'var(--color-bg-primary)', border: '1px solid var(--color-border-primary)', position: 'relative', overflow: 'hidden', height: '100%', width: '100%' }}>
          {!currentKey && (
            <div style={{ color: 'var(--color-text-tertiary)', position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 'var(--z-base)' }}>To view a diagram, select a process in the Filters panel.</div>
          )}
          {currentKey && selectedVersion === null && (
            <div style={{ color: 'var(--color-text-tertiary)', position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 'var(--z-base)' }}>To see a Diagram, select a single Version</div>
          )}
          {currentKey && !diagramFailure && selectedVersion !== null && xmlQ.data && hasBpmnDiagramLayout(xmlQ.data as string) && (
            <React.Suspense fallback={<LoadingState message="Loading diagram..." />}>
              <DiagramStatus api={viewerApi} revision={revision} counts={badges} direct={summary?.direct} propagated={summary?.propagated} onSelect={selectBadge} />
              <Viewer
                key={`${defIdForVersion || currentKey}-${selectedVersion || 'all'}`}
                xml={xmlQ.data as string}
                onReady={setViewerApi}
                onDiagramReset={handleDiagramReset}
                onElementClick={handleElementClick}
                onCanvasClick={handleCanvasClick}
                selectedElementId={flowNode || null}
              />
            </React.Suspense>
          )}
          {currentKey && diagramFailure && (
            <ProcessLoadError
              source={defIdQ.error ? 'definition' : 'diagram'}
              error={diagramFailure.error}
              onRetry={() => void diagramFailure.refetch()}
            />
          )}
          {currentKey && !diagramFailure && (
            <>
              {defIdForVersion && xmlQ.data && (finishFiltered || diagramLimited || countsByStateQ.isError) && (
                <div role="status" style={{ position: 'absolute', top: 8, left: 12, padding: '4px 8px', background: 'var(--cds-layer)', fontSize: '0.875rem' }}>
                  {finishFiltered ? 'Diagram counts use Start time. Clear Finished time to see them.'
                    : diagramLimited ? 'Diagram counts unavailable. Narrow the Start time range.'
                    : 'Could not load diagram counts.'}
                </div>
              )}
              {defIdQ.isLoading && (
                <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--color-text-tertiary)', background: 'var(--color-bg-primary)', zIndex: 10 }}>
                  Loading diagram...
                </div>
              )}
              {xmlQ.isLoading && !defIdQ.isLoading && (
                <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--color-text-tertiary)', background: 'var(--color-bg-primary)', zIndex: 10 }}>
                  Loading BPMN XML...
                </div>
              )}
              {defIdForVersion && xmlQ.status === 'success' && !xmlQ.data ? (
                <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--color-text-tertiary)', background: 'var(--color-bg-primary)', zIndex: 10 }}>
                  No diagram XML for the selected version
                </div>
              ) : null}
              {defIdForVersion && xmlQ.data && !hasBpmnDiagramLayout(xmlQ.data as string) ? (
                <div role="status" style={{ position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', gap: 'var(--spacing-2)', alignItems: 'center', justifyContent: 'center', padding: 'var(--spacing-5)', color: 'var(--color-text-secondary)', background: 'var(--color-bg-primary)', textAlign: 'center', zIndex: 10 }}>
                  <strong style={{ color: 'var(--color-text-primary)' }}>Diagram layout unavailable</strong>
                  <span>The deployed BPMN is executable, but it does not contain BPMN DI layout coordinates. Redeploy the model with diagram layout metadata to display it.</span>
                </div>
              ) : null}
            </>
          )}
        </div>
        </Pane>

        {/* DataTable area */}
        <Pane minSize={200} style={{ overflow: 'auto', ...(instQ.isError && { flex: '1 1 0', minHeight: 0 }) }}>
        <div style={{ padding: 0, overflow: 'hidden', display: 'flex', flexDirection: 'column', height: '100%', background: 'var(--cds-layer-01)' }}>
          {/* Action bar - Carbon DataTable toolbar style */}
          <div style={{
            background: hasSelection ? 'var(--cds-background-brand)' : 'var(--cds-layer-01)',
            color: hasSelection ? 'var(--cds-text-on-color)' : 'var(--cds-text-primary)',
            padding: '0 16px',
            display: 'flex',
            alignItems: 'center',
            gap: '16px',
            flexWrap: hasSelection ? 'nowrap' : 'wrap',
            flexShrink: 0,
            rowGap: '4px',
            paddingBlock: hasSelection ? 0 : '4px',
            minHeight: '2.5rem',
            borderBottom: hasSelection ? 'none' : '1px solid var(--cds-border-subtle-01)',
            zIndex: 3, // Above the sticky column headings while the count explanation is open.
            fontSize: 'var(--cds-body-compact-01-font-size, 0.875rem)',
            transition: 'background-color 110ms, color 110ms',
          }}>
            <div style={{ fontSize: 'var(--cds-body-compact-01-font-size, 0.875rem)', fontWeight: 600, whiteSpace: 'nowrap' }}>
              {hasSelection
                ? countText && !measured ? `${selectedCount} of ${countText} Process Instances selected` : `${selectedCount} selected`
                : countText && !measured ? `${countText} Process ${total === 1 ? 'Instance' : 'Instances'}` : 'Process Instances'}
            </div>
            {!hasSelection && !listUnavailable && countQ && (
              <>
                <span role="status" style={{ fontWeight: 400, fontVariantNumeric: 'tabular-nums' }}>
                  {instanceCountStatus()}
                </span>
                {showCountAction && (
                  <Button kind="ghost" size="sm" onClick={() => void countQ.refetch()}>
                    {countQ.isPending ? 'Calculate total' : 'Retry count'}
                  </Button>
                )}
              </>
            )}
            {!hasSelection && showIncidentSummary && (
              <div className="eg-status-filter">
                <SelectableTag
                  renderIcon={statusAppearance.incidents.Icon}
                  selected={focusedState === 'incidents'}
                  text={focusedState ? 'With incidents' : `${summary.incidents.toLocaleString()} with incidents`}
                  onChange={() => selectBadge('', 'incidents')}
                />
                <Toggletip align="bottom" autoAlign>
                  <ToggletipButton label="How incidents are counted"><Information size={16} /></ToggletipButton>
                  <ToggletipContent>
                    <strong>{summary.openIncidents.toLocaleString()} open incident{summary.openIncidents === 1 ? '' : 's'}</strong>
                    <p>{summary.incidents.toLocaleString()} affected instance{summary.incidents === 1 ? '' : 's'}. Each appears once in the table, even if several jobs fail.</p>
                    <p>Reports of the same root incident count once.</p>
                  </ToggletipContent>
                </Toggletip>
              </div>
            )}
            {!hasSelection && focusedState && !showIncidentSummary && (
              <DismissibleTag
                type="blue"
                text={processStatuses.find(s => s.id === focusedState)?.label}
                renderIcon={statusAppearance[focusedState].Icon}
                dismissTooltipLabel="Clear status drill-down"
                onClose={() => selectBadge(flowNode, focusedState)}
              />
            )}
            {firstBulkDiagnosticDecision ? (
              <WhyUnavailableLink
                decision={firstBulkDiagnosticDecision}
                style={{ color: 'var(--cds-text-on-color)', fontSize: 'var(--cds-label-01-font-size, 0.75rem)' }}
              />
            ) : null}

            {/* Spacer to push search and actions to the right */}
            <div style={{ flex: 1 }} />

            {/* Action buttons - slide out from search bar's left */}
            <div style={{
              display: 'flex',
              flexDirection: 'row-reverse',
              gap: 0,
              alignItems: 'center',
              overflow: 'hidden',
              maxWidth: hasSelection ? '600px' : '0px',
              opacity: hasSelection ? 1 : 0,
              transition: 'max-width 0.36s ease, opacity 0.24s ease',
            }}>
              <button
                className={actionStyles.bulkCancel}
                style={{ ...getActionBtnStyle(canDelete), background: undefined }}
                disabled={!canDelete}
                onClick={() => {
                  const ids = Object.keys(selectedMap).filter(k => selectedMap[k])
                  if (ids.length === 0) return
                  bulkDeleteModal.openModal()
                }}
                aria-label="Cancel (Batch)"
                title={deleteTitle}
              >
                <CancelIcon size={16} />
                Cancel
              </button>
              <button
                style={getActionBtnStyle(canSuspend)}
                disabled={!canSuspend}
                onMouseEnter={(e) => {
                  e.currentTarget.style.background = 'var(--cds-button-primary-hover)'
                }}
                onMouseLeave={(e) => {
                  e.currentTarget.style.background = 'transparent'
                }}
                onClick={() => {
                  const ids = Object.keys(selectedMap).filter(k => selectedMap[k])
                  if (ids.length === 0) return
                  bulkSuspendModal.openModal()
                }}
                aria-label="Suspend (Batch)"
                title={suspendTitle}
              >
                <SuspendIcon size={16} />
                Suspend
              </button>
              <button
                style={getActionBtnStyle(canMigrate)}
                disabled={!canMigrate}
                onMouseEnter={(e) => {
                  e.currentTarget.style.background = 'var(--cds-button-primary-hover)'
                }}
                onMouseLeave={(e) => {
                  e.currentTarget.style.background = 'transparent'
                }}
                onClick={() => {
                  const ids = Object.keys(selectedMap).filter(k => selectedMap[k])
                  const selKeys = ids.map(id => (instQ.data || []).find(i => i.id === id)?.processDefinitionKey || currentKey).filter(Boolean)
                  const unique = Array.from(new Set(selKeys))
                  if (unique.length > 1) {
                    showAlert('Mixed selection of different process definitions. Please select instances of the same process to migrate.', 'warning')
                    return
                  }
                  const selVers = ids.map(id => (instQ.data || []).find(i => i.id === id) as any).map(i => i?.version).filter((v: any) => v !== undefined && v !== null)
                  const uniqueVers = Array.from(new Set(selVers)) as any[]
                  if (uniqueVers.length > 1) {
                    showAlert('Mixed selection of different source versions. Please select instances from the same version to migrate together.', 'warning')
                    return
                  }
                  const selectedVersion = uniqueVers[0]
                  tenantNavigate(withSelectedEngine('/mission-control/migration/new'), {
                    state: {
                      instanceIds: ids,
                      selectedKey: unique[0] || currentKey,
                      selectedVersion,
                      engineId: selectedEngineId,
                    },
                  })
                }}
                aria-label="Migrate"
                title={migrateTitle}
              >
                <Migrate size={16} />
                Migrate
              </button>
              <button
                style={getActionBtnStyle(canActivate)}
                disabled={!canActivate}
                onMouseEnter={(e) => {
                  e.currentTarget.style.background = 'var(--cds-button-primary-hover)'
                }}
                onMouseLeave={(e) => {
                  e.currentTarget.style.background = 'transparent'
                }}
                onClick={() => {
                  const ids = Object.keys(selectedMap).filter(k => selectedMap[k])
                  if (ids.length === 0) return
                  bulkActivateModal.openModal()
                }}
                aria-label="Resume (Batch)"
                title={activateTitle}
              >
                <ResumeIcon size={16} />
                Resume
              </button>
              <button
                style={getActionBtnStyle(canRetry)}
                disabled={!canRetry}
                onMouseEnter={(e) => {
                  e.currentTarget.style.background = 'var(--cds-button-primary-hover)'
                }}
                onMouseLeave={(e) => {
                  e.currentTarget.style.background = 'transparent'
                }}
                onClick={() => {
                  const ids = Object.keys(selectedMap).filter(k => selectedMap[k])
                  if (ids.length === 0) return
                  bulkRetryModal.openModal()
                }}
                aria-label="Retry failed jobs (Batch)"
                title={retryTitle}
              >
                <RetryIcon size={16} />
                Retry
              </button>
              <button
                style={getActionBtnStyle(hasSelection)}
                onMouseEnter={(e) => {
                  e.currentTarget.style.background = 'var(--cds-button-primary-hover)'
                }}
                onMouseLeave={(e) => {
                  e.currentTarget.style.background = 'transparent'
                }}
                onClick={() => setSelectedMap({})}
                aria-label="Discard selection"
                title="Discard selection"
              >
                Discard
              </button>
            </div>

            {/* Search input */}
            {/* Search moved to sidebar */}
          </div>

          {/* Data Table (scrollable) */}
          <div style={{ flex: 1, minHeight: 0, overflow: 'auto' }}>
            {missingDefinition ? (
              <div role="status" style={{ padding: 16 }}>Process instances require a valid process version. Check the selection in Filters.</div>
            ) : instQ.isError ? (
              <ProcessLoadError
                source="instances"
                error={instQ.error}
                page={page}
                onRetry={() => void processesData.retryPage()}
                onRefresh={() => void instQ.refetch()}
              />
            )
              : instQ.isLoading ? <div role="status">Loading process instances…</div> : !shown && hasNext
              ? <div role="status" style={{ padding: 16 }}>No matches in this range. Continue searching to check more records.</div>
              : <ProcessesDataTable
              sortBy={processesData.sortBy}
              data={instQ.data || []}
              onTerminate={(id) => {
                if (selectedEngineId) terminateModal.openModal({
                  instanceId: id,
                  engineId: selectedEngineId,
                  engineRevision: engineRevisionRef.current,
                })
              }}
              onRetry={(id) => {
                if (!selectedEngineId) return
                setRetryModalEngineId(selectedEngineId)
                setRetryModalEngineRevision(engineRevisionRef.current)
                setRetryModalInstanceId(id)
              }}
              onActivate={(id) => {
                return callAction('PUT', `/mission-control-api/process-instances/${id}/activate${selectedEngineId ? `?engineId=${encodeURIComponent(selectedEngineId)}` : ''}`).then((completedForCurrentEngine) => (
                  completedForCurrentEngine ? instQ.refetch() : undefined
                ))
              }}
              onSuspend={(id) => {
                return callAction('PUT', `/mission-control-api/process-instances/${id}/suspend${selectedEngineId ? `?engineId=${encodeURIComponent(selectedEngineId)}` : ''}`).then((completedForCurrentEngine) => (
                  completedForCurrentEngine ? instQ.refetch() : undefined
                ))
              }}
              selectedMap={selectedMap}
              setSelectedMap={setSelectedMap}
              retryingMap={retryingMap}
              hoveredRowId={hoveredRowId}
              setHoveredRowId={setHoveredRowId}
              processNameMap={processNameMap}
              sortOrder={sortOrder}
              onSortChange={() => useProcessesFilterStore.setState({ sortOrder: sortOrder === 'desc' ? 'asc' : 'desc' })}
              engineId={selectedEngineId}
            />}
          </div>
          {!listUnavailable && (page > 1 || hasNext) && (
            <nav aria-label="Process instance pages" style={{ display: 'flex', justifyContent: 'flex-end', alignItems: 'center', borderTop: '1px solid var(--cds-border-subtle-01)' }}>
              <Button size="sm" kind="ghost" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous page</Button>
              {hasNext && <Button size="sm" kind="ghost" onClick={() => setPage(page + 1)}>
                {continuation === 'unknown' ? 'Continue searching' : 'Next page'}
              </Button>}
            </nav>
          )}
        </div>
        </Pane>
      </SplitPane>
      </div>
      </ContextJobs>

      {/* Modals */}
      <InstanceDetailsModal
        open={detailsModal.isOpen}
        instanceId={detailsModal.data
          && detailsModal.data.engineId === selectedEngineId
          && detailsModal.data.engineRevision === engineRevisionRef.current
          ? detailsModal.data.instanceId
          : null}
        onClose={detailsModal.closeModal}
        histQLoading={histQ.isLoading}
        histQData={histQ.data}
        varsQLoading={varsQ.isLoading}
        varsQData={varsQ.data}
      />

      <RetryModal
        open={!!retryModalInstanceId
          && retryModalEngineId === selectedEngineId
          && retryModalEngineRevision === engineRevisionRef.current}
        instanceId={retryModalInstanceId}
        onClose={() => {
          setRetryModalInstanceId(null)
          setRetryModalEngineId(null)
          setRetryModalEngineRevision(null)
        }}
        allRetryItems={allRetryItems}
        retryJobsQLoading={retryJobsQ.isLoading}
        retryExtTasksQLoading={retryExtTasksQ.isLoading}
        retryJobsQError={retryJobsQ.error}
        retryExtTasksQError={retryExtTasksQ.error}
        retrySelectionMap={retrySelectionMap}
        setRetrySelectionMap={setRetrySelectionMap}
        retryDueMode={retryDueMode}
        setRetryDueMode={setRetryDueMode}
        retryDueInput={retryDueInput}
        setRetryDueInput={setRetryDueInput}
        retryModalBusy={retryModalBusy}
        setRetryModalBusy={setRetryModalBusy}
        retryModalError={retryModalError}
        setRetryModalError={setRetryModalError}
        retryModalSuccess={retryModalSuccess}
        setRetryModalSuccess={setRetryModalSuccess}
        retryJobsQRefetch={() => retryJobsQ.refetch()}
        retryExtTasksQRefetch={() => retryExtTasksQ.refetch()}
        instQRefetch={() => instQ.refetch()}
        engineId={retryModalEngineId ?? undefined}
        interactionKey={retryModalInstanceId && retryModalEngineId && retryModalEngineRevision !== null
          ? `${retryModalEngineId}:${retryModalEngineRevision}:${retryModalInstanceId}`
          : undefined}
        retryDecision={retryModalDecision}
      />

      <BulkOperationModals
        bulkRetryOpen={bulkRetryModal.isOpen}
        bulkRetryBusy={bulkOps.bulkRetryBusy}
        onBulkRetryClose={bulkRetryModal.closeModal}
        onBulkRetryConfirm={async (reason) => {
          await bulkOps.bulkRetry(reason)
        }}
        selectedCount={selectedCount}
        bulkDeleteOpen={bulkDeleteModal.isOpen}
        bulkDeleteBusy={bulkOps.bulkDeleteBusy}
        onBulkDeleteClose={bulkDeleteModal.closeModal}
        onBulkDeleteConfirm={async (reason) => {
          await bulkOps.bulkDelete(reason)
        }}
        bulkSuspendOpen={bulkSuspendModal.isOpen}
        bulkSuspendBusy={bulkOps.bulkSuspendBusy}
        onBulkSuspendClose={bulkSuspendModal.closeModal}
        onBulkSuspendConfirm={async (reason) => {
          await bulkOps.bulkSuspend(reason)
        }}
        bulkActivateOpen={bulkActivateModal.isOpen}
        bulkActivateBusy={bulkOps.bulkActivateBusy}
        onBulkActivateClose={bulkActivateModal.closeModal}
        onBulkActivateConfirm={async (reason) => {
          await bulkOps.bulkActivate(reason)
        }}
        terminateOpen={terminateModal.isOpen
          && terminateModal.data?.engineId === selectedEngineId
          && terminateModal.data?.engineRevision === engineRevisionRef.current}
        onTerminateClose={terminateModal.closeModal}
        onTerminateConfirm={async (reason) => {
          const target = terminateModal.data
          if (
            !target
            || target.engineId !== selectedEngineId
            || target.engineRevision !== engineRevisionRef.current
          ) {
            terminateModal.closeModal()
            return
          }
          try {
            const completedForCurrentEngine = await bulkOps.callAction(
              'DELETE',
              `/mission-control-api/process-instances/${target.instanceId}?deleteReason=${encodeURIComponent(reason || 'Canceled via Mission Control')}&skipCustomListeners=true&skipIoMappings=true&engineId=${encodeURIComponent(target.engineId)}`
            )
            if (!completedForCurrentEngine) return
            if (
              currentEngineIdRef.current !== target.engineId
              || engineRevisionRef.current !== target.engineRevision
            ) return
            await instQ.refetch()
            if (engineRevisionRef.current !== target.engineRevision) return
            terminateModal.closeModal()
          } catch (e) {
            console.error('Failed to terminate instance:', e)
            showAlert('Failed to terminate instance', 'error')
          }
        }}
      />

      <Modal
        open={startProcess.isOpen}
        modalHeading={`Start ${selectedProcess?.label || selectedProcess?.key || 'process'} (v${selectedVersion})`}
        primaryButtonText={startProcess.pending ? 'Starting...' : 'Start process'}
        secondaryButtonText="Cancel"
        primaryButtonDisabled={startProcess.pending || startProcess.blocked || !startProcess.available}
        onRequestClose={startProcess.close}
        onRequestSubmit={startProcess.submit}
        size="sm"
      >
        <div style={{ display: 'grid', gap: 'var(--spacing-4)' }}>
          {startProcess.error ? (
            <InlineNotification
              lowContrast
              kind="error"
              title={startProcess.blocked ? 'Process start needs review' : 'Cannot start process'}
              subtitle={startProcess.error}
              hideCloseButton
            />
          ) : null}
          <TextInput
            id="start-process-business-key"
            labelText="Business key"
            value={startProcess.businessKey}
            onChange={(event: React.ChangeEvent<HTMLInputElement>) => startProcess.setBusinessKey(event.target.value)}
            disabled={startProcess.pending || startProcess.blocked}
            placeholder="Optional business key"
          />
          <TextArea
            id="start-process-variables"
            labelText="Variables JSON"
            value={startProcess.variablesJson}
            onChange={(event: React.ChangeEvent<HTMLTextAreaElement>) => startProcess.setVariablesJson(event.target.value)}
            disabled={startProcess.pending || startProcess.blocked}
            placeholder={'{\n  "customerId": { "value": "C-100", "type": "String" }\n}'}
            rows={6}
          />
        </div>
      </Modal>

      <AlertModal
        open={alertState.open}
        onClose={closeAlert}
        kind={alertState.kind}
        title={alertState.title}
        message={alertState.message}
      />
    </div>
    </PageLoader>
  )
}
