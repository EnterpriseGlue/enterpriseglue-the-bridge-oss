import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useMemo, useState } from 'react'
import { useSelectedEngine } from '../../../../components/EngineSelector'
import { PROCESS_INSTANCE_PAGE_SIZE, type PreviewCountRequest } from '@enterpriseglue/shared/schemas/mission-control/process.js'
import {
  listProcessDefinitions,
  fetchProcessDefinitionXml,
  fetchActivityCountsByState,
  browseProcessInstances, countProcessInstances,
  fetchPreviewCount,
  type ProcessDefinition,
} from '../api/processDefinitions'

function isValidTime(value: string) {
  if (!value) return true
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(value)
}

function toIso(date: string, time: string, mode: 'from' | 'to') {
  if (!date) return null
  const t = time || (mode === 'to' ? '23:59' : '00:00')
  if (!isValidTime(t)) return null
  const [yyyyStr, mmStr, ddStr] = date.split('-')
  const [hhStr, minStr] = t.split(':')
  const yyyy = Number(yyyyStr)
  const mm = Number(mmStr)
  const dd = Number(ddStr)
  const hh = Number(hhStr)
  const min = Number(minStr)
  if (!yyyy || !mm || !dd || isNaN(hh) || isNaN(min)) return null
  const d = new Date(yyyy, mm - 1, dd, hh, min, 0, 0)
  if (isNaN(d.getTime())) return null
  if (mode === 'to') d.setSeconds(59, 999)
  return d.toISOString()
}

interface UseProcessesDataProps {
  selectedProcess: { key: string; label: string } | null
  selectedVersion: number | null
  setSelectedVersion: (version: number | null) => void
  active: boolean
  suspended: boolean
  incidents: boolean
  completed: boolean
  canceled: boolean
  flowNode: string
  dateFrom: string
  dateTo: string
  timeFrom: string
  timeTo: string
  accessKey?: string
  finish?: { dateFrom: string, dateTo: string, timeFrom: string, timeTo: string }
  startWindow?: { startedAfter: string; startedBefore: string }
  varName: string
  varType: 'String' | 'Boolean' | 'Long' | 'Double' | 'JSON'
  varOp: 'equals' | 'notEquals' | 'like' | 'greaterThan' | 'lessThan' | 'greaterThanOrEquals' | 'lessThanOrEquals'
  varValue: string
  advancedOpen: boolean
  processDefinitionsEnabled?: boolean
  processInstancesEnabled?: boolean
  search?: string
  sortOrder?: 'asc' | 'desc'
  definitionLinkPending?: boolean
}

