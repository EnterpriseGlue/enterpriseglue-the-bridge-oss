import React, { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  Button, Checkbox, ClickableTile, CodeSnippet, Dropdown, InlineLoading, InlineNotification, Link,
  MenuButton, MenuItem, Modal, Pagination, Search, Stack, StructuredListBody, StructuredListCell,
  StructuredListRow, StructuredListWrapper, Tab, TabList, TabPanel, TabPanels, Tabs, Table,
  TableBody, TableCell, TableHead, TableHeader, TableRow, TableSelectAll, TableSelectRow,
  Tag, TextInput, Theme, Tile,
} from '@carbon/react'
import { Activity, ArrowLeft, ArrowRight, Calendar, ChevronRight, Close, ErrorFilled, Filter, List, PauseFilled, PlayFilled, Renew, Time } from '@carbon/icons-react'
import { RetryIcon } from '../shared/components/RuntimeActionIcons'
import type { JobRow, JobWorkspaceData, WorkspaceQuery } from '@enterpriseglue/shared/schemas/mission-control/job-management.js'
import { EngineSelector, useEngineSelection } from '../../../components/EngineSelector'
import { useTenantNavigate } from '../../../shared/hooks/useTenantNavigate'
import { PageLayout, PageHeader } from '../../../shared/components/PageLayout'
import { apiClient } from '../../../shared/api/client'
import { useActionDecision } from '../../../shared/auth/guards'
import { EngineAccessError } from '../shared/components/EngineAccessError'
import { JobReview, base, date, failed, state, timer, utc, type Review, type Feedback, type Action } from './JobReview'
import './jobs.css'

const groups = [
  ['All jobs', List, 'all'], ['Failed', ErrorFilled, 'failed'], ['Timers', Time, 'timers'], ['Suspended', PauseFilled, 'suspended'],
] as const
const fields = { processDefinitionKey: 'Process key', activityId: 'Activity ID', jobId: 'Job ID', processInstanceId: 'Instance ID' }
type Field = keyof typeof fields
type Filters = { processDefinitionId?: string; retries?: WorkspaceQuery['retries']; from?: string; to?: string }
type Location = Filters & Partial<Record<Field, string>> & {
  view: 'jobs' | 'definitions' | 'history'
  group?: WorkspaceQuery['group']
  page: number
  size: number
  selected?: string
}
function useJobs(engineId: string, scope: string, params: Partial<WorkspaceQuery>, enabled: boolean) {
  return useQuery({
    queryKey: ['mission-control', 'job-management', engineId, scope, params],
    queryFn: ({ signal }) => apiClient.get<JobWorkspaceData>(base, { engineId, ...params }, { credentials: 'include', signal, cache: 'no-store' }),
    enabled, retry: false, gcTime: 0, refetchOnWindowFocus: false,
  })
}
function Status({ text }: { text: string }) {
  return <Tag size="sm" type={text === 'Failed' ? 'red' : text === 'Suspended' ? 'purple' :
    text === 'Active' || text === 'Succeeded' ? 'green' : text === 'Retry pending' || text === 'Deleted' ? 'warm-gray' : 'blue'}>{text}</Tag>
}
function Go({ children, go }: { children: React.ReactNode; go: () => void }) {
  return <Link title={typeof children === 'string' ? children : undefined} href="#jobs" onClick={e => { e.preventDefault(); go() }}>{children}</Link>
}
function JobFilters({ filters, close, apply }: { filters: Filters; close: () => void; apply: (v: Filters) => void }) {
  const [from, setFrom] = useState(filters.from?.slice(0,16) || '')
  const [to, setTo] = useState(filters.to?.slice(0,16) || '')
  const choices = { all: 'Any retries', remaining: 'Retries remaining', exhausted: 'No retries left' }
  const [value, set] = useState<keyof typeof choices>(filters.retries || 'all')
  const invalid = !!(from && to && from > to)
  return <Modal open size="sm" modalHeading="Filter jobs" primaryButtonText="Apply filters" secondaryButtonText="Cancel"
    primaryButtonDisabled={invalid} onRequestClose={close} onRequestSubmit={() => !invalid && apply({
      retries: value === 'all' ? undefined : value, from: from ? utc(from) : undefined, to: to ? utc(to) : undefined,
    })}>
    <Stack gap={5}>
      <Dropdown id="job-retries" titleText="Retries" label="Retries" items={Object.keys(choices) as (keyof typeof choices)[]}
        selectedItem={value} itemToString={v => choices[v || 'all']} onChange={e => set(e.selectedItem || 'all')} />
      <TextInput id="job-from" type="datetime-local" labelText="Due from (UTC)" value={from} onChange={e => setFrom(e.target.value)} />
      <TextInput id="job-to" type="datetime-local" labelText="Due through (UTC)" value={to} onChange={e => setTo(e.target.value)}
        invalid={invalid} invalidText="Choose an end after the start." />
    </Stack>
  </Modal>
}

