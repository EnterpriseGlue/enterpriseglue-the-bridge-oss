import { useVariableRead } from '../shared/api/useVariableRead.js'
import { parseTypedVariableValue, parseBulkVariableInput } from './components/variableValues'
import React from 'react'
import { useParams, useLocation } from 'react-router-dom'
import { useTenantNavigate } from '../../../shared/hooks/useTenantNavigate'
import { sanitizePathParam } from '../../../shared/utils/sanitize'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import styles from './styles/InstanceDetail.module.css'
import { Modal, Select, BreadcrumbItem, SelectItem, TextInput, TextArea, InlineNotification, Button } from '@carbon/react'
import { Launch } from '@carbon/icons-react'
import { BreadcrumbBar } from '../../shared/components/BreadcrumbBar'
import type { ElementLinkInfo } from '../../shared/components/viewer/viewerTypes'
import { SplitPane, Pane } from 'react-split-pane'
import { useAlert } from '../../../shared/hooks/useAlert'
import { PageLoader } from '../../../shared/components/PageLoader'
import { LoadErrorState } from '../shared/components/LoadErrorState'
import { processExecutionRows, useInstanceData } from './components/hooks/useInstanceData'
import { useEngineSelection } from '../../../components/EngineSelector'
import { DiagramStatus } from '../../shared/components/viewer/DiagramStatus'
import { useDiagramOverlays } from './components/hooks/useDiagramOverlays'
import { useVariableEditor } from './components/hooks/useVariableEditor'
import { useInstanceRetry } from './components/hooks/useInstanceRetry'
import { useInstanceModification } from './components/hooks/useInstanceModification'
import { useModificationOverlays } from './components/hooks/useModificationOverlays'
import { useModificationPopover } from './components/hooks/useModificationPopover'
import { useNodeMetadata } from './components/hooks/useNodeMetadata'
import { useSplitPaneState } from '../shared/hooks/useSplitPaneState'
import { useBpmnElementSelection } from './components/hooks/useBpmnElementSelection'
import { useElementLinkPillOverlay } from './components/hooks/useElementLinkPillOverlay'
import { getUiErrorMessage } from '../../../shared/api/apiErrorUtils'
import { apiClient } from '../../../shared/api/client'
import { fetchList } from '../../../shared/api/fetchList';
import { useStarbaseEditBridge } from '../shared/useStarbaseEditBridge'
import { BridgeAccessNotice } from '../../../shared/auth/BridgeAccessNotice'
import { getProcessInstanceVariableHistory, modifyProcessInstanceVariables } from './api/processInstances'
import type { DecisionIo, HistoricDecisionInstanceLite, VariableHistoryTarget } from './components/types'
import { ProcessInstanceDiagramPane } from './components/ProcessInstanceDiagramPane'
import { ProcessInstanceBottomPane } from './components/ProcessInstanceBottomPane'
import { ProcessInstanceModals } from './components/ProcessInstanceModals'
import { EngineAccessError, isEngineAccessError } from '../shared/components/EngineAccessError'
import { ApplyModificationsModal } from './components/modals/ApplyModificationsModal'
import { useActionDecision } from '../../../shared/auth/guards'
import type { UiAuthzDecision } from '@enterpriseglue/shared/authz/permission-actions.js'
import type { ProcessEditTarget } from '@enterpriseglue/shared/schemas/mission-control/edit-target.js'
import { withEngineContext } from '../shared/engineContext'
import {
  SPLIT_PANE_STORAGE_KEY,
  SPLIT_PANE_VERTICAL_STORAGE_KEY,
  DEFAULT_SPLIT_SIZE,
  DEFAULT_VERTICAL_SPLIT_SIZE,
} from './components/utils'

const INSTANCE_COUNTS_STORAGE_KEY = 'mission-control-show-instance-counts'

function withRuntimeActionDecision(
  fallback: UiAuthzDecision,
  decision: { allowed: boolean; reason?: string } | undefined,
): UiAuthzDecision {
  if (!decision) {
    return {
      ...fallback,
      allowed: false,
      state: 'disabled',
      reason: 'Action decision unavailable for this runtime resource',
      reasonCode: 'runtime_decision_unavailable',
    }
  }
  return {
    ...fallback,
    allowed: decision.allowed,
    state: decision.allowed ? 'allowed' : 'disabled',
    reason: decision.allowed ? 'Allowed for this runtime resource' : decision.reason || 'Action unavailable for this runtime resource',
  }
}

