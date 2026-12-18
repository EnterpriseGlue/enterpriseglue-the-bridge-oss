import React, { useEffect, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  Button, Checkbox, CodeSnippet, Dropdown, Heading, InlineLoading, InlineNotification, Modal, NumberInput,
  Pagination, Search, Stack, StructuredListBody, StructuredListCell, StructuredListRow, StructuredListWrapper,
  Tab, TabList, TabPanel, TabPanels, Tabs, Table, TableBody, TableCell, TableContainer, TableHead,
  TableHeader, TableRow, Tag, TextInput, Tile,
} from '@carbon/react'
import { Activity, ArrowRight, Calendar, DataBase, Edit, Renew, Time } from '@carbon/icons-react'
import type {
  CleanupCategory, CleanupOverview, CleanupQuery, CleanupRow, Receipt,
} from '@enterpriseglue/shared/schemas/mission-control/history-cleanup.js'
import { useTenantNavigate } from '../../../shared/hooks/useTenantNavigate'
import { EngineSelector, useEngineSelection } from '../../../components/EngineSelector'
import { apiClient, ApiError } from '../../../shared/api/client'
import { useActionDecision } from '../../../shared/auth/guards'
import { PageLayout, PageHeader } from '../../../shared/components/PageLayout'
import { EngineAccessError } from '../shared/components/EngineAccessError'
import './history-cleanup.css'

const number = new Intl.NumberFormat()
const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' })
const utc = (value: string) => date.format(new Date(value))


const base = '/mission-control-api/history-cleanup'
const categories = ['process', 'decision', 'batch'] as const
const labels = { process: 'Processes', decision: 'Decisions', batch: 'Batches' }
const format = (n: number | null) => n === null ? 'Unavailable' : number.format(n)
const days = (n: number | null) => n === null ? 'Not set' : format(n) + (n === 1 ? ' day' : ' days')
const totals = (data: CleanupOverview) => categories.map(key =>
  data.inventory?.[key]?.reduce((sum, row) => sum + row.cleanable, 0) ?? null)
type Target = { kind: 'retention'; row: CleanupRow; category: CleanupCategory } | { kind: 'retry'; jobId: string } | { kind: 'run' }

function Notice({ title, children, kind = 'info' }: {
  title: string; children: React.ReactNode; kind?: 'info' | 'warning' | 'error' | 'success'
}) {
  return <InlineNotification lowContrast hideCloseButton kind={kind} title={title}>{children}</InlineNotification>
}

function Details({ pairs, title }: { title: string; pairs: [string, React.ReactNode][] }) {
  return <StructuredListWrapper aria-label={title} isCondensed>
    <StructuredListBody>{pairs.map(([label, value]) => <StructuredListRow key={label}>
      <StructuredListCell>{label}</StructuredListCell><StructuredListCell>{value}</StructuredListCell>
    </StructuredListRow>)}</StructuredListBody>
  </StructuredListWrapper>
}

