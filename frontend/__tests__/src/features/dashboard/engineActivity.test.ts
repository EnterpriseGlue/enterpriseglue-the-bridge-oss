import { beforeEach, describe, expect, it, vi } from 'vitest'
import { openProcesses, type MetricState } from '@src/features/dashboard/engineActivity'
import { useProcessesFilterStore as filters } from '@src/features/mission-control/shared/stores/processesFilterStore'

import { applyProcessFilters, readProcessFilterLink } from '@src/features/mission-control/shared/processFilterLink'

function follow(path: string) {
  const link = readProcessFilterLink(new URL(path, 'https://example.test').searchParams, 'production')
  expect(link).toBeDefined()
  if (link) applyProcessFilters(link.state, link.range)
}

const range = { startedAfter: '2026-03-26T14:32:18.124Z', startedBefore: '2026-04-02T14:32:18.123Z' }
const group = { process: 'orders & returns', version: 3, activity: 'payment+review', affected: 4, id: 'group', definitionId: 'v3' }

describe('Dashboard links to the existing Processes overview', () => {
  beforeEach(() => {
    filters.getState().reset()
    filters.setState({ selectedProcess: { id: 'old', key: 'old', version: 12, label: 'Old' },
      selectedVersion: 12, flowNode: 'old', searchValue: 'last search', dateFrom: '2025-01-02' })
  })

  it('passes a single engine and encoded definition link to the existing resolver', () => {
    const navigate = vi.fn(follow)
    openProcesses(navigate, 'production', 'incidents', { group })
    expect(navigate).toHaveBeenCalledExactlyOnceWith(
      '/mission-control/processes?process=orders+%26+returns&version=3&node=payment%2Breview&state=incidents&engineId=production')
    expect(filters.getState()).toMatchObject({
      selectedStates: [{ id: 'incidents', label: 'Incidents' }], searchValue: '', selectedProcess: null,
      flowNode: '', selectedVersion: null, dateFrom: '', timeFrom: '', dateTo: '', timeTo: '',
    })
  })

  it.each<[MetricState, string[]]>([
    ['running', ['active', 'incidents']], ['incidents', ['incidents']], ['active', ['active']],
    ['completed', ['completed']], ['suspended', ['suspended']], ['canceled', ['canceled']],
    ['all', ['active', 'incidents', 'suspended', 'completed', 'canceled']],
  ])('applies %s across processes without an alternate view', (state, expected) => {
    const navigate = vi.fn(follow)
    openProcesses(navigate, 'production', state)
    expect(navigate).toHaveBeenCalledExactlyOnceWith(`/mission-control/processes?state=${state}&engineId=production`)
    expect(filters.getState().selectedStates.map(s => s.id)).toEqual(expected)
    expect(filters.getState()).toMatchObject({ selectedProcess: null, flowNode: '', selectedVersion: null, searchValue: '' })
  })

  it.each(['state=other', 'state=incidents&state=running', 'state=running&engineId=other',
    'state=all&startedAfter=bad', 'state=completed&startedAfter=bad&startedBefore=bad',
    'state=incidents&startedAfter=2026-03-26T14:32:18.124Z&startedBefore=2026-01-02T14:32:18.123Z',
  ])('ignores malformed or ambiguous filter links (%s)', query => {
    const params = new URLSearchParams('engineId=production&' + query)
    expect(readProcessFilterLink(params, 'production')).toBeUndefined()
    expect(readProcessFilterLink(params, 'other')).toBeUndefined()
  })

  it('preserves exact chart bounds until the user edits or resets the time filters', () => {
    for (const edit of [() => filters.getState().setTimeFrom('12:10'), () => filters.getState().setTimeTo('13:10'),
      () => filters.getState().setDateRange('', ''), () => filters.getState().reset(),
      () => openProcesses(follow, 'production', 'running')]) {
      openProcesses(follow, 'production', 'incidents', { group, range })
      expect(filters.getState().startWindow).toEqual(range)
      expect(filters.getState().dateFrom).toMatch(/^2026-03-/)
      expect(filters.getState().timeTo).toMatch(/^\d\d:\d\d$/)
      edit()
      expect(filters.getState().startWindow).toBeUndefined()
    }
  })
})
