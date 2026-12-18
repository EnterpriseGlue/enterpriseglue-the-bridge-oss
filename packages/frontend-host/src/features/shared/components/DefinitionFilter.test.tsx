import React from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { DefinitionFilter } from './DefinitionFilter'
import { fetchList } from '../../../shared/api/fetchList'

vi.mock('../../../shared/auth/guards', () => ({ useCanAction: () => true }))
vi.mock('../../../shared/api/fetchList', () => ({ fetchList: vi.fn() }))

// jsdom does not implement native dialog methods. Browser tests cover their focus and dismissal behavior.
beforeAll(() => {
  const prototype = HTMLDialogElement.prototype
  if (!prototype.showModal) {
    prototype.showModal = function () { this.open = true }
    prototype.close = function () { this.open = false }
  }
})

const rows = [
  { id: 'a9', key: 'a', name: 'Old label', version: 9, deploymentId: 'newest' },
  { id: 'a11', key: 'a', name: 'Review', version: 11, deploymentId: 'older' },
  { id: 'b1', key: 'b', name: 'Review', version: 1, deploymentTime: '2026-04-01T10:00:00Z' },
  { id: 'c2', key: 'c', name: null, version: 2, deploymentTime: 'invalid' },
]

function open(kind: 'process' | 'decision') {
  const onSelect = vi.fn()
  const client = new QueryClient()
  function TestFilter() {
    const [search, setSearch] = React.useState('')
    return (
      <DefinitionFilter kind={kind} scope="user-1" engineId="engine-1" definitions={rows}
        search={search} setSearch={setSearch}
        selected={null} failed={false} version={null} onSelect={onSelect} onVersion={vi.fn()} />
    )
  }
  render(<QueryClientProvider client={client}><TestFilter /></QueryClientProvider>)
  fireEvent.click(screen.getByText(`Select ${kind}`))
  return { onSelect, list: within(screen.getByRole('listbox', { name: /definitions/ })) }
}

describe('DefinitionFilter', () => {
  it.each(['process', 'decision'] as const)('keeps distinct keys and the correct %s identity', kind => {
    const { onSelect, list } = open(kind)
    expect(list.getAllByRole('option')).toHaveLength(3)
    expect(list.getAllByText('Review')).toHaveLength(2)
    expect(list.queryByText('Old label')).toBeNull()
    expect(list.getByText('c')).toBeVisible()
    fireEvent.change(within(screen.getByRole('dialog')).getByRole('combobox'), { target: { value: '  ReViEw ' } })
    expect(list.getAllByRole('option')).toHaveLength(2)
    fireEvent.click(list.getByText('a'))
    expect(onSelect).toHaveBeenCalledWith({ id: kind === 'process' ? 'a' : 'a11', key: 'a', label: 'Review', version: 11 })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it.each(['process', 'decision'] as const)('selects the whole previous %s search only on reopen', kind => {
    const { list } = open(kind)
    const search = () => within(screen.getByRole('dialog')).getByRole<HTMLInputElement>('combobox')
    const text = '  ReViEw '
    fireEvent.change(search(), { target: { value: text } })
    fireEvent.click(list.getByText('a'))
    fireEvent.click(screen.getByText(`Select ${kind}`))
    expect(search()).toHaveFocus()
    expect(search()).toHaveValue(text)
    expect([search().selectionStart, search().selectionEnd]).toEqual([0, text.length])
    fireEvent.change(search(), { target: { value: 'c' } })
    expect([search().selectionStart, search().selectionEnd]).toEqual([1, 1])
    fireEvent.click(screen.getByRole('button', { name: 'Clear search input' }))
    fireEvent.click(screen.getByRole('button', { name: `Close ${kind} list` }))
    fireEvent.click(screen.getByText(`Select ${kind}`))
    expect(search()).toHaveValue('')
  })

  it('requests deployment times only for date ordering and ignores superseded deployments', async () => {
    vi.mocked(fetchList).mockResolvedValueOnce([
      { id: 'newest', deploymentTime: '2026-04-03T12:00:00Z' },
      { id: 'older', deploymentTime: '2026-04-01T11:00:00+0200' },
    ])
    const { list } = open('decision')
    expect(fetchList).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText('Recently deployed'))
    await waitFor(() => expect(list.getAllByText('1 Apr 2026')).toHaveLength(2))
    expect(fetchList).toHaveBeenCalledTimes(1)
    const sorted = list.getAllByRole('option')
    expect(sorted[0]).toHaveTextContent('Reviewb')
    expect(sorted[1]).toHaveTextContent('Reviewa')
    expect(sorted[2]).toHaveTextContent('c')
  })
})