function Inventory({ data, editable, edit }: {
  data: CleanupOverview; editable: boolean; edit: (target: Target) => void
}) {
  const { tenantNavigate: navigate } = useTenantNavigate()
  const [category, select] = useState<CleanupCategory>(new URLSearchParams(location.search).get('category') === 'batch' ? 'batch' : 'process')
  const [term, search] = useState('')
  const [page, setPage] = useState(1)
  const [size, setSize] = useState(5)
  const batch = category === 'batch'
  const rows = data.inventory?.[category]?.filter(row =>
    [row.key, row.name, row.definitionId].some(item => item?.toLowerCase().includes(term.trim().toLowerCase())))
  const current = Math.min(page, Math.ceil((rows?.length ?? 0) / size) || 1)
  const visible = rows?.slice((current - 1) * size, current * size)
  const headers = [batch ? 'Batch type' : 'Definition', ...batch ? [] : ['Version'], 'Retention', 'Finished', 'Eligible',
    ...editable && !batch ? ['Action'] : []]
  const action = (row: CleanupRow) => <Button kind="ghost" size="sm" renderIcon={Edit}
    disabled={!row.definitionId} aria-label={'Edit retention for ' + (row.name || row.key) + ' version ' + row.version}
    onClick={() => edit({ kind: 'retention', category, row })}>Edit retention</Button>
  return <>
    <div className="hc-tools">
      <Dropdown id="history-type" titleText="History type" hideLabel label="History type" items={[...categories]}
        selectedItem={category} itemToString={v => v ? labels[v] : ''} onChange={({ selectedItem }) => {
          if (selectedItem) { select(selectedItem); search(''); setPage(1) }
        }} />
      <Search size="md" id="history-search" labelText="Search history" value={term}
        placeholder={batch ? 'Search batch types' : 'Search definitions'}
        onChange={event => { search(event.target.value); setPage(1) }} onClear={() => { search(''); setPage(1) }} />
    </div>
    {batch && <Button kind="ghost" size="sm" onClick={() => navigate('/mission-control/batches?engineId=' + encodeURIComponent(data.engineId))}>
      View batch operations</Button>}
    <p className="hc-hint">{batch && 'The engine controls batch retention. '}Eligible counts are estimates.
      Stored removal times and the engine’s cleanup strategy determine what gets deleted.</p>
    {!rows ? <Notice title="Report unavailable">The inventory is incomplete or exceeds 500 rows. Refresh before reviewing cleanup.</Notice> :
      !visible?.length ? <Heading>{term ? 'No matching history' : 'No history to display'}</Heading> :
      <>
        <div className="hc-desktop"><TableContainer>
          <Table aria-label={labels[category] + ' eligible for cleanup'}>
            <TableHead><TableRow>{headers.map(h => <TableHeader key={h}>{h}</TableHeader>)}</TableRow></TableHead>
            <TableBody>{visible.map(row => <TableRow key={row.definitionId ?? row.key}>
              <TableCell>{row.name || row.key}{row.tenantId && <p>{row.tenantId}</p>}</TableCell>
              {!batch && <TableCell>{row.version}</TableCell>}
              <TableCell>{row.ttlDays == null ? <Tag type="warm-gray">Not set</Tag> : days(row.ttlDays)}</TableCell>
              <TableCell>{format(row.finished)}</TableCell><TableCell>{format(row.cleanable)}</TableCell>
              {editable && !batch && <TableCell>{action(row)}</TableCell>}
            </TableRow>)}</TableBody>
          </Table>
        </TableContainer></div>
        <div className="hc-compact">{visible.map(row => <Tile key={row.definitionId ?? row.key}>
          <strong>{row.name || row.key}{!batch && ' · Version ' + row.version}</strong>
          <Details title={row.key} pairs={[[ 'Retention', days(row.ttlDays)], ['Finished', format(row.finished)], ['Eligible', format(row.cleanable)]]} />
          {editable && !batch && action(row)}
        </Tile>)}</div>
        <Pagination page={current} pageSize={size} pageSizes={[5, 10, 20]} totalItems={rows.length}
          onChange={v => { setPage(v.page); setSize(v.pageSize) }} />
      </>}
  </>
}

