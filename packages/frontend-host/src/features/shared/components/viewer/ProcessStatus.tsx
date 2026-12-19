import React from 'react'
import { CheckmarkFilled, Error as Canceled, InProgress, PauseOutlineFilled, WarningFilled } from '@carbon/icons-react'
import type { InstanceState } from './viewerConstants'

export const processStatuses = [
  { id: 'active', label: 'Active' },
  { id: 'incidents', label: 'Incidents' },
  { id: 'suspended', label: 'Suspended' },
  { id: 'completed', label: 'Completed' },
  { id: 'canceled', label: 'Canceled' },
] satisfies Array<{ id: InstanceState; label: string }>

export const statusAppearance = {
  active: { Icon: InProgress, color: '#198038', dark: '#42be65', bg: '#c8f2d4', text: '#0e6027' },
  incidents: { Icon: WarningFilled, color: '#b81923', dark: '#ff8389', bg: '#da1e28', text: '#ffffff' },
  suspended: { Icon: PauseOutlineFilled, color: '#a84200', dark: '#ffb784', bg: '#ffe1c7', text: '#813000' },
  completed: { Icon: CheckmarkFilled, color: '#58626c', dark: '#c6c6c6', bg: '#dde1e6', text: '#343a3f' },
  canceled: { Icon: Canceled, color: '#525252', dark: '#c6c6c6', bg: '#f4f4f4', text: '#393939' },
}

export function instanceState(state?: string): InstanceState {
  switch (state?.toUpperCase()) {
    case 'SUSPENDED': return 'suspended'
    case 'COMPLETED': return 'completed'
    case 'INCIDENT': return 'incidents'
    case 'CANCELED':
    case 'CANCELLED':
    case 'INTERNALLY_TERMINATED':
    case 'EXTERNALLY_TERMINATED': return 'canceled'
    default: return 'active'
  }
}

export function StatusIcon({ state, dark, badge, size = 18, labelled }: {
  state: InstanceState; dark?: boolean; badge?: boolean; size?: number; labelled?: boolean
}) {
  const { Icon, color, dark: inverse, text } = statusAppearance[state]
  const label = labelled ? processStatuses.find(s => s.id === state)?.label : undefined
  return <Icon size={size} style={{ color: badge ? text : dark ? inverse : color, flexShrink: 0 }}
    aria-hidden={!labelled} aria-label={label} role={labelled ? 'img' : undefined} />
}
