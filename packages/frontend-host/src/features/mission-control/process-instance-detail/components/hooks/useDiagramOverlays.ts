import { useEffect, useMemo, useRef, useState, useCallback } from 'react'
import { createCountBadge } from '../../../../shared/components/viewer/viewerUtils'
import type { StatusCounts } from '../../../../shared/components/viewer/DiagramStatus'

interface UseDiagramOverlaysOptions {
  isSuspended?: boolean
  showTokenPassCounts?: boolean
}

type Activity = {
  activityId: string
  activityType?: string
  executionId?: string
  startTime?: string | null
  endTime?: string | null
  canceled?: boolean
}
type Incident = { id: string; executionId?: string; activityId?: string | null; causeIncidentId?: string; rootCauseIncidentId?: string }

export function instanceBadges(activities: Activity[], incidents: Incident[], suspended: boolean) {
  const counts: StatusCounts = {}
  const propagated: Record<string, number> = Object.create(null)
  const direct: Record<string, number> = Object.create(null)
  const failing = new Map<string, Set<string>>()
  const passes = new Map<string, number>()
  const visited = new Set<string>()
  const add = (state: keyof StatusCounts, id: string) => {
    const group = counts[state] ??= Object.create(null)
    group[id] = (group[id] ?? 0) + 1
  }
  for (const { id, activityId, executionId, causeIncidentId, rootCauseIncidentId } of incidents) {
    if (!activityId) continue
    add('incidents', activityId)
    const ids = failing.get(activityId) ?? new Set<string>()
    ids.add(executionId || '')
    failing.set(activityId, ids)
    if (id && [causeIncidentId, rootCauseIncidentId].some(cause => cause && cause !== id)) {
      propagated[activityId] = (propagated[activityId] ?? 0) + 1
    } else if (id && (causeIncidentId === id || rootCauseIncidentId === id)) {
      direct[activityId] = (direct[activityId] ?? 0) + 1
    }
  }
  for (const { activityId: id, executionId, activityType, canceled, endTime } of activities) {
    if (!id) continue
    passes.set(id, (passes.get(id) ?? 0) + 1)
    if (canceled) add('canceled', id)
    else {
      const ids = failing.get(id)
      if (ids && (!executionId || ids.has('') || ids.has(executionId))) continue
      if (!ids) visited.add(id)
      if (!endTime) add(suspended ? 'suspended' : 'active', id)
      else if (activityType?.toLowerCase().endsWith('endevent')) add('completed', id)
    }
  }
  return { counts, direct, propagated, passes, visited, incidentExecutions: failing }
}