function Review({ data, name, target, close, complete }: {
  data: CleanupOverview; name: string; target: Target; close: () => void; complete: (message?: string) => void
}) {
  const row = target.kind === 'retention' ? target.row : null
  const run = target.kind === 'run'
  const [reason, setReason] = useState('')
  const [value, setValue] = useState(String(row?.ttlDays ?? ''))
  const [clear, setClear] = useState(false)
  const [checked, acknowledge] = useState(false)
  const [busy, setBusy] = useState(false)
  const submitting = useRef(false)
  const next = clear ? null : Number(value)
  const danger = run || Boolean(row && !next)
  const valid = !row || ((clear || (/^\d+$/.test(value) && Number(value) <= 2147483647)) && next !== row.ttlDays)
  const ready = valid && reason.trim() && (!danger || checked)
  const title = run ? 'Review engine-wide cleanup' : row ? 'Edit retention' : 'Retry failed cleanup job'
  async function submit() {
    if (!ready || submitting.current) return
    submitting.current = true
    setBusy(true)
    const details = target.kind === 'retention' ? { category: target.category, definitionId: target.row.definitionId,
      version: target.row.version, previous: target.row.ttlDays, days: next, acknowledgeRisk: checked }
      : target.kind === 'retry' ? { jobId: target.jobId } : { permanentDeletion: true }
    try {
      await apiClient.post<Receipt>(base + '/' + target.kind, {
        engineId: data.engineId, revision: data.revision, reason: reason.trim(), confirmed: true, ...details,
      }, { credentials: 'include' })
      complete()
    } catch (error) {
      complete(error instanceof ApiError && error.status < 500 ?
        'The request was rejected. Check permissions and review the refreshed state.' :
        'Outcome unknown. Check the latest receipt and engine state before taking further action.')
    }
  }
  return <Modal open size="md" modalHeading={title} modalLabel={name + ' · Dedicated engine'} danger={danger}
    primaryButtonText={run ? 'Run cleanup' : row ? clear ? 'Clear retention' : 'Save retention' : 'Retry job'}
    primaryButtonDisabled={!ready || busy} secondaryButtonText="Cancel" preventCloseOnClickOutside
    onRequestClose={() => { if (!busy) close() }} onRequestSubmit={submit}>
    <Stack gap={5}>
      {run && <>
        <p>Estimated eligible history across the entire engine, including records hidden by your filters.</p>
        <Details title="Engine-wide estimate" pairs={totals(data).map((count, i) => [labels[categories[i]], format(count)])} />
        <Notice kind="warning" title="Permanent deletion">The engine can also remove case history and other related data outside these estimates.</Notice>
      </>}
      {target.kind === 'retry' && <>
        <Details title="Failed worker" pairs={[[ 'Job', target.jobId], ['Retries', '0 → 1']]} />
        <p>The worker can resume engine-wide cleanup, including case history.</p>
      </>}
      {row && <>
        <Details title="Selected deployment" pairs={[[ 'Definition', row.name || row.key], ['Version', row.version],
          ['Definition ID', row.definitionId], ['Current retention', days(row.ttlDays)],
          ['Proposed retention', clear ? 'Not set' : value && valid ? days(next) : '—']]} />
        <NumberInput id="retention-days" label="Retention in days" min={0} step={1} max={2147483647}
          value={value} allowEmpty disabled={clear} invalid={!clear && !!value && !valid}
          invalidText="Enter a different whole number of days, starting at zero."
          onChange={(_, v) => { setValue(String(v.value)); acknowledge(false) }} />
        <Checkbox id="clear-retention" labelText="Clear retention if the engine allows it" checked={clear}
          onChange={(_, v) => { setClear(v.checked); acknowledge(false) }} />
        <p>Existing removal dates are not recalculated by this change.</p>
        {danger && <Notice kind="warning" title={clear ? 'No retention period' : 'Immediate eligibility'}>
          {clear ? 'History may remain indefinitely. Engines that enforce retention may reject this request.' :
            'Zero days can make finished history eligible for deletion immediately.'}</Notice>}
      </>}
      <TextInput id="cleanup-reason" labelText="Reason for change" maxLength={300} value={reason}
        onChange={event => setReason(event.target.value)} />
      {danger && <Checkbox id="cleanup-confirm" checked={checked} onChange={(_, v) => acknowledge(v.checked)}
        labelText={run ? 'I understand that cleanup permanently deletes eligible history across this engine.' :
          'I understand the effect of this retention change.'} />}
      {busy && <InlineLoading description="Submitting request…" />}
    </Stack>
  </Modal>
}

