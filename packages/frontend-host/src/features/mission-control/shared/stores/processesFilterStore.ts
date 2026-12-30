import type { ActivityCountsByState } from '@enterpriseglue/shared/schemas/mission-control/process.js'
import type { InstanceState } from '../../../shared/components/viewer/viewerConstants'
import { create } from 'zustand'

interface FlowNodeItem {
  id: string
  name: string
  type: string
  x: number
}

interface ProcessFilterState {
  sortOrder: 'asc' | 'desc'
  focusedState: InstanceState | null
  selectedProcess: { id: string; label: string; key: string; version: number } | null
  selectedVersion: number | null
  flowNode: string
  flowNodes: FlowNodeItem[]
  selectedStates: Array<{ id: string; label: string }>
  searchValue: string
  finish?: { dateFrom: string, dateTo: string, timeFrom: string, timeTo: string }
  dateFrom: string
  dateTo: string
  timeFrom: string
  timeTo: string
  // Preserve exact chart boundaries until the user edits a date or time.
  startWindow?: { startedAfter: string; startedBefore: string }
  
  setSelectedProcess: (process: { id: string; label: string; key: string; version: number } | null) => void
  setSelectedVersion: (version: number | null) => void
  setFlowNode: (node: string) => void
  setFlowNodes: (nodes: FlowNodeItem[]) => void
  setSelectedStates: (states: Array<{ id: string; label: string }>) => void
  setSearchValue: (value: string) => void
  setDateRange: (dateFrom: string, dateTo: string) => void
  setTimeFrom: (value: string) => void
  setTimeTo: (value: string) => void
  reset: () => void
}

function initialFilters() {
  return {
    focusedState: null,
    sortOrder: 'desc' as const,
    selectedProcess: null,
    selectedVersion: null,
    flowNode: '',
    flowNodes: [],
    selectedStates: [
      { id: 'active', label: 'Active' },
      { id: 'incidents', label: 'Incidents' }
    ],
    searchValue: '',
    dateFrom: '',
    dateTo: '',
    timeFrom: '',
    timeTo: '',
    finish: undefined,
    startWindow: undefined,
  }
}

// Keep criteria while navigating to an instance and back, only for this page session.
export const useProcessesFilterStore = create<ProcessFilterState>((set) => ({
  ...initialFilters(),
  setSelectedProcess: (process) => set({ selectedProcess: process, focusedState: null }),
  setSelectedVersion: (version) => set({ selectedVersion: version, focusedState: null }),
  setFlowNode: (node) => set({ flowNode: node, focusedState: null }),
  setFlowNodes: (nodes) => set({ flowNodes: nodes }),
  setSelectedStates: (states) => set({ selectedStates: states, focusedState: null }),
  setSearchValue: (value) => set({ searchValue: value }),
  setDateRange: (dateFrom, dateTo) => set(state =>
    state.dateFrom === dateFrom && state.dateTo === dateTo ? state : { dateFrom, dateTo, startWindow: undefined, focusedState: null }),
  setTimeFrom: (value) => set({ timeFrom: value, startWindow: undefined, focusedState: null }),
  setTimeTo: (value) => set({ timeTo: value, startWindow: undefined, focusedState: null }),
  reset: () => set(initialFilters()),
}))

// Engine counts are scoped to the mounted overview.
export const useProcessStatusSummary = create<{ summary?: ActivityCountsByState['summary']; incidents?: Record<string, number> }>(() => ({}))
