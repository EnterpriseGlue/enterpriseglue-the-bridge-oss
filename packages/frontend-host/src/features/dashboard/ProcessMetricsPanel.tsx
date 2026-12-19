import React from 'react'
import { useQuery } from '@tanstack/react-query'
import { Button, SkeletonText } from '@carbon/react'
import { ChevronDown, ChevronUp } from '@carbon/icons-react'
import { useDashboardFilterStore } from '../../stores/dashboardFilterStore'
import { useTenantNavigate } from '../../shared/hooks/useTenantNavigate'
import { instancesPath, type MetricState } from './engineActivity'
import { metricPageSize, periods, processMetrics } from './processMetrics'

function duration(ms: number | null) {
  if (ms === null) return '—'
  if (ms < 1000) return '<1 sec'
  if (ms < 60_000) return Math.round(ms / 1000) + ' sec'
  if (ms < 3_600_000) return Math.round(ms / 60_000) + ' min'
  return (ms / 3_600_000).toFixed(1) + ' hr'
}

function Breakdown({ data }: { data: Awaited<ReturnType<typeof processMetrics>> }) {
  const { tenantNavigate } = useTenantNavigate()
  function drill(state: MetricState, label: React.ReactNode, description: string) {
    return <button type="button" className="eg-metric-link" aria-label={'View ' + description}
      onClick={() => tenantNavigate(instancesPath(data.range.engineId, state, data.range))}>{label}</button>
  }
  const ended = data.completed + data.canceled
  const rate = (count: number) => ended ? (count * 100 / ended).toLocaleString(undefined, { maximumFractionDigits: 1 }) + '%' : '—'
  const states = [
    ['Active', data.active, 'green'], ['With incidents', data.incidents, 'red'],
    ['Suspended', data.suspended, 'orange'], ['Completed', data.completed, 'blue'], ['Canceled', data.canceled, 'gray'],
  ] as const
  if (!data.total) return <p>No processes started in this period.</p>
  return <>
    <dl className="eg-process-rates">
      <div><dt>Avg. duration</dt><dd>{data.measured ? drill('completed', duration(data.averageMs), 'completion times') : '—'}</dd></div>
      <div><dt>Success rate</dt><dd>{ended ? drill('completed', rate(data.completed), 'successful instances') : '—'}</dd></div>
      <div><dt>Cancellation rate</dt><dd>{ended ? drill('canceled', rate(data.canceled), 'cancellations') : '—'}</dd></div>
    </dl>
    <div className="eg-process-total">{drill('all', data.total.toLocaleString() + (data.total === 1 ? ' instance' : ' instances') + ' started', 'all instances started')}</div>
    <div className="eg-process-strip" aria-hidden="true">
      {states.map(([label, count, tone]) => <span key={label} className={'eg-dashboard-chart__bar--' + tone} style={{ flex: count }} />)}
    </div>
    <dl className="eg-process-states" aria-label="Process states">
      {states.map(([label, count, tone]) => <div key={label}>
        <dt><span className={'eg-dashboard-chart__bar--' + tone} />{label}</dt>
        <dd>{drill(label === 'With incidents' ? 'incidents' : label.toLowerCase() as MetricState, count.toLocaleString(), label.toLowerCase() + ' in period')}</dd>
      </div>)}
    </dl>
    <p>{ended ? 'Rates use completed and canceled instances.' : 'No instances have ended yet.'}
      {data.measured > 0 && data.measured === data.completed && ' Duration uses completed instances.'}
      {data.completed > 0 && !data.measured && ' Completion times are unavailable.'}
      {data.measured > 0 && data.measured < data.completed && ' Duration uses ' + data.measured + ' valid times from the most recent ' +
        Math.min(metricPageSize, data.completed) + ' completed instances by start date.'}</p>
  </>
}

export function ProcessMetricsPanel({ engineId, scope, revision }: { engineId: string; scope: string; revision?: string }) {
  const [open, setOpen] = React.useState(false)
  const { timePeriod, setTimePeriod } = useDashboardFilterStore()
  const days = periods.find(value => value === timePeriod) ?? 7
  const detailsId = React.useId()
  const metrics = useQuery({
    queryKey: ['dashboard-process-metrics', scope, revision, engineId, days],
    queryFn: ({ signal }) => processMetrics(engineId, days, signal),
    enabled: open, staleTime: 60_000, refetchInterval: open ? 60_000 : false, retry: false,
  })
  return <>
    <button className="eg-metrics-toggle" type="button" aria-expanded={open}
      aria-controls={detailsId} onClick={() => setOpen(!open)}>
      Process metrics {open ? <ChevronUp aria-hidden /> : <ChevronDown aria-hidden />}
    </button>
    <section id={detailsId} hidden={!open} className="eg-process-metrics" aria-label="Process metrics">
      {open && <>
        <div className="eg-metrics-period">
          <span>Started in the last</span>
          <div role="group" aria-label="Time period">{periods.map(period =>
            <button key={period} type="button" aria-pressed={days === period}
              onClick={() => setTimePeriod(period)}>{period} days</button>)}</div>
        </div>
        {metrics.isLoading ? <div aria-busy="true" aria-label="Loading process metrics"><SkeletonText paragraph lineCount={3} /></div>
          : metrics.isError || !metrics.data ? <>
            <p role="status">Process metrics are unavailable for this period.</p>
            <Button kind="ghost" size="sm" disabled={metrics.isFetching} onClick={() => void metrics.refetch()}>Retry metrics</Button>
          </> : <Breakdown data={metrics.data} />}
      </>}
    </section>
  </>
}
