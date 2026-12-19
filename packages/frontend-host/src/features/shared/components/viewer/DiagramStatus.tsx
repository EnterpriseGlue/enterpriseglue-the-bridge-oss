import React from 'react'
import { createPortal } from 'react-dom'
import { Modal } from '@carbon/react'
import { OverflowMenuVertical } from '@carbon/icons-react'
import type { ViewerApi } from './viewerTypes'
import type { InstanceState } from './viewerConstants'
import { badgeFont, layoutStatusBadges, type BadgeValue, type Box, type StatusShape } from './statusLayout'
import { processStatuses, statusAppearance, StatusIcon } from './ProcessStatus'
import './diagramStatus.css'

export type StatusCounts = Partial<Record<InstanceState, Record<string, number>>>
type Target = { shape: StatusShape; values: BadgeValue[]; host: HTMLElement; propagated: boolean; direct: boolean; neighbors: Box[] }
type Props = {
  api: ViewerApi | null
  revision: number
  counts: StatusCounts
  direct?: Record<string, number>
  propagated?: Record<string, number>
  detail?: boolean
  onSelect: (id: string, state: InstanceState) => void
}

function nearby(shape: StatusShape, shapes: StatusShape[]) {
  // Ignore containing participants and lanes. Include labels and boundary events.
  return shapes.filter(s => s.id !== shape.id && s.width > 0 && s.height > 0 &&
    !['bpmn:Participant', 'bpmn:Lane'].includes(s.type) &&
    s.x < shape.x + shape.width + 100 && s.y < shape.y + shape.height + 100 &&
    s.x + s.width > shape.x - 100 && s.y + s.height > shape.y - 100 &&
    !(s.x <= shape.x && s.x + s.width >= shape.x + shape.width && s.y <= shape.y && s.y + s.height >= shape.y + shape.height))
}

function description(target: Target, { state, count }: BadgeValue, detail?: boolean) {
  const label = processStatuses.find(s => s.id === state)!.label
  const unit = detail ? (state === 'incidents' ? 'incident' : 'execution') :
    target.shape.type === 'bpmn:CallActivity' ? 'parent instance' : 'instance'
  const status = state === 'incidents' ? (detail ? '' : ' with incidents') : ' ' + label.toLowerCase()
  const origin = state !== 'incidents' ? '' : [
    target.direct && ' · Incident at call activity',
    target.propagated && ' · Incident in called process',
  ].filter(Boolean).join('')
  return `${count.toLocaleString()} ${unit}${count === 1 ? '' : 's'}${status}${origin}`
}

function markIncident(api: ViewerApi, shape: StatusShape, detail?: boolean) {
  const { canvas, elementRegistry } = api.getInternals()
  const marker = shape.type === 'bpmn:CallActivity' ? 'eg-call-incident' : 'eg-local-incident'
  canvas.addMarker(shape.id, marker)
  if (detail) canvas.addMarker(shape.id, 'eg-instance-incident')
  return () => {
    if (!elementRegistry.get(shape.id)) return
    canvas.removeMarker(shape.id, marker)
    if (detail) canvas.removeMarker(shape.id, 'eg-instance-incident')
  }
}

