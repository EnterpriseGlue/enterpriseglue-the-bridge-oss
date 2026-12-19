import React from 'react'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { IncidentRows } from '@src/features/dashboard/IncidentRows'
import { useProcessesFilterStore } from '@src/features/mission-control/shared/stores/processesFilterStore'
import { useLinkedProcessFilters } from '@src/features/mission-control/shared/processFilterLink'
import { apiClient } from '@src/shared/api/client'
import { advanceBrowserSessionRevision } from '@src/utils/browserSession'

vi.mock('@src/shared/api/client', () => ({ apiClient: { get: vi.fn() } }))

const group = { id: 'a'.repeat(64), definitionId: 'orders:3:a', process: 'orders', version: 3, activity: 'ship', affected: 1 }
const page = { total: 1, affected: 1, items: [group], members: [{ id: 'order:24' }] }
const overview = '/t/team/mission-control/processes?process=orders&version=3&node=ship&state=incidents&engineId=prod'
const request = vi.mocked(apiClient.get)

function Location() {
  const { pathname, search } = useLocation()
  useLinkedProcessFilters('prod')
  return <output>{pathname + search}</output>
}

function rows(affected = 1, diagramAllowed = true, engineId = 'prod') {
  return <MemoryRouter initialEntries={['/t/team/']}>
    <IncidentRows key={JSON.stringify([engineId, diagramAllowed])} engineId={engineId} groups={[{ ...group, affected }]} diagramAllowed={diagramAllowed} />
    <Location />
  </MemoryRouter>
}

describe('Dashboard incident destinations', () => {
  beforeEach(() => {
    request.mockReset()
    useProcessesFilterStore.getState().reset()
  })

  it('only resolves a member on click and opens that instance within the current tenant and engine', async () => {
    request.mockResolvedValue(page)
    render(rows())
    expect(request).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: /View instance$/ }))
    expect(await screen.findByText('/t/team/mission-control/processes/instances/order%3A24?engineId=prod')).toBeVisible()
    expect(request).toHaveBeenCalledExactlyOnceWith('/mission-control-api/incident-groups', {
      engineId: 'prod', groupId: group.id, process: 'orders', version: 3, maxResults: 2,
    })
  })

  it.each([
    ['resolved', { total: 0, affected: 0, items: [], members: [] }],
    ['several members', { ...page, affected: 2, members: [{ id: 'one' }, { id: 'two' }] }],
    ['different group', { ...page, items: [{ ...group, id: 'b'.repeat(64) }] }],
    ['different definition', { ...page, items: [{ ...group, definitionId: 'orders:3:b' }] }],
    ['unsafe member', { ...page, members: [{ id: '../other' }] }],
    ['unavailable', null],
  ] as const)('uses the filtered overview if the member cannot be confirmed (%s)', async (_, response) => {
    if (response) request.mockResolvedValue(response)
    else request.mockRejectedValue(new Error('Unavailable'))
    render(rows())
    fireEvent.click(screen.getByRole('button'))
    expect(await screen.findByText(overview)).toBeVisible()
    expect(useProcessesFilterStore.getState().selectedStates.map(state => state.id)).toEqual(['incidents'])
  })

  it('opens the model without a member request for multiple instances', () => {
    render(rows(2))
    fireEvent.click(screen.getByRole('button', { name: /View model/ }))
    expect(screen.getByText(overview)).toBeVisible()
    expect(request).not.toHaveBeenCalled()
  })

  it('keeps the existing incident filter without a model link when diagram access is restricted', () => {
    render(rows(1, false))
    fireEvent.click(screen.getByRole('button', { name: /View instances/ }))
    expect(screen.getByText('/t/team/mission-control/processes?state=incidents&engineId=prod')).toBeVisible()
    expect(request).not.toHaveBeenCalled()
  })

  it.each(['engine', 'session', 'access'])('drops a pending lookup after a change of %s', async change => {
    let finish!: (value: typeof page) => void
    request.mockReturnValue(new Promise<typeof page>(resolve => { finish = resolve }))
    const view = render(rows())
    fireEvent.click(screen.getByRole('button'))
    expect(screen.getByRole('button')).toBeDisabled()
    if (change === 'engine') view.rerender(rows(1, true, 'other'))
    if (change === 'session') advanceBrowserSessionRevision()
    if (change === 'access') view.rerender(rows(1, false))
    await act(async () => finish(page))
    expect(screen.getByText('/t/team/')).toBeVisible()
    expect(screen.getByRole('button')).toBeEnabled()
  })
})
