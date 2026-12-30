import React, { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Calendar, Checkmark, ChevronRight, Close, Filter, Reset } from '@carbon/icons-react'
import { Button, ContentSwitcher, Dropdown, Search, Switch, Tag, Theme } from '@carbon/react'
import { useQuery } from '@tanstack/react-query'
import { useCanAction } from '../../../shared/auth/guards'
import { fetchList } from '../../../shared/api/fetchList'
import styles from './DefinitionFilter.module.css'

type Definition = {
  id: string
  key: string
  name?: string | null
  version: number
  deploymentId?: string | null
  deploymentTime?: string | null
}
type Selection = { id: string; key: string; label: string; version: number }
type Props = {
  kind: 'process' | 'decision'
  scope: string
  search: string
  setSearch: (value: string) => void
  engineId?: string | null
  engineName?: string
  definitions?: Definition[]
  failed: boolean
  selected: Selection | null
  version: number | null
  onSelect: (selection: Selection | null) => void
  onVersion: (version: number | null) => void
}

const sortLabels = ['Name A–Z', 'Name Z–A', 'Recently deployed'] as const
type Sort = typeof sortLabels[number]
const allVersions = 'All versions'
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })
const dateFormat = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC',
})

// A pointer click does not focus buttons in WebKit. Establish the native dialog's return target.
function useSidebarDialog() {
  const [open, setOpen] = useState(false)
  function show(event: React.MouseEvent<HTMLElement>) {
    event.currentTarget.focus()
    setOpen(true)
  }
  return { open, show, close: () => setOpen(false) }
}

function SidebarDialog({ label, onClose, children, drawer = false }: {
  label: string
  onClose: () => void
  children: React.ReactNode
  drawer?: boolean
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])

  return (
    <dialog ref={ref} className={drawer ? styles.drawer : styles.dialog} aria-label={label}
      onKeyDownCapture={event => {
        // Handle Escape before the Carbon search input consumes it to clear text.
        if (drawer || event.key !== 'Escape' || event.nativeEvent.isComposing) return
        event.preventDefault()
        event.stopPropagation()
        onClose()
      }}
      onCancel={event => {
        // React propagates cancel from the picker to a containing compact drawer.
        event.stopPropagation()
        event.preventDefault()
        onClose()
      }}
      onClick={e => { if (e.target === e.currentTarget) onClose() }}>
      {children}
    </dialog>
  )
}

// Keep the existing icon rail at compact widths. Yield the top layer to the time modal.
export function SidebarFilters({ compact, timeModalOpen, onReset, children }: {
  compact: boolean
  timeModalOpen: boolean
  onReset: () => void
  children: React.ReactNode
}) {
  const { open, show, close } = useSidebarDialog()
  const filters = (
    <div className={styles.filters}>
      <div className={styles.filtersHeader}>
        <h2>Filters</h2>
        <button type="button" onClick={onReset} title="Reset Filters"><Reset /> Reset</button>
        {compact && (
          <button type="button" onClick={close} aria-label="Close filters"><Close size={20} /></button>
        )}
      </div>
      {children}
    </div>
  )

  if (!compact) return filters
  return (
    <>
      <Button kind="ghost" hasIconOnly renderIcon={Filter} iconDescription="Open filters"
        tooltipPosition="right" aria-haspopup="dialog" aria-expanded={open} onClick={show} />
      {open && !timeModalOpen && (
        <SidebarDialog drawer label="Filters" onClose={close}>{filters}</SidebarDialog>
      )}
    </>
  )
}

