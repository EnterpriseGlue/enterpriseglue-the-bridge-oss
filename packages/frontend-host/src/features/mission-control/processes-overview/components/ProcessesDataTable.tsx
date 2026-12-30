import * as React from "react"
import type { CellContext, ColumnDef } from "@tanstack/react-table"
import { Checkbox, Tooltip } from "@carbon/react"
import { InstanceActions } from '../../shared/components/InstanceActions'
import { CompactDataTable } from "../../../../shared/components/ui/compact-data-table"
import { instanceState, StatusIcon, processStatuses } from "../../../shared/components/viewer/ProcessStatus"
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
  sortBy?: 'startTime' | 'endTime'
  sortOrder?: 'asc' | 'desc'
  onSortChange?: () => void
  searchValue?: string
  engineId?: string | null
}

type ProcessSelection = Pick<ProcessesDataTableProps, "selectedMap" | "setSelectedMap" | "hoveredRowId" | "engineId"
  | "retryingMap" | "onRetry" | "onActivate" | "onSuspend" | "onTerminate"> & { anySelected: boolean }
const SelectionContext = React.createContext<ProcessSelection | null>(null)

function useProcessSelection() {
  const selection = React.useContext(SelectionContext)
  if (!selection) throw new Error("Process selection requires a process table")
  return selection
}

// TanStack renders these functions as React components. Keep their identities
// stable so a hover update cannot replace the label between mouse down and up.
function InstanceLinkCell({ row, column }: CellContext<ProcInst, unknown>) {
  const { engineId, hoveredRowId } = useProcessSelection()
  const id = String((column.id === 'parent' ? row.getValue('parent') : row.original.id) || '')
  if (!id || id === 'None' || id === '--') return <>--</>
  return <CopyableLink fullValue={id} engineId={engineId} isHovered={hoveredRowId === row.original.id}
    navigateTo={`/mission-control/processes/instances/${encodeURIComponent(id)}`} />
}

function InstanceActionCell({ row }: CellContext<ProcInst, unknown>) {
  const { anySelected, retryingMap, onRetry, onActivate, onSuspend, onTerminate } = useProcessSelection()
  const { id, state, hasIncident, runtimeActionDecisions: decisions } = row.original
  const lifecycle = instanceState(state)
  if (lifecycle === 'completed' || lifecycle === 'canceled') return null
  const suspended = lifecycle === 'suspended'
  return (
    <div className={styles.actions}>
      <InstanceActions
        suspended={suspended}
        disabled={anySelected || !!retryingMap[id]}
        retryDecision={decisions?.retry}
        suspensionDecision={decisions?.suspension}
        terminateDecision={decisions?.terminate}
        onRetry={hasIncident ? () => onRetry(id) : undefined}
        onToggle={() => suspended ? onActivate(id) : onSuspend(id)}
        onTerminate={() => onTerminate(id)}
      />
    </div>
  )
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
  sortBy, sortOrder,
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
        const lifecycle = instanceState(state)
        const stateKey = hasInc ? 'incidents' : lifecycle
        const title = [processStatuses.find(s => s.id === lifecycle)?.label, hasInc && 'Incident'].filter(Boolean).join(' · ')
        const name = typeof row.original.processDefinitionName === "string" ? row.original.processDefinitionName : key ? (processNameMap[key] || key) : "--"
        return (
          <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
            <Tooltip label={title} align="top-start" autoAlign>
              <span role="img" tabIndex={0} aria-label={title} style={{ display: 'inline-flex', gap: 1, flexShrink: 0 }}>
                <StatusIcon state={stateKey} />
                {hasInc && lifecycle === 'suspended' && <StatusIcon state="suspended" size={16} />}
              </span>
            </Tooltip>
            <ProcessName name={name} />
          </div>
        )
      }, [processNameMap]),
    },
    {
      accessorKey: "id",
      header: "Instance ID",
      cell: InstanceLinkCell,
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
      header: () => onSortChange && sortBy !== 'endTime' ? (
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
      header: () => onSortChange && sortBy === 'endTime' ? (
        <button type="button" className={styles.sort} onClick={onSortChange}
          aria-label={`Sort by end date, ${sortOrder === 'desc' ? 'oldest' : 'newest'} first`}>
          End Date {sortOrder === 'desc' ? '↓' : '↑'}
        </button>
      ) : 'End Date',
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
      cell: InstanceLinkCell,
      size: 162,
    },
    {
      id: "operations",
      header: "",
      cell: InstanceActionCell,
      enableSorting: false,
      size: 112,
    },
  ]

  const selection = {
    selectedMap, setSelectedMap, hoveredRowId, engineId, retryingMap, onRetry, onActivate, onSuspend, onTerminate,
    anySelected: Object.values(selectedMap).some(Boolean),
  }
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