export function useProcessesData({
  selectedProcess,
  selectedVersion,
  setSelectedVersion,
  active,
  suspended,
  incidents,
  completed,
  canceled,
  flowNode,
  dateFrom,
  dateTo,
  timeFrom,
  timeTo,
  startWindow, finish, accessKey,
  varName,
  varType,
  varOp,
  varValue,
  advancedOpen,
  processDefinitionsEnabled = true,
  processInstancesEnabled = true,
  search = '',
  sortOrder = 'desc',
  definitionLinkPending = false,
}: UseProcessesDataProps) {
  // Get selected engine from global store
  const selectedEngineId = useSelectedEngine()
  const queryClient = useQueryClient()

  // Fetch all process definitions (filtered by engine)
  const defsQ = useQuery({
    queryKey: ['mission-control', 'defs', selectedEngineId],
    queryFn: () => listProcessDefinitions(selectedEngineId || undefined),
    enabled: processDefinitionsEnabled && !!selectedEngineId,
  })

  // Build list of unique processes for dropdown
  const defItems = useMemo(() => {
    const d = (defsQ.data || []) as ProcessDefinition[]
    const byKey = new Map<string, { id: string; label: string; key: string; version: number }>()
    for (const x of d) {
      const label = x.name || x.key
      const existing = byKey.get(x.key)
      if (!existing || x.version > existing.version) {
        byKey.set(x.key, { id: x.key, label, key: x.key, version: x.version })
      }
    }
    return Array.from(byKey.values()).sort((a, b) => a.label.localeCompare(b.label))
  }, [defsQ.data])

  const currentKey = selectedProcess?.key || ''

  // Get available versions for selected process
  const versions = useMemo(() => {
    const d = (defsQ.data || []).filter(x => x.key === currentKey).map(x => x.version)
    const uniq = Array.from(new Set(d)).sort((a, b) => b - a)
    return uniq
  }, [defsQ.data, currentKey])

  // The picker selects the latest version. Preserve explicit versions from definition links.
  useEffect(() => {
    if (definitionLinkPending || !defsQ.data) return
    // If no process selected or no versions available, clear version
    if (!currentKey || versions.length === 0) {
      if (selectedVersion !== null) {
        setSelectedVersion(null)
      }
      return
    }

    if (selectedVersion !== null && !versions.includes(selectedVersion)) {
      setSelectedVersion(versions[0])
    }
    // Note: selectedVersion === null means "All versions" - don't override it
  }, [defsQ.data, versions, currentKey, selectedVersion, setSelectedVersion, definitionLinkPending])

  // Resolve definition ID for selected version
  const exactDefinitions = (defsQ.data || []).filter(x => x.key === currentKey && x.version === selectedVersion)
  const expectedDefinitionId = exactDefinitions.length === 1 ? exactDefinitions[0].id : null
  const defIdQ = useQuery({
    queryKey: ['mission-control', 'definition-id', selectedEngineId, currentKey, selectedVersion, expectedDefinitionId],
    queryFn: async () => {
      if (!currentKey || !selectedVersion) return null
      if (expectedDefinitionId) return expectedDefinitionId
      console.warn(`Process definition not found for key=${currentKey}, version=${selectedVersion}`)
      return null
    },
    enabled: processDefinitionsEnabled && !definitionLinkPending && !!currentKey && !!defsQ.data,
  })

  const defIdForVersion = !definitionLinkPending && defIdQ.data === expectedDefinitionId ? defIdQ.data || null : null

  // Fetch BPMN XML for diagram
  const xmlQ = useQuery({
    queryKey: ['mission-control', 'def-xml', defIdForVersion, selectedEngineId],
    queryFn: () => fetchProcessDefinitionXml(defIdForVersion!, selectedEngineId),
    enabled: processDefinitionsEnabled && !definitionLinkPending && !!defIdForVersion && !!selectedEngineId,
  })

  const startedAfter = startWindow?.startedAfter ?? toIso(dateFrom, timeFrom, 'from') ?? undefined
  const startedBefore = startWindow?.startedBefore ?? toIso(dateTo, timeTo, 'to') ?? undefined

  const showDiagramCounts = !finish?.dateFrom && !finish?.dateTo
  const countsByStateQ = useQuery({
    queryKey: ['mission-control', 'def-counts-by-state', defIdForVersion, selectedEngineId, startedAfter, startedBefore, 'instance', 'bounded', accessKey],
    queryFn: () => fetchActivityCountsByState(defIdForVersion!, { statusMode: 'instance', bounded: 'true', engineId: selectedEngineId, startedAfter, startedBefore }),
    retry: false,
    enabled: showDiagramCounts && processDefinitionsEnabled && !definitionLinkPending && !!defIdForVersion && !!selectedEngineId,
  })

  // Build preview count body for advanced filters
  const previewBody = useMemo(() => {
    const body: PreviewCountRequest = {}
    if (selectedEngineId) body.engineId = selectedEngineId
    if (defIdForVersion) body.processDefinitionId = defIdForVersion
    else if (currentKey) body.processDefinitionKey = currentKey
    if (active) body.active = true
    if (suspended) body.suspended = true
    if (incidents) body.withIncident = true

    const name = varName.trim()
    if (name) {
      let value: unknown = varValue
      if (varType === 'Boolean') value = String(varValue).toLowerCase() === 'true'
      else if (varType === 'Long' || varType === 'Double') {
        const n = Number(varValue)
        if (!isNaN(n)) value = n
      } else if (varType === 'JSON') {
        try { value = JSON.parse(varValue) } catch {}
      }
      body.variables = [{ name, operator: varOp, value }]
    }
    return body
  }, [selectedEngineId, defIdForVersion, currentKey, active, suspended, incidents, varName, varType, varOp, varValue])

  // Preview count for advanced filters
  const previewCountQ = useQuery({
    queryKey: ['mission-control', 'proc', 'preview-count', selectedEngineId, defIdForVersion, currentKey, active, suspended, incidents, varName, varType, varOp, varValue],
    queryFn: () => fetchPreviewCount(previewBody),
    enabled: processInstancesEnabled && !definitionLinkPending && advancedOpen && !!selectedEngineId && (selectedVersion ? !!defIdForVersion : !!currentKey),
  })

  // Fetch process instances based on filters (filtered by engine)
  const [submittedSearch, setSubmittedSearch] = useState(search)
  useEffect(() => {
    const timer = setTimeout(() => setSubmittedSearch(search), 250)
    return () => clearTimeout(timer)
  }, [search])
  const historyOnly = !active && !suspended && !incidents
  const finishedAfter = historyOnly && finish ? toIso(finish.dateFrom, finish.timeFrom, 'from') ?? undefined : undefined
  const finishedBefore = historyOnly && finish ? toIso(finish.dateTo, finish.timeTo, 'to') ?? undefined : undefined
  const sortBy: 'endTime' | 'startTime' = finishedAfter || finishedBefore ? 'endTime' : 'startTime'
  const filters = {
    active, completed, canceled, withIncidents: incidents, suspended,
    processDefinitionId: selectedVersion && defIdForVersion ? defIdForVersion : undefined,
    processDefinitionKey: !selectedVersion && currentKey ? currentKey : undefined,
    activityId: flowNode || undefined, startedAfter, startedBefore, finishedAfter, finishedBefore,
    search: submittedSearch || undefined,
  }
  const scope = { engineId: selectedEngineId || '', filters }
  const filterKey = JSON.stringify([accessKey, scope, sortOrder, sortBy])
  const first = { cursor: undefined as string | undefined, offset: 0 }
  const [paging, setPaging] = useState({ filterKey, stack: [first] })
  const stack = paging.filterKey === filterKey ? paging.stack : [first]
  if (paging.filterKey !== filterKey) setPaging({ filterKey, stack })
  const page = stack.length
  const { cursor, offset } = stack[page - 1]!
  const enabled = search === submittedSearch && processInstancesEnabled && !definitionLinkPending &&
    !!selectedEngineId && (!selectedVersion || !!defIdForVersion)
  const pageOptions = (position?: string) => ({
    queryKey: ['mission-control', 'instances', filterKey, position],
    queryFn: ({ signal }: { signal: AbortSignal }) => browseProcessInstances({
      ...scope, sortBy, sortOrder, limit: PROCESS_INSTANCE_PAGE_SIZE, includeActionDecisions: true, cursor: position,
    }, signal),
    retry: false, gcTime: 0, refetchOnWindowFocus: false,
  })
  const pageQ = useQuery({ ...pageOptions(cursor), enabled })
  // Totals can scan the entire engine history. Only a user action starts
  // one, never page navigation, invalidation, focus or a list refresh.
  const countKey = ['mission-control', 'instance-total', accessKey, scope]
  const countQ = useQuery({
    queryKey: countKey,
    queryFn: ({ signal }) => countProcessInstances(scope, signal),
    enabled: false, retry: false, gcTime: 0,
  })
  // A complete first page proves the total even for post-redaction searches
  // and activity filters that have no equivalent engine count predicate.
  const complete = page === 1 && pageQ.isSuccess && pageQ.data.continuation === 'end' && !pageQ.data.coverage
  const countSupported = !filters.search && !filters.activityId && (historyOnly || (!startedAfter && !startedBefore))
  const canCount = enabled && pageQ.isSuccess && !complete && !pageQ.data.coverage && countSupported
  const total = complete ? pageQ.data.items.length
    : canCount && countQ.isSuccess && countQ.data.kind !== 'unavailable' ? countQ.data.count : undefined
  const next = pageQ.data?.nextCursor
  function setPage(target: number) {
    if (target < page) setPaging({ filterKey, stack: stack.slice(0, Math.max(1, target)) })
    else if (target === page + 1 && next) {
      setPaging({ filterKey, stack: [...stack, { cursor: next, offset: offset + (pageQ.data?.items.length ?? 0) }] })
    }
  }

  return {
    defsQ,
    defItems,
    versions,
    currentKey,
    defIdForVersion,
    xmlQ,
    countsByStateQ,
    previewCountQ,
    // A transient failure can retry the same cursor. A full refresh restarts
    // the list and invalidates the independent counts after a stale cursor.
    retryPage: pageQ.refetch,
    instQ: { ...pageQ, refetch: async () => {
      if (showDiagramCounts && defIdForVersion && selectedEngineId && processDefinitionsEnabled && !definitionLinkPending) void countsByStateQ.refetch()
      void queryClient.resetQueries({ queryKey: countKey, exact: true })
      if (page === 1) return pageQ.refetch()
      setPage(1)
      return queryClient.fetchQuery(pageOptions()).then(() => ({ isError: false }), () => ({ isError: true }))
    }, data: pageQ.isError || (selectedVersion && !defIdForVersion) ? undefined : pageQ.data?.items, isLoading: pageQ.isLoading || pageQ.isPlaceholderData },
    total, countQ, canCount, countSupported, offset, sortBy, hasNext: !!next, continuation: pageQ.data?.continuation, coverage: pageQ.data?.coverage,
    page, setPage, filterKey,
    defIdQ,
  }
}
