import type { InstanceState } from './viewerConstants'

export type BadgeValue = { state: InstanceState; count: number }
export type Box = { x: number; y: number; width: number; height: number }
export type StatusShape = Box & {
  id: string
  type: string
  businessObject?: { name?: string; $type?: string }
}
export type BadgePosition = BadgeValue & Box & { text: string; collapsed: boolean }
export type StatusGroup = { shape: StatusShape; values: BadgeValue[] }

// Unscaled CSS pixels. Reserve two tabular digits so ordinary counts line up.
export const badgeFont = '600 14px/16px "IBM Plex Sans", sans-serif'
const badgeHeight = 24
const badgeWidth = 48

const compact = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 })
const corners = {
  active: [-1, 1], incidents: [1, 1], suspended: [1, -1], canceled: [-1, -1], completed: [1, -1],
} as const

function intersects(a: Box, b: Box) {
  return a.x < b.x + b.width + 3 && a.x + a.width + 3 > b.x &&
    a.y < b.y + b.height + 3 && a.y + a.height + 3 > b.y
}

// Coordinates in CSS pixels. diagram-js anchors the unscaled overlay to the shape origin.
export function layoutStatusBadges(
  { shape, values }: StatusGroup, scale: number, measure: (text: string) => number,
  obstacles: Box[] = [],
): BadgePosition[] {
  const width = shape.width * scale
  const height = shape.height * scale
  const end = shape.type === 'bpmn:EndEvent'
  const result: BadgePosition[] = []
  const fits = (b: BadgePosition, others: BadgePosition[]) => {
    const [dx, dy] = corners[b.state]
    if (!end && dy > 0 && b.y < height &&
      (dx < 0 ? b.x + b.width > width / 2 - 16 : b.x < width / 2 + 16)) return false
    return !others.some(o => o !== b && intersects(o, b)) && !obstacles.some(o => intersects(o, b))
  }
  const candidates = (value: BadgeValue, collapsed: boolean) => {
    const [dx, dy] = corners[value.state]
    const full = value.count.toLocaleString()
    const short = compact.format(value.count).toLowerCase()
    const texts = collapsed ? [short] : [...new Set([full, short])]
    for (const text of texts) {
      // Icon, padding, gap and (in the summary) overflow affordance.
      const w = Math.max(badgeWidth, Math.ceil(measure(text)) + (collapsed ? 39 : 30))
      const outward = Math.min(15, width / 6)
      const max = end ? 66 : width / 2 + outward - (dy > 0 ? 17 : 6)
      // A compact number can measure a few pixels wider across browsers.
      // Use spare space outside the corner before collapsing the entire group.
      const extra = Math.max(0, w - max)
      if (!collapsed && extra > (!end && text === short ? 6 : 0)) continue
      const overhang = collapsed ? Math.max(outward, w + 16 - width / 2) : outward + extra
      const center = end ? width * 0.75 : dx < 0 ? w / 2 - overhang : width - w / 2 + overhang
      const y = end ? -28 : dy < 0 ? -21 : height - 12
      const base = { ...value, text, collapsed, width: w, height: badgeHeight, x: center - w / 2, y }
      // Slide away from an attached boundary event, label or adjacent task.
      const positions = [base, { ...base, x: base.x - dx * 7 },
        { ...base, y: y + dy * 15 }, { ...base, x: base.x + dx * 9, y: y + dy * 10 }]
      // If a label moved the opposite corner, prefer its outside edge so the
      // pair still reads as one column. The same collision checks apply.
      const opposite = result.find(b => corners[b.state][0] === dx && corners[b.state][1] !== dy)
      if (!end && opposite) {
        const x = dx < 0 ? opposite.x : opposite.x + (opposite.width - w)
        if (x !== base.x) positions.unshift({ ...base, x })
      }
      // At phone widths use the space immediately outside the corner before
      // dropping the number. Preserve the center of call and loop markers.
      if (collapsed && !end) {
        const x = dx < 0 ? -10 : width - w + 10
        positions.push({ ...base, x, y: dy < 0 ? -26 : height + 3 })
      }
      for (const pos of positions) {
        if (fits(pos, result)) return pos
      }
    }
  }
  for (const value of values) {
    const pos = candidates(value, false)
    if (!pos) {
      result.length = 0
      const priority = values.find(v => v.state === 'incidents') ?? values[0]
      const summary = candidates(priority, true)
      if (summary) return [summary]
      // Even at minimum zoom retain one operable entry into the breakdown.
      return [{ ...priority, collapsed: true, text: '', x: width - 10, y: height - 12, width: 32, height: badgeHeight }]
    }
    result.push(pos)
  }
  // Longer numbers can enlarge the other corners on this node only when
  // the extra space is clear. Keep the outside edges and BPMN markers fixed.
  const widest = Math.max(badgeWidth, ...result.map(b => b.width))
  if (widest === badgeWidth || result.length < 2) return result
  const uniform = result.map(b => ({
    ...b, width: widest, x: corners[b.state][0] < 0 ? b.x : b.x + (b.width - widest),
  }))
  return uniform.every(b => fits(b, uniform)) ? uniform : result
}
