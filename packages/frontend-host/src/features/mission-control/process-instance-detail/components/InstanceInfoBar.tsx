import { StatusIcon, instanceState, processStatuses } from '../../../shared/components/viewer/ProcessStatus'
import React from 'react'
import { Button } from '@carbon/react'
import { Copy } from '@carbon/icons-react'
import styles from '../styles/InstanceDetail.module.css'
import { InstanceActions } from '../../shared/components/InstanceActions'
import { formatDurationMs } from './activityDetailUtils'
import type { UiAuthzDecision } from '@enterpriseglue/shared/authz/permission-actions.js'

type HistoryContext = {
  kind?: 'group' | 'execution'
  activityName?: string
  statusLabel?: string
  startTime?: string | null
  endTime?: string | null
  durationMs?: number | null
  executions?: number | null
}

interface InstanceInfoBarProps {
  historyContext: HistoryContext | null
  defName?: string
  instanceId: string
  processVersion?: number | null
  histData?: { startTime?: string; endTime?: string | null }
  parentId?: string | null
  status?: string
  showModifyAction: boolean
  fmt: (ts?: string | null) => string
  onNavigate: (path: string) => void
  onCopy: (value: string) => void
  onSuspend: () => void
  onResume: () => void
  onModify: () => void
  onTerminate: () => void
  onRetry?: () => void
  suspensionDecision?: UiAuthzDecision
  retryDecision?: UiAuthzDecision
  modifyDecision?: UiAuthzDecision
  terminateDecision?: UiAuthzDecision
  incidentCount?: number
}

export function InstanceInfoBar({
  historyContext,
  defName,
  instanceId,
  processVersion,
  histData,
  parentId,
  status,
  showModifyAction,
  fmt,
  onNavigate,
  onCopy,
  onSuspend,
  onResume,
  onModify,
  onTerminate,
  onRetry,
  suspensionDecision,
  retryDecision,
  modifyDecision,
  terminateDecision,
  incidentCount = 0,
}: InstanceInfoBarProps) {
  const lifecycle = instanceState(status)
  const isTerminalStatus = lifecycle === 'completed' || lifecycle === 'canceled'
  const current = historyContext ?? histData
  const duration = formatDurationMs(historyContext?.durationMs, current?.startTime, current?.endTime)
  const label = historyContext ? historyContext.statusLabel : status
  // The incident row describes the failure. Keep concurrent suspension visible.
  const state = instanceState(label)
  const showState = label && label !== 'UNKNOWN' && (historyContext
    ? state !== 'incidents' || !incidentCount
    : state !== 'active' || !incidentCount)
  const executions = historyContext?.executions

  const instanceLink = (id: string, parent = false) => (
    <span className={styles.instanceLink}>
      {parent && <span className={styles.metaLabel}>Parent</span>}
      <button type="button" className={styles.linkButton}
        onClick={() => onNavigate(`/mission-control/processes/instances/${encodeURIComponent(id)}`)} title={id}>
        {id.length > 15 ? `${id.slice(0, 6)}…${id.slice(-6)}` : id}
      </button>
      <Button hasIconOnly kind="ghost" size="sm" renderIcon={Copy} onClick={() => onCopy(id)}
        iconDescription={parent ? 'Copy full parent process ID' : 'Copy full instance ID'} />
    </span>
  )

  return (
    <div className={styles.infoBar} role="group" aria-label={historyContext ? 'Activity summary' : 'Instance summary'}>
      <div className={styles.summaryIdentity}>
        <strong className={styles.summaryName} title={historyContext?.activityName || defName}>
          {historyContext ? historyContext.activityName || '—' : defName}
        </strong>
        {!historyContext && processVersion != null && <span className={styles.metaLabel}>v{processVersion}</span>}
        {showState && (
          <span className={styles.summaryState}>
            <StatusIcon state={state} size={16} />
            {processStatuses.find(item => item.id === state)?.label}
          </span>
        )}
      </div>
      <div className={styles.summaryMeta}>
        {!historyContext && instanceLink(instanceId)}
        {current?.startTime && <span><span className={styles.metaLabel}>Started</span> {fmt(current.startTime)}</span>}
        {current?.endTime && <span><span className={styles.metaLabel}>Ended</span> {fmt(current.endTime)}</span>}
        {duration && <span><span className={styles.metaLabel}>{current?.endTime ? 'Duration' : 'Elapsed'}</span> {duration}</span>}
        {executions != null && <span>{executions.toLocaleString()} {executions === 1 ? 'execution' : 'executions'}</span>}
        {!historyContext && parentId && instanceLink(parentId, true)}
      </div>
      {!isTerminalStatus && (
        <div className={styles.instanceActions} role="group" aria-label="Instance actions">
          <InstanceActions
            suspended={status === 'SUSPENDED'}
            suspensionDecision={suspensionDecision}
            retryDecision={retryDecision}
            modifyDecision={modifyDecision}
            terminateDecision={terminateDecision}
            onRetry={incidentCount > 0 ? onRetry : undefined}
            onToggle={status === 'ACTIVE' ? onSuspend : status === 'SUSPENDED' ? onResume : undefined}
            onModify={showModifyAction ? onModify : undefined}
            onTerminate={onTerminate}
          />
        </div>
      )}
    </div>
  )
}
