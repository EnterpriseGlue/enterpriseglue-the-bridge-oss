import React from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  InlineNotification,
  BreadcrumbItem,
  Button,
} from '@carbon/react'
import { Launch } from '@carbon/icons-react'
import { BreadcrumbBar } from '../../../shared/components/BreadcrumbBar'
import { buildDecisionHistoryQuery, listDecisionDefinitions, fetchDecisionDefinitionDmnXml, listDecisionHistory, type DecisionHistoryEntry } from '../api/decisions'
import { SplitPane, Pane } from 'react-split-pane'
import { useSearchParams, useLocation } from 'react-router-dom'
import { sanitizePathParam } from '../../../../shared/utils/sanitize'
import { useTenantNavigate } from '../../../../shared/hooks/useTenantNavigate'
import { DecisionsDataTable } from './DecisionsDataTable'
import { PageLoader } from '../../../../shared/components/PageLoader'
import { useDecisionsFilterStore } from '../../shared/stores/decisionsFilterStore'
import { EngineAccessError, isEngineAccessError } from '../../shared/components/EngineAccessError'
import { LoadErrorState } from '../../shared/components/LoadErrorState'
import { RuntimeCollectionEmptyState } from '../../shared/components/RuntimeCollectionEmptyState'
import { useSelectedEngine } from '../../../../components/EngineSelector'
import { apiClient } from '../../../../shared/api/client'
import { useStarbaseEditBridge } from '../../shared/useStarbaseEditBridge'
import { BridgeAccessNotice } from '../../../../shared/auth/BridgeAccessNotice'
import { useActionDecision } from '../../../../shared/auth/guards'
import styles from './Decisions.module.css'
import { LoadingState } from '../../../shared/components/LoadingState'
import type { DecisionDefinition } from '@enterpriseglue/shared/schemas/mission-control/decision.js'
import type { DecisionEditTarget } from '@enterpriseglue/shared/schemas/mission-control/edit-target.js'
import { withEngineContext } from '../../shared/engineContext'
import { hasRuntimeDefinitionLink, useRuntimeDefinitionLink } from '../../shared/useRuntimeDefinitionLink'
import { RuntimeDefinitionLinkNotice } from '../../shared/components/RuntimeDefinitionLinkNotice'

const DMNDrdMini = React.lazy(() => import('../../../starbase/components/DMNDrdMini'))

const SPLIT_PANE_STORAGE_KEY = 'decisions-split-pane-size-v2'
const DEFAULT_SPLIT_SIZE = '60%'

type DecisionDef = DecisionDefinition

