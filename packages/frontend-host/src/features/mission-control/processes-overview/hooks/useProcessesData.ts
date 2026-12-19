import { useQuery } from '@tanstack/react-query'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useSelectedEngine } from '../../../../components/EngineSelector'
import { PROCESS_INSTANCE_PAGE_SIZE, type PreviewCountRequest } from '@enterpriseglue/shared/schemas/mission-control/process.js'
import {
  listProcessDefinitions,
  fetchProcessDefinitionXml,
  getActiveActivityCounts,
  fetchActivityCountsByState,
  listProcessInstancePage,
  fetchPreviewCount,
  type ProcessDefinition,
  type ProcessInstance,
  type ActivityCountsByState,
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
  startWindow,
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

  // Track previous process key to detect process changes
  const prevKeyRef = useRef<string | null>(null)

  // Auto-select latest version only when process changes (not on initial load with persisted state)
  useEffect(() => {
    if (definitionLinkPending) { prevKeyRef.current = null; return }
    // Skip if definitions haven't loaded yet - don't reset persisted state
    if (!defsQ.data) return

    const processChanged = prevKeyRef.current !== null && prevKeyRef.current !== currentKey
    prevKeyRef.current = currentKey

    // If no process selected or no versions available, clear version
    if (!currentKey || versions.length === 0) {
      if (selectedVersion !== null) {
        setSelectedVersion(null)
      }
      return
    }

    // Only auto-select if:
    // 1. Process just changed (user selected a different process), OR
    // 2. Selected version doesn't exist in available versions (invalid persisted state)
    if (processChanged || (selectedVersion !== null && !versions.includes(selectedVersion))) {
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

  // Fetch activity counts for badges (legacy - active only)
  const countsQ = useQuery({
    queryKey: ['mission-control', 'def-counts', defIdForVersion, selectedEngineId],
    queryFn: () => getActiveActivityCounts(defIdForVersion!, selectedEngineId),
    enabled: processDefinitionsEnabled && !definitionLinkPending && !!defIdForVersion && !!selectedEngineId,
  })

  const startedAfter = startWindow?.startedAfter ?? toIso(dateFrom, timeFrom, 'from') ?? undefined
  const startedBefore = startWindow?.startedBefore ?? toIso(dateTo, timeTo, 'to') ?? undefined

  const countsByStateQ = useQuery({
    queryKey: ['mission-control', 'def-counts-by-state', defIdForVersion, selectedEngineId, startedAfter, startedBefore],
    queryFn: () => fetchActivityCountsByState(defIdForVersion!, { engineId: selectedEngineId, startedAfter, startedBefore }),
    enabled: processDefinitionsEnabled && !definitionLinkPending && !!defIdForVersion && !!selectedEngineId,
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
  const instanceFilters = [selectedEngineId, currentKey, selectedVersion, defIdForVersion, active, suspended, incidents, completed, canceled, flowNode, startedAfter, startedBefore, submittedSearch, sortOrder]
  const filterKey = JSON.stringify(instanceFilters)
  const [paging, setPaging] = useState({ filterKey, page: 1 })
  const page = paging.filterKey === filterKey ? paging.page : 1
  if (paging.filterKey !== filterKey) setPaging({ filterKey, page: 1 })
  const setPage = (nextPage: number) => setPaging({ filterKey, page: nextPage })
  const pageQ = useQuery({
    queryKey: ['mission-control', 'instances', filterKey, page],
    placeholderData: (previous, previousQuery) => previous && previousQuery?.queryKey[2] === filterKey
      ? { items: [], total: previous.total }
      : undefined,
    queryFn: () => listProcessInstancePage({
      firstResult: (page - 1) * PROCESS_INSTANCE_PAGE_SIZE,
      maxResults: PROCESS_INSTANCE_PAGE_SIZE,
      search: submittedSearch,
      sortOrder,
      engineId: selectedEngineId || undefined,
      active: active || undefined,
      completed: completed || undefined,
      canceled: canceled || undefined,
      withIncidents: incidents || undefined,
      suspended: suspended || undefined,
      processDefinitionId: selectedVersion && defIdForVersion ? defIdForVersion : undefined,
      processDefinitionKey: !selectedVersion && currentKey ? currentKey : undefined,
      activityId: flowNode || undefined,
      startedAfter,
      startedBefore,
      includeActionDecisions: true,
    }),
    enabled: processInstancesEnabled && !definitionLinkPending && !!selectedEngineId && (!selectedVersion || !!defIdForVersion),
  })


  // A mutation or engine refresh can remove the last page.
  useEffect(() => {
    if (!pageQ.data || pageQ.isPlaceholderData) return
    const last = Math.max(1, Math.ceil(pageQ.data.total / PROCESS_INSTANCE_PAGE_SIZE))
    if (page > last) setPaging({ filterKey, page: last })
  }, [pageQ.data, pageQ.isPlaceholderData, page, filterKey])

  return {
    defsQ,
    defItems,
    versions,
    currentKey,
    defIdForVersion,
    xmlQ,
    countsQ,
    countsByStateQ,
    previewCountQ,
    instQ: { ...pageQ, data: pageQ.data?.items, isLoading: pageQ.isLoading || pageQ.isPlaceholderData },
    total: pageQ.data?.total,
    page, setPage, filterKey,
    defIdQ,
  }
}