function Failure({ engineId, jobId }: { engineId: string; jobId: string }) {
  const query = useQuery({ queryKey: ['cleanup-failure', engineId, jobId], retry: false, gcTime: 0,
    queryFn: ({ signal }) => apiClient.get<{ incidentAt: string | null; trace: string[] | null }>(
      base + '/failure', { engineId, jobId }, { credentials: 'include', signal, cache: 'no-store' }) })
  if (query.isPending) return <InlineLoading description="Reading diagnostics…" />
  return <>
    <p>{query.data?.incidentAt ? 'Incident reported ' + utc(query.data.incidentAt) + ' UTC' : 'Incident time unavailable'}</p>
    {query.data?.trace ? <CodeSnippet type="multi">{query.data.trace.join('\n')}</CodeSnippet> : <p>Trace unavailable</p>}
  </>
}

function Summary({ data, total }: { data: CleanupOverview; total: number | null }) {
  const [now, tick] = useState(Date.now)
  useEffect(() => {
    const interval = setInterval(() => tick(Date.now()), 60000)
    return () => clearInterval(interval)
  }, [])
  const { start, end, enabled } = data.window
  const remaining = start ? Math.ceil((Date.parse(start) - now) / 60000) : 0
  const workers = data.jobs
  const due = workers?.flatMap(j => j.dueDate ? [j.dueDate] : []).sort((a, b) => Date.parse(a) - Date.parse(b))[0]
  const failed = workers?.filter(job => job.retries === 0).length
  const missing = data.inventory?.process && data.inventory.decision ?
    [...data.inventory.process, ...data.inventory.decision].filter(row => row.ttlDays === null).length : null
  return <div className="hc-summary">
    <Tile><strong><Calendar /> Next window</strong>
      <p className="hc-figure">{!enabled ? 'Disabled' : start && end ? utc(start) : 'Not scheduled'}</p>
      <p>{start && end ? 'Until ' + utc(end) + ' UTC' + (remaining > 0 ? ' · In ' + remaining + ' min' : '') : 'No complete window configured'}</p></Tile>
    <Tile><strong><Activity /> Cleanup job</strong>
      {failed ? <Tag type="red">Failed</Tag> : null}
      <p className="hc-figure">{!workers ? 'Unavailable' : failed ? failed + ' exhausted' : due ? utc(due) : 'No due date'}</p>
      <p>{workers ? workers.length + (workers.length === 1 ? ' worker' : ' workers') + ' · Earliest due date in UTC' : 'Worker status unknown'}</p></Tile>
    <Tile><strong><DataBase /> Eligible history</strong>
      <p className="hc-figure">{format(total)}</p>
      <p>Engine-wide estimate · {missing === null ? 'Retention coverage unavailable' : missing + ' versions without retention'}</p></Tile>
  </div>
}

function CleanupHeader({ data, actions }: { data?: CleanupOverview; actions?: React.ReactNode }) {
  return <PageHeader title="History cleanup" icon={Time} variant="productive"
    subtitle={data ? 'Last checked ' + utc(data.observedAt) + ' UTC' : 'Engine-wide history and retention'}
    actions={<><div className="hc-engine"><EngineSelector size="sm" autoAlign={false} /></div>{actions}</>} />
}