export default function ProcessInstanceDetailPage() {
  const { instanceId } = useParams<{ instanceId: string }>()
  const { tenantNavigate, toTenantPath } = useTenantNavigate()
  const location = useLocation()
  const queryClient = useQueryClient()
  const { alertState, showAlert, closeAlert } = useAlert()
  const engineSelection = useEngineSelection()
  const selectedEngineId = engineSelection.selectedEngineId
  const currentEngineIdRef = React.useRef(selectedEngineId)
  const lastRenderedEngineIdRef = React.useRef(selectedEngineId)
  const engineRevisionRef = React.useRef(0)
  if (lastRenderedEngineIdRef.current !== selectedEngineId) {
    lastRenderedEngineIdRef.current = selectedEngineId
    engineRevisionRef.current += 1
  }
  currentEngineIdRef.current = selectedEngineId
  React.useEffect(() => () => { engineRevisionRef.current += 1 }, [])



  // Early return if no instanceId
  if (!instanceId) {
    return (
      <div className={styles.notFoundContainer}>
        <h3>Instance not found</h3>
        <p>No instance ID provided</p>
      </div>
    )
  }

  const selectedEngineResource = React.useMemo(
    () => ({ type: 'engine' as const, id: selectedEngineId ?? null }),
    [selectedEngineId]
  )
  const snapshotSuspensionDecision = useActionDecision('engine.runtime.process-instances.suspension.update', selectedEngineResource)
  const snapshotRetryDecision = useActionDecision('engine.runtime.process-instances.retry', selectedEngineResource)
  const snapshotModifyDecision = useActionDecision('engine.runtime.process-instances.modify', selectedEngineResource)
  const snapshotTerminateDecision = useActionDecision('engine.runtime.process-instances.delete', selectedEngineResource)
  const snapshotVariablesUpdateDecision = useActionDecision('engine.runtime.process-instances.variables.update', selectedEngineResource)
  const notifyDeniedAction = React.useCallback((decision: UiAuthzDecision) => {
    if (decision.allowed) return false
    showAlert(decision.reason || 'Action unavailable', 'warning', 'Action unavailable')
    return true
  }, [showAlert])

  // Split pane state with localStorage persistence
  const { size: splitSize, handleChange: handleSplitChange } = useSplitPaneState({
    storageKey: SPLIT_PANE_STORAGE_KEY,
    defaultSize: DEFAULT_SPLIT_SIZE,
  })

  const { size: verticalSplitSize, handleChange: handleVerticalSplitChange } = useSplitPaneState({
    storageKey: SPLIT_PANE_VERTICAL_STORAGE_KEY,
    defaultSize: DEFAULT_VERTICAL_SPLIT_SIZE,
  })

  // ========== HOOK INTEGRATIONS ==========

  // 1. Data Fetching Hook
  const instanceData = useInstanceData(instanceId!, {
    // The browser snapshot intentionally omits runtime-resource grants. The
    // history read below is the bootstrap for the live-instance read, so let
    // the authoritative route decide instead of suppressing a valid scoped
    // request client-side.
    historyProcessInstanceEnabled: true,
    // These reads are independently authorized by the backend against the
    // resolved runtime resource. Do not turn an intentionally incomplete
    // engine-level browser snapshot into a client-side denial.
    variablesEnabled: true,
    historicVariablesEnabled: true,
    activityTreeEnabled: true,
    activityHistoryEnabled: true,
    incidentsEnabled: true,
    jobsEnabled: true,
    externalTasksEnabled: true,
  })
  const {
    histQ,
    runtimeQ,
    xmlQ,
    varsQ,
    histVarsQ,
    actQ,
    activityTreeQ,
    incidentsQ,
    retryJobsQ,
    retryExtTasksQ,
    defId,
    defKey,
    defName,
    defVersion,
    sortedActs,
    runtimeActivityInstances,
    allRetryItems,
    jobById,
    incidentActivityIds,
    activityIdToInstances,
    clickableActivityIds,
    lookupVarType,
    parentId,
    status,
  } = instanceData
  // Breadcrumb identity belongs to the opened instance. A persisted overview
  // filter may reference a different process when a detail URL is opened
  // directly or in another tab.
  const processLabel = defName && defName !== '--'
    ? `${defName}${defVersion !== null ? ` (v${defVersion})` : ''}`
    : null
  const runtimeActionDecisions = runtimeQ.data?.runtimeActionDecisions
  const suspensionDecision = withRuntimeActionDecision(snapshotSuspensionDecision, runtimeActionDecisions?.suspension)
  const retryDecision = withRuntimeActionDecision(snapshotRetryDecision, runtimeActionDecisions?.retry)
  const terminateDecision = withRuntimeActionDecision(snapshotTerminateDecision, runtimeActionDecisions?.terminate)
  const modifyDecision = withRuntimeActionDecision(snapshotModifyDecision, runtimeActionDecisions?.modify)
  const variablesUpdateDecision = withRuntimeActionDecision(snapshotVariablesUpdateDecision, runtimeActionDecisions?.variablesUpdate)

  // A successful variable write is authoritative even when an engine adapter
  // has a short read-after-write delay. Keep the confirmed change in the live
  // query after its refresh, so the operator does not see an apparently lost
  // update while the next normal fetch converges with the engine.
  const mergeKnownVariables = React.useCallback((modifications: Record<string, { value: any; type: string } | null>) => {
    queryClient.setQueryData<Record<string, { value: any; type: string; valueRedacted?: boolean }>>(
      ['mission-control', 'vars', instanceId, selectedEngineId],
      (current) => {
        if (!current) return undefined
        const next = { ...current }
        for (const [name, variable] of Object.entries(modifications)) {
          // An object read can contain masked fields. Never overwrite the
          // authorized response with the unmasked editor or upload draft.
          if (current[name]?.valueRedacted || variable?.type === 'Object' || variable?.type === 'Json') continue
          if (variable === null) delete next[name]
          else next[name] = variable
        }
        return next
      },
    )
  }, [instanceId, queryClient, selectedEngineId])

  const showModifyAction = status === 'ACTIVE'
  const activityOverlayData = React.useMemo(() => {
    if (runtimeActivityInstances.length === 0) return actQ.data || []
    const liveKeys = new Set(runtimeActivityInstances.map((activity) => activity.activityInstanceId || activity.id))
    const historicRows = (actQ.data || []).filter((activity) => {
      if (activity.endTime) return true
      return !liveKeys.has(activity.activityInstanceId || activity.id)
    })
    const historyById = new Map((actQ.data || []).map(a => [a.activityInstanceId || a.id, a]))
    const liveRows = runtimeActivityInstances.map(a => {
      const history = historyById.get(a.activityInstanceId || a.id)
      return { ...a, startTime: history?.startTime, executionId: a.executionId || history?.executionId }
    })
    return [...historicRows, ...liveRows]
  }, [actQ.data, runtimeActivityInstances])
  const activityOverlayQ = React.useMemo(
    () => ({
      ...actQ,
      // Without incident data, a failed execution can look active on the diagram.
      data: incidentsQ.isError || actQ.isError || activityTreeQ.isError ? undefined : activityOverlayData,
      isLoading: actQ.isLoading || activityTreeQ.isLoading,
      isError: actQ.isError || activityTreeQ.isError,
    }),
    [actQ, activityOverlayData, activityTreeQ.isError, activityTreeQ.isLoading, incidentsQ.isError]
  )

  // Compute set of activity IDs with currently active (running) instances
  // Also include activity IDs from open incidents (e.g. async-before failures
  // where the activity instance may not yet exist in history)
  const activeActivityIds = React.useMemo(() => {
    const ids = new Set<string>()
    for (const a of activityOverlayData) {
      if (a.activityId && !a.endTime && !(a as any).canceled) {
        ids.add(a.activityId)
      }
    }
    for (const inc of incidentsQ.data || []) {
      if (inc?.activityId) {
        ids.add(inc.activityId)
      }
    }
    return ids
  }, [activityOverlayData, incidentsQ.data])

  // Build a lookup from activityId → activityName using activity history data
  const activityNameMap = React.useMemo(() => {
    const map = new Map<string, string>()
    for (const a of activityOverlayData) {
      if (a.activityId && a.activityName && !map.has(a.activityId)) {
        map.set(a.activityId, a.activityName)
      }
    }
    return map
  }, [activityOverlayData])

  // 2. Diagram Overlays Hook
  // Check if process instance is suspended (from runtime data)
  const isSuspended = Boolean(runtimeQ.data?.suspended ?? (status === 'SUSPENDED'))
  const [diagramImportRevision, setDiagramImportRevision] = React.useState(0)
  const [showTokenPassCounts, setShowTokenPassCounts] = React.useState(() => {
    try {
      if (typeof window === 'undefined') return false
      return window.localStorage.getItem(INSTANCE_COUNTS_STORAGE_KEY) === '1'
    } catch {
      return false
    }
  })
  React.useEffect(() => {
    try {
      if (typeof window === 'undefined') return
      window.localStorage.setItem(INSTANCE_COUNTS_STORAGE_KEY, showTokenPassCounts ? '1' : '0')
    } catch {}
  }, [showTokenPassCounts])
  const { viewerApi, setViewerApi, bpmnRef, applyOverlays, counts, direct, propagated, incidentExecutions } = useDiagramOverlays(activityOverlayQ, incidentsQ, { isSuspended, showTokenPassCounts })
  const handleDiagramImported = React.useCallback(() => {
    applyOverlays()
    setDiagramImportRevision((revision) => revision + 1)
  }, [applyOverlays])

  // 3. Variable Editor Hook
  const variableEditor = useVariableEditor({
    instanceId: instanceId!,
    varsQ,
    engineId: selectedEngineId,
    onVariableSaved: (name, variable) => mergeKnownVariables({ [name]: variable }),
  })
  const {
    editingVarKey,
    editingVarType,
    editingVarValue,
    setEditingVarType,
    setEditingVarValue,
    editVarBusy,
    editVarError,
    setEditVarError,
    openVariableEditor,
    closeVariableEditor,
    submitVariableEdit,
  } = variableEditor
  const [historySelection, setHistorySelection] = React.useState<Pick<VariableHistoryTarget,
    'scope' | 'variableName' | 'variableInstanceId'> & { engineId?: string | null } | null>(null)
  // Hold identifiers only. Resolve values afresh from the server-authorized
  // row so a modal cannot outlive a permission downgrade or scope change.
  const variableHistoryTarget = React.useMemo<VariableHistoryTarget | null>(() => {
    if (!historySelection || historySelection.engineId !== selectedEngineId) return null
    const { variableName, variableInstanceId, scope } = historySelection
    const historic = variableInstanceId ? histVarsQ.data?.find(entry =>
      entry.id === variableInstanceId && entry.name === variableName) : undefined
    if (variableInstanceId && !historic) return null
    const current = scope === 'local' ? historic : varsQ.data?.[variableName]
    if (!current) return null
    const restricted = current.valueRedacted === true || historic?.valueRedacted === true
    return {
      variableName, variableInstanceId, scope, currentType: current.type,
      activityInstanceId: historic?.activityInstanceId, valueRedacted: restricted,
      ...(!restricted ? { currentValue: current.value, valueInfo: current.valueInfo, javaPreview: current.javaPreview, binaryPreview: current.binaryPreview } : {}),
    }
  }, [historySelection, selectedEngineId, histVarsQ.data, varsQ.data])
  React.useEffect(() => {
    if (historySelection && !variableHistoryTarget) setHistorySelection(null)
  }, [historySelection, variableHistoryTarget])
  const editableRow = editingVarKey ? varsQ.data?.[editingVarKey] : undefined
  const canKeepEditor = !!editableRow && !editableRow.binaryPreview && !editableRow.valueRedacted && variablesUpdateDecision.allowed
  React.useEffect(() => {
    if (editingVarKey && !canKeepEditor) closeVariableEditor()
  }, [editingVarKey, canKeepEditor, closeVariableEditor])
  const openAuthorizedVariableEditor = React.useCallback((name: string, value: any) => {
    if (notifyDeniedAction(variablesUpdateDecision)) return
    openVariableEditor(name, value)
  }, [notifyDeniedAction, openVariableEditor, variablesUpdateDecision])
  const submitAuthorizedVariableEdit = React.useCallback(() => {
    if (notifyDeniedAction(variablesUpdateDecision)) return
    submitVariableEdit()
  }, [notifyDeniedAction, submitVariableEdit, variablesUpdateDecision])
  const openVariableHistory = React.useCallback((target: VariableHistoryTarget) => {
    const { scope, variableName, variableInstanceId } = target
    setHistorySelection({ scope, variableName, variableInstanceId, engineId: selectedEngineId })
  }, [selectedEngineId])
  const closeVariableHistory = React.useCallback(() => {
    setHistorySelection(null)
  }, [])
  const variableHistoryQ = useVariableRead({
    queryKey: ['mission-control', 'variable-history', instanceId, selectedEngineId, variableHistoryTarget?.variableInstanceId, variableHistoryTarget?.valueRedacted],
    queryFn: (signal) => getProcessInstanceVariableHistory(instanceId!, variableHistoryTarget!.variableInstanceId!, selectedEngineId, signal),
    enabled: !!instanceId && !!selectedEngineId && !!variableHistoryTarget?.variableInstanceId,
  })

  // 4. Retry Logic Hook
  const retry = useInstanceRetry({
    instanceId: instanceId!,
    allRetryItems,
    retryJobsQ,
    retryExtTasksQ,
    incidentsQ,
    actQ,
    engineId: selectedEngineId,
    retryDecision,
  })
  const {
    retryModalOpen,
    setRetryModalOpen,
    retryActivityFilter,
    setRetryActivityFilter,
    retrySelectionMap,
    setRetrySelectionMap,
    retryDueMode,
    setRetryDueMode,
    retryDueInput,
    setRetryDueInput,
    retryBusy,
    filteredRetryItems,
    submitRetrySelection,
    openRetryModal,
  } = retry

  // 4. Modification Mode Hook
  const modification = useInstanceModification({
    instanceId: instanceId!,
    status,
    actQ,
    incidentsQ,
    runtimeQ,
    engineId: selectedEngineId,
  })
  const {
    isModMode,
    modPlan,
    selectedActivityId,
    moveSourceActivityId,
    showModIntro,
    suppressIntroNext,
    discardConfirmOpen,
    applyBusy,
    queuedModActivityId,
    setIsModMode,
    setSelectedActivityId,
    setShowModIntro,
    setSuppressIntroNext,
    setDiscardConfirmOpen,
    setQueuedModActivityId,
    openModificationIntro,
    requestExitModificationMode,
    addPlanOperation,
    toggleMoveForSelection,
    removePlanItem,
    movePlanItem,
    updatePlanItemVariables,
    undoLastOperation,
    addMoveToHere,
    applyModifications,
    discardModifications,
  } = modification

  // 5. Modification Diagram Overlays Hook
  useModificationOverlays({
    bpmnRef,
    modPlan,
    isModMode,
    moveSourceActivityId,
  })

  // 5b. Modification Popover Hook (click-to-modify on diagram)
  const handleMoveToHere = React.useCallback((targetActivityId: string) => {
    const activeIds = [...activeActivityIds].filter(id => id !== targetActivityId)
    if (activeIds.length === 0) return
    addMoveToHere(targetActivityId, activeIds)
  }, [activeActivityIds, addMoveToHere])

  useModificationPopover({
    bpmnRef,
    isModMode,
    selectedActivityId,
    moveSourceActivityId,
    activeActivityIds,
    addPlanOperation,
    toggleMoveForSelection,
    onMoveToHere: handleMoveToHere,
  })

  // 6. Node Metadata Hook (I/O mappings and node info)
  const { ioMappings, selectedNodeMeta, formatMappingValue, formatMappingType } = useNodeMetadata({
    selectedActivityId,
    bpmnRef,
    xmlData: xmlQ.data,
    lookupVarType,
  })

  // 7. BPMN Element Selection Hook
  const { selectedActivityName } = useBpmnElementSelection({
    bpmnRef,
    clickableActivityIds,
    selectedActivityId,
    setSelectedActivityId,
    viewerApi,
    xmlData: xmlQ.data,
    actQData: actQ.data || [],
    isModMode,
    queuedModActivityId,
    setQueuedModActivityId,
  })

  // Local state (not from hooks)
  const [rightTab, setRightTab] = React.useState<'variables' | 'io'>('variables')
  const [incidentId, setIncidentId] = React.useState<string | null>(null)
  const [terminateConfirmOpen, setTerminateConfirmOpen] = React.useState(false)
  const [terminateEngineId, setTerminateEngineId] = React.useState<string | null>(null)
  const [hoveredActivityId, setHoveredActivityId] = React.useState<string | null>(null)
  const [historyContext, setHistoryContext] = React.useState<any | null>(null)
  const [selectedActivityInstanceId, setSelectedActivityInstanceId] = React.useState<string | null>(null)

  const [addVariableOpen, setAddVariableOpen] = React.useState(false)
  const [addVariableEngineId, setAddVariableEngineId] = React.useState<string | null>(null)
  const [addVariableName, setAddVariableName] = React.useState('')
  const [addVariableType, setAddVariableType] = React.useState<string>('String')
  const [addVariableValue, setAddVariableValue] = React.useState('')
  const [addVariableBusy, setAddVariableBusy] = React.useState(false)
  const [addVariableError, setAddVariableError] = React.useState<string | null>(null)

  const [applyModalOpen, setApplyModalOpen] = React.useState(false)
  const [bulkUploadOpen, setBulkUploadOpen] = React.useState(false)
  const [bulkUploadEngineId, setBulkUploadEngineId] = React.useState<string | null>(null)
  const [bulkUploadValue, setBulkUploadValue] = React.useState('')
  const [bulkUploadBusy, setBulkUploadBusy] = React.useState(false)
  const [bulkUploadError, setBulkUploadError] = React.useState<string | null>(null)

  const previousInteractionEngineIdRef = React.useRef(selectedEngineId)
  React.useEffect(() => {
    if (previousInteractionEngineIdRef.current === selectedEngineId) return
    setIncidentId(null)
    setHistoryContext(null)
    setHoveredActivityId(null)
    setHistorySelection(null)
    setTerminateConfirmOpen(false)
    setTerminateEngineId(null)
    setAddVariableOpen(false)
    setAddVariableEngineId(null)
    setAddVariableName('')
    setAddVariableType('String')
    setAddVariableValue('')
    setAddVariableBusy(false)
    setAddVariableError(null)
    setBulkUploadOpen(false)
    setBulkUploadEngineId(null)
    setBulkUploadValue('')
    setBulkUploadBusy(false)
    setBulkUploadError(null)
    setApplyModalOpen(false)
    setSelectedActivityId(null)
    setSelectedActivityInstanceId(null)
    previousInteractionEngineIdRef.current = selectedEngineId
  }, [selectedEngineId, setSelectedActivityId])

  const openAddVariableModal = React.useCallback(() => {
    if (!selectedEngineId) return
    setAddVariableName('')
    setAddVariableType('String')
    setAddVariableValue('')
    setAddVariableError(null)
    setAddVariableEngineId(selectedEngineId)
    setAddVariableOpen(true)
  }, [selectedEngineId])

  const openBulkUploadModal = React.useCallback(() => {
    if (!selectedEngineId) return
    setBulkUploadValue('')
    setBulkUploadError(null)
    setBulkUploadEngineId(selectedEngineId)
    setBulkUploadOpen(true)
  }, [selectedEngineId])

  const submitAddVariable = React.useCallback(async () => {
    if (!instanceId) return
    if (!selectedEngineId || addVariableEngineId !== selectedEngineId) {
      setAddVariableOpen(false)
      setAddVariableEngineId(null)
      return
    }
    const requestEngineId = addVariableEngineId
    const requestEngineRevision = engineRevisionRef.current
    const isCurrentRequest = () => (
      currentEngineIdRef.current === requestEngineId
      && engineRevisionRef.current === requestEngineRevision
    )
    const key = addVariableName.trim()
    if (!key) {
      setAddVariableError('Variable name is required')
      return
    }
    setAddVariableBusy(true)
    setAddVariableError(null)
    try {
      const parsed = parseTypedVariableValue(addVariableValue, addVariableType)
      await modifyProcessInstanceVariables(instanceId, {
        modifications: { [key]: { value: parsed, type: addVariableType } },
        engineId: requestEngineId,
      })
      if (!isCurrentRequest()) return
      await varsQ.refetch()
      if (!isCurrentRequest()) return
      mergeKnownVariables({ [key]: { value: parsed, type: addVariableType } })
      setAddVariableOpen(false)
      setAddVariableEngineId(null)
    } catch (e: any) {
      if (isCurrentRequest()) {
        setAddVariableError(getUiErrorMessage(e, 'Failed to add variable'))
      }
    } finally {
      if (isCurrentRequest()) setAddVariableBusy(false)
    }
  }, [instanceId, addVariableEngineId, addVariableName, addVariableType, addVariableValue, mergeKnownVariables, selectedEngineId, varsQ])

  const submitBulkUpload = React.useCallback(async () => {
    if (!instanceId) return
    if (!selectedEngineId || bulkUploadEngineId !== selectedEngineId) {
      setBulkUploadOpen(false)
      setBulkUploadEngineId(null)
      return
    }
    const requestEngineId = bulkUploadEngineId
    const requestEngineRevision = engineRevisionRef.current
    const isCurrentRequest = () => (
      currentEngineIdRef.current === requestEngineId
      && engineRevisionRef.current === requestEngineRevision
    )
    setBulkUploadBusy(true)
    setBulkUploadError(null)
    try {
      const parsed = parseBulkVariableInput(bulkUploadValue)
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('Bulk upload JSON must be an object')
      }

      const modifications: Record<string, { value: any; type: string }> = Object.create(null)
      for (const [k, v] of Object.entries(parsed)) {
        if (!k) continue
        if (v && typeof v === 'object' && !Array.isArray(v) && 'value' in (v as any) && 'type' in (v as any)) {
          modifications[k] = { value: (v as any).value, type: String((v as any).type) }
          continue
        }
        const jsType = typeof v
        if (v === null) {
          modifications[k] = { value: null, type: 'String' }
        } else if (jsType === 'boolean') {
          modifications[k] = { value: v, type: 'Boolean' }
        } else if (jsType === 'number') {
          modifications[k] = { value: v, type: 'Double' }
        } else if (jsType === 'object') {
          modifications[k] = { value: v, type: 'Json' }
        } else {
          modifications[k] = { value: String(v), type: 'String' }
        }
      }

      if (Object.keys(modifications).length === 0) {
        throw new Error('No variables found to upload')
      }

      await modifyProcessInstanceVariables(instanceId, {
        modifications,
        engineId: requestEngineId,
      })
      if (!isCurrentRequest()) return
      await varsQ.refetch()
      if (!isCurrentRequest()) return
      mergeKnownVariables(modifications)
      setBulkUploadOpen(false)
      setBulkUploadEngineId(null)
    } catch (e: any) {
      if (isCurrentRequest()) {
        setBulkUploadError(getUiErrorMessage(e, 'Failed to upload variables'))
      }
    } finally {
      if (isCurrentRequest()) setBulkUploadBusy(false)
    }
  }, [instanceId, bulkUploadEngineId, bulkUploadValue, mergeKnownVariables, selectedEngineId, varsQ])

  const selectedNodeVariables = React.useMemo(() => {
    if (!selectedActivityId) return null
    if (selectedActivityInstanceId) {
      return (histVarsQ.data || []).filter((v: any) => v?.activityInstanceId === selectedActivityInstanceId)
    }
    const ids = new Set(activityIdToInstances.get(selectedActivityId) || [])
    if (!ids.size) return []
    return (histVarsQ.data || []).filter((v: any) => v?.activityInstanceId && ids.has(v.activityInstanceId))
  }, [selectedActivityId, selectedActivityInstanceId, histVarsQ.data, activityIdToInstances])

  const globalVariableHistoryTargetsByName = React.useMemo(() => {
    const out: Record<string, VariableHistoryTarget> = Object.create(null)
    if (!instanceId) return out
    for (const entry of processExecutionRows(histVarsQ.data || [], instanceId)) {
      if (!entry?.name || out[entry.name]) continue
      out[entry.name] = {
        variableInstanceId: entry.id || null,
        variableName: entry.name,
        scope: 'global',
        activityInstanceId: entry.activityInstanceId || null,
        currentType: entry.type || null,
        valueRedacted: entry.valueRedacted === true,
      }
    }

    for (const [name, meta] of Object.entries(varsQ.data || {})) {
      if (out[name]) continue
      out[name] = {
        variableInstanceId: null,
        variableName: name,
        scope: 'global',
        activityInstanceId: null,
        currentType: (meta as any)?.type ?? null,
        valueRedacted: (meta as any)?.valueRedacted === true,
      }
    }

    return out
  }, [histVarsQ.data, instanceId, varsQ.data])

  const variableHistoryError = variableHistoryQ.error
    ? getUiErrorMessage(variableHistoryQ.error, 'Failed to load variable history')
    : null

  const withSelectedEngine = React.useCallback(
    (path: string) => withEngineContext(path, selectedEngineId),
    [selectedEngineId],
  )
  const navigateWithSelectedEngine = React.useCallback(
    (path: string) => tenantNavigate(withSelectedEngine(path)),
    [tenantNavigate, withSelectedEngine],
  )

  const selectedDecisionInstanceQ = useQuery<HistoricDecisionInstanceLite | null>({
    queryKey: ['mission-control', 'selected-decision', selectedEngineId, instanceId, selectedActivityId, selectedActivityInstanceId, selectedNodeMeta?.decisionRef || ''],
    queryFn: async () => {
      if (!instanceId || (!selectedActivityId && !selectedActivityInstanceId && !selectedNodeMeta?.decisionRef)) return null
      const params = new URLSearchParams()
      params.set('processInstanceId', instanceId)
      params.set('sortBy', 'evaluationTime')
      params.set('sortOrder', 'desc')
      params.set('maxResults', '50')
      const all = await fetchList<HistoricDecisionInstanceLite>(withSelectedEngine(`/mission-control-api/history/decisions?${params.toString()}`), undefined, { credentials: 'include' })
      if (!all || all.length === 0) return null

      let candidates: HistoricDecisionInstanceLite[] = []

      if (selectedActivityInstanceId) {
        candidates = all.filter((d: HistoricDecisionInstanceLite) => d.activityInstanceId === selectedActivityInstanceId)
      }

      if (selectedActivityId) {
        candidates = candidates.length > 0 ? candidates : all.filter((d: HistoricDecisionInstanceLite) => d.activityId === selectedActivityId)
      }

      if ((!candidates || candidates.length === 0) && selectedNodeMeta?.decisionRef) {
        candidates = all.filter((d: HistoricDecisionInstanceLite) => d.decisionDefinitionKey === selectedNodeMeta.decisionRef)
      }

      if (!candidates || candidates.length === 0) return null
      return candidates[0]
    },
    enabled: !!selectedEngineId && !!instanceId && (!!selectedActivityId || !!selectedNodeMeta?.decisionRef || !!selectedActivityInstanceId),
  })

  const selectedDecisionInstance = selectedDecisionInstanceQ.data || null
  const shouldShowDecisionPanel = React.useMemo(() => !!selectedDecisionInstance, [selectedDecisionInstance])

  const decisionInputsQ = useQuery<DecisionIo[]>({
    queryKey: ['mission-control', 'selected-decision-inputs', selectedEngineId, selectedDecisionInstance?.id],
    queryFn: () => fetchList<DecisionIo>(withSelectedEngine(`/mission-control-api/history/decisions/${selectedDecisionInstance?.id}/inputs`), undefined, { credentials: 'include' }),
    enabled: !!selectedEngineId && !!selectedDecisionInstance?.id,
  })

  const decisionOutputsQ = useQuery<DecisionIo[]>({
    queryKey: ['mission-control', 'selected-decision-outputs', selectedEngineId, selectedDecisionInstance?.id],
    queryFn: () => fetchList<DecisionIo>(withSelectedEngine(`/mission-control-api/history/decisions/${selectedDecisionInstance?.id}/outputs`), undefined, { credentials: 'include' }),
    enabled: !!selectedEngineId && !!selectedDecisionInstance?.id,
  })

  // Hover highlight marker (Camunda-like): highlight BPMN element when hovering history list
  const lastHoverRef = React.useRef<string | null>(null)
  React.useEffect(() => {
    if (!bpmnRef.current) return
    const canvas = bpmnRef.current.get && bpmnRef.current.get('canvas')
    if (!canvas) return

    // Remove previous hover marker
    if (lastHoverRef.current) {
      try {
        canvas.removeMarker(lastHoverRef.current, 'highlight-hover')
      } catch {}
      lastHoverRef.current = null
    }

    // Add new hover marker
    if (hoveredActivityId) {
      try {
        canvas.addMarker(hoveredActivityId, 'highlight-hover')
        lastHoverRef.current = hoveredActivityId
      } catch {}
    }

    return () => {
      if (!lastHoverRef.current) return
      try {
        canvas.removeMarker(lastHoverRef.current, 'highlight-hover')
      } catch {}
      lastHoverRef.current = null
    }
  }, [hoveredActivityId, bpmnRef])

  // Re-apply overlays when activity/incident data changes or viewer becomes ready
  React.useEffect(() => {
    if (viewerApi && xmlQ.data) {
      applyOverlays()
    }
  }, [viewerApi, xmlQ.data, actQ.data, incidentsQ.data, isModMode, modPlan, applyOverlays])


  function fmt(ts?: string|null) {
    if (!ts) return '--'
    const d = new Date(ts)
    if (isNaN(d.getTime())) return '--'
    const day = String(d.getDate()).padStart(2, '0')
    const month = String(d.getMonth() + 1).padStart(2, '0')
    const year = d.getFullYear()
    const hours = String(d.getHours()).padStart(2, '0')
    const minutes = String(d.getMinutes()).padStart(2, '0')
    const seconds = String(d.getSeconds()).padStart(2, '0')
    return `${day}-${month}-${year} ${hours}:${minutes}:${seconds}`
  }

  async function callAction(method: 'PUT'|'DELETE', path: string) {
    try {
      if (method === 'DELETE') {
        await apiClient.delete(path, { credentials: 'include' })
      } else {
        await apiClient.put(path, {}, { credentials: 'include' })
      }
    } catch (e: any) {
      const message = getUiErrorMessage(e, 'Action failed')
      console.error('Action failed:', message)
      showAlert(`Action failed: ${message}`, 'error')
      throw e
    }
  }

  React.useEffect(() => {
    if (!bpmnRef.current) return
    const eventBus = bpmnRef.current.get('eventBus')
    if (!eventBus) return
    const handler = (e: any) => {
      if (!isModMode) return
      const el = e?.element
      if (!el || !el.businessObject) return
      if (el.waypoints) return
      const id = el.businessObject.id || el.id
      if (!id) return
      setSelectedActivityInstanceId(null)
      setSelectedActivityId(id)
    }
    eventBus.on('element.click', handler)
    return () => {
      eventBus.off('element.click', handler)
    }
  }, [isModMode, setSelectedActivityId])

  React.useEffect(() => {
    if (!selectedActivityId && selectedActivityInstanceId) {
      setSelectedActivityInstanceId(null)
    }
  }, [selectedActivityId, selectedActivityInstanceId])

  const instanceIncidents = incidentsQ.isError ? [] : incidentsQ.data || []
  const incidentCount = instanceIncidents.length
  const currentHistory = selectedActivityId && historyContext?.activityId === selectedActivityId ? historyContext : null
  const selectedIncident = selectedActivityId
    ? instanceIncidents.find(i => i.activityId === selectedActivityId &&
        (!currentHistory?.executionId || !i.executionId || i.executionId === currentHistory.executionId))
    : undefined
  const incidentInChild = !!selectedIncident && [selectedIncident.causeIncidentId, selectedIncident.rootCauseIncidentId]
    .some(cause => !!cause && cause !== selectedIncident.id)
  const showIncidentBanner = incidentCount > 0

  const processVersion = React.useMemo(() => {
    const fromHistory = Number(histQ.data?.processDefinitionVersion)
    if (Number.isFinite(fromHistory) && fromHistory > 0) return Math.trunc(fromHistory)

    const fromRuntime = Number((runtimeQ.data as any)?.processDefinitionVersion)
    if (Number.isFinite(fromRuntime) && fromRuntime > 0) return Math.trunc(fromRuntime)

    const defIdSource = String(defId || histQ.data?.processDefinitionId || '')
    const parsedFromId = Number(defIdSource.split(':')[1])
    if (Number.isFinite(parsedFromId) && parsedFromId > 0) return Math.trunc(parsedFromId)

    return null
  }, [histQ.data, runtimeQ.data, defId])

  const processEditTargetQ = useQuery({
    queryKey: ['mission-control', 'process-instance-edit-target', selectedEngineId, defKey, processVersion, defId],
    queryFn: () => apiClient.get<ProcessEditTarget>('/mission-control-api/process-definitions/edit-target', {
      engineId: selectedEngineId,
      key: defKey,
      version: processVersion,
      processDefinitionId: defId,
    }),
    // The endpoint resolves the process definition and is authoritative for
    // runtime-resource access; the UI snapshot does not contain that lineage.
    enabled: !!selectedEngineId && !!defKey && processVersion !== null,
    retry: false,
    staleTime: 15_000,
  })

  const processEditTarget = processEditTargetQ.data || null
  const showEditButton = Boolean(
    processVersion !== null &&
    processEditTarget?.canShowEditButton &&
    processEditTarget?.fileId
  )

  const starbaseBridge = useStarbaseEditBridge({ engineId: selectedEngineId, kind: 'process',
    focusElementId: incidentsQ.data?.find(item => item.activityId)?.activityId || undefined,
    definitionKey: defKey, definitionId: defId, version: processVersion,
    editTarget: processEditTarget, isFetching: processEditTargetQ.isFetching, viewKey: instanceId || undefined });

  const [childChoices, setChildChoices] = React.useState<string[]>([])
  React.useEffect(() => setChildChoices([]), [instanceId, selectedEngineId])
  const openChild = React.useCallback((id: string) => {
    setChildChoices([])
    const params = new URLSearchParams({ fromInstance: instanceId })
    navigateWithSelectedEngine(`/mission-control/processes/instances/${encodeURIComponent(id)}?${params}`)
  }, [instanceId, navigateWithSelectedEngine])
  const childrenAt = React.useCallback((activityId: string, affectedOnly = false) => {
    const calls = (actQ.data || []).filter(a => a.activityId === activityId && a.calledProcessInstanceId)
    const affected = affectedOnly ? calls.filter(a => a.executionId && incidentExecutions.get(activityId)?.has(a.executionId)) : []
    return Array.from(new Set((affected.length ? affected : calls).map(a => a.calledProcessInstanceId!)))
  }, [actQ.data, incidentExecutions])

  // Handle navigation to linked resources
  const handleElementNavigate = React.useCallback((linkInfo: ElementLinkInfo) => {
    switch (linkInfo.linkType) {
      case 'process':
        {
        const ids = childrenAt(linkInfo.elementId)
        if (ids.length) {
          if (ids.length === 1) openChild(ids[0])
          else setChildChoices(ids)
          break
        }

        // Fallback: Navigate to the current process overview page with node selection
        const params = new URLSearchParams()
        params.set('process', defKey)
        params.set('node', linkInfo.elementId)
        params.set('fromInstance', instanceId)
        navigateWithSelectedEngine(`/mission-control/processes?${params.toString()}`)
        break
        }

      case 'decision':
        {
        // Navigate to the specific decision instance that was executed (similar to CallActivity)
        const decisionInstances = (selectedDecisionInstanceQ.data ? [selectedDecisionInstanceQ.data] : []) as any[]
        const decisionId = decisionInstances[0]?.id as string | undefined

        // If we have the executed decision instance id, navigate directly to it
        if (decisionId) {
          const params = new URLSearchParams()
          params.set('fromInstance', instanceId)
          if (processLabel) params.set('processLabel', processLabel)
          navigateWithSelectedEngine(`/mission-control/decisions/instances/${encodeURIComponent(decisionId)}?${params.toString()}`)
          break
        }

        // No historic evaluation is available yet. Keep the operator on the
        // same engine and open the referenced decision definition instead.
        const params = new URLSearchParams()
        params.set('decision', linkInfo.targetKey)
        params.set('node', linkInfo.elementId)
        params.set('fromInstance', instanceId)
        navigateWithSelectedEngine(`/mission-control/decisions?${params.toString()}`)
        break
      }
      case 'externalTopic':
        // Navigate to external tasks filtered by topic
        // TODO: Add external tasks page with topic filter when available
        window.open(toTenantPath(withSelectedEngine(`/mission-control/batches?topic=${encodeURIComponent(linkInfo.targetKey)}`)), '_blank')
        break

      case 'script':
        // For scripts, we could show a modal or navigate to a script viewer
        // For now, log to console and show alert (scripts are inline, not navigable)
        console.log('Script content:', linkInfo.metadata?.fullScript)
        showAlert(`Script (${linkInfo.metadata?.scriptFormat}): ${linkInfo.targetKey}`, 'info')
        break
    }
  }, [childrenAt, openChild, defKey, instanceId, navigateWithSelectedEngine, processLabel, selectedDecisionInstanceQ.data, showAlert, toTenantPath, withSelectedEngine])

  // Show a bottom-center clickable link pill on navigable elements when selected
  useElementLinkPillOverlay({
    bpmnRef,
    selectedActivityId,
    onNavigate: handleElementNavigate,
    hasCalledInstance: !!selectedActivityId && childrenAt(selectedActivityId).length > 0,
    linkInfoOverride:
      selectedActivityId && (selectedDecisionInstanceQ.data || selectedNodeMeta?.decisionRef)
        ? {
            elementId: selectedActivityId,
            elementType: 'BusinessRuleTask',
            linkType: 'decision',
            targetKey:
              (selectedDecisionInstanceQ.data as any)?.decisionDefinitionKey ||
              selectedNodeMeta?.decisionRef ||
              '',
          }
        : null,
  })

  // Check if initial data is loading
  const isInitialLoading = engineSelection.isResolving || (histQ.isLoading && !histQ.isFetched) || (xmlQ.isLoading && !xmlQ.isFetched)

  if (engineSelection.isError) {
    const selectionError = isEngineAccessError(engineSelection.error)
    return (
      <EngineAccessError
        status={selectionError?.status ?? 503}
        message={selectionError?.message || 'EnterpriseGlue could not load the engines available to your account. Try again or contact your administrator.'}
        actionPath={toTenantPath('/engines')}
        actionLabel="Go to Engines"
      />
    )
  }

  if (engineSelection.isEmpty) {
    return (
      <EngineAccessError
        status={503}
        message="No accessible active engine is available for this Mission Control link. Ask an administrator to configure an engine or grant access."
        actionPath={toTenantPath('/engines')}
        actionLabel="Go to Engines"
      />
    )
  }

  const engineAccessError = isEngineAccessError(histQ.error)
  if (engineAccessError?.status === 403) {
    return <EngineAccessError status={403} message="You don’t have permission to view this process instance." />
  }

  return (
    <PageLoader isLoading={isInitialLoading} skeletonType="instance-detail">
    <div className={styles.container}>

      {/* Breadcrumb Bar - shared component */}
      <BreadcrumbBar
        rightActions={showEditButton ? (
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
      >
        <BreadcrumbItem>
          <a href={toTenantPath(withSelectedEngine('/mission-control'))} onClick={(e) => { e.preventDefault(); navigateWithSelectedEngine('/mission-control'); }}>
            Mission Control
          </a>
        </BreadcrumbItem>
        <BreadcrumbItem>
          <a href={toTenantPath(withSelectedEngine('/mission-control/processes'))} onClick={(e) => { e.preventDefault(); navigateWithSelectedEngine('/mission-control/processes'); }}>
            Processes
          </a>
        </BreadcrumbItem>
        {processLabel && (
          <BreadcrumbItem>
            <a href={toTenantPath(withSelectedEngine('/mission-control/processes'))} onClick={(e) => { e.preventDefault(); navigateWithSelectedEngine('/mission-control/processes'); }}>
              {processLabel}
            </a>
          </BreadcrumbItem>
        )}
        {(() => {
          const fromInstance = new URLSearchParams(location.search).get('fromInstance')
          if (!fromInstance) return null
          return (
            <BreadcrumbItem>
              <a
                href={toTenantPath(withSelectedEngine(`/mission-control/processes/instances/${encodeURIComponent(sanitizePathParam(fromInstance))}`))}
                onClick={(e) => {
                  e.preventDefault()
                  navigateWithSelectedEngine(`/mission-control/processes/instances/${encodeURIComponent(sanitizePathParam(fromInstance))}`)
                }}
              >
                Instance {sanitizePathParam(fromInstance).substring(0, 8)}...
              </a>
            </BreadcrumbItem>
          )
        })()}
        <BreadcrumbItem isCurrentPage>
          {instanceId}
        </BreadcrumbItem>
      </BreadcrumbBar>
      <BridgeAccessNotice title="Starbase edit unavailable" decision={starbaseBridge.decision} error={starbaseBridge.error} />

      {childChoices.length > 0 && <Modal open passiveModal size="sm" modalHeading="Called instances"
        onRequestClose={() => setChildChoices([])}>
        {childChoices.map(id => <button type="button" className="eg-status-option" key={id}
          onClick={() => openChild(id)}>{id}</button>)}
      </Modal>}

      {/* SplitPane wrapper - needed because react-split-pane uses absolute positioning */}
      <div style={{ flex: 1, position: 'relative', minHeight: 0 }}>
        <SplitPane
          direction="vertical"
          dividerClassName="eg-split-divider"
          dividerSize={5}
          onResize={(sizes) => handleSplitChange(sizes[0])}
          className={styles.splitPane}
        >
        <Pane size={splitSize} minSize={200} style={{ overflow: 'hidden' }}
          className={actQ.isError || incidentsQ.isError ? styles.diagramAboveError : undefined}>
        {!isModMode && !xmlQ.isError && !incidentsQ.isError && <DiagramStatus api={viewerApi} revision={diagramImportRevision} detail
          counts={counts} direct={direct} propagated={propagated}
          onSelect={(id) => {
            setSelectedActivityInstanceId(null)
            setSelectedActivityId(id)
          }} />}
        {histQ.isError && !defId ? (
          <LoadErrorState layout="overlay" title="Could not load process instance history" error={histQ.error} onRetry={() => void histQ.refetch()} />
        ) : <ProcessInstanceDiagramPane
          instanceId={instanceId}
          xml={xmlQ.data as string}
          isLoading={xmlQ.isLoading}
          error={xmlQ.error}
          onRetry={() => void xmlQ.refetch()}
          onReady={setViewerApi}
          onDiagramReset={handleDiagramImported}
          onElementNavigate={handleElementNavigate}
        />}
        </Pane>

        <Pane minSize={200} style={{ overflow: 'auto', ...(actQ.isError || incidentsQ.isError ? { flex: '1 1 0', minHeight: 0 } : {}) }}>
        <ProcessInstanceBottomPane
          historyContext={currentHistory ?? (selectedIncident ? { activityName: selectedActivityName || selectedActivityId } : null)}
          defName={defName}
          instanceId={instanceId}
          engineRef={selectedEngineId}
          processVersion={processVersion}
          histData={histQ.data as any}
          parentId={parentId}
          status={status}
          showModifyAction={showModifyAction}
          fmt={fmt}
          onNavigate={navigateWithSelectedEngine}
          onCopy={(value) => navigator.clipboard.writeText(value)}
          onSuspend={() => {
            if (notifyDeniedAction(suspensionDecision)) return
            void callAction('PUT', `/mission-control-api/process-instances/${instanceId}/suspend${selectedEngineId ? `?engineId=${encodeURIComponent(selectedEngineId)}` : ''}`).then(() => runtimeQ.refetch())
          }}
          onResume={() => {
            if (notifyDeniedAction(suspensionDecision)) return
            void callAction('PUT', `/mission-control-api/process-instances/${instanceId}/activate${selectedEngineId ? `?engineId=${encodeURIComponent(selectedEngineId)}` : ''}`).then(() => runtimeQ.refetch())
          }}
          onModify={() => {
            if (notifyDeniedAction(modifyDecision)) return
            openModificationIntro()
          }}
          onTerminate={() => {
            if (notifyDeniedAction(terminateDecision)) return
            setTerminateEngineId(selectedEngineId ?? null)
            setTerminateConfirmOpen(true)
          }}
          suspensionDecision={suspensionDecision}
          modifyDecision={modifyDecision}
          terminateDecision={terminateDecision}
          showIncidentBanner={showIncidentBanner}
          readErrors={<>
            {histQ.isError && defId && <LoadErrorState layout="inline" title="Could not load process instance history"
              error={histQ.error} onRetry={() => void histQ.refetch()} />}
            {incidentsQ.isError && <LoadErrorState layout="inline" title="Incident status unavailable"
              error={incidentsQ.error} onRetry={() => void incidentsQ.refetch()} />}
            {activityTreeQ.isError && <LoadErrorState layout="inline" title="Could not load live activities"
              error={activityTreeQ.error} onRetry={() => void activityTreeQ.refetch()} />}
          </>}
          incidentCount={incidentCount}
          onRetry={() => {
            if (notifyDeniedAction(retryDecision)) return
            openRetryModal()
          }}
          retryDecision={retryDecision}
          selectedIncident={selectedIncident}
          incidentInChild={incidentInChild}
          onViewChild={selectedActivityId && incidentInChild && childrenAt(selectedActivityId).length
            ? () => {
                const ids = childrenAt(selectedActivityId, true)
                if (ids.length === 1) openChild(ids[0])
                else setChildChoices(ids)
              } : undefined}
          onViewIncident={() => setIncidentId((selectedIncident ?? instanceIncidents[0])?.id ?? null)}
          isModMode={isModMode}
          moveSourceActivityId={moveSourceActivityId}
          selectedActivityId={selectedActivityId}
          onExitModificationMode={requestExitModificationMode}
          onUndoLastOperation={undoLastOperation}
          modPlanLength={modPlan.length}
          verticalSplitSize={verticalSplitSize}
          onVerticalSplitChange={handleVerticalSplitChange}
          activityPanelProps={{
            instanceId,
            engineId: selectedEngineId,
            actQ,
            sortedActs,
            processName: defName,
            incidentActivityIds,
            incidentExecutions,
            clickableActivityIds,
            bpmnRef,
            diagramImportRevision,
            selectedActivityId,
            setSelectedActivityId,
            selectedActivityInstanceId,
            setSelectedActivityInstanceId,
            selectedActivityName,
            fmt,
            isModMode,
            moveSourceActivityId,
            showTokenPassCounts,
            setShowTokenPassCounts,
            onActivityHover: (id) => setHoveredActivityId(id),
            onHistoryContextChange: (ctx) => setHistoryContext(ctx),
            onNavigateToProcessInstance: (calledInstanceId: string) => navigateWithSelectedEngine(`/mission-control/processes/instances/${calledInstanceId}`),
            rightTab,
            setRightTab,
            varsQ,
            selectedNodeVariables,
            globalVariableHistoryTargetsByName,
            shouldShowDecisionPanel,
            status,
            openVariableEditor: openAuthorizedVariableEditor,
            openVariableHistory,
            showAlert,
            onAddVariable: () => {
              if (!notifyDeniedAction(variablesUpdateDecision)) openAddVariableModal()
            },
            onBulkUploadVariables: () => {
              if (!notifyDeniedAction(variablesUpdateDecision)) openBulkUploadModal()
            },
            variablesUpdateDecision,
            selectedDecisionInstance,
            decisionInputs: decisionInputsQ.data || [],
            decisionOutputs: decisionOutputsQ.data || [],
            selectedNodeInputMappings: ioMappings.inputs,
            selectedNodeOutputMappings: ioMappings.outputs,
            formatMappingType,
            formatMappingValue,
            modPlan,
            activeActivityIds,
            resolveActivityName: (id: string) => {
              // Try activity history data first, then BPMN element registry
              const fromHistory = activityNameMap.get(id)
              if (fromHistory) return fromHistory
              try {
                const reg = bpmnRef.current?.get?.('elementRegistry')
                const el = reg?.get?.(id)
                const name = el?.businessObject?.name
                if (name) return name
              } catch {}
              return id
            },
            addPlanOperation,
            removePlanItem,
            movePlanItem,
            updatePlanItemVariables,
            undoLastOperation,
            toggleMoveForSelection,
            onMoveToHere: handleMoveToHere,
            applyModifications: () => setApplyModalOpen(true),
            setDiscardConfirmOpen,
            applyBusy,
            onExitModificationMode: requestExitModificationMode,
          }}
        />
        </Pane>
      </SplitPane>
      </div>

      <ProcessInstanceModals
        incidentDetails={instanceIncidents.find(i => i.id === incidentId) ?? null}
        incidents={instanceIncidents}
        onSelectIncident={setIncidentId}
        engineRef={selectedEngineId}
        jobById={jobById}
        onCloseIncident={() => setIncidentId(null)}
        editingVarKey={canKeepEditor ? editingVarKey : null}
        editingVarType={editingVarType}
        editingVarValue={canKeepEditor ? editingVarValue : ''}
        editVarBusy={editVarBusy}
        editVarError={editVarError}
        setEditingVarType={setEditingVarType}
        setEditingVarValue={setEditingVarValue}
        setEditVarError={setEditVarError}
        closeVariableEditor={closeVariableEditor}
        submitVariableEdit={submitAuthorizedVariableEdit}
        variableHistoryTarget={variableHistoryTarget}
        variableHistoryEntries={variableHistoryQ.data || []}
        variableHistoryLoading={variableHistoryQ.isLoading || variableHistoryQ.isFetching}
        variableHistoryError={variableHistoryError}
        closeVariableHistory={closeVariableHistory}
        addVariableOpen={addVariableOpen && addVariableEngineId === selectedEngineId}
        addVariableName={addVariableName}
        addVariableType={addVariableType}
        addVariableValue={addVariableValue}
        addVariableBusy={addVariableBusy}
        addVariableError={addVariableError}
        setAddVariableName={setAddVariableName}
        setAddVariableType={setAddVariableType}
        setAddVariableValue={setAddVariableValue}
        setAddVariableError={setAddVariableError}
        setAddVariableOpen={(open) => {
          setAddVariableOpen(open)
          if (!open) setAddVariableEngineId(null)
        }}
        submitAddVariable={() => {
          if (!notifyDeniedAction(variablesUpdateDecision)) void submitAddVariable()
        }}
        bulkUploadOpen={bulkUploadOpen && bulkUploadEngineId === selectedEngineId}
        bulkUploadValue={bulkUploadValue}
        bulkUploadBusy={bulkUploadBusy}
        bulkUploadError={bulkUploadError}
        setBulkUploadValue={setBulkUploadValue}
        setBulkUploadError={setBulkUploadError}
        setBulkUploadOpen={(open) => {
          setBulkUploadOpen(open)
          if (!open) setBulkUploadEngineId(null)
        }}
        submitBulkUpload={() => {
          if (!notifyDeniedAction(variablesUpdateDecision)) void submitBulkUpload()
        }}
        showModIntro={showModIntro}
        suppressIntroNext={suppressIntroNext}
        setSuppressIntroNext={setSuppressIntroNext}
        setShowModIntro={setShowModIntro}
        setIsModMode={setIsModMode}
        discardConfirmOpen={discardConfirmOpen}
        setDiscardConfirmOpen={setDiscardConfirmOpen}
        discardModifications={discardModifications}
        terminateConfirmOpen={terminateConfirmOpen && terminateEngineId === selectedEngineId}
        instanceId={instanceId}
        setTerminateConfirmOpen={(open) => {
          setTerminateConfirmOpen(open)
          if (!open) setTerminateEngineId(null)
        }}
        onTerminate={async (id, reason) => {
          if (notifyDeniedAction(terminateDecision)) return false
          if (!selectedEngineId || terminateEngineId !== selectedEngineId) {
            setTerminateConfirmOpen(false)
            setTerminateEngineId(null)
            return false
          }
          const requestEngineId = terminateEngineId
          const requestEngineRevision = engineRevisionRef.current
          await callAction(
            'DELETE',
            `/mission-control-api/process-instances/${id}?deleteReason=${encodeURIComponent(reason || 'Canceled via Mission Control')}&skipCustomListeners=true&skipIoMappings=true&engineId=${encodeURIComponent(requestEngineId)}`
          )
          return (
            currentEngineIdRef.current === requestEngineId
            && engineRevisionRef.current === requestEngineRevision
          )
        }}
        retryModalOpen={retryModalOpen}
        retryBusy={retryBusy}
        retryActivityFilter={retryActivityFilter}
        filteredRetryItems={filteredRetryItems}
        retrySelectionMap={retrySelectionMap}
        retryDueMode={retryDueMode}
        retryDueInput={retryDueInput}
        retryDecision={retryDecision}
        setRetryModalOpen={setRetryModalOpen}
        setRetrySelectionMap={setRetrySelectionMap}
        setRetryDueMode={setRetryDueMode}
        setRetryDueInput={setRetryDueInput}
        setRetryActivityFilter={setRetryActivityFilter}
        submitRetrySelection={() => {
          if (!notifyDeniedAction(retryDecision)) submitRetrySelection()
        }}
        alertState={alertState}
        closeAlert={closeAlert}
      />

      <ApplyModificationsModal
        open={applyModalOpen}
        modPlan={modPlan}
        resolveActivityName={(id: string) => {
          const fromHistory = activityNameMap.get(id)
          if (fromHistory) return fromHistory
          try {
            const reg = bpmnRef.current?.get?.('elementRegistry')
            const el = reg?.get?.(id)
            const name = el?.businessObject?.name
            if (name) return name
          } catch {}
          return id
        }}
        onClose={() => setApplyModalOpen(false)}
        onApply={async (options) => {
          if (notifyDeniedAction(modifyDecision)) return
          try {
            await applyModifications(options)
            setApplyModalOpen(false)
          } catch {
            // Error already shown via showAlert - keep modal open
          }
        }}
        onRemoveItem={removePlanItem}
        applyBusy={applyBusy}
      />
    </div>
    </PageLoader>
  )
}
