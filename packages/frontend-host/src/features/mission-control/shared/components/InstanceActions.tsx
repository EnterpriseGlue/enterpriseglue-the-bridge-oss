import React from 'react'
import { IconButton, Tooltip } from '@carbon/react'
import { Locked } from '@carbon/icons-react'
import { CancelIcon, ModifyIcon, ResumeIcon, RetryIcon, SuspendIcon } from './RuntimeActionIcons'
import styles from './InstanceActions.module.css'

type Decision = { allowed: boolean; reason?: string; reasonCode?: string }
interface InstanceActionsProps {
  suspended: boolean
  disabled?: boolean
  suspensionDecision?: Decision
  retryDecision?: Decision
  modifyDecision?: Decision
  terminateDecision?: Decision
  onRetry?: () => void
  onToggle?: () => void
  onModify?: () => void
  onTerminate: () => void
}

export function InstanceActions({
  suspended, disabled, suspensionDecision, retryDecision, modifyDecision, terminateDecision,
  onRetry, onToggle, onModify, onTerminate,
}: InstanceActionsProps) {
  const actions = [
    { label: 'Retry failed jobs & tasks', Icon: RetryIcon, decision: retryDecision, onClick: onRetry },
    { label: suspended ? 'Resume process instance' : 'Suspend process instance',
      Icon: suspended ? ResumeIcon : SuspendIcon, decision: suspensionDecision, onClick: onToggle },
    { label: 'Modify process instance', Icon: ModifyIcon, decision: modifyDecision, onClick: onModify },
    { label: 'Cancel process instance', Icon: CancelIcon, decision: terminateDecision, onClick: onTerminate, danger: true },
  ].filter(action => action.onClick)

  // A missing decision or a temporary selection must never imply read-only access.
  if (actions.every(({ decision }) => decision?.allowed === false && decision.reasonCode !== 'runtime_decision_unavailable')) {
    const reasons = new Set(actions.map(({ decision }) => decision?.reason).filter(Boolean))
    const label = ['Read-only', ...reasons].join(' · ')
    return (
      <Tooltip label={<span className={styles.reason}>{label}</span>} align="top-end" autoAlign>
        <span role="img" aria-label={label} tabIndex={0} className={styles.lock}>
          <Locked size={16} aria-hidden />
        </span>
      </Tooltip>
    )
  }

  return (
    <>
      {actions.map(({ label, Icon, decision, onClick, danger }) => (
        <IconButton key={label} label={label} align="top-end" autoAlign kind="ghost" size="sm"
          className={danger ? `${styles.action} ${styles.cancel}` : styles.action}
          disabled={disabled || !decision?.allowed}
          title={decision?.allowed ? undefined : decision?.reason || 'Action unavailable'}
          onClick={onClick}>
          <Icon aria-hidden />
        </IconButton>
      ))}
    </>
  )
}