export function TimeRangeFilter({ label, dateFrom, dateTo, timeFrom, timeTo, onEdit, onClear }: {
  label: 'Start time' | 'Evaluation time' | 'Finished time'
  dateFrom: string
  dateTo: string
  timeFrom: string
  timeTo: string
  onEdit: () => void
  onClear: () => void
}) {
  const hasRange = Boolean(dateFrom || dateTo)
  return (
    <div className={styles.filter}>
      <div className={styles.label}>
        {label}
        <button type="button" className={styles.timeAction}
          aria-label={`${hasRange ? 'Clear' : 'Set'} ${label.toLowerCase()}`}
          aria-haspopup={hasRange ? undefined : 'dialog'} onClick={hasRange ? onClear : onEdit}>
          {hasRange ? 'Clear' : <><Calendar aria-hidden="true" /> Set</>}
        </button>
      </div>
      {hasRange && (
        <button type="button" className={`${styles.trigger} ${styles.timeRange}`}
          aria-haspopup="dialog" onClick={onEdit}>
          <span className="cds--visually-hidden">Edit {label.toLowerCase()}</span>{' '}
          <span className={styles.timeRows}>
            {dateFrom && <>
              <span>From</span>{' '}
              <time dateTime={dateFrom}>{dateFormat.format(Date.parse(dateFrom))}</time>{' '}
              <time>{timeFrom || '00:00'}</time>{' '}
            </>}
            {dateTo && <>
              <span>To</span>{' '}
              <time dateTime={dateTo}>{dateFormat.format(Date.parse(dateTo))}</time>{' '}
              <time>{timeTo || '23:59'}</time>
            </>}
          </span>
          <Calendar aria-hidden="true" />
        </button>
      )}
    </div>
  )
}

function wrapKey(text: string) {
  return text.split(/(?<=[_./:-])/).map((part, index) => (
    <React.Fragment key={index}>{index > 0 && <wbr />}{part}</React.Fragment>
  ))
}

function Highlight({ text, query, isKey }: { text: string; query: string; isKey?: boolean }) {
  const format = (part: string) => isKey ? wrapKey(part) : part
  const index = query ? text.toLowerCase().indexOf(query) : -1
  if (index < 0) return <>{format(text)}</>
  return <>{format(text.slice(0, index))}<mark>{format(text.slice(index, index + query.length))}</mark>{format(text.slice(index + query.length))}</>
}

function latestByKey(definitions: Definition[]) {
  const latest = new Map<string, Definition>()
  for (const row of definitions) {
    const current = latest.get(row.key)
    if (!current || current.version < row.version) latest.set(row.key, row)
  }
  return Array.from(latest.values(), row => ({
    ...row, label: row.name?.trim() || row.key, timestamp: Date.parse(row.deploymentTime || ''),
  }))
}

export function DefinitionFilter(props: Props) {
  const { kind, engineId, definitions, selected, version, onSelect, onVersion } = props
  const { open, show, close } = useSidebarDialog()
  const [sort, setSort] = useState<Sort>(sortLabels[0])
  const trigger = useRef<HTMLButtonElement>(null)
  const label = kind === 'process' ? 'Process' : 'Decision'
  const versions = useMemo(() => Array.from(new Set(
    definitions?.filter(d => d.key === selected?.key).map(d => d.version)
  )).sort((a, b) => b - a), [definitions, selected?.key])
  const choose = (row: Definition & { label: string }) => {
    close()
    if (row.key !== selected?.key) {
      onSelect({ id: kind === 'process' ? row.key : row.id, key: row.key, label: row.label, version: row.version })
    }
  }

  return (
    <div className={styles.filter}>
      <div className={styles.label}>
        {label}
        {selected && (
          <button type="button" aria-label={`Clear ${kind}`} onClick={() => { onSelect(null); trigger.current?.focus() }}>
            Clear
          </button>
        )}
      </div>
      <button id={`sidebar-${kind}-filter`} ref={trigger} type="button" className={styles.trigger}
        aria-haspopup="dialog" aria-expanded={open} disabled={!engineId} onClick={show}>
        <strong>{selected?.label || selected?.key || `Select ${kind}`}</strong>
        <ChevronRight />
        {selected && selected.key !== selected.label && <code>{wrapKey(selected.key)}</code>}
      </button>
      <Dropdown<number | string>
        id={kind === 'process' ? 'sidebar-version-filter' : 'sidebar-decision-version-filter'}
        titleText="Version" label={allVersions} items={[...versions, allVersions]}
        selectedItem={version ?? allVersions} disabled={!selected} size="sm" light
        itemToString={item => typeof item === 'number' ? `v${item}${item === versions[0] ? ' (Latest)' : ''}` : allVersions}
        onChange={({ selectedItem }) => onVersion(typeof selectedItem === 'number' ? selectedItem : null)}
      />
      {open && <DefinitionPicker {...props} sort={sort} setSort={setSort} choose={choose} close={close} />}
    </div>
  )
}