function CleanupInspector({ engineId, scope, name }: { engineId: string; scope: string; name: string }) {
  const resource = { type: 'engine' as const, id: engineId }
  const run = useActionDecision('engine.runtime.history-cleanup.run', resource).allowed
  const retry = useActionDecision('engine.runtime.history-cleanup.retry', resource).allowed
  const retention = useActionDecision('engine.runtime.history-cleanup.retention', resource).allowed
  const diagnostics = useActionDecision('engine.runtime.history-cleanup.failure', resource).allowed
  const [period, setPeriod] = useState<CleanupQuery['period']>('day')
  const params = new URLSearchParams(location.search)
  const worker = params.get('engineId') === engineId ? params.get('jobId') : null
  const [tab, setTab] = useState(worker ? 1 : 0)
  const [target, review] = useState<Target | null>(null)
  const [message, show] = useState<string>()
  const query = useQuery({
    queryKey: ['mission-control', 'history-cleanup', scope, engineId, period],
    queryFn: async ({ signal }) => {
      const result = await apiClient.get<CleanupOverview>(base, { engineId, inventory: 'full', period },
        { credentials: 'include', signal, cache: 'no-store' })
      if (result.engineId !== engineId) throw new Error('Unexpected engine')
      return result
    },
    // The inspector remounts on engine or tenant changes. Retain the report
    // and current selection only while requesting a new period on this engine.
    placeholderData: previous => previous,
    retry: false, gcTime: 0, refetchOnWindowFocus: false, refetchOnReconnect: false,
  })
  const data = query.isError ? undefined : query.data
  const counts = data ? totals(data) : []
  const total = !counts.length || counts.includes(null) ? null : counts.reduce<number>((sum, n) => sum + (n ?? 0), 0)
  const receipt = data?.receipt
  const unresolved = receipt?.status === 'pending' || receipt?.status === 'unknown'
  const locked = !data?.revision || unresolved || query.isFetching
  const failed = data?.jobs?.some(j => !j.retries)
  const canRun = receipt?.status !== 'accepted' && data?.window.enabled && data.jobs?.every(j => j.retries && !j.hasException && !j.suspended
    && (!j.dueDate || Date.parse(j.dueDate) > Date.now()))
  function refresh() { void query.refetch() }
  return <PageLayout className="hc-page">
    <CleanupHeader data={data} actions={<>
      <Button kind="ghost" size="md" hasIconOnly iconDescription="Refresh" renderIcon={Renew}
        disabled={query.isFetching} onClick={() => { show(undefined); refresh() }} />
      {run && data && <Button size="md" renderIcon={ArrowRight} disabled={locked || !total || !canRun}
        onClick={() => review({ kind: 'run' })}>Review cleanup</Button>}
    </>} />
    {query.isFetching && <InlineLoading description="Reading cleanup status…" />}
    {query.isError && <Notice kind="error" title="Could not load cleanup status">Check access and engine availability, then refresh.</Notice>}
    {message && <Notice kind="warning" title="Check the request">{message}</Notice>}
    {data && <>
      {receipt && <Notice kind={unresolved || receipt.status === 'failed' ? 'warning' : receipt.status === 'verified' ? 'success' : 'info'}
        title={({ retention: 'Retention', retry: 'Retry', run: 'Cleanup' }[receipt.action] ?? 'Request') + ' · ' + receipt.status}>
        {utc(receipt.submittedAt)} UTC · {unresolved ? 'Further changes blocked. Verify the outcome with an administrator.' :
          receipt.status === 'accepted' ? 'Request accepted. Refresh to check worker status and removal counters.' :
          receipt.status === 'failed' && receipt.action === 'retention' ?
            'The engine rejected the retention change. Check write permissions and whether the engine requires a retention period.' :
          receipt.status === 'failed' ? 'Check engine permissions and worker failures.' : receipt.action === 'run' ?
            'Execution confirmed in the worker log. Check removal counters for reported deletions.' : 'The engine confirmed the change.'}
      </Notice>}
      {!run && !retry && !retention && <Notice title="View access only">Changes require additional permissions.</Notice>}
      {!data.window.enabled && <Notice title="Cleanup is disabled">An engine administrator must enable cleanup before it can run.</Notice>}
      {total === null && <Notice kind="warning" title="Incomplete report">Review is paused until all estimates are available.</Notice>}
      {failed && tab !== 1 && <Tile>Cleanup job failed <Button kind="ghost" onClick={() => setTab(1)}>View failure</Button></Tile>}
      <Summary data={data} total={total} />
      <Tabs selectedIndex={tab} onChange={({ selectedIndex }) => setTab(selectedIndex)}>
        <TabList aria-label="History cleanup" contained>
          <Tab>Eligible history</Tab><Tab>Cleanup jobs</Tab><Tab>Removed history</Tab>
        </TabList>
        <TabPanels>
          <TabPanel><Inventory data={data} editable={retention && !locked} edit={review} /></TabPanel>
          <TabPanel><Stack gap={5}>
            {!data.jobs ? <p>Worker status unavailable</p> : !data.jobs.length ? <p>No cleanup jobs scheduled</p> :
              [...data.jobs].sort((a,b) => Number(b.id === worker) - Number(a.id === worker)).map(job => <Tile key={job.id}><Stack gap={4}>
                {worker === job.id && <Tag type="blue">Monitoring alert</Tag>}
                <Details title="Worker" pairs={[[ 'Job', job.id], ['Due', job.dueDate ? utc(job.dueDate) + ' UTC' : 'No due date'],
                  ['Retries remaining', job.retries], ['Status', job.suspended ? 'Suspended' : !job.retries ? 'Failed' :
                    job.hasException ? 'Error reported' : 'Scheduled']]} />
                {!job.retries && diagnostics && tab === 1 && <Failure engineId={engineId} jobId={job.id} />}
                {!job.retries && retry && <Button disabled={locked || job.suspended || !data.window.enabled}
                  onClick={() => review({ kind: 'retry', jobId: job.id })}>Review retry</Button>}
              </Stack></Tile>)}
          </Stack></TabPanel>
          <TabPanel><Stack gap={4}>
            <Dropdown id="cleanup-period" titleText="Reporting period" items={['day', 'week', 'month'] as CleanupQuery['period'][]}
              label="Reporting period" selectedItem={period}
              itemToString={v => v ? { day: 'Today', week: 'This week', month: 'This month' }[v] : ''}
              onChange={({ selectedItem }) => { if (selectedItem) setPeriod(selectedItem) }} />
            {!query.isPlaceholderData && <Details title="Removal counters" pairs={[[ 'Processes', format(data.metrics.processes)],
              ['Decisions', format(data.metrics.decisions)], ['Batches', format(data.metrics.batches)]]} />}
            <p>Since {utc(data.metrics.start)} UTC. A counter can stay at zero when collection is disabled.</p>
          </Stack></TabPanel>
        </TabPanels>
      </Tabs>
      {target && <Review data={data} name={name} target={target} close={() => review(null)}
        complete={text => { review(null); show(text); refresh() }} />}
    </>}
  </PageLayout>
}