export function DiagramStatus({ api, revision, counts, direct, propagated, detail, onSelect }: Props) {
  const [targets, setTargets] = React.useState<Target[]>([])
  const [scale, setScale] = React.useState(1)
  const [expanded, setExpanded] = React.useState<string>()
  const [tip, setTip] = React.useState<{ text: string; x: number; y: number }>()
  const measure = React.useMemo(() => {
    const context = document.createElement('canvas').getContext('2d')
    if (context) context.font = badgeFont
    return (text: string) => context?.measureText(text).width ?? text.length * 8
  }, [])

  React.useLayoutEffect(() => {
    setTip(undefined)
    setExpanded(undefined)
    if (!api) { setTargets([]); return }
    const { canvas, eventBus, elementRegistry, overlays, container } = api.getInternals()
    if (!container?.isConnected) { setTargets([]); return }
    const grouped = new Map<string, BadgeValue[]>()
    for (const { id: state } of processStatuses) {
      for (const [id, count] of Object.entries(counts[state] ?? {})) {
        if (count <= 0 || !Number.isFinite(count)) continue
        const values = grouped.get(id) ?? []
        values.push({ state, count })
        grouped.set(id, values)
      }
    }
    const next: Target[] = []
    const cleanups: (() => void)[] = []
    const shapes = elementRegistry.getAll() as StatusShape[]
    for (const [id, values] of grouped) {
      const shape = elementRegistry.get(id) as StatusShape | undefined
      if (!shape?.width || !shape.height) continue
      const child = shape.type === 'bpmn:CallActivity' && (propagated?.[id] ?? 0) > 0
      if (values.some(v => v.state === 'incidents')) cleanups.push(markIncident(api, shape, detail))
      const host = document.createElement('div')
      const key = overlays.add(id, 'eg-status', { position: { left: 0, top: 0 }, scale: false, html: host })
      cleanups.push(() => overlays.remove(key))
      const local = shape.type === 'bpmn:CallActivity' && (direct?.[id] ?? 0) > 0
      next.push({ shape, values, host, propagated: child, direct: local, neighbors: nearby(shape, shapes) })
    }
    const change = () => { setScale(canvas.viewbox().scale || 1); setTip(undefined) }
    change()
    eventBus.on('canvas.viewbox.changed', change)
    setTargets(next)
    return () => {
      eventBus.off('canvas.viewbox.changed', change)
      for (const dispose of cleanups) dispose()
    }
  }, [api, revision, counts, direct, propagated, detail])

  const selected = targets.find(t => t.shape.id === expanded)
  const hint = (el: HTMLElement, text: string) => {
    const rect = el.getBoundingClientRect()
    setTip({ text, x: Math.max(8, Math.min(window.innerWidth - 296, rect.left)), y: Math.max(8, rect.top - 8) })
  }
  const choose = (id: string, state: InstanceState) => {
    setExpanded(undefined)
    setTip(undefined)
    onSelect(id, state)
  }

  return <>
    {targets.map(target => {
      const { shape, host, neighbors } = target
      const name = shape.businessObject?.name || shape.id
      const obstacles = neighbors.map(s => ({
        x: (s.x - shape.x) * scale, y: (s.y - shape.y) * scale, width: s.width * scale, height: s.height * scale,
      }))
      return createPortal(layoutStatusBadges(target, scale, measure, obstacles).map(pos => {
        const { state, text, collapsed, x, y, width, height } = pos
        const { bg, text: color } = statusAppearance[state]
        const desc = collapsed ? target.values.map(v => description(target, v, detail)).join(' · ') : description(target, pos, detail)
        const label = `${name} · ${desc}`
        return <button type="button" className="eg-status-badge" key={state} data-state={state} data-node={shape.id}
          aria-label={text && !label.includes(text) ? text + ' · ' + label : label}
          aria-haspopup={collapsed ? 'dialog' : undefined}
          style={{ left: x, top: y, width, height, font: badgeFont, background: bg, color }}
          onPointerDown={e => e.stopPropagation()} onMouseDown={e => e.stopPropagation()}
          onMouseEnter={e => hint(e.currentTarget, label)} onMouseLeave={() => setTip(undefined)}
          onFocus={e => hint(e.currentTarget, label)} onBlur={() => setTip(undefined)}
          onKeyDown={e => { if (e.key === 'Escape') setTip(undefined) }}
          onClick={e => {
            e.stopPropagation()
            setTip(undefined)
            if (collapsed) setExpanded(shape.id)
            else choose(shape.id, state)
          }}>
          <StatusIcon state={state} badge size={16} />
          {text && <span className="eg-status-count">{text}</span>}
          {collapsed && <OverflowMenuVertical size={12} />}
        </button>
      }), host, shape.id)
    })}
    {tip && createPortal(<div role="tooltip" className="eg-status-tip" style={{ left: tip.x, top: tip.y }}>{tip.text}</div>, document.body)}
    {selected && <Modal open passiveModal size="xs" modalHeading={selected.shape.businessObject?.name || selected.shape.id}
      onRequestClose={() => setExpanded(undefined)}>
      {selected.values.map(v => <button key={v.state} type="button" className="eg-status-option"
        onClick={() => choose(selected.shape.id, v.state)}>
        <StatusIcon state={v.state} />{description(selected, v, detail)}
      </button>)}
    </Modal>}
  </>
}