function Details({ row, open, follow, engineId, scope, inside }: {
  row: JobRow; open: (action: Action) => void; follow: (view: Location['view'], filters: Partial<Location>) => void
  engineId: string; scope: string; inside: boolean
}) {
  const { tenantNavigate } = useTenantNavigate()
  const resource = { type: 'engine' as const, id: engineId }
  const retry = useActionDecision('engine.runtime.jobs.retries.update', resource).allowed
  const suspend = useActionDecision('engine.runtime.jobs.suspension.update', resource).allowed
  const execute = useActionDecision('engine.runtime.jobs.execute', resource).allowed
  const schedule = useActionDecision('engine.runtime.jobs.due-date.update', resource).allowed
  const priority = useActionDecision('engine.runtime.job-definitions.priority.update', resource).allowed
  const control = useActionDecision('engine.runtime.job-definitions.suspension.update', resource).allowed
  const retryDef = useActionDecision('engine.runtime.job-definitions.retries.update', resource).allowed
  const [trace, setTrace] = useState<'Stack trace' | 'Incident'>()
  const history = !!row.event
  const def = row.existing !== undefined || row.id === row.def
  const failure = row.failure && !!row.processDefinitionId
  const diagnosis = useJobs(engineId, scope, history ? { view: 'historic-trace', logId: row.id } : { view: 'trace', jobId: row.id }, failure)
  const actions: Action[] = []
  if (row.revision && !row.blocked && !history) {
    if (def) {
      if (priority) actions.push('Set priority')
      if (priority && row.priority != null) actions.push('Clear override')
      if (control) actions.push(row.paused ? 'Activate definition' : 'Suspend definition')
      if (retryDef && row.exhausted) actions.push('Retry failed jobs')
    } else {
      if (retry && failed(row)) actions.push('Retry job')
      if (row.paused && suspend) actions.push('Activate job')
      if (schedule && (timer(row) || row.due)) actions.push('Edit due date')
      if (!row.paused && execute) actions.push('Execute now')
      if (!row.paused && suspend) actions.push('Suspend job')
      if (schedule && timer(row)) actions.push('Recalculate due date')
    }
  }
  const [primary, ...other] = actions
  const pairs: [string, React.ReactNode][] = [['Process', row.process]]
  if (def) pairs.push(['Configuration', row.config || '—'], ['Existing jobs', row.existing ?? 'Unavailable'], ['No retries left', row.exhausted ?? 'Unavailable'])
  else {
    if (row.instance) pairs.push(['Instance', inside ? row.instance :
      <Go go={() => follow('jobs', { processInstanceId: row.instance! })}>{row.instance}</Go>])
    if (row.def && row.processDefinitionId) pairs.push(['Definition', <Go go={() => follow('definitions', {
      processDefinitionId: row.processDefinitionId!, selected: row.def!,
    })}>{row.def}</Go>])
    if (history) pairs.push(['Event (UTC)', date(row.created)], ['Job ID', row.jobId])
    pairs.push(['Due (UTC)', date(row.due)], ['Retries left', row.retries ?? '—'])
  }
  pairs.push(['Priority', row.priority ?? (def ? 'Model default' : '—')])
  return <>
    <h2>{row.activity}</h2>
    <div className="row"><Status text={row.event || (def && !row.paused ? 'Active' : state(row))} /><span className="meta">{row.type}</span></div>
    {failure && <div className="failure">
      <div className="row"><ErrorFilled/><strong>{row.retries === 0 ? 'No retries left' : 'Last attempt failed'}</strong></div>
      <p>Exception details are redacted.</p>
      <div className="row wrap"><Go go={() => setTrace('Stack trace')}>Stack trace</Go>
        {diagnosis.data?.incident && <Go go={() => setTrace('Incident')}>Incident {diagnosis.data.incident}</Go>}</div>
    </div>}
    {!def && !history && row.processDefinitionId && <Go go={() => follow('history', { jobId: row.id })}>View job log <ArrowRight/></Go>}
    <StructuredListWrapper aria-label="Job properties" className="detail-list" isCondensed>
      <StructuredListBody>{pairs.map(([label, value]) => <StructuredListRow key={label}>
        <StructuredListCell>{label}</StructuredListCell><StructuredListCell>{value}</StructuredListCell>
      </StructuredListRow>)}</StructuredListBody>
    </StructuredListWrapper>
    {history && row.jobId && <Go go={() => follow('jobs', { jobId: row.jobId!, selected: row.jobId! })}>Find current job</Go>}
    {inside && row.instance && <Go go={() => tenantNavigate('/mission-control/processes/instances/' + encodeURIComponent(row.instance!) +
      '?engineId=' + encodeURIComponent(engineId))}>Open process instance</Go>}
    {!row.processDefinitionId && <p className="muted">Manage engine and batch jobs in their dedicated workflows.</p>}
    {row.blocked && <InlineNotification title="Reconcile the previous operation before making changes" kind="warning" hideCloseButton />}
    {!history && row.processDefinitionId && !primary && !row.blocked && <p className="muted">Read only</p>}
    {primary && <div className="row wrap foot"><Button size="md" onClick={() => open(primary)}
      renderIcon={primary === 'Retry job' ? RetryIcon : primary === 'Edit due date' ? Calendar : primary === 'Execute now' ? PlayFilled : undefined}>{primary}</Button>
      {!!other.length && <MenuButton size="md" kind="tertiary" label="More actions" menuAlignment="bottom-end">
        {other.map(item => <MenuItem key={item} label={item} onClick={() => open(item)} />)}
      </MenuButton>}
    </div>}
    {trace && <Modal open passiveModal size="sm" modalLabel={row.process} modalHeading={trace === 'Incident' ? 'Incident ' + diagnosis.data?.incident : trace}
      onRequestClose={() => setTrace(undefined)}>
      <Stack gap={5}><strong>{row.activity} · {row.id}</strong>
        {diagnosis.isFetching ? <InlineLoading description="Reading failure…" /> : diagnosis.data?.trace ?
          <CodeSnippet type="multi" wrapText>{diagnosis.data.trace.join('\n')}</CodeSnippet> : <p>No trace is available for this failure.</p>}
        {row.instance && <Go go={() => { setTrace(undefined); follow('jobs', { processInstanceId: row.instance! }) }}>Open instance {row.instance}</Go>}
      </Stack>
    </Modal>}
  </>
}

