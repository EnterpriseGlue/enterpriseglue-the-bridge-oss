import React from 'react'
import { useSearchParams } from 'react-router-dom'
import { useProcessesFilterStore } from './stores/processesFilterStore'

const states = {
  active: 'Active', incidents: 'Incidents', suspended: 'Suspended', completed: 'Completed', canceled: 'Canceled',
}
export type MetricState = keyof typeof states | 'running' | 'all'
export type StartWindow = { startedAfter: string; startedBefore: string }

function localParts(iso?: string) {
  if (!iso) return ['', '']
  const date = new Date(iso)
  const pad = (n: number) => String(n).padStart(2, '0')
  return [date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate()),
    pad(date.getHours()) + ':' + pad(date.getMinutes())]
}

export function applyProcessFilters(state: MetricState, range?: StartWindow) {
  const [dateFrom, timeFrom] = localParts(range?.startedAfter)
  const [dateTo, timeTo] = localParts(range?.startedBefore)
  const selectedStates = Object.entries(states)
    .filter(([id]) => state === 'all' || id === state || (state === 'running' && (id === 'active' || id === 'incidents')))
    .map(([id, label]) => ({ id, label }))
  useProcessesFilterStore.setState({
    focusedState: null, selectedProcess: null, selectedVersion: null, flowNode: '', flowNodes: [], searchValue: '',
    selectedStates, finish: undefined, dateFrom, timeFrom, dateTo, timeTo,
    startWindow: range && { startedAfter: range.startedAfter, startedBefore: range.startedBefore },
  })
}

// A link selects filters on the existing overview. Ignore ambiguous or cross-engine links.
export function readProcessFilterLink(params: URLSearchParams, engineId?: string | null) {
  const state = params.get('state')
  if (!engineId || params.get('engineId') !== engineId || !state ||
      !['running', 'all', ...Object.keys(states)].includes(state) ||
      ['engineId', 'state', 'startedAfter', 'startedBefore'].some(key => params.getAll(key).length > 1)) return
  const startedAfter = params.get('startedAfter')
  const startedBefore = params.get('startedBefore')
  if (startedAfter === null && startedBefore === null) return { state: state as MetricState }
  if (!startedAfter || !startedBefore) return
  const from = Date.parse(startedAfter)
  const to = Date.parse(startedBefore)
  if (!Number.isFinite(from) || !Number.isFinite(to) || to < from || to - from > 90 * 86_400_000 ||
      new Date(from).toISOString() !== startedAfter || new Date(to).toISOString() !== startedBefore) return
  return { state: state as MetricState, range: { startedAfter, startedBefore } }
}

export function useLinkedProcessFilters(engineId?: string | null) {
  const [params, setParams] = useSearchParams()
  const search = params.toString()
  const [applied, setApplied] = React.useState<string>()
  const link = React.useMemo(() => readProcessFilterLink(new URLSearchParams(search), engineId), [search, engineId])
  React.useLayoutEffect(() => {
    if (!link) { setApplied(undefined); return }
    applyProcessFilters(link.state, link.range)
    setApplied(search)
  }, [link, search])

  // An edited selection should no longer advertise or replay the original aggregate.
  React.useEffect(() => {
    if (!link || params.has('process')) return
    return useProcessesFilterStore.subscribe((next, prev) => {
      if (next.finish === prev.finish && next.selectedStates === prev.selectedStates && next.startWindow === prev.startWindow &&
          next.dateFrom === prev.dateFrom && next.dateTo === prev.dateTo && next.timeFrom === prev.timeFrom &&
          next.timeTo === prev.timeTo && next.selectedProcess === prev.selectedProcess &&
          next.flowNode === prev.flowNode && next.searchValue === prev.searchValue) return
      const edited = new URLSearchParams(search)
      for (const key of ['state', 'startedAfter', 'startedBefore']) edited.delete(key)
      setParams(edited, { replace: true })
    })
  }, [link, params, search, setParams])
  return !!link && applied !== search
}
