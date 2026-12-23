import React from 'react'
import { describe, it, expect, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { VariableHistoryModal } from '@src/features/mission-control/process-instance-detail/components/VariableModals'
import { VariableValue } from '@src/features/mission-control/process-instance-detail/components/ObjectViewer'

const variable = {
  type: 'Object', value: { note: null, file: { size: 31, token: '[hidden]' }, flags: [true, false] },
  valueInfo: { serializationDataFormat: 'application/x-java-serialized-object' },
  javaPreview: { status: 'available' as const, className: 'demo.DocumentDetails', fields: [
    { path: ['note'], type: 'java.lang.String' }, { path: ['file', 'size'], type: 'int' },
  ] },
}
const props = { variable, name: 'details', scope: 'Global' as const, fallback: 'fallback' }
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }))

describe('object viewer', () => {
  it('aborts an in-flight load when a refresh restricts the row', async () => {
    let finish!: (row: typeof variable) => void
    const load = vi.fn((_signal: AbortSignal) => new Promise<typeof variable>(resolve => { finish = resolve }))
    const deferred = { type: 'Object', value: null, binaryPreview: {
      kind: 'Java' as const, status: 'deferred' as const, ref: 'a'.repeat(64), load,
    } }
    const { rerender } = render(<VariableValue {...props} variable={deferred} />)
    click('Load object details')
    expect(screen.getByRole('button')).toBeDisabled()
    rerender(<VariableValue {...props} variable={deferred} restricted />)
    expect(load.mock.calls[0][0].aborted).toBe(true)
    finish({ ...variable, binaryPreview: { ...deferred.binaryPreview, status: 'loaded' } } as typeof variable)
    await waitFor(() => expect(screen.getByText('Restricted')).toBeVisible())
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('handles a stale selection, a rejected read and a successful retry without showing raw values', async () => {
    const load = vi.fn().mockResolvedValueOnce(null).mockRejectedValueOnce({ status: 403 })
      .mockResolvedValueOnce({ ...variable, binaryPreview: { kind: 'Java', status: 'loaded' } })
    render(<VariableValue {...props} variable={{ type: 'Object', value: 'rO0AB-secret',
      binaryPreview: { kind: 'Java', status: 'deferred', ref: 'a'.repeat(64), load } }} />)
    click('Load object details')
    expect(await screen.findByText(/Value changed or restricted/)).toBeVisible()
    click('Load object details')
    expect(await screen.findByText('Restricted')).toBeVisible()
    click('Load object details')
    expect(await screen.findByRole('dialog')).toBeVisible()
    expect(screen.queryByText(/rO0AB|fallback/)).toBeNull()
  })

  it('keeps history open when inspecting the class and fields in its portalled viewer', () => {
    const onClose = vi.fn()
    render(<VariableHistoryModal
      target={{ variableInstanceId: 'v', variableName: 'details', scope: 'global', currentType: 'String', currentValue: 'new' }}
      entries={[{ ...variable, id: 'h', variableInstanceId: 'v', variableName: 'details',
        time: '2026-03-08T10:00:00.000Z', revision: 1 }]}
      isLoading={false} error={null} onClose={onClose} />)
    click('View object details')
    click('Details')
    expect(screen.getByText('demo.DocumentDetails')).toBeVisible()
    click('Fields')
    click('Expand all')
    expect(screen.getByText('[hidden]')).toBeVisible()
    expect(onClose).not.toHaveBeenCalled()
  })

  it('searches nested fields, distinguishes typed nulls and copies only the displayed JSON', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    const previous = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    try {
      const { rerender } = render(<VariableValue {...props} />)
      click('View object details')
      expect(screen.getByTitle('java.lang.String')).toBeVisible()
      expect(screen.getByText('Null')).toBeVisible()
      fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'size' } })
      expect(screen.getByText('31')).toBeVisible()
      expect(screen.getByText('int')).toBeVisible()
      expect(screen.queryByText('note')).toBeNull()
      click('JSON')
      click('Copy JSON')
      await waitFor(() => expect(writeText).toHaveBeenCalledWith(JSON.stringify(variable.value, null, 2)))
      click('Details')
      expect(screen.getByText('demo.DocumentDetails')).toBeVisible()
      rerender(<VariableValue {...props} variable={{ ...variable, valueRedacted: true }} />)
      expect(screen.getByText('Restricted')).toBeVisible()
      expect(screen.queryByText('demo.DocumentDetails')).toBeNull()
      expect(screen.queryByRole('dialog')).toBeNull()
    } finally {
      if (previous) Object.defineProperty(navigator, 'clipboard', previous)
      else Reflect.deleteProperty(navigator, 'clipboard')
    }
  })

  it('distinguishes partial fields from nulls, supports search and removes copy on a live update', () => {
    const { rerender } = render(<VariableValue {...props} />)
    click('View object details')
    click('JSON')
    expect(screen.getByRole('button', { name: 'Copy JSON' })).toBeVisible()
    const partial = { ...variable, value: { note: null, attachment: null, keep: 7 }, javaPreview: {
      ...variable.javaPreview, omitted: [{ path: ['attachment'], reason: 'custom' as const }],
    } }
    rerender(<VariableValue {...props} variable={partial} />)
    expect(screen.getByRole('status')).toHaveTextContent('Partial preview')
    expect(screen.getByText('Custom serialization')).toBeVisible()
    expect(screen.getAllByText('Null')).toHaveLength(1)
    expect(screen.queryByRole('button', { name: /JSON/ })).toBeNull()
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'custom' } })
    expect(screen.getByText('attachment')).toBeVisible()
    expect(screen.queryByText('keep')).toBeNull()
    click('Details')
    expect(screen.getByText('Custom serialization')).toBeVisible()
    rerender(<VariableValue {...props} restricted variable={partial} />)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByText('Restricted')).toBeVisible()
  })

  it('shows UTC assumptions and actionable diagnostics without exposing stream contents', () => {
    const { rerender } = render(<VariableValue {...props} variable={{ ...variable,
      javaPreview: { ...variable.javaPreview, utcProjection: true }, value: '2026-03-04' }} />)
    click('View object details')
    expect(screen.getByText(/SQL dates and times use UTC/)).toBeVisible()
    rerender(<VariableValue {...props} variable={{ ...variable, javaPreview: {
      status: 'unavailable', reason: 'unsupported', diagnostic: 'cycle',
    }, value: 'rO0AB-secret' }} />)
    expect(screen.getByText(/Circular reference/)).toBeVisible()
    expect(screen.queryByText(/rO0AB|Copy JSON|fallback/)).toBeNull()
  })

  it('preserves JSON scalars while decoding serialized JSON-backed objects', () => {
    const { rerender } = render(<VariableValue {...props} variable={{ type: 'Json', value: 'false' }} />)
    click('View JSON details')
    expect(screen.getByText('String')).toBeVisible()
    rerender(<VariableValue {...props} variable={{ type: 'Object', value: '{"valid":false}',
      valueInfo: { serializationDataFormat: 'application/json' } }} />)
    expect(screen.getByText('valid')).toBeVisible()
    expect(screen.getByText('Boolean')).toBeVisible()
    expect(screen.queryByText('Java type')).toBeNull()
  })

  it('explains unavailable streams without exposing the bytes or a copy control', () => {
    render(<VariableValue {...props} variable={{ ...variable, javaPreview: { status: 'unavailable', reason: 'limit' }, value: 'rO0AB-secret' }} />)
    click('Why? details')
    expect(screen.getByText(/depth limit/)).toBeVisible()
    expect(screen.queryByText(/rO0AB|Copy JSON|fallback/)).toBeNull()
  })
})
