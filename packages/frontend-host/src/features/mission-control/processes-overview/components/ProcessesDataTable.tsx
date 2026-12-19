import * as React from "react"
import type { CellContext, ColumnDef } from "@tanstack/react-table"
import { Button, Checkbox, Tooltip } from "@carbon/react"
import {
  Pause,
  Play,
  PauseFilled,
  PlayFilled,
  TrashCan,
  Renew,
  Checkmark,
  Warning,
  Error as ErrorIcon,
} from "@carbon/icons-react"
import { CompactDataTable } from "../../../../shared/components/ui/compact-data-table"
import { STATE_COLORS } from "../../../shared/components/viewer/viewerConstants"
import { CopyableLink } from '../../shared/components/CopyableLink'
import { formatDurationMs } from '../../process-instance-detail/components/activityDetailUtils'
import type { ProcessInstance } from '@enterpriseglue/shared/schemas/mission-control/process.js'
import styles from './ProcessesDataTable.module.css'

type ProcInst = ProcessInstance

function ProcessName({ name }: { name: string }) {
  const container = React.useRef<HTMLSpanElement>(null)
  const text = React.useRef<HTMLSpanElement>(null)
  const [clipped, setClipped] = React.useState(false)

  React.useLayoutEffect(() => {
    const measure = () => {
      const label = text.current
      if (label) setClipped(label.scrollWidth > label.clientWidth)
    }
    measure()
    if (!container.current || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(container.current)
    return () => observer.disconnect()
  }, [name])

  const label = <span ref={text} className={styles.name} tabIndex={clipped ? 0 : undefined}>{name}</span>
  return (
    <span ref={container} className={styles.nameContainer}>
      {clipped ? (
        <Tooltip label={name} align="top-start" autoAlign className={styles.tooltip}>
          {label}
        </Tooltip>
      ) : label}
    </span>
  )
}

function InstanceDate({ value }: { value?: string | null }) {
  if (!value) return <>--</>
  const date = new Date(value)
  const pad = (number: number) => String(number).padStart(2, '0')
  return (
    <time dateTime={value}>
      {pad(date.getDate())}-{pad(date.getMonth() + 1)}-{date.getFullYear()}{' '}
      <span className={styles.time}>{pad(date.getHours())}:{pad(date.getMinutes())}:{pad(date.getSeconds())}</span>
    </time>
  )
}

interface ProcessesDataTableProps {
  data: ProcInst[]
  onOpenInstance?: (id: string) => void
  onTerminate: (id: string) => void
  onRetry: (id: string) => void
  onActivate: (id: string) => Promise<any>
  onSuspend: (id: string) => Promise<any>
  selectedMap: Record<string, boolean>
  setSelectedMap: React.Dispatch<React.SetStateAction<Record<string, boolean>>>
  retryingMap: Record<string, boolean>
  hoveredRowId: string | null
  setHoveredRowId: (id: string | null) => void
  processNameMap?: Record<string, string>
  sortOrder?: 'asc' | 'desc'
  onSortChange?: () => void
  searchValue?: string
  engineId?: string | null
}

type ProcessSelection = Pick<ProcessesDataTableProps,
  "selectedMap" | "setSelectedMap" | "engineId" | "onOpenInstance" | "hoveredRowId">
const SelectionContext = React.createContext<ProcessSelection | null>(null)

function useProcessSelection() {
  const selection = React.useContext(SelectionContext)
  if (!selection) throw new Error("Process selection requires a process table")
  return selection
}

// TanStack renders these functions as React components. Keep their identities
// stable so a hover update cannot replace the label between mouse down and up.
function InstanceIdCell({ row }: CellContext<ProcInst, unknown>) {
  const { engineId, onOpenInstance, hoveredRowId } = useProcessSelection()
  const id = row.original.id
  if (!id) return "--"
  return <CopyableLink
    fullValue={id}
    onNavigate={onOpenInstance}
    navigateTo={`/mission-control/processes/instances/${encodeURIComponent(id)}`}
    engineId={engineId}
    isHovered={hoveredRowId === id}
  />
}

const selectionColumn: ColumnDef<ProcInst> = {
  id: "select",
  header: function SelectPage({ table }) {
    const { selectedMap, setSelectedMap } = useProcessSelection()
    const data = table.options.data
    return (
      <div style={{ display: "flex", alignItems: "center", height: "100%" }}>
        <Checkbox
          id="select-all"
          labelText="Select all instances on this page"
          hideLabel
          checked={data.length > 0 && data.every(row => selectedMap[row.id])}
          indeterminate={data.some(row => selectedMap[row.id]) && data.some(row => !selectedMap[row.id])}
          onChange={(_, { checked }) => {
            const next = { ...selectedMap }
            table.getRowModel().rows.forEach((row) => {
              next[row.original.id] = !!checked
            })
            setSelectedMap(next)
          }}
          style={{ margin: 0, transform: "scale(0.75)" }}
        />
      </div>
    )
  },
  cell: function SelectInstance({ row }) {
    const { selectedMap, setSelectedMap } = useProcessSelection()
    const id = row.original.id
    return (
      <div style={{ display: "flex", alignItems: "center", height: "100%" }}>
        <Checkbox
          id={`select-${id}`}
          labelText={`Select instance ${id}`}
          hideLabel
          checked={!!selectedMap[id]}
          onChange={(_, { checked }) =>
            setSelectedMap((prev) => ({ ...prev, [id]: !!checked }))
          }
          style={{ margin: 0, transform: "scale(0.75)" }}
        />
      </div>
    )
  },
  enableSorting: false,
  enableHiding: false,
  size: 36,
}

export function ProcessesDataTable({
  data,
  onOpenInstance,
  onTerminate,
  onRetry,
  onActivate,
  onSuspend,
  selectedMap,
  setSelectedMap,
  retryingMap,
  hoveredRowId,
  setHoveredRowId,
  processNameMap = {},
  searchValue,
  sortOrder,
  onSortChange,
  engineId,
}: ProcessesDataTableProps) {
  const columns: ColumnDef<ProcInst>[] = [
    selectionColumn,
    {
      id: "name",
      accessorFn: (row) => {
        const key = row.processDefinitionKey
        if (!key) return ''
        const resolvedName = processNameMap[key] || key
        return `${resolvedName} ${key} ${row.businessKey || ''}`
      },
      header: () => <span>Name</span>,
      // TanStack mounts cell functions as components. Keep the tooltip mounted on hover.
      cell: React.useCallback(({ row }: CellContext<ProcInst, unknown>) => {
        const key = row.original.processDefinitionKey
        const state = row.original.state || "ACTIVE"
        const hasInc = !!row.original.hasIncident
        // Map API state to STATE_COLORS key
        const stateKey = hasInc
          ? "incidents"
          : state === "COMPLETED"
          ? "completed"
          : state === "CANCELED"
          ? "canceled"
          : state === "SUSPENDED"
          ? "suspended"
          : "active"
        const color = STATE_COLORS[stateKey as keyof typeof STATE_COLORS].bg
        const Icon = (() => {
          switch (stateKey) {
            case 'active':
              return PlayFilled
            case 'incidents':
              return Warning
            case 'suspended':
              return PauseFilled
            case 'completed':
              return Checkmark
            case 'canceled':
              return ErrorIcon
            default:
              return null
          }
        })()
        const name = typeof row.original.processDefinitionName === "string" ? row.original.processDefinitionName : key ? (processNameMap[key] || key) : "--"
        return (
          <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
            {Icon ? (
              <span
                style={{
                  width: 16,
                  height: 16,
                  borderRadius: 9999,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  background: color,
                  flexShrink: 0,
                }}
              >
                <Icon size={stateKey === 'active' || stateKey === 'completed' ? 14 : 12} style={{ color: '#ffffff' }} />
              </span>
            ) : (
              <span
                style={{
                  width: 8,
                  height: 8,
                  borderRadius: "50%",
                  background: color,
                  display: "inline-block",
                  flexShrink: 0,
                }}
              />
            )}
            <ProcessName name={name} />
          </div>
        )
      }, [processNameMap]),
    },
    {
      accessorKey: "id",
      header: "Instance ID",
      cell: InstanceIdCell,
      size: 162,
    },
    {
      id: "version",
      header: () => <span style={{ display: "block", textAlign: "center" }}>Version</span>,
      cell: ({ row }) => {
        const inst = row.original as any
        return <span style={{ display: "block", textAlign: "center" }}>{inst.version || "--"}</span>
      },
      size: 66,
    },
    {
      accessorKey: "startTime",
      header: () => onSortChange ? (
        <button type="button" className={styles.sort} onClick={onSortChange}
          aria-label={`Sort by start date, ${sortOrder === 'desc' ? 'oldest' : 'newest'} first`}>
          Start Date {sortOrder === 'desc' ? '↓' : '↑'}
        </button>
      ) : 'Start Date',
      cell: ({ row }) => <InstanceDate value={row.original.startTime} />,
      size: 150,
    },
    {
      accessorKey: "endTime",
      header: "End Date",
      cell: ({ row }) => <InstanceDate value={row.original.endTime} />,
      size: 150,
    },
    {
      id: "duration",
      header: "Duration",
      cell: ({ row }) => {
        const start = row.original.startTime
        const end = row.original.endTime
        return formatDurationMs(undefined, start, end) || "--"
      },
      size: 108,
    },
    {
      id: "parent",
      accessorFn: (row) => row.superProcessInstanceId || (row as any).parent || '',
      header: "Parent Instance",
      cell: ({ row }) => {
        const parent = String(row.getValue('parent') || '')
        const clickable = parent && parent !== "None" && parent !== "--"
        const isHovered = hoveredRowId === row.original.id
        
        if (!clickable) {
          return "--"
        }
        
        return (
          <CopyableLink
            fullValue={parent}
            navigateTo={`/mission-control/processes/instances/${parent}`}
            engineId={engineId}
            isHovered={isHovered}
          />
        )
      },
      size: 162,
    },
    {
      id: "operations",
      header: "",
      cell: ({ row }) => {
        const inst = row.original
        const isFinished = inst.state === "COMPLETED" || inst.state === "CANCELED"
        const isSusp = inst.state === "SUSPENDED"
        const isRetrying = !!retryingMap[inst.id]
        const anySelected = Object.values(selectedMap).some(Boolean)
        const rowDisabled = anySelected || isRetrying
        const retryRowReason = inst.runtimeActionDecisions?.retry?.allowed
          ? null
          : inst.runtimeActionDecisions?.retry?.reason || 'Action unavailable'
        const suspensionRowReason = inst.runtimeActionDecisions?.suspension?.allowed
          ? null
          : inst.runtimeActionDecisions?.suspension?.reason || 'Action unavailable'
        const terminateRowReason = inst.runtimeActionDecisions?.terminate?.allowed
          ? null
          : inst.runtimeActionDecisions?.terminate?.reason || 'Action unavailable'

        return (
          <div
            style={{
              display: "flex",
              gap: "2px",
              opacity: rowDisabled ? 0.4 : 1,
              pointerEvents: rowDisabled ? "none" : "auto",
              justifyContent: "flex-end",
              alignItems: "center",
              height: "100%",
            }}
          >
            {/* Fixed-width slot for Retry */}
            <div style={{ width: "20px", display: "flex", justifyContent: "center" }}>
              {!isFinished && inst.hasIncident && (
                <Button
                  hasIconOnly
                  size="sm"
                  kind="ghost"
                  disabled={!!retryRowReason}
                  title={retryRowReason || undefined}
                  renderIcon={Renew}
                  iconDescription="Retry"
                  onClick={() => onRetry(inst.id)}
                  style={{ minHeight: "18px", height: "18px", width: "18px", padding: "0" }}
                />
              )}
            </div>
            {/* Fixed-width slot for Pause/Play */}
            <div style={{ width: "20px", display: "flex", justifyContent: "center" }}>
              {!isFinished &&
                (isSusp ? (
                  <Button
                    hasIconOnly
                    size="sm"
                    kind="ghost"
                    disabled={!!suspensionRowReason}
                    title={suspensionRowReason || undefined}
                    renderIcon={Play}
                    iconDescription="Activate"
                    onClick={() => onActivate(inst.id)}
                    style={{ minHeight: "18px", height: "18px", width: "18px", padding: "0" }}
                  />
                ) : (
                  <Button
                    hasIconOnly
                    size="sm"
                    kind="ghost"
                    disabled={!!suspensionRowReason}
                    title={suspensionRowReason || undefined}
                    renderIcon={Pause}
                    iconDescription="Suspend"
                    onClick={() => onSuspend(inst.id)}
                    style={{ minHeight: "18px", height: "18px", width: "18px", padding: "0" }}
                  />
                ))}
            </div>
            {/* Fixed-width slot for Delete */}
            <div style={{ width: "20px", display: "flex", justifyContent: "center" }}>
              {!isFinished && (
                <Button
                  hasIconOnly
                  size="sm"
                  kind="danger--ghost"
                  disabled={!!terminateRowReason}
                  title={terminateRowReason || undefined}
                  renderIcon={TrashCan}
                  iconDescription="Cancel"
                  onClick={() => onTerminate(inst.id)}
                  style={{ minHeight: "18px", height: "18px", width: "18px", padding: "0" }}
                />
              )}
            </div>
          </div>
        )
      },
      enableSorting: false,
      size: 80,
    },
  ]

  const selection = React.useMemo(() => ({ selectedMap, setSelectedMap, engineId, onOpenInstance, hoveredRowId }),
    [selectedMap, setSelectedMap, engineId, onOpenInstance, hoveredRowId])
  return (
    <SelectionContext.Provider value={selection}>
      <CompactDataTable
        data={data}
        columns={columns}
        hoveredRowId={hoveredRowId}
        onRowHover={setHoveredRowId}
        getRowId={(row) => row.id}
        viewportClassName={styles.viewport}
        enableSearch={searchValue !== undefined}
        searchPlaceholder="Search by ID, name, parent, or business key..."
        searchableColumns={["id", "name", "parent"]}
        externalSearchValue={searchValue}
      />
    </SelectionContext.Provider>
  )
}
