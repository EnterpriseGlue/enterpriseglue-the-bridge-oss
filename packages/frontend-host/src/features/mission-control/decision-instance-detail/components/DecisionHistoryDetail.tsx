import React from 'react'
import { useParams, useLocation } from 'react-router-dom'
import { useTenantNavigate } from '../../../../shared/hooks/useTenantNavigate'
import { sanitizePathParam } from '../../../../shared/utils/sanitize'
import { useQuery } from '@tanstack/react-query'
import {
  Button,
  InlineNotification,
  BreadcrumbItem,
  Tabs,
  TabList,
  Tab,
  Tile,
  DataTable,
  Table,
  TableContainer,
  TableHead,
  TableRow,
  TableHeader,
  TableBody,
  TableCell,
} from '@carbon/react'
import { Copy, Launch } from '@carbon/icons-react'
import { PageLoader } from '../../../../shared/components/PageLoader'
import { BreadcrumbBar } from '../../../shared/components/BreadcrumbBar'
import { apiClient } from '../../../../shared/api/client'
import { fetchList } from '../../../../shared/api/fetchList';
import { useStarbaseEditBridge } from '../../shared/useStarbaseEditBridge'
import { BridgeAccessNotice } from '../../../../shared/auth/BridgeAccessNotice'
import { useActionDecision } from '../../../../shared/auth/guards'
import { useSelectedEngine } from '../../../../components/EngineSelector'
import styles from '../../process-instance-detail/styles/InstanceDetail.module.css'
import { SplitPane, Pane } from 'react-split-pane'
import { LoadingState } from '../../../shared/components/LoadingState'
import { LoadErrorState } from '../../shared/components/LoadErrorState'
import detailStyles from './DecisionHistoryDetail.module.css'
import { fetchDecisionDefinitionDmnXml } from '../../shared/api/definitions'
import type { HistoricDecisionIo, HistoricDecisionInstance as SharedHistoricDecisionInstance } from '@enterpriseglue/shared/schemas/mission-control/history.js'
import type { DecisionEditTarget } from '@enterpriseglue/shared/schemas/mission-control/edit-target.js'
import { withEngineContext } from '../../shared/engineContext'

const DMNDrdMini = React.lazy(() => import('../../../starbase/components/DMNDrdMini'))

type HistoricDecisionInstance = SharedHistoricDecisionInstance

type DecisionIo = HistoricDecisionIo

function fmt(ts?: string | null) {
  if (!ts) return '--'
  const d = new Date(ts)
  return isNaN(d.getTime()) ? '--' : d.toISOString().replace('T', ' ').slice(0, 19)
}