// Observe variable-height rows without measuring the entire list on every scroll.
function VisibleRange({ list, rows }: { list: React.RefObject<HTMLDivElement | null>; rows: Definition[] }) {
  const [range, setRange] = useState('')
  React.useEffect(() => {
    const root = list.current
    setRange('')
    if (!root || !rows.length || typeof IntersectionObserver === 'undefined') return
    const visible = new Set<number>()
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        const position = Number(entry.target.getAttribute('aria-posinset'))
        if (entry.isIntersecting) visible.add(position)
        else visible.delete(position)
      }
      const first = Math.min(...visible)
      const last = Math.max(...visible)
      setRange(visible.size && visible.size < rows.length ? `${first}${first === last ? '' : '–' + last} of ` : '')
    }, { root })
    for (const row of Array.from(root.children)) observer.observe(row)
    return () => observer.disconnect()
  }, [list, rows])
  return <span aria-hidden="true">{range}</span>
}

function DefinitionPicker({
  kind, scope, engineId, engineName, definitions, failed, selected, search, setSearch, sort, setSort, choose, close,
}:
  Pick<Props, 'kind' | 'scope' | 'engineId' | 'engineName' | 'definitions' | 'failed' | 'selected' | 'search' | 'setSearch'> & {
    sort: Sort
    setSort: (sort: Sort) => void
    choose: (row: Definition & { label: string }) => void
    close: () => void
  }) {
  const [active, setActive] = useState(-1)
  const list = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const query = search.trim().toLowerCase()
  const plural = kind === 'process' ? 'processes' : 'decisions'
  const title = `Choose a ${kind}`
  const listId = `${kind}-options`
  const searchLabel = `Search by ${kind} name or key`
  const latest = useMemo(() => latestByKey(definitions ?? []), [definitions])
  const recent = sort === 'Recently deployed'
  const allowed = useCanAction('engine.deployments.read', { type: 'engine', id: engineId })
  const needsDates = recent && allowed && !!engineId && latest.some(d => d.deploymentId && !Number.isFinite(d.timestamp))
  const dates = useQuery({
    queryKey: ['mission-control', 'definition-deployment-times', scope, engineId],
    enabled: needsDates,
    retry: false,
    staleTime: 60_000,
    queryFn: async ({ signal }) => {
      const deployments = await fetchList<{ id: string; deploymentTime: string }>(
        `/engines-api/engines/${encodeURIComponent(engineId!)}/deployments`, undefined, { credentials: 'include', signal },
      )
      return new Map(deployments.map(d => [d.id, Date.parse(d.deploymentTime)]))
    },
  })
  const times = needsDates ? dates.data : undefined
  const rows = useMemo(() => latest
    .filter(d => d.label.toLowerCase().includes(query) || d.key.toLowerCase().includes(query))
    .map(d => ({
      ...d, time: Number.isFinite(d.timestamp) ? d.timestamp : times?.get(d.deploymentId || '') ?? NaN,
    }))
    .sort((a, b) => {
      if (recent) {
        if (Number.isFinite(a.time) !== Number.isFinite(b.time)) return Number.isFinite(a.time) ? -1 : 1
        if (Number.isFinite(a.time) && a.time !== b.time) return b.time - a.time
      }
      return (sort === 'Name Z–A' ? -1 : 1) * (collator.compare(a.label, b.label) || a.key.localeCompare(b.key))
    }), [latest, query, sort, recent, times])
  const loadingDates = needsDates && dates.isLoading
  const hasDates = recent && rows.some(row => Number.isFinite(row.time))

  // Select once after the dialog opens so typing replaces the entire previous query.
  useLayoutEffect(() => {
    input.current?.focus()
    input.current?.select()
  }, [])

  useLayoutEffect(() => {
    setActive(-1)
    if (list.current) list.current.scrollTop = 0
  }, [rows])

  function navigate(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing || !rows.length) return
    if (event.key === 'Enter') {
      event.preventDefault()
      choose(rows[Math.max(0, active)])
      return
    }
    if (!['ArrowDown', 'ArrowUp', 'PageDown', 'PageUp'].includes(event.key)) return
    event.preventDefault()
    const down = event.key.endsWith('Down')
    const container = list.current!
    const page = Math.max(1, Math.floor(container.clientHeight / (container.children[0].clientHeight || 1)))
    const next = event.key.startsWith('Page')
      ? Math.min(rows.length - 1, Math.max(0, active + (down ? page : -page)))
      : down ? (active + 1) % rows.length : active <= 0 ? rows.length - 1 : active - 1
    setActive(next)
    container.children[next].scrollIntoView({ block: 'nearest' })
  }

  return (
    <SidebarDialog label={title} onClose={close}>
      <Theme theme="white" className={styles.panel}>
        <div className={styles.header}>
          <div><h2>{title}</h2>{engineName && <p>{engineName}</p>}</div>
          <Button hasIconOnly kind="ghost" renderIcon={Close} iconDescription={`Close ${kind} list`} onClick={close} />
        </div>
        <Search ref={input} id={`find-${kind}`} labelText={searchLabel} placeholder={searchLabel}
          size="lg" value={search} onChange={e => setSearch(e.target.value)} onClear={() => setSearch('')}
          role="combobox" aria-expanded="true" aria-autocomplete="list" aria-controls={listId}
          aria-activedescendant={active >= 0 ? `${listId}-${active}` : undefined} onKeyDown={navigate} onBlur={() => setActive(-1)} />
        <div className={styles.sort}>
          <span>Sort by</span>
          <ContentSwitcher aria-label={`Sort ${plural}`} size="sm" selectedIndex={sortLabels.indexOf(sort)}
            onChange={({ index }) => setSort(sortLabels[index ?? 0])}>
            {sortLabels.map((name, i) => (
              <Switch key={name} name={name} aria-label={name} aria-controls={listId}>
                {i === 2 ? name : <><span className={styles.byName}>Name </span>{name.slice(5)}</>}
              </Switch>
            ))}
          </ContentSwitcher>
        </div>
        <div className={styles.listHead} data-dates={hasDates}>
          <span>
            <VisibleRange list={list} rows={rows} />
            <span aria-live="polite">{rows.length} {rows.length === 1 ? kind : plural}</span>
          </span>
          {hasDates && <span>Deployed (UTC)</span>}
          <span>Latest<span className={styles.byName}> version</span></span>
        </div>
        {recent && rows.length > 0 && !hasDates && (
          <div role="status" className={styles.note}>
            {loadingDates ? 'Loading deployment times…' : 'Deployment times unavailable. Sorted by name.'}
          </div>
        )}
        <div ref={list} className={styles.results} data-dates={hasDates} id={listId} role="listbox" aria-label={`${kind} definitions`}>
          {rows.map((row, i) => (
            <button key={row.key} type="button" role="option" id={`${listId}-${i}`} tabIndex={-1}
              aria-posinset={i + 1} aria-setsize={rows.length}
              className={styles.option} aria-selected={row.key === selected?.key} data-active={active === i}
              onClick={() => choose(row)}>
              <span>{row.key === selected?.key && <Checkmark size={20} />}</span>
              <span>
                <strong><Highlight text={row.label} query={query} /></strong>
                {row.key !== row.label && <code><Highlight text={row.key} query={query} isKey /></code>}
              </span>
              {hasDates && (Number.isFinite(row.time)
                ? <time dateTime={new Date(row.time).toISOString()}>{dateFormat.format(row.time)}</time>
                : <span aria-label="Deployment time unavailable">—</span>)}
              <Tag size="sm" type={row.key === selected?.key ? 'blue' : 'gray'}>v{row.version}</Tag>
            </button>
          ))}
        </div>
        {!rows.length && (
          <div className={styles.empty} role="status">
            {failed ? `Unable to load ${plural}.` : !definitions ? `Loading ${plural}…`
              : !query ? `No ${plural} available.` : <>
                <h3>No matching {plural}</h3>
                <Button kind="ghost" size="sm" onClick={() => { setSearch(''); input.current?.focus() }}>Clear search</Button>
              </>}
          </div>
        )}
        <div className={styles.help}>
          <span><kbd>↑</kbd> <kbd>↓</kbd> Navigate</span><span><kbd>Enter</kbd> Select</span><span><kbd>Esc</kbd> Close</span>
        </div>
      </Theme>
    </SidebarDialog>
  )
}