export default function HistoryCleanupPage() {
  const { engines, scope, selectedEngineId, isResolving } = useEngineSelection()
  const resource = { type: 'engine' as const, id: selectedEngineId ?? null }
  const cleanup = useActionDecision('engine.runtime.history-cleanup.read', resource)
  const view = useActionDecision('engine.instances.read', resource)
  const engine = engines.find(candidate => candidate.id === selectedEngineId)
  if (isResolving) return <InlineLoading description="Loading engines…" />
  if (!engine) return <EngineAccessError status={404} />
  if (!cleanup.allowed || !view.allowed) return <PageLayout className="hc-page">
    <CleanupHeader />
    <InlineNotification lowContrast hideCloseButton kind="info" title="History cleanup access denied"
      subtitle="Choose an engine where you can edit the connection and view instances." />
  </PageLayout>
  if (engine.type === 'ion' || engine.tenancyMode === 'shared' || engine.runtimeAccessScope === 'resource_aware'
    || (engine.tenantResolutionStatus && engine.tenantResolutionStatus !== 'ready')) {
    return <PageLayout className="hc-page">
      <CleanupHeader />
      <InlineNotification lowContrast hideCloseButton kind="info" title="History cleanup unavailable"
        subtitle="Select a dedicated Camunda 7 or Operaton engine with engine-wide access." />
    </PageLayout>
  }
  return <CleanupInspector key={scope + ':' + engine.id} engineId={engine.id} scope={scope} name={engine.name} />
}