export default function DecisionHistoryDetail() {
  const { id = '' } = useParams()
  const { tenantNavigate, toTenantPath } = useTenantNavigate()
  const location = useLocation() as any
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

  const searchParams = new URLSearchParams(location.search)
  const fromInstanceId = searchParams.get('fromInstance') || (location?.state?.fromInstanceId as string | undefined)
  const processLabel = searchParams.get('processLabel') || null
  const histQ = useQuery({
    queryKey: ['mission-control', 'decision-hist', id, selectedEngineId],
    retry: false,
    queryFn: async () => {
      const params = new URLSearchParams()
      if (selectedEngineId) params.set('engineId', selectedEngineId)
      params.set('decisionInstanceId', id)
      const data = await fetchList<HistoricDecisionInstance>(
        `/mission-control-api/history/decisions?${params.toString()}`,
        undefined,
        { credentials: 'include' },
      )
      return data[0] || null
    },
    enabled: !!id && !!selectedEngineId && decisionsReadDecision.allowed,
  })

  const decision = histQ.isError ? null : histQ.data
  const [drdOpen, setDrdOpen] = React.useState(false)

  const rootDecisionInstanceId =
    (decision as any)?.rootDecisionInstanceId || decision?.id || null

  const relatedQ = useQuery({
    queryKey: ['mission-control', 'decision-related', rootDecisionInstanceId, selectedEngineId],
    retry: false,
    queryFn: async () => {
      if (!rootDecisionInstanceId) return [] as HistoricDecisionInstance[]
      const params = new URLSearchParams()
      if (selectedEngineId) params.set('engineId', selectedEngineId)
      params.set('rootDecisionInstanceId', rootDecisionInstanceId)
      const data = await fetchList<HistoricDecisionInstance>(
        `/mission-control-api/history/decisions?${params.toString()}`,
        undefined,
        { credentials: 'include' },
      )
      return data
    },
    enabled: !!rootDecisionInstanceId && !!selectedEngineId && decisionsReadDecision.allowed,
  })

  const versionLabel = React.useMemo(() => {
    const defId = decision?.decisionDefinitionId || ''
    if (!defId) return ''
    const parts = defId.split(':')
    if (parts.length >= 2 && parts[1]) return `v${parts[1]}`
    return ''
  }, [decision?.decisionDefinitionId])

  const xmlQ = useQuery({
    queryKey: ['mission-control', 'decision-xml', decision?.decisionDefinitionId, selectedEngineId],
    retry: false,
    queryFn: () => decision?.decisionDefinitionId
      ? fetchDecisionDefinitionDmnXml(decision.decisionDefinitionId, selectedEngineId)
      : Promise.resolve(''),
    enabled: !!decision?.decisionDefinitionId && !!selectedEngineId && decisionsReadDecision.allowed,
  })

  const inputsQ = useQuery({
    queryKey: ['mission-control', 'decision-inputs', id, selectedEngineId],
    retry: false,
    queryFn: () => {
      const params = new URLSearchParams()
      if (selectedEngineId) params.set('engineId', selectedEngineId)
      return fetchList<DecisionIo>(
        `/mission-control-api/history/decisions/${id}/inputs?${params.toString()}`,
        undefined,
        { credentials: 'include' },
      )
    },
    enabled: !!id && !!selectedEngineId && decisionsReadDecision.allowed,
  })

  const outputsQ = useQuery<DecisionIo[]>({
    queryKey: ['mission-control', 'decision-outputs', id, selectedEngineId],
    retry: false,
    queryFn: () => {
      const params = new URLSearchParams()
      if (selectedEngineId) params.set('engineId', selectedEngineId)
      return fetchList<DecisionIo>(
        `/mission-control-api/history/decisions/${id}/outputs?${params.toString()}`,
        undefined,
        { credentials: 'include' },
      )
    },
    enabled: !!id && !!selectedEngineId && decisionsReadDecision.allowed,
  })

  const title = decision?.decisionDefinitionName || decision?.decisionDefinitionKey || 'Decision'

  const hitRuleIds = React.useMemo(() => {
    const list = outputsQ.isError ? [] : outputsQ.data || []
    const ids = list
      .map((o: DecisionIo) => o.ruleId)
      .filter((x): x is string => typeof x === 'string' && x.length > 0)
    return Array.from(new Set(ids))
  }, [outputsQ.data, outputsQ.isError])

  const relatedInstances = React.useMemo(() => {
    if (!decision) return [] as HistoricDecisionInstance[]
    const base = (relatedQ.data && relatedQ.data.length > 0
      ? relatedQ.data
      : [decision]) as HistoricDecisionInstance[]
    const items = [...base]
    items.sort((a, b) => {
      const aTime = a.evaluationTime ? new Date(a.evaluationTime).getTime() : 0
      const bTime = b.evaluationTime ? new Date(b.evaluationTime).getTime() : 0
      return aTime - bTime
    })
    return items
  }, [relatedQ.data, decision])

  const selectedRelatedIndex = React.useMemo(() => {
    if (!decision || !relatedInstances || relatedInstances.length === 0) return 0
    const idx = relatedInstances.findIndex((d) => d.id === decision.id)
    return idx >= 0 ? idx : 0
  }, [decision, relatedInstances])

  const formatIoValue = React.useCallback((v: any) => {
    if (v === null || v === undefined) return 'null'
    if (typeof v === 'object') {
      try {
        return JSON.stringify(v)
      } catch {
        return String(v)
      }
    }
    try {
      return JSON.stringify(v)
    } catch {
      return String(v)
    }
  }, [])

  // Parse engine version number from definition ID (e.g. "myDecision:2:abc" -> 2)
  const decisionKey = decision?.decisionDefinitionKey || null
  const decisionVersion = React.useMemo(() => {
    const defId = decision?.decisionDefinitionId || ''
    if (!defId) return null
    const parts = defId.split(':')
    if (parts.length >= 2) {
      const v = Number(parts[1])
      if (Number.isFinite(v) && v > 0) return v
    }
    return null
  }, [decision?.decisionDefinitionId])

  const decisionEditTargetQ = useQuery({
    queryKey: ['mission-control', 'decision-edit-target', selectedEngineId, decisionKey, decisionVersion, decision?.decisionDefinitionId],
    queryFn: () => apiClient.get<DecisionEditTarget>('/mission-control-api/decision-definitions/edit-target', {
      engineId: selectedEngineId,
      key: decisionKey,
      version: decisionVersion,
      decisionDefinitionId: decision?.decisionDefinitionId,
    }),
    enabled: !!selectedEngineId && decisionsReadDecision.allowed && !!decisionKey && decisionVersion !== null,
    retry: false,
    staleTime: 15_000,
  })

  const decisionEditTarget = decisionEditTargetQ.data || null
  const showEditButton = Boolean(
    decisionKey &&
    decisionVersion !== null &&
    decisionEditTarget?.canShowEditButton &&
    decisionEditTarget?.fileId
  )

  const starbaseBridge = useStarbaseEditBridge({ engineId: selectedEngineId, kind: 'decision',
    definitionKey: decisionKey, definitionId: decision?.decisionDefinitionId, version: decisionVersion,
    editTarget: decisionEditTarget, isFetching: decisionEditTargetQ.isFetching, viewKey: id || undefined });

  // Check if initial data is loading
  const isInitialLoading = (histQ.isLoading && !histQ.isFetched) || (xmlQ.isLoading && !xmlQ.isFetched)
  const hasDetailError = inputsQ.isError || outputsQ.isError || relatedQ.isError

  if (selectedEngineId && !decisionsReadDecision.allowed) {
    return (
      <div style={{ padding: 'var(--spacing-5)' }}>
        <InlineNotification
          kind="warning"
          title="Decision history unavailable"
          subtitle={decisionsReadDecision.reason}
          lowContrast
          hideCloseButton
        />
      </div>
    )
  }

  return (
    <PageLoader isLoading={isInitialLoading} skeletonType="instance-detail">
    <div className={styles.container}>
      {/* Breadcrumb Bar - shared component (same as InstanceDetail) */}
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
            <a href={toTenantPath(withSelectedEngine('/mission-control/processes'))} onClick={(e) => { e.preventDefault(); navigateWithSelectedEngine('/mission-control/processes'); }}>
              Processes
            </a>
          </BreadcrumbItem>
        )}
        {fromInstanceId && processLabel && (
          <BreadcrumbItem>
            <a href={toTenantPath(withSelectedEngine('/mission-control/processes'))} onClick={(e) => { e.preventDefault(); navigateWithSelectedEngine('/mission-control/processes'); }}>
              <span>{processLabel}</span>
            </a>
          </BreadcrumbItem>
        )}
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
        {fromInstanceId && (
          <BreadcrumbItem isCurrentPage>
            <span>{id}</span>
          </BreadcrumbItem>
        )}
        {!fromInstanceId && (
          <BreadcrumbItem>
            <a href={toTenantPath(withSelectedEngine('/mission-control/decisions'))} onClick={(e) => { e.preventDefault(); navigateWithSelectedEngine('/mission-control/decisions'); }}>
              Decisions
            </a>
          </BreadcrumbItem>
        )}
        {!fromInstanceId && title && title !== 'Decision' && (
          <BreadcrumbItem>
            <a href={toTenantPath(withSelectedEngine('/mission-control/decisions'))} onClick={(e) => { e.preventDefault(); navigateWithSelectedEngine('/mission-control/decisions'); }}>
              {title}{versionLabel ? ` (${versionLabel})` : ''}
            </a>
          </BreadcrumbItem>
        )}
        {!fromInstanceId && (
          <BreadcrumbItem isCurrentPage>
            <span>{id}</span>
          </BreadcrumbItem>
        )}
      </BreadcrumbBar>
      <BridgeAccessNotice title="Starbase edit unavailable" decision={starbaseBridge.decision} error={starbaseBridge.error} />
      
      {/* SplitPane wrapper to fill remaining height */}
      <div style={{ flex: 1, position: 'relative', minHeight: 0 }}>
        <SplitPane
          direction="vertical"
          dividerClassName="eg-split-divider"
          dividerSize={5}
          className={styles.splitPane}
        >
        <Pane defaultSize="60%" minSize={200} style={{ overflow: 'hidden' }}
          className={hasDetailError ? detailStyles.diagramAboveError : undefined}>
          {/* Top pane - DMN viewer (match main Decisions page layout) */}
          <div
            style={{
              background: 'var(--color-bg-primary)',
              border: '1px solid var(--color-border-primary)',
              position: 'relative',
              overflow: 'hidden',
              height: '100%',
              width: '100%',
            }}
          >
            {histQ.isError ? (
              <LoadErrorState layout="overlay" title="Could not load the decision instance" error={histQ.error} onRetry={() => void histQ.refetch()} />
            ) : !decision ? (
              <div role="status" style={{ padding: 16 }}>This decision instance is unavailable on the selected engine.</div>
            ) : xmlQ.isLoading ? (
              <div
                style={{
                  position: 'absolute',
                  inset: 0,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  color: 'var(--color-text-tertiary)',
                  background: 'var(--color-bg-primary)',
                  zIndex: 10,
                }}
              >
                Loading decision table...
              </div>
            ) : xmlQ.isError ? (
              <LoadErrorState layout="overlay" title="Could not load the decision table" error={xmlQ.error} onRetry={() => void xmlQ.refetch()} />
            ) : xmlQ.data ? (
              <React.Suspense fallback={<LoadingState message="Loading decision table..." />}>
                <DMNDrdMini
                  xml={(xmlQ.data as string) || ''}
                  preferDecisionTable
                  decisionId={decision?.decisionDefinitionKey || undefined}
                  decisionName={decision?.decisionDefinitionName || undefined}
                  hitRuleIds={hitRuleIds}
                />
              </React.Suspense>
            ) : (
              <div
                style={{
                  padding: 'var(--spacing-4)',
                  color: 'var(--color-text-tertiary)',
                }}
              >
                No DMN XML available for this decision definition.
              </div>
            )}
          </div>
        </Pane>

        {/* Bottom pane - Info bar + Inputs/Outputs and Result tabs */}
        <Pane minSize={150} style={{ overflow: 'auto', ...(hasDetailError && { flex: '1 1 0', minHeight: 0 }) }}>
        <div
          style={{
            height: '100%',
            display: 'flex',
            flexDirection: 'column',
            background: 'var(--color-bg-primary)',
          }}
        >
          {decision && (
            <div className={styles.infoBar}>
              <div className={styles.summaryIdentity}>
                <strong className={styles.summaryName}>{title}</strong>
                {versionLabel && <span className={styles.metaLabel}>{versionLabel}</span>}
              </div>
              <div className={styles.summaryMeta}>
                {decision.decisionDefinitionId && (
                  <span className={styles.instanceLink}>
                    <span className={styles.metaLabel}>Decision ID</span>
                    <button className={styles.linkButton} title="Copy full decision definition ID"
                      onClick={() => navigator.clipboard.writeText(decision.decisionDefinitionId!)}>
                      {`${decision.decisionDefinitionId.slice(0, 6)}…${decision.decisionDefinitionId.slice(-6)}`}
                      <Copy size={14} style={{ marginInlineStart: 4, verticalAlign: 'middle' }} />
                    </button>
                  </span>
                )}
                <span><span className={styles.metaLabel}>Evaluated (UTC)</span>{fmt(decision.evaluationTime || null)}</span>
                <span>
                  <span className={styles.metaLabel}>Process</span>
                  {decision.processInstanceId ? (
                    <button className={styles.linkButton}
                      onClick={() => window.open(toTenantPath(withSelectedEngine(`/mission-control/processes/instances/${decision.processInstanceId}`)), '_blank')}>
                      {decision.processInstanceId}
                    </button>
                  ) : 'None'}
                </span>
              </div>
            </div>
          )}

          {/* Tabs header */}
          <div
            style={{
              borderBottom: '1px solid var(--color-border-primary)',
              padding: '0 var(--spacing-4)',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              fontSize: 'var(--text-13)',
            }}
          >
            {relatedQ.isError ? (
              <LoadErrorState layout="inline" title="Could not load related decisions" error={relatedQ.error} onRetry={() => void relatedQ.refetch()} />
            ) : relatedInstances.length > 1 ? (
              <div style={{ width: '100%', minWidth: 0 }}>
                <Tabs
                  selectedIndex={selectedRelatedIndex}
                  onChange={({ selectedIndex }) => {
                    const next = relatedInstances[selectedIndex]
                    if (next?.id && next.id !== decision?.id) {
                      const params = new URLSearchParams()
                      if (fromInstanceId) params.set('fromInstance', fromInstanceId)
                      if (processLabel) params.set('processLabel', processLabel)
                      const suffix = params.size > 0 ? `?${params.toString()}` : ''
                      navigateWithSelectedEngine(`/mission-control/decisions/instances/${next.id}${suffix}`)
                    }
                  }}
                >
                  <TabList aria-label="Decisions in this evaluation">
                    {relatedInstances.map((d) => (
                      <Tab key={d.id}>{String(d.decisionDefinitionName || d.decisionDefinitionKey || d.id)}</Tab>
                    ))}
                  </TabList>
                </Tabs>
              </div>
            ) : (
              null
            )}
          </div>
          <div className={detailStyles.values}>
            <Tile className={detailStyles.tile} role="region" aria-label="Decision inputs">
              <div style={{ fontSize: 'var(--text-14)', fontWeight: 'var(--font-weight-semibold)', marginBottom: 'var(--spacing-2)' }}>
                Inputs
              </div>
              {inputsQ.isLoading ? (
                <div style={{ padding: 'var(--spacing-2)' }}>Loading inputs...</div>
              ) : inputsQ.isError ? (
                <LoadErrorState layout="section" title="Could not load decision inputs" error={inputsQ.error} onRetry={() => void inputsQ.refetch()} />
              ) : !inputsQ.data || inputsQ.data.length === 0 ? (
                <div style={{ color: 'var(--color-text-tertiary)', fontSize: 'var(--text-12)', padding: 'var(--spacing-2)' }}>
                  No inputs recorded for this decision instance.
                </div>
              ) : (
                <div style={{ overflow: 'auto', flex: 1, minHeight: 0 }}>
                  <DataTable
                    rows={(inputsQ.data || []).map((inp, idx) => ({
                      id: String(inp.id || inp.clauseId || idx),
                      name: String(inp.clauseName || inp.clauseId || inp.id || '-'),
                      type: String(inp.type || '-'),
                      value: formatIoValue(inp.value),
                    }))}
                    headers={[
                      { key: 'name', header: 'Name' },
                      { key: 'type', header: 'Type' },
                      { key: 'value', header: 'Value' },
                    ]}
                  >
                    {({ rows, headers, getHeaderProps, getRowProps, getTableProps }) => (
                      <TableContainer>
                        <Table {...getTableProps()} size="xs">
                          <TableHead>
                            <TableRow>
                              {headers.map((header: any) => {
                                const { key, ...headerProps } = getHeaderProps({ header })
                                return (
                                  <TableHeader key={key} {...headerProps}>
                                    {header.header}
                                  </TableHeader>
                                )
                              })}
                            </TableRow>
                          </TableHead>
                          <TableBody>
                            {rows.map((row: any) => {
                              const rowProps = getRowProps({ row })
                              const { key, ...otherRowProps } = rowProps
                              return (
                                <TableRow key={key} {...otherRowProps}>
                                  {row.cells.map((cell: any) => (
                                    <TableCell key={cell.id}>{cell.value}</TableCell>
                                  ))}
                                </TableRow>
                              )
                            })}
                          </TableBody>
                        </Table>
                      </TableContainer>
                    )}
                  </DataTable>
                </div>
              )}
            </Tile>

            <Tile className={detailStyles.tile} role="region" aria-label="Decision outputs">
              <div style={{ fontSize: 'var(--text-14)', fontWeight: 'var(--font-weight-semibold)', marginBottom: 'var(--spacing-2)' }}>
                Outputs
              </div>
              {outputsQ.isLoading ? (
                <div style={{ padding: 'var(--spacing-2)' }}>Loading outputs...</div>
              ) : outputsQ.isError ? (
                <LoadErrorState layout="section" title="Could not load decision outputs" error={outputsQ.error} onRetry={() => void outputsQ.refetch()} />
              ) : !outputsQ.data || outputsQ.data.length === 0 ? (
                <div style={{ color: 'var(--color-text-tertiary)', fontSize: 'var(--text-12)', padding: 'var(--spacing-2)' }}>
                  No outputs recorded for this decision instance.
                </div>
              ) : (
                <div style={{ overflow: 'auto', flex: 1, minHeight: 0 }}>
                  <DataTable
                    rows={(outputsQ.data || []).map((out: DecisionIo, idx: number) => ({
                      id: String(out.id || out.clauseId || idx),
                      name: String(out.clauseName || out.clauseId || out.id || '-'),
                      type: String(out.type || '-'),
                      value: formatIoValue(out.value),
                    }))}
                    headers={[
                      { key: 'name', header: 'Name' },
                      { key: 'type', header: 'Type' },
                      { key: 'value', header: 'Value' },
                    ]}
                  >
                    {({ rows, headers, getHeaderProps, getRowProps, getTableProps }) => (
                      <TableContainer>
                        <Table {...getTableProps()} size="xs">
                          <TableHead>
                            <TableRow>
                              {headers.map((header: any) => {
                                const { key, ...headerProps } = getHeaderProps({ header })
                                return (
                                  <TableHeader key={key} {...headerProps}>
                                    {header.header}
                                  </TableHeader>
                                )
                              })}
                            </TableRow>
                          </TableHead>
                          <TableBody>
                            {rows.map((row: any) => {
                              const rowProps = getRowProps({ row })
                              const { key, ...otherRowProps } = rowProps
                              return (
                                <TableRow key={key} {...otherRowProps}>
                                  {row.cells.map((cell: any) => (
                                    <TableCell key={cell.id}>{cell.value}</TableCell>
                                  ))}
                                </TableRow>
                              )
                            })}
                          </TableBody>
                        </Table>
                      </TableContainer>
                    )}
                  </DataTable>
                </div>
              )}
            </Tile>
          </div>
        </div>
        </Pane>
        </SplitPane>
      </div>
      {drdOpen && xmlQ.isSuccess && xmlQ.data && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(0, 0, 0, 0.6)',
            zIndex: 9999,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <div
            style={{
              width: '80%',
              height: '80%',
              background: 'var(--color-bg-primary)',
              boxShadow: '0 4px 16px rgba(0,0,0,0.45)',
              display: 'flex',
              flexDirection: 'column',
            }}
          >
            <div
              style={{
                padding: '8px 16px',
                borderBottom: '1px solid var(--color-border-primary)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
              }}
            >
              <div
                style={{
                  fontSize: 'var(--text-13)',
                  fontWeight: 'var(--font-weight-semibold)',
                }}
              >
                Decision Requirements Diagram
              </div>
              <Button size="sm" kind="ghost" onClick={() => setDrdOpen(false)}>
                Close
              </Button>
            </div>
            <div style={{ flex: 1, minHeight: 0 }}>
              <React.Suspense fallback={<LoadingState message="Loading diagram..." />}>
                <DMNDrdMini xml={(xmlQ.data as string) || ''} />
              </React.Suspense>
            </div>
          </div>
        </div>
      )}
    </div>
    </PageLoader>
  )
}
