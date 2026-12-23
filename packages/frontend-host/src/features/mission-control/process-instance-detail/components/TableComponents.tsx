import { VariableValue } from './ObjectViewer'
import { isJava, isPartial, previewProblem } from './objectPreview'
import React from 'react'
import {
  Button,
  DataTable,
  Table,
  TableHead,
  TableRow,
  TableHeader,
  TableBody,
  TableCell,
  TableContainer,
} from '@carbon/react'
import { GuardedOverflowMenu, GuardedOverflowMenuItem } from '../../../../shared/auth/guards'
import type { VariableHistoryTarget } from './types'

const stringifyValue = (value: any) => {
  if (value !== null && value !== undefined && typeof value === 'object') {
    try {
      return JSON.stringify(value)
    } catch {
      return String(value)
    }
  }

  return String(value ?? '')
}


/**
 * Table component for local (activity-scoped) variables
 */
export function LocalVariablesTable({
  data,
  status,
  openVariableEditor,
  openVariableHistory,
  redactValues = false,
  valueUnavailableReason = null,
  canViewVariableHistory = true,
  variableHistoryUnavailableReason = null,
}: {
  data: any[]
  status?: string
  openVariableEditor?: (name: string, value: any) => void
  openVariableHistory?: (target: VariableHistoryTarget) => void
  redactValues?: boolean
  valueUnavailableReason?: string | null
  canViewVariableHistory?: boolean
  variableHistoryUnavailableReason?: string | null
}) {
  const copyToClipboard = (text: string) => {
    try {
      void navigator.clipboard?.writeText(text)
    } catch {}
  }

  const headers = [
    { key: 'name', header: 'Name' },
    { key: 'value', header: 'Value' },
    { key: 'type', header: 'Type' },
    { key: 'activityInstanceId', header: 'Activity instance' },
    { key: 'actions', header: '' },
  ]

  const rows = (data || []).map((v: any, idx: number) => {
    const type = v?.type || (!redactValues && !v?.valueRedacted && v?.value !== null && v?.value !== undefined ? typeof v.value : 'Unknown')
    const activityInstanceId = v?.activityInstanceId || '—'
    return {
      // A historic ID is optional and may repeat. Never look up a row's
      // value or disclosure decision using another row's engine ID.
      id: String(idx),
      name: v?.name || '—',
      value: '',
      type,
      activityInstanceId,
      actions: '',
    }
  })

  return (
    <DataTable rows={rows} headers={headers as any} size="xs">
      {({ rows: dataRows, headers, getTableProps, getHeaderProps, getRowProps }) => (
        <TableContainer>
          <Table {...getTableProps()} size="xs">
            <TableHead>
              <TableRow>
                {headers.map((header: any) => {
                  const { key, ...headerProps } = getHeaderProps({ header })
                  return (
                    <TableHeader key={key} {...headerProps}>{header.header}</TableHeader>
                  )
                })}
              </TableRow>
            </TableHead>
            <TableBody>
              {dataRows.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={headers.length}>No variables.</TableCell>
                </TableRow>
              ) : null}
              {dataRows.map((row: any) => {
                const rowProps = getRowProps({ row })
                const { key, ...otherRowProps } = rowProps
                const rawVar = data[Number(row.id)]
                if (!rawVar) return null
                const valuesRedacted = redactValues || rawVar.valueRedacted === true
                const copyBlocked = valuesRedacted || !!rawVar.binaryPreview || isPartial(rawVar) || !!previewProblem(rawVar)
                const valueToCopy = copyBlocked ? '' : stringifyValue(rawVar.value)
                return (
                  <TableRow key={key} {...otherRowProps}>
                    {row.cells.map((cell: any) => {
                      if (cell.info.header === 'value') {
                        return <TableCell key={cell.id}>{valuesRedacted ? 'Restricted' : (
                          <VariableValue variable={rawVar} name={rawVar.name} key={JSON.stringify([rawVar.activityInstanceId, rawVar.id, rawVar.name])} scope="Local" fallback={valueToCopy} />
                        )}</TableCell>
                      }
                      if (cell.info.header === 'actions') {
                        return (
                          <TableCell key={cell.id} style={{ width: '1%', whiteSpace: 'nowrap', textAlign: 'right' }}>
                            <GuardedOverflowMenu
                              size="xs"
                              aria-label={`Actions for ${rawVar.name}`}
                              iconDescription={`Actions for ${rawVar.name}`}
                              wrapperClasses="eg-no-tooltip"
                              flipped
                            >
                              <GuardedOverflowMenuItem
                                itemText="History"
                                unavailableReason={!canViewVariableHistory ? variableHistoryUnavailableReason || 'Action unavailable' : null}
                                onClick={() => openVariableHistory?.({
                                  variableInstanceId: rawVar?.id || null,
                                  variableName: rawVar?.name || row.name,
                                  scope: 'local',
                                  activityInstanceId: rawVar?.activityInstanceId || null,
                                  currentType: rawVar?.type || row.type,
                                  currentValue: valuesRedacted ? undefined : rawVar?.value,
                                  valueRedacted: valuesRedacted,
                                })}
                              />
                              <GuardedOverflowMenuItem itemText="Copy name" onClick={() => copyToClipboard(String(rawVar.name))} />
                              <GuardedOverflowMenuItem
                                itemText="Copy value"
                                unavailableReason={copyBlocked ? valueUnavailableReason || (isPartial(rawVar)
                                  ? 'Partial previews cannot be copied' : 'Value unavailable') : null}
                                onClick={() => {
                                  if (!copyBlocked) copyToClipboard(valueToCopy)
                                }}
                              />
                            </GuardedOverflowMenu>
                          </TableCell>
                        )
                      }

                      return <TableCell key={cell.id}>{cell.value}</TableCell>
                    })}
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
        </TableContainer>
      )}
    </DataTable>
  )
}

/**
 * Table component for global (process-scoped) variables
 */
export function GlobalVariablesTable({
  data,
  status,
  openVariableEditor,
  openVariableHistory,
  historyTargetsByName,
  canEditVariables = true,
  variableEditUnavailableReason = null,
  redactValues = false,
  valueUnavailableReason = null,
  canViewVariableHistory = true,
  variableHistoryUnavailableReason = null,
}: {
  data: Record<string, any>
  status?: string
  openVariableEditor?: (name: string, value: any) => void
  openVariableHistory?: (target: VariableHistoryTarget) => void
  historyTargetsByName?: Record<string, VariableHistoryTarget>
  canEditVariables?: boolean
  variableEditUnavailableReason?: string | null
  redactValues?: boolean
  valueUnavailableReason?: string | null
  canViewVariableHistory?: boolean
  variableHistoryUnavailableReason?: string | null
}) {
  const copyToClipboard = (text: string) => {
    try {
      void navigator.clipboard?.writeText(text)
    } catch {}
  }

  const headers = [
    { key: 'name', header: 'Name' },
    { key: 'value', header: 'Value' },
    { key: 'type', header: 'Type' },
    { key: 'actions', header: '' },
  ]

  const baseRows = Object.entries(data || {}).map(([k, v]: any) => {

    return {
      id: k,
      name: k,
      value: '',
      type: String(v?.type ?? ''),
      actions: '',
    }
  })

  const rows = baseRows

  const canAttemptEdit = (status === 'ACTIVE' || status === 'SUSPENDED') && !!openVariableEditor
  return (
    <DataTable rows={rows} headers={headers as any} size="xs">
      {({ rows: dataRows, headers, getTableProps, getHeaderProps, getRowProps }) => (
        <TableContainer>
          <Table {...getTableProps()} size="xs">
            <TableHead>
              <TableRow>
                {headers.map((header: any) => {
                  const { key, ...headerProps } = getHeaderProps({ header })
                  return (
                    <TableHeader key={key} {...headerProps}>{header.header}</TableHeader>
                  )
                })}
              </TableRow>
            </TableHead>
            <TableBody>
              {dataRows.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={headers.length}>No variables.</TableCell>
                </TableRow>
              ) : null}
              {dataRows.map((row: any) => {
                const rowProps = getRowProps({ row })
                const { key, ...otherRowProps } = rowProps
                const rawVar = data[row.id]
                if (!rawVar) return null
                const valuesRedacted = redactValues || rawVar.valueRedacted === true
                const javaPreview = isJava(rawVar) || !!rawVar.binaryPreview
                const copyBlocked = valuesRedacted || !!rawVar.binaryPreview || isPartial(rawVar) || !!previewProblem(rawVar)
                const valueToCopy = copyBlocked ? '' : stringifyValue(rawVar.value)
                const canEdit = canEditVariables && !valuesRedacted
                const editUnavailableReason = valuesRedacted
                  ? valueUnavailableReason || 'Variable value access is required'
                  : variableEditUnavailableReason
                return (
                  <TableRow key={key} {...otherRowProps}>
                    {row.cells.map((cell: any) => {
                      if (cell.info.header === 'value') {
                        return <TableCell key={cell.id}>{valuesRedacted ? 'Restricted' : (
                          <VariableValue variable={rawVar} name={row.id} scope="Global" fallback={valueToCopy} />
                        )}</TableCell>
                      }
                      if (cell.info.header === 'actions') {
                        const configuredHistoryTarget = historyTargetsByName?.[row.id]
                        const historyTarget = configuredHistoryTarget ? {
                          ...configuredHistoryTarget,
                          currentValue: valuesRedacted || configuredHistoryTarget.valueRedacted ? undefined : rawVar.value,
                          valueRedacted: valuesRedacted || configuredHistoryTarget.valueRedacted === true,
                        } : {
                          variableInstanceId: null,
                          variableName: row.id,
                          scope: 'global' as const,
                          activityInstanceId: null,
                          currentType: rawVar?.type || row.type,
                          currentValue: valuesRedacted ? undefined : rawVar?.value,
                          valueRedacted: valuesRedacted,
                        }

                        return (
                          <TableCell key={cell.id} style={{ width: '1%', whiteSpace: 'nowrap', textAlign: 'right' }}>
                            <GuardedOverflowMenu
                              size="xs"
                              aria-label={`Actions for ${row.id}`}
                              iconDescription={`Actions for ${row.id}`}
                              wrapperClasses="eg-no-tooltip"
                              flipped
                            >
                              {canAttemptEdit ? (
                                <GuardedOverflowMenuItem
                                  itemText="Edit"
                                  unavailableReason={!canEdit ? editUnavailableReason || 'Action unavailable'
                                    : javaPreview ? rawVar.binaryPreview ? 'Binary values are read-only' : 'Java object previews are read-only' : null}
                                  onClick={() => { if (canEdit && !javaPreview) openVariableEditor?.(row.id, rawVar) }}
                                />
                              ) : null}
                              <GuardedOverflowMenuItem
                                itemText="History"
                                unavailableReason={!canViewVariableHistory ? variableHistoryUnavailableReason || 'Action unavailable' : null}
                                onClick={() => openVariableHistory?.(historyTarget)}
                              />
                              <GuardedOverflowMenuItem itemText="Copy name" onClick={() => copyToClipboard(String(row.id))} />
                              <GuardedOverflowMenuItem
                                itemText="Copy value"
                                unavailableReason={copyBlocked ? valueUnavailableReason || (isPartial(rawVar)
                                  ? 'Partial previews cannot be copied' : 'Value unavailable') : null}
                                onClick={() => {
                                  if (!copyBlocked) copyToClipboard(valueToCopy)
                                }}
                              />
                            </GuardedOverflowMenu>
                          </TableCell>
                        )
                      }

                      return <TableCell key={cell.id}>{cell.value}</TableCell>
                    })}
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
        </TableContainer>
      )}
    </DataTable>
  )
}

/**
 * Table component for input parameter mappings
 */
export function InputMappingsTable({
  data,
  formatMappingType,
  formatMappingValue
}: {
  data: any[]
  formatMappingType: (param: any) => string
  formatMappingValue: (param: any) => string
}) {
  const headers = [
    { key: 'name', header: 'Local variable name' },
    { key: 'type', header: 'Type' },
    { key: 'value', header: 'Value' },
  ]

  const rows = (data || []).map((item: any, idx: number) => ({
    id: `input-${idx}`,
    name: item?.name || item?.target || '—',
    type: formatMappingType(item),
    value: formatMappingValue(item),
  }))

  return (
    <DataTable rows={rows} headers={headers as any} size="xs">
      {({ rows: dataRows, headers, getTableProps, getHeaderProps, getRowProps }) => (
        <TableContainer>
          <Table {...getTableProps()} size="xs">
            <TableHead>
              <TableRow>
                {headers.map((header: any) => {
                  const { key, ...headerProps } = getHeaderProps({ header })
                  return (
                    <TableHeader key={key} {...headerProps}>{header.header}</TableHeader>
                  )
                })}
              </TableRow>
            </TableHead>
            <TableBody>
              {dataRows.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={headers.length}>No input mappings.</TableCell>
                </TableRow>
              ) : null}
              {dataRows.map((row: any) => {
                const rowProps = getRowProps({ row })
                const { key, ...otherRowProps } = rowProps
                return (
                  <TableRow key={key} {...otherRowProps}>
                    {row.cells.map((cell: any) => (
                      <TableCell key={cell.id}>{cell.value}</TableCell>
                    ))}
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
        </TableContainer>
      )}
    </DataTable>
  )
}

/**
 * Table component for output parameter mappings
 */
export function OutputMappingsTable({
  data,
  formatMappingType,
  formatMappingValue
}: {
  data: any[]
  formatMappingType: (param: any) => string
  formatMappingValue: (param: any) => string
}) {
  const headers = [
    { key: 'name', header: 'Process variable' },
    { key: 'type', header: 'Type' },
    { key: 'value', header: 'Value' },
  ]

  const rows = (data || []).map((item: any, idx: number) => ({
    id: `output-${idx}`,
    name: item?.name || item?.target || '—',
    type: formatMappingType(item),
    value: formatMappingValue(item),
  }))

  return (
    <DataTable rows={rows} headers={headers as any} size="xs">
      {({ rows: dataRows, headers, getTableProps, getHeaderProps, getRowProps }) => (
        <TableContainer>
          <Table {...getTableProps()} size="xs">
            <TableHead>
              <TableRow>
                {headers.map((header: any) => {
                  const { key, ...headerProps } = getHeaderProps({ header })
                  return (
                    <TableHeader key={key} {...headerProps}>{header.header}</TableHeader>
                  )
                })}
              </TableRow>
            </TableHead>
            <TableBody>
              {dataRows.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={headers.length}>No output mappings.</TableCell>
                </TableRow>
              ) : null}
              {dataRows.map((row: any) => {
                const rowProps = getRowProps({ row })
                const { key, ...otherRowProps } = rowProps
                return (
                  <TableRow key={key} {...otherRowProps}>
                    {row.cells.map((cell: any) => (
                      <TableCell key={cell.id}>{cell.value}</TableCell>
                    ))}
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
        </TableContainer>
      )}
    </DataTable>
  )
}

/**
 * Table component for decision inputs
 */
export function DecisionInputsTable({ data }: { data: any[] }) {
  const headers = [
    { key: 'clauseName', header: 'Input' },
    { key: 'value', header: 'Value' },
    { key: 'type', header: 'Type' },
  ]

  const rows = (data || []).map((item: any, idx: number) => {
    const type = item?.type || (item?.value !== null && item?.value !== undefined ? typeof item.value : 'Unknown')
    const value = item?.value !== null && item?.value !== undefined && typeof item.value === 'object'
      ? (() => {
          try { return JSON.stringify(item.value) } catch { return String(item.value) }
        })()
      : String(item?.value ?? '')
    return {
      id: `dec-input-${idx}`,
      clauseName: item?.clauseName || '—',
      value,
      type,
    }
  })

  return (
    <DataTable rows={rows} headers={headers as any} size="xs">
      {({ rows: dataRows, headers, getTableProps, getHeaderProps, getRowProps }) => (
        <TableContainer>
          <Table {...getTableProps()} size="xs">
            <TableHead>
              <TableRow>
                {headers.map((header: any) => {
                  const { key, ...headerProps } = getHeaderProps({ header })
                  return (
                    <TableHeader key={key} {...headerProps}>{header.header}</TableHeader>
                  )
                })}
              </TableRow>
            </TableHead>
            <TableBody>
              {dataRows.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={headers.length}>No decision inputs.</TableCell>
                </TableRow>
              ) : null}
              {dataRows.map((row: any) => {
                const rowProps = getRowProps({ row })
                const { key, ...otherRowProps } = rowProps
                return (
                  <TableRow key={key} {...otherRowProps}>
                    {row.cells.map((cell: any) => (
                      <TableCell key={cell.id}>{cell.value}</TableCell>
                    ))}
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
        </TableContainer>
      )}
    </DataTable>
  )
}

/**
 * Table component for decision outputs
 */
export function DecisionOutputsTable({ data }: { data: any[] }) {
  const headers = [
    { key: 'clauseName', header: 'Output' },
    { key: 'value', header: 'Value' },
    { key: 'type', header: 'Type' },
  ]

  const rows = (data || []).map((item: any, idx: number) => {
    const type = item?.type || (item?.value !== null && item?.value !== undefined ? typeof item.value : 'Unknown')
    const value = item?.value !== null && item?.value !== undefined && typeof item.value === 'object'
      ? (() => {
          try { return JSON.stringify(item.value) } catch { return String(item.value) }
        })()
      : String(item?.value ?? '')
    return {
      id: `dec-output-${idx}`,
      clauseName: item?.clauseName || '—',
      value,
      type,
    }
  })

  return (
    <DataTable rows={rows} headers={headers as any} size="xs">
      {({ rows: dataRows, headers, getTableProps, getHeaderProps, getRowProps }) => (
        <TableContainer>
          <Table {...getTableProps()} size="xs">
            <TableHead>
              <TableRow>
                {headers.map((header: any) => {
                  const { key, ...headerProps } = getHeaderProps({ header })
                  return (
                    <TableHeader key={key} {...headerProps}>{header.header}</TableHeader>
                  )
                })}
              </TableRow>
            </TableHead>
            <TableBody>
              {dataRows.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={headers.length}>No decision outputs.</TableCell>
                </TableRow>
              ) : null}
              {dataRows.map((row: any) => {
                const rowProps = getRowProps({ row })
                const { key, ...otherRowProps } = rowProps
                return (
                  <TableRow key={key} {...otherRowProps}>
                    {row.cells.map((cell: any) => (
                      <TableCell key={cell.id}>{cell.value}</TableCell>
                    ))}
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
        </TableContainer>
      )}
    </DataTable>
  )
}