export default function Decisions() {
  const { tenantNavigate, toTenantPath } = useTenantNavigate()
  const location = useLocation() as any
  const [searchParams, setSearchParams] = useSearchParams()
  const definitionLinkPending = hasRuntimeDefinitionLink(searchParams.toString())
  const fromInstanceId = location?.state?.fromInstanceId as string | undefined || searchParams.get('fromInstance') || undefined

  const isValidTime = (value: string) => {
    if (!value) return true
    return /^([01]\d|2[0-3]):[0-5]\d$/.test(value)
  }

  const toIso = (date: string, time: string, mode: 'from' | 'to') => {
    if (!date) return null
    const t = time || (mode === 'to' ? '23:59' : '00:00')
    if (!isValidTime(t)) return null
    const d = new Date(`${date}T${t}:00`)
    if (isNaN(d.getTime())) return null
    if (mode === 'to') d.setSeconds(59, 999)
    return d.toISOString()
  }
  
  // Split pane state with localStorage persistence
  const [splitSize, setSplitSize] = React.useState<string | number>(() => {
    const saved = localStorage.getItem(SPLIT_PANE_STORAGE_KEY)
    if (saved) {
      if (saved.includes('%')) return saved
      return parseInt(saved, 10)
    }
    return DEFAULT_SPLIT_SIZE
  })
  
  const handleSplitChange = (size: number | string) => {
    setSplitSize(size)
    localStorage.setItem(SPLIT_PANE_STORAGE_KEY, String(size))
  }
  
  
  // Use Zustand store for filter persistence
  const {
    selectedDefinition,
    selectedVersion,
    selectedStates,
    searchValue,
    dateFrom,
    dateTo,
    timeFrom,
    timeTo,
    setSelectedDefinition,
    setSelectedVersion,
    setSelectedStates,
    reset: resetStore
  } = useDecisionsFilterStore()
  
  const [maxResults] = React.useState(50)
  const selectedEngineId = useSelectedEngine()
  const withSelectedEngine = React.useCallback(
    (path: string) => withEngineContext(path, selectedEngineId),
    [selectedEngineId],
  )
  const navigateWithSelectedEngine = React.useCallback(
    (path: string) => tenantNavigate(withSelectedEngine(path)),
    [tenantNavigate, withSelectedEngine],
  )
  const selectedEngineResource = React.useMemo(
    () => ({ type: 'engine' as const, id: selectedEngineId ?? null }),
    [selectedEngineId],
  )
  const decisionsReadDecision = useActionDecision('engine.runtime.decisions.read', selectedEngineResource)


  const defsQ = useQuery({
    queryKey: ['mission-control', 'decision-defs', selectedEngineId],
    queryFn: () => listDecisionDefinitions(selectedEngineId),
    retry: false,
    enabled: !!selectedEngineId && decisionsReadDecision.allowed,
  })

  const defItems = React.useMemo(() => {
    const d = (defsQ.data || []) as DecisionDef[]
    const byKey = new Map<string, { id: string; label: string; key: string; version: number }>()
    for (const x of d) {
      const label = x.name || x.key
      const existing = byKey.get(x.key)
      if (!existing || x.version > existing.version) {
        byKey.set(x.key, { id: x.id, label, key: x.key, version: x.version })
      }
    }
    return Array.from(byKey.values()).sort((a, b) => a.label.localeCompare(b.label))
  }, [defsQ.data])

  const applyDefinitionLink = React.useCallback((selection: import('../../shared/useRuntimeDefinitionLink').LinkedDefinition) => {
    useDecisionsFilterStore.setState({ selectedDefinition: { id: selection.id, key: selection.key, label: selection.label, version: selection.version },
      selectedVersion: selection.version })
  }, [])
  const clearDefinitionLink = React.useCallback(() => {
    useDecisionsFilterStore.setState({ selectedDefinition: null, selectedVersion: null })
  }, [])
  const definitionLink = useRuntimeDefinitionLink({ kind: 'decision', engineId: selectedEngineId, definitions: defsQ.data,
    ready: defsQ.isSuccess && !defsQ.isFetching, failed: defsQ.isError, apply: applyDefinitionLink, clearSelection: clearDefinitionLink })

  React.useEffect(() => {
    if (definitionLinkPending || !searchParams.has('node')) return
    const next = new URLSearchParams(searchParams); next.delete('node')
    setSearchParams(next, { replace: true })
  }, [definitionLinkPending, searchParams, setSearchParams])

  const currentKey = selectedDefinition?.key || ''

  const versions = React.useMemo(() => {
    const d = (defsQ.data || []).filter((x) => x.key === currentKey).map((x) => x.version)
    const uniq = Array.from(new Set(d)).sort((a, b) => b - a)
    return uniq
  }, [defsQ.data, currentKey])

  React.useEffect(() => {
    if (definitionLinkPending || !defsQ.isSuccess) return
    if (versions.length > 0 && (selectedVersion === null || !versions.includes(selectedVersion))) {
      setSelectedVersion(versions[0])
    }
    if (versions.length === 0) setSelectedVersion(null)
  }, [versions, definitionLinkPending, defsQ.isSuccess])


  const currentDef: DecisionDef | null = React.useMemo(() => {
    if (!currentKey || selectedVersion === null) return null
    return (defsQ.data || []).find((x) => x.key === currentKey && x.version === selectedVersion) || null
  }, [defsQ.data, currentKey, selectedVersion])

  const selectedDefinitionDef: DecisionDef | null = React.useMemo(() => {
    if (!selectedDefinition) return null
    return ((defsQ.data || []) as DecisionDef[]).find((x) => x.id === selectedDefinition.id) || null
  }, [defsQ.data, selectedDefinition])

  const xmlQ = useQuery({
    queryKey: ['mission-control', 'decision-xml', currentDef?.id, selectedEngineId],
    queryFn: async () => {
      if (!currentDef) return ''
      return fetchDecisionDefinitionDmnXml(currentDef.id, selectedEngineId)
    },
    enabled: !definitionLinkPending && !!currentDef?.id && !!selectedEngineId && decisionsReadDecision.allowed,
    retry: false,
  })

  // Derived boolean flags from selectedStates
  const evaluatedOnly = selectedStates.some(s => s.id === 'evaluated')
  const failedOnly = selectedStates.some(s => s.id === 'failed')

  // An unresolved filter must never fall back to history for the entire engine.
  const missingSelection = !!currentKey && !(selectedVersion === null ? selectedDefinitionDef : currentDef)
  const historyQ = useQuery({
    queryKey: ['mission-control', 'decision-history', currentKey || null, currentDef?.id || null, currentDef?.decisionRequirementsDefinitionId || null, selectedDefinitionDef?.decisionRequirementsDefinitionKey || null, evaluatedOnly, failedOnly, maxResults, dateFrom, dateTo, timeFrom, timeTo, selectedEngineId],
    queryFn: async () => {
      const evaluatedAfter = toIso(dateFrom, timeFrom, 'from')
      const evaluatedBefore = toIso(dateTo, timeTo, 'to')
      const historyScopeDef = currentDef || selectedDefinitionDef
      const params = buildDecisionHistoryQuery({
        engineId: selectedEngineId || undefined,
        decisionRequirementsDefinitionId: currentDef?.decisionRequirementsDefinitionId || undefined,
        decisionRequirementsDefinitionKey:
          currentDef?.decisionRequirementsDefinitionId
            ? undefined
            : (historyScopeDef?.decisionRequirementsDefinitionKey || undefined),
        evaluatedAfter: evaluatedAfter || undefined,
        evaluatedBefore: evaluatedBefore || undefined,
        rootDecisionInstancesOnly: true,
        sortBy: 'evaluationTime',
        sortOrder: 'desc',
        maxResults,
      })
      return listDecisionHistory(params)
    },
    enabled: !definitionLinkPending && !missingSelection && !!selectedEngineId && decisionsReadDecision.allowed,
    retry: false,
  })


  function fmt(ts?: string | null) {
    if (!ts) return '--'
    const d = new Date(ts)
    return isNaN(d.getTime()) ? '--' : d.toISOString().replace('T', ' ').slice(0, 19)
  }

  // Edit-target query for "Edit in Starbase" button
  const defIdForVersion = currentDef?.id || null
  const decisionEditTargetQ = useQuery({
    queryKey: ['mission-control', 'decision-edit-target', selectedEngineId, currentKey, selectedVersion, defIdForVersion],
    queryFn: () => apiClient.get<DecisionEditTarget>('/mission-control-api/decision-definitions/edit-target', {
      engineId: selectedEngineId,
      key: currentKey,
      version: selectedVersion,
      decisionDefinitionId: defIdForVersion,
    }),
    // The API resolves the selected definition and makes the authoritative
    // runtime-resource decision. The browser snapshot intentionally excludes
    // runtime-resource keys, so it cannot safely gate this request.
    enabled: !definitionLinkPending && !!selectedEngineId && decisionsReadDecision.allowed && !!currentKey && selectedVersion !== null,
    retry: false,
    staleTime: 15_000,
  })

  const decisionEditTarget = decisionEditTargetQ.data || null
  const showEditButton = Boolean(
    currentKey &&
    selectedVersion !== null &&
    decisionEditTarget?.canShowEditButton &&
    decisionEditTarget?.fileId
  )

  const starbaseBridge = useStarbaseEditBridge({ engineId: selectedEngineId, kind: 'decision',
    definitionKey: currentKey, definitionId: defIdForVersion, version: selectedVersion,
    editTarget: decisionEditTarget, isFetching: decisionEditTargetQ.isFetching, viewKey: currentKey || undefined });

  const rows = React.useMemo(() => {
    const list = historyQ.data || []
    return list.map((h: DecisionHistoryEntry) => {
      const versionLabel = (() => {
        if (h.decisionDefinitionId) {
          const parts = h.decisionDefinitionId.split(':')
          if (parts.length >= 2 && parts[1]) return `v${parts[1]}`
        }
        if (currentDef?.version) return `v${currentDef.version}`
        return ''
      })()
      return {
        id: h.id,
        name: h.decisionDefinitionName || h.decisionDefinitionKey || '',
        instanceKey: h.id,
        version: versionLabel,
        evaluationTime: fmt(h.evaluationTime || null),
        processInstance: h.processInstanceId || 'None',
        status: (h.state === 'FAILED' ? 'failed' : 'evaluated') as 'evaluated' | 'failed',
      }
    })
  }, [historyQ.data, currentDef])

  // Check if initial data is loading
  const isInitialLoading = (defsQ.isLoading && !defsQ.isFetched) || (!!currentDef && xmlQ.isLoading && !xmlQ.isFetched)

  const engineAccessError = isEngineAccessError(defsQ.error)
  if (engineAccessError?.status === 403 || (engineAccessError?.status === 503 && !selectedEngineId)
    || (defsQ.error as { status?: number } | null)?.status === 404) {
    return <EngineAccessError status={engineAccessError?.status ?? 404} />
  }
  if (selectedEngineId && !decisionsReadDecision.allowed) {
    return (
      <div style={{ padding: 'var(--spacing-5)' }}>
        <InlineNotification
          kind="warning"
          title="Decision definitions unavailable"
          subtitle="You don’t have permission to view decisions for this engine."
          lowContrast
          hideCloseButton
        />
      </div>
    )
  }

  const definitionFailure = defsQ.isError && (
    <LoadErrorState layout={definitionLink.active ? 'pane' : 'overlay'} title="Could not load decision definitions"
      error={defsQ.error} onRetry={() => void defsQ.refetch()} />
  )
  if (definitionLink.active) return definitionFailure || <RuntimeDefinitionLinkNotice error={definitionLink.error} onClear={definitionLink.clear} />

  return (
    <PageLoader isLoading={isInitialLoading} skeletonType="page">
    <div style={{ 
      display: 'flex',
      flexDirection: 'column',
      height: 'calc(100vh - var(--header-height))',
    }}>
      <style>
        {`
          /* React Split Pane styles */
          .Resizer {
            background: var(--cds-layer-02, #e0e0e0);
            opacity: 1;
            z-index: 1;
            box-sizing: border-box;
            background-clip: padding-box;
          }
          
          .Resizer:hover {
            transition: all 0.2s ease;
          }
          
          .Resizer.horizontal {
            height: 6px;
            margin: 0;
            border-top: 1px solid var(--cds-border-subtle-01, #c6c6c6);
            border-bottom: 1px solid var(--cds-border-subtle-01, #c6c6c6);
            cursor: row-resize;
            width: 100%;
            display: flex;
            align-items: center;
            justify-content: center;
          }
          
          .Resizer.horizontal:hover {
            background: var(--cds-layer-hover-02, #d1d1d1);
          }
          
          .Resizer.horizontal::after {
            content: '';
            width: 32px;
            height: 3px;
            background: var(--cds-icon-secondary, #525252);
            border-radius: 2px;
          }
        `}
      </style>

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
        <BreadcrumbItem isCurrentPage={!selectedDefinition}>
          {selectedDefinition ? (
            <a
              href={toTenantPath(withSelectedEngine('/mission-control/decisions'))}
              onClick={(e) => {
                e.preventDefault()
                // Reset all decision filters (definition, version, states, search)
                resetStore()
                navigateWithSelectedEngine('/mission-control/decisions')
              }}
            >
              Decisions
            </a>
          ) : (
            'Decisions'
          )}
        </BreadcrumbItem>
        {selectedDefinition && (
          <BreadcrumbItem isCurrentPage>
            {`${selectedDefinition.label || selectedDefinition.key}${selectedVersion ? ` (v${selectedVersion})` : ''}`}
          </BreadcrumbItem>
        )}
      </BreadcrumbBar>
      {defsQ.isSuccess && selectedEngineId && defItems.length === 0 && (
        <RuntimeCollectionEmptyState kind="decision_definitions" style={{ margin: 'var(--spacing-3) var(--spacing-5) 0' }} />
      )}
      <BridgeAccessNotice title="Starbase edit unavailable" decision={starbaseBridge.decision} error={starbaseBridge.error} />

      {/* SplitPane wrapper - needed because react-split-pane uses absolute positioning */}
      <div style={{ flex: 1, position: 'relative', minHeight: 0 }}>
      <SplitPane
        direction="vertical"
        dividerClassName="eg-split-divider"
        dividerSize={5}
        onResize={(sizes) => handleSplitChange(sizes[0])}
        style={{
          marginTop: 'var(--spacing-0)', 
          position: 'relative',
          marginLeft: '0',
          marginRight: '0',
          width: '100%'
        }}
      >
        {/* DMN Diagram area (top pane) */}
        <Pane size={splitSize} minSize={200} style={{
          overflow: 'hidden',
          maxHeight: historyQ.isError ? 'max(0px, calc(100% - 12.5rem - 5px))' : undefined,
        }}>
        <div style={{ background: 'var(--color-bg-primary)', border: '1px solid var(--color-border-primary)', position: 'relative', overflow: 'hidden', height: '100%', width: '100%' }}>
          {definitionFailure || (!currentKey ? (
            <div style={{ color: 'var(--color-text-tertiary)', position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 'var(--z-base)' }}>
              To view a Decision Table, select a Decision in the Filters panel
            </div>
          ) : selectedVersion === null ? (
            <div style={{ color: 'var(--color-text-tertiary)', position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 'var(--z-base)' }}>
              To see a Decision Table, select a single Version
            </div>
          ) : !currentDef ? (
            <div style={{ color: 'var(--color-text-tertiary)', position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 'var(--z-base)' }}>
              Select an available decision version in Filters.
            </div>
          ) : xmlQ.isLoading ? (
            <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--color-text-tertiary)', background: 'var(--color-bg-primary)', zIndex: 10 }}>
              Loading decision table...
            </div>
          ) : xmlQ.isError ? (
            <LoadErrorState layout="overlay" title="Could not load the decision table" error={xmlQ.error} onRetry={() => void xmlQ.refetch()} />
          ) : (
            <React.Suspense fallback={<LoadingState message="Loading decision table..." />}>
              <DMNDrdMini
                xml={(xmlQ.data as string) || ''}
                preferDecisionTable
                decisionId={currentDef.key}
                decisionName={currentDef.name || undefined}
              />
            </React.Suspense>
          ))}
        </div>
        </Pane>

        {/* DataTable area (bottom pane) */}
        <Pane minSize={200} style={{ overflow: 'auto', ...(historyQ.isError && { flex: '1 1 0', minHeight: 0 }) }}>
        <div style={{ padding: 0, overflow: 'hidden', display: 'flex', flexDirection: 'column', height: '100%' }}>
          <div style={{
            display: 'flex', alignItems: 'center', minHeight: '2.5rem',
            paddingInline: 'var(--cds-spacing-05, 1rem)', fontSize: '0.875rem', fontWeight: 600,
            color: 'var(--cds-text-primary)', background: 'var(--cds-layer-01)',
            borderBottom: '1px solid var(--cds-border-subtle-01)',
          }}>
            {!missingSelection && historyQ.isSuccess
              ? `${rows.length} Decision ${rows.length === 1 ? 'Instance' : 'Instances'}`
              : 'Decision Instances'}
          </div>
          
          {/* Table */}
          <div style={{ flex: 1, overflow: 'auto' }}>
            {missingSelection ? (
              <div role="status" style={{ padding: 16 }}>Decision history requires an available decision version.</div>
            ) : historyQ.isLoading ? (
              <div
                style={{
                  textAlign: 'center',
                  padding: 'var(--spacing-6)',
                  color: 'var(--color-text-tertiary)',
                }}
              >
                Loading decision instances...
              </div>
            ) : historyQ.isError ? (
              <LoadErrorState title="Could not load decision instances" error={historyQ.error} onRetry={() => void historyQ.refetch()} />
            ) : (
              <DecisionsDataTable data={rows} searchValue={searchValue} engineId={selectedEngineId} />
            )}
          </div>
        </div>
        </Pane>
      </SplitPane>
      </div>
    </div>
    </PageLoader>
  )
}