interface WorkspaceProps {
  engineId: string; scope: string; name: string; instance?: string; version?: string; embedded?: boolean
  processKey?: string
  jobId?: string
}
export function JobWorkspace({ engineId, scope, name, instance, version, embedded, processKey, jobId }: WorkspaceProps) {
  const { tenantNavigate } = useTenantNavigate()
  const resource = { type: 'engine' as const, id: engineId }
  const allowed = useActionDecision('engine.runtime.jobs.read', resource).allowed
  const canDefs = useActionDecision('engine.runtime.job-definitions.read', resource).allowed
  const canRetry = useActionDecision('engine.runtime.jobs.retries.update', resource).allowed
  const priority = useActionDecision('engine.runtime.job-definitions.priority.update', resource).allowed
  const retryDefs = useActionDecision('engine.runtime.job-definitions.retries.update', resource).allowed
  const cleanup = useActionDecision('engine.runtime.history-cleanup.read', resource).allowed
  const [loc, set] = useState<Location>({ view: version ? 'definitions' : 'jobs', page: 1, size: 6,
    processInstanceId: instance, processDefinitionId: version, processDefinitionKey: processKey, jobId })
  const [trail, remember] = useState<Location[]>([])
  const [field, setField] = useState<Field>(jobId ? 'jobId' : 'processDefinitionKey')
  const [input, type] = useState(jobId || processKey || '')
  const [picked, pick] = useState<string[]>([])
  const [feedback, notify] = useState<Feedback>()
  const [modal, show] = useState<Review>()
  const [filters, filtering] = useState(false)
  const [preparing, prepare] = useState(false)
  const [versionPage, setVersionPage] = useState(1)
  const [narrow, resize] = useState(false)
  const box = React.useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!box.current || !window.ResizeObserver) return
    const observer = new ResizeObserver(items => resize(items[0].contentRect.width < 950))
    observer.observe(box.current)
    return () => observer.disconnect()
  }, [allowed])
  const { view, page, size, selected, ...criteria } = loc
  const list = view === 'jobs', definitions = view === 'definitions'
  const inside = !!loc.processInstanceId
  const catalog = useJobs(engineId, scope, { view: 'processes', firstResult: (versionPage - 1) * 24, maxResults: 24 },
    allowed && canDefs && definitions && !version)
  const processDefinitionId = loc.processDefinitionId || (definitions ? catalog.data?.rows[0]?.id : undefined)
  const enabled = allowed && (!definitions || (canDefs && !!processDefinitionId))
  const query = useJobs(engineId, scope, { view, ...criteria, processDefinitionId, firstResult: (page - 1) * size, maxResults: size }, enabled)
  const result = enabled && !query.isError ? query.data : undefined
  const data = result?.rows ?? []
  const current = data.find(r => r.id === selected)
  const choices = data.filter(failed)
  const chosen = choices.filter(j => picked.includes(j.id))
  const checked = !!chosen.length && chosen.length === choices.length
  const showing = narrow && !!current
  const entireVersion = data.length === result?.total
  const canReviewVersion = !preparing && !!data.length && data.every(d => d.revision && !d.blocked)
  const versionReview = React.useRef<AbortController | null>(null)
  useEffect(() => () => versionReview.current?.abort(), [])
  async function reviewVersion(action: 'Set priority' | 'Retry failed jobs') {
    if (!result || !canReviewVersion || !processDefinitionId) return
    const request = new AbortController()
    versionReview.current = request
    prepare(true)
    try {
      const rows = entireVersion ? [...data] : []
      // Never treat a visible page as a whole process version.
      while (rows.length < result.total) {
        const batch = await apiClient.get<JobWorkspaceData>(base, {
          engineId, view: 'definitions', processDefinitionId, firstResult: rows.length, maxResults: 24,
        }, { credentials: 'include', signal: request.signal, cache: 'no-store' })
        if (batch.total !== result.total || !batch.rows.length) throw new Error('Review changed')
        rows.push(...batch.rows)
      }
      if (request.signal.aborted) return
      if (new Set(rows.map(r => r.id)).size !== result.total || rows.length !== result.total ||
        rows.some(d => !d.revision || d.blocked || d.processDefinitionId !== processDefinitionId)) throw new Error('Incomplete review')
      const targets = action === 'Set priority' ? rows : rows.filter(d => d.exhausted)
      if (targets.length) open(action, targets, true)
      else notify({ kind: 'warning', title: 'No eligible jobs', detail: 'No failures need retries in this version.' })
    } catch {
      if (!request.signal.aborted) notify({ kind: 'error', title: 'Version review unavailable', detail: 'Refresh and check access to all definitions.' })
    } finally {
      if (!request.signal.aborted) prepare(false)
    }
  }
  const tabs = inside ? ['Jobs','Job log'] : ['Overview', ...(canDefs ? ['Job definitions'] : []), 'Job log']
  const active = list ? 0 : definitions ? 1 : tabs.length - 1
  const filtered = loc.from || loc.to || loc.retries || loc.activityId || loc.jobId || loc.processDefinitionKey || (!instance && !trail.length && loc.processInstanceId)
  function change(next: Location) {
    versionReview.current?.abort(); prepare(false)
    pick([]); show(undefined); notify(undefined); set(next)
    const key = (Object.keys(fields) as Field[]).find(k => next[k] && k !== 'processInstanceId')
    type(key ? next[key] || '' : '')
    if (key) setField(key)
  }
  function update(patch: Partial<Location>) { change({ ...loc, selected: undefined, page: 1, ...patch }) }
  function follow(next: Location['view'], context: Partial<Location>) {
    remember([...trail, loc])
    change({ view: next, page: 1, size: next === 'definitions' ? 24 : 6, ...context })
  }
  function inspect(id?: string) {
    set({ ...loc, selected: id }); pick([])
    requestAnimationFrame(() => (id ? box.current?.querySelector<HTMLElement>('aside') :
      box.current?.querySelector<HTMLElement>('.examined a'))?.focus({ preventScroll: !narrow }))
  }
  function select(ids: string[]) { set({ ...loc, selected: undefined }); pick(ids) }
  function open(action: Action, targets: JobRow[], all = false) { show({ action, targets, version: all }) }
  function done(message: Feedback) {
    show(undefined); pick([]); notify(message)
    void query.refetch()
  }
  function search(value: string) {
    update({ [field]: value.trim() || undefined })
    type(value.trim())
  }
  const canSelect = (j: JobRow) => !!(canRetry && failed(j))
  const setOne = (id: string) => select(picked.includes(id) ? picked.filter(v => v !== id) : [...picked, id])
  const status = (j: JobRow) => <Status text={j.event || (definitions && !j.paused ? 'Active' : state(j))} />
  const activity = (j: JobRow) => <div className="row activity">
    {list && (timer(j) ? <Time aria-label="Timer"/> : <Activity aria-label={j.type}/>)}
    <div><Go go={() => inspect(j.id)}>{j.activity}</Go><span className="secondary">
      {list ? j.process + ' · ' : ''}<span title={j.jobId || j.id}>{j.jobId || j.id}</span></span></div>
  </div>
  if (!allowed) return <InlineNotification title="Job access denied" kind="info" hideCloseButton />
  return <div className="eg-jobs" ref={box}>
    {!!trail.length && <Button kind="ghost" size="sm" renderIcon={ArrowLeft} onClick={() => {
      change(trail[trail.length - 1]); remember(trail.slice(0,-1))
    }}>Back to jobs</Button>}
    {inside && !instance && <h3>Instance {loc.processInstanceId}</h3>}
    <Tabs selectedIndex={active} onChange={({selectedIndex: i}) => {
      const next = i === 0 ? 'jobs' : i === tabs.length - 1 ? 'history' : 'definitions'
      if (next !== view) change({ view: next, page: 1, size: next === 'definitions' ? 24 : 6, processInstanceId: loc.processInstanceId })
    }}>
      {(!embedded || !!trail.length || inside) && <TabList aria-label="Job views">{tabs.map(t => <Tab key={t}>{t}</Tab>)}</TabList>}
      <TabPanels>{tabs.map((t, i) => <TabPanel key={t} className="workspace">{active === i && <>
        {feedback && <InlineNotification lowContrast kind={feedback.kind} title={feedback.title} subtitle={feedback.detail}
          onCloseButtonClick={() => notify(undefined)} />}
        {result?.partial && <InlineNotification lowContrast title="Some definition details are unavailable" kind="warning" hideCloseButton />}
        {list && !showing && <div className="metrics" role="group" aria-label="Job filters">
          {groups.map(([label,Icon,value],n) => <ClickableTile key={label} role="button" aria-pressed={(loc.group || 'all') === value}
            className={'stat stat-' + n + ((loc.group || 'all') === value ? ' current' : '')} onClick={() => update({ group: value })}
            onKeyDown={e => { if (['Enter',' '].includes(e.key)) { e.preventDefault(); e.currentTarget.click() } }}>
            <span className="row"><Icon size={20}/>{label}</span><span className="quantity">{result?.counts?.[n] ?? '—'}</span>
          </ClickableTile>)}
        </div>}
        {definitions && !showing && <div className="spread wrap contextbar">
          {catalog.data?.rows.length && !version ? <div className="row version">
            <Dropdown id="job-version" titleText="Process version" label={data[0]?.process || 'Select version'} items={catalog.data.rows}
              selectedItem={catalog.data.rows.find(d => d.id === processDefinitionId) || null} itemToString={v => v?.process || ''}
              onChange={e => update({ processDefinitionId: e.selectedItem?.id })} />
            {catalog.data.total > 24 && <Pagination page={versionPage} pageSize={24} pageSizes={[24]} totalItems={catalog.data.total}
              onChange={e => { setVersionPage(e.page); update({processDefinitionId: undefined}) }} />}
          </div> : <span>{data[0]?.process || 'Process version'}</span>}
          {!!data.length && (priority || retryDefs) && <MenuButton size="md" kind="tertiary" label="Version actions" menuAlignment="bottom-end"
            disabled={!canReviewVersion}>
            {priority && <MenuItem label="Set priority" onClick={() => void reviewVersion('Set priority')} />}
            {retryDefs && <MenuItem label="Retry failed jobs" renderIcon={RetryIcon} disabled={entireVersion && !data.some(d => d.exhausted)} onClick={() => void reviewVersion('Retry failed jobs')} />}
          </MenuButton>}
        </div>}
        {!list && !showing && <div className="spread wrap">
          <span>{view === 'history' ? loc.jobId ? 'Job ' + loc.jobId : 'Job history · UTC' :
            preparing ? 'Reviewing all definitions…' : ''}</span>
          <Button kind="ghost" size="sm" renderIcon={Renew} onClick={() => void query.refetch()} disabled={!enabled}>Refresh</Button></div>}
        <div className={'split' + (current && !narrow ? ' has-panel' : '')}>
          {!showing && <div className="results">
            {list && (chosen.length ? <div className="spread batch"><span>{chosen.length} selected</span>
              <div className="row"><Button size="md" kind="ghost" onClick={() => pick([])}>Cancel</Button>
                <Button size="md" renderIcon={RetryIcon} onClick={() => open('Retry selection', chosen)}>Retry selection</Button></div></div> :
              <form className="toolbar row wrap" onSubmit={e => { e.preventDefault(); search(input) }}>
                <Dropdown id="jobs-field" label="Search field" titleText="Search field" hideLabel selectedItem={field}
                  items={(Object.keys(fields) as Field[]).filter(k => !inside || k !== 'processInstanceId')}
                  itemToString={k => k ? fields[k] : ''} onChange={e => { setField(e.selectedItem || 'processDefinitionKey'); type('') }} />
                <Search id="jobs-search" size="lg" labelText="Search jobs" placeholder="Exact value · Enter" value={input}
                  onChange={e => type(e.target.value)} onClear={() => search('')} />
                <Button kind="ghost" renderIcon={Filter} onClick={() => filtering(true)}>Filters</Button>
                <Button kind="ghost" hasIconOnly iconDescription="Refresh jobs" tooltipAlignment="end" renderIcon={Renew}
                  onClick={() => void query.refetch()} disabled={query.isFetching} />
              </form>)}
            {filtered && list && <div className="chips row wrap">
              {Object.entries(criteria).filter(([k,v]) => !!v && k !== 'group' && !(k === 'processInstanceId' && (instance || trail.length))).map(([k,v]) =>
                <Tag key={k} type="blue">{fields[k as Field] || k} · {String(v)}</Tag>)}
              <Go go={() => change({ view, size, page: 1, processInstanceId: instance || (trail.length ? loc.processInstanceId : undefined) })}>Clear filters</Go>
            </div>}

            {(query.isFetching || catalog.isFetching) && <InlineLoading description="Reading jobs…" />}
            {query.isError || catalog.isError ? <InlineNotification kind="error" hideCloseButton title={view === 'history' ? 'Job log unavailable' : 'Jobs unavailable'}
              subtitle={view === 'history' ? 'Check engine history level and read access.' : 'Check engine access or narrow the search to one process key.'} /> :
              !data.length && !query.isFetching && !catalog.isFetching ?
                <Tile className="empty"><h3>{view === 'history' ? 'No recorded events' : definitions ? 'No job definitions' : 'No matching jobs'}</h3>
                  {view === 'history' && <p>Job events require full engine history and permission to read it.</p>}
                  {page > 1 && <Go go={() => update({page:1})}>Return to first page</Go>}</Tile> :
              !!data.length && <>
                <div className="job-table"><Table size="lg" aria-label="Engine jobs">
                  <TableHead><TableRow>
                    {list && <TableSelectAll id="jobs-all" name="jobs-all" ariaLabel="Select eligible failures on this page"
                      disabled={!canRetry || !choices.length} checked={checked} indeterminate={!!chosen.length && !checked}
                      onSelect={() => select(checked ? [] : choices.map(j => j.id))} />}
                    {(definitions ? ['Activity','Type','Configuration','Priority','State'] :
                      list ? ['Activity / process','State','Retries','Due (UTC)'] : ['Activity / job','Event','Time (UTC)','Retries']).map(h => <TableHeader key={h}>{h}</TableHeader>)}
                    <TableHeader><span className="cds--visually-hidden">Inspect</span></TableHeader>
                  </TableRow></TableHead>
                  <TableBody>{data.map(j => <TableRow key={j.id} className={j.id === selected ? 'examined' : ''} isSelected={picked.includes(j.id)}
                    onClick={e => { if (!(e.target as Element).closest('a,input,label,.cds--table-column-checkbox')) inspect(j.id) }}>
                    {list && <TableSelectRow id={'pick-' + j.id} name={j.id} ariaLabel={'Select ' + j.id + ' for retry'}
                      checked={picked.includes(j.id)} disabled={!canSelect(j)} onSelect={() => setOne(j.id)} />}
                    <TableCell>{activity(j)}</TableCell>
                    {definitions ? <><TableCell>{j.type}</TableCell><TableCell>{j.config || '—'}</TableCell>
                      <TableCell>{j.priority ?? 'Default'}</TableCell><TableCell>{status(j)}</TableCell></> :
                      <><TableCell>{status(j)}</TableCell>{list && <TableCell>{j.retries ?? '—'}</TableCell>}
                        <TableCell>{date(list ? j.due : j.created)}</TableCell>{!list && <TableCell>{j.retries ?? '—'}</TableCell>}</>}
                    <TableCell><ChevronRight aria-hidden="true"/></TableCell>
                  </TableRow>)}</TableBody>
                </Table></div>
                <div className="cards">{data.map(j => <Tile key={j.id}>
                  <div className="spread">{activity(j)}{status(j)}</div>
                  <p className="meta">{definitions ? [j.type,j.config,'Priority ' + (j.priority ?? 'default')].join(' · ') :
                    date(list ? j.due : j.created) + ' UTC · Retries ' + (j.retries ?? '—')}</p>
                  {list && canSelect(j) && <Checkbox id={'compact-' + j.id} checked={picked.includes(j.id)} labelText="Select for retry" onChange={() => setOne(j.id)} />}
                </Tile>)}</div>
                <Pagination page={page} pageSize={size} pageSizes={[6,12,24]} totalItems={result!.total}
                  onChange={e => update({page:e.page, size:e.pageSize})} />
              </>}
          </div>}
          {current && <Theme theme="white" className="aside"><aside aria-label="Inspection" tabIndex={-1}
            onKeyDown={e => { if (e.key === 'Escape' && !modal && !e.defaultPrevented && !document.querySelector('[role=dialog]')) inspect() }}>
            <div className="spread"><span className="eyebrow">{list ? 'Job' : definitions ? 'Job definition' : 'Log entry'} <code>{current.id}</code></span>
              <Button hasIconOnly renderIcon={Close} size="sm" kind="ghost" iconDescription="Close details" tooltipAlignment="end" onClick={() => inspect()} /></div>
            <Details key={current.id} row={current} engineId={engineId} scope={scope} inside={inside} follow={follow}
              open={action => open(action, [current])} />
          </aside></Theme>}
        </div>
        {list && !showing && <div className="spread wrap"><p className="caption">Failed jobs have no retries left. Times are in UTC.</p>
          {cleanup && !embedded && <Button kind="ghost" size="sm" onClick={() => tenantNavigate('/mission-control/history-cleanup?engineId=' + encodeURIComponent(engineId))}>View cleanup</Button>}</div>}
      </>}</TabPanel>)}</TabPanels>
    </Tabs>
    {filters && <JobFilters filters={loc} close={() => filtering(false)} apply={v => { filtering(false); update(v) }} />}
    {modal && result && <JobReview engineId={engineId} name={name} review={modal} close={() => show(undefined)} complete={done} />}
  </div>
}

export default function JobsPage() {
  const { selectedEngineId, scope, engines, isResolving } = useEngineSelection()
  const engine = engines.find(e => e.id === selectedEngineId)
  if (isResolving) return <InlineLoading description="Loading engines…" />
  if (!engine) return <EngineAccessError status={404} />
  const params = new URLSearchParams(location.search)
  const sameEngine = !params.has('engineId') || params.get('engineId') === engine.id
  return <PageLayout className="jobs-page">
    <PageHeader title="Jobs" icon={Activity} variant="productive" actions={<EngineSelector size="sm" />} />
    <JobWorkspace key={scope + ':' + engine.id} engineId={engine.id} scope={scope} name={engine.name}
      jobId={sameEngine ? params.get('jobId') || undefined : undefined}
      instance={sameEngine ? params.get('processInstanceId') || undefined : undefined}
      processKey={sameEngine ? params.get('processDefinitionKey') || undefined : undefined}
      version={sameEngine ? params.get('processDefinitionId') || undefined : undefined} />
  </PageLayout>
}
