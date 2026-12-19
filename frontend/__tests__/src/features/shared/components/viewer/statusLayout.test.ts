import { describe, expect, it } from 'vitest'
import { layoutStatusBadges, type BadgeValue } from '@src/features/shared/components/viewer/statusLayout'

const shape = { id: 'review', type: 'bpmn:CallActivity', x: 10, y: 30, width: 144, height: 80 }
const values: BadgeValue[] = [
  { state: 'active', count: 12480 }, { state: 'incidents', count: 14 },
  { state: 'suspended', count: 2 }, { state: 'canceled', count: 1 },
]
const measure = (text: string) => text.length * 7

describe('diagram status positions', () => {
  it('reserves the same two-digit pill for every state and for single-instance counts', () => {
    const ordinary = values.map((value, i) => ({ ...value, count: [6, 14, 1, 1][i] }))
    for (const scale of [0.8, 1, 1.6]) {
      const badges = layoutStatusBadges({ shape, values: ordinary }, scale, measure)
      expect(badges.map(b => b.text)).toEqual(['6', '14', '1', '1'])
      for (const badge of badges) expect(badge).toMatchObject({ width: 48, height: 24, collapsed: false })
      expect(badges[0].x).toBe(badges[3].x)
      expect(badges[1].x).toBe(badges[2].x)
    }
    const [single] = layoutStatusBadges({ shape, values: [{ state: 'incidents', count: 1 }] }, 1, measure)
    expect(single).toMatchObject({ width: 48, height: 24, text: '1' })
  })

  it('aligns the upper corner with a lower corner shifted past an end-event label', () => {
    const pair = values.slice(1, 3)
    const label = { x: 156, y: 70, width: 60, height: 18 }
    const [lower, upper] = layoutStatusBadges({ shape, values: pair }, 1, measure, [label])
    expect(lower.x + lower.width).toBeLessThan(label.x)
    expect(upper.x).toBe(lower.x)
    const blocked = { x: 100, y: -18, width: 5, height: 12 }
    const [bottom, top] = layoutStatusBadges({ shape, values: pair }, 1, measure, [label, blocked])
    expect(top.x).toBeGreaterThan(blocked.x + blocked.width)
    expect(bottom.x).toBe(lower.x)
  })

  it('shares a wider pill where possible without covering a neighboring element', () => {
    const wide = layoutStatusBadges({ shape, values }, 1, measure)
    expect(wide[0].text).toBe('12.5k')
    expect(wide.map(b => b.width)).toEqual([65, 65, 65, 65])
    const obstacle = { x: 97, y: -20, width: 6, height: 8 }
    const guarded = layoutStatusBadges({ shape, values }, 1, measure, [obstacle])
    expect(guarded.map(b => b.width)).toEqual([65, 48, 48, 48])
    expect(guarded[2].x).toBeGreaterThan(obstacle.x + obstacle.width)
  })

  it('keeps all corners when a wider compact number needs a few extra pixels', () => {
    const wideDigits = (text: string) => text === '12.5k' ? 37.25 : measure(text)
    const badges = layoutStatusBadges({ shape, values }, 0.94, wideDigits)
    expect(badges.map(b => b.text)).toEqual(['12.5k', '14', '2', '1'])
    expect(badges[0].x + badges[0].width).toBeLessThanOrEqual(shape.width * 0.94 / 2 - 16)
  })

  it('reserves the call marker, multi-instance bars and link while compacting only the long value', () => {
    const badges = layoutStatusBadges({ shape, values }, 0.94, measure)
    expect(badges.map(b => b.text)).toEqual(['12.5k', '14', '2', '1'])
    const [active, incidents, suspended, canceled] = badges
    expect(active.x + active.width + 32).toBeLessThanOrEqual(incidents.x)
    expect(active.y).toBe(incidents.y)
    expect(suspended.y).toBeLessThan(0)
    expect(canceled.y).toBe(suspended.y)
    expect(canceled.x).toBeLessThan(suspended.x)
    expect(layoutStatusBadges({ shape, values }, 2, measure)[0].text).toBe((12480).toLocaleString())
  })

  it('keeps the incident entry operable at small scales or near other shapes', () => {
    for (const badges of [
      layoutStatusBadges({ shape, values }, 0.45, measure),
      layoutStatusBadges({ shape, values }, 1, measure, [{ x: -18, y: -40, width: 80, height: 50 }]),
    ]) {
      expect(badges).toHaveLength(1)
      expect(badges[0]).toMatchObject({ state: 'incidents', collapsed: true, count: 14 })
    }
  })

  it('keeps completions above the end event and away from its label', () => {
    const [badge] = layoutStatusBadges({
      shape: { ...shape, type: 'bpmn:EndEvent', width: 36, height: 36 },
      values: [{ state: 'completed', count: 45 }],
    }, 1, measure)
    expect(badge.y + badge.height).toBeLessThan(0)
    expect(badge.text).toBe('45')
  })
})