export function useDiagramOverlays(actQ: any, incidentsQ: any, options?: UseDiagramOverlaysOptions) {
  const isSuspended = options?.isSuspended ?? false
  const showTokenPassCounts = options?.showTokenPassCounts ?? false
  const [viewerApi, setViewerApi] = useState<any>(null)
  const bpmnRef = useRef<any>(null)
  const reset = useRef<() => void>(() => {})
  const { counts, direct, propagated, passes, visited, incidentExecutions } = useMemo(
    () => instanceBadges(actQ.data || [], incidentsQ.data || [], isSuspended),
    [actQ.data, incidentsQ.data, isSuspended],
  )

  useEffect(() => {
    bpmnRef.current = viewerApi?.getInternals().viewer
    return () => { reset.current(); bpmnRef.current = null }
  }, [viewerApi])

  const applyOverlays = useCallback(() => {
    reset.current()
    if (!bpmnRef.current || !actQ.data) return
    const overlays = bpmnRef.current.get('overlays')
    const elementRegistry = bpmnRef.current.get('elementRegistry')
    const canvas = bpmnRef.current.get('canvas')
    if (!canvas?._container?.isConnected || !elementRegistry || !overlays) return
    const cleanups: (() => void)[] = []
    reset.current = () => {
      for (const cleanup of cleanups.splice(0)) cleanup()
    }
    const mark = (id: string, marker: string) => {
      canvas.addMarker(id, marker)
      cleanups.push(() => {
        if (elementRegistry.get(id)) canvas.removeMarker(id, marker)
      })
    }
    for (const id of visited) {
      const el = elementRegistry.get(id)
      if (el?.width) mark(id, counts.active?.[id] ? 'highlight-active' : 'highlight-completed')
    }
    if (showTokenPassCounts) {
      for (const [actId, count] of passes) {
        const el = elementRegistry.get(actId)
        if (!el?.width) continue
        const badge = createCountBadge(count, {
          backgroundColor: '#343a3f',
          color: '#ffffff',
          fontSize: '11px',
          fontWeight: '600',
          borderRadius: '9999px',
          padding: '0 6px',
          lineHeight: '16px',
          height: '16px',
          minWidth: '22px',
          noIcon: true,
        })
        badge.style.transform = 'translateX(-50%)'
        badge.style.boxShadow = '0 1px 2px rgba(0, 0, 0, 0.25)'
        badge.style.pointerEvents = 'none'

        const width = Number(el.width || 0)
        const position = {
          top: -20,
          left: width ? width / 2 : 0,
        }
        const key = overlays.add(actId, { position, html: badge })
        cleanups.push(() => overlays.remove(key))
      }
    }

    const defs = canvas._container.querySelector('svg defs')
    if (defs) {
      const marker = document.createElementNS('http://www.w3.org/2000/svg', 'marker')
      for (const [key, value] of Object.entries({
        id: 'sequenceflow-end-blue', viewBox: '0 0 20 20', refX: '11', refY: '10',
        markerWidth: '10', markerHeight: '10', orient: 'auto',
      })) marker.setAttribute(key, value)
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path')
      path.setAttribute('d', 'M 1 5 L 11 10 L 1 15 Z')
      marker.appendChild(path)
      defs.appendChild(marker)
      cleanups.push(() => marker.remove())
    }

    // Some adapters record sequence flows directly. Otherwise require consecutive
    // events on the same execution and a single unambiguous connecting edge.
    const flows = new Set<string>()
    const byExecution = new Map<string, Activity[]>()
    for (const row of actQ.data as Activity[]) {
      if (elementRegistry.get(row.activityId)?.type === 'bpmn:SequenceFlow') {
        if (!row.canceled) flows.add(row.activityId)
      } else if (row.executionId && row.startTime) {
        const entries = byExecution.get(row.executionId) ?? []
        entries.push(row)
        byExecution.set(row.executionId, entries)
      }
    }
    if (!flows.size) {
      for (const entries of byExecution.values()) {
        entries.sort((a, b) => Date.parse(a.startTime!) - Date.parse(b.startTime!))
        entries.forEach((entry, i) => {
          const prev = entries[i - 1]
          if (!prev?.endTime || prev.canceled || !(Date.parse(prev.endTime) <= Date.parse(entry.startTime!))) return
          const edges = elementRegistry.get(prev.activityId)?.outgoing?.filter((edge: any) =>
            edge.type === 'bpmn:SequenceFlow' && edge.target?.id === entry.activityId)
          if (edges?.length === 1) flows.add(edges[0].id)
        })
      }
    }
    for (const id of flows) mark(id, 'highlight-completed-flow')
  }, [actQ.data, counts, passes, visited, showTokenPassCounts])

  // Inject styles for highlight markers
  // Only target direct shape children (rect, circle, polygon) - exclude path to avoid icons
  useEffect(() => {
    const css = `
      .highlight-completed .djs-visual > rect,
      .highlight-completed .djs-visual > circle,
      .highlight-completed .djs-visual > polygon { stroke: #0f62fe !important; }
      g.djs-element.djs-connection.highlight-completed-flow .djs-visual > path,
      g.djs-element.djs-connection.highlight-completed-flow .djs-visual > polyline,
      .djs-connection.highlight-completed-flow .djs-visual > path,
      .djs-connection.highlight-completed-flow .djs-visual > polyline { stroke: #0f62fe !important; stroke-opacity: 0.75 !important; fill: none !important; marker-end: url(#sequenceflow-end-blue) !important; }
      .highlight-active .djs-visual > rect,
      .highlight-active .djs-visual > circle,
      .highlight-active .djs-visual > polygon { stroke: #0f62fe !important; }
      svg marker#sequenceflow-end-blue path { fill: #0f62fe !important; stroke: none !important; }
      .highlight-hover .djs-visual > rect,
      .highlight-hover .djs-visual > circle,
      .highlight-hover .djs-visual > polygon { stroke: #0f62fe !important; fill: var(--cds-layer-hover-01) !important; }
      .highlight-selected .djs-visual > rect,
      .highlight-selected .djs-visual > circle,
      .highlight-selected .djs-visual > polygon { stroke: #0f62fe !important; fill: var(--cds-highlight) !important; }
    `
    let style = document.getElementById('wm-bpmn-highlight') as HTMLStyleElement | null
    if (!style) {
      style = document.createElement('style')
      style.id = 'wm-bpmn-highlight'
      document.head.appendChild(style)
    }
    style!.textContent = css
    return () => {
      const s = document.getElementById('wm-bpmn-highlight')
      if (s) s.remove()
    }
  }, [])

  return { viewerApi, setViewerApi, bpmnRef, applyOverlays, counts, direct, propagated, incidentExecutions }
}
