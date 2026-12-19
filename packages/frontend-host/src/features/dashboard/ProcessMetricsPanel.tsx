import React from 'react'
import { useQuery } from '@tanstack/react-query'
import { Button, SkeletonText } from '@carbon/react'
import { useDashboardFilterStore } from '../../stores/dashboardFilterStore'
import { useTenantNavigate } from '../../shared/hooks/useTenantNavigate'
import { useGuardedEngineTask } from '../mission-control/shared/engineContext'
import { firstIncident, openProcesses, type MetricState } from './engineActivity'
import { metricPageSize, periods, processMetrics, type Period } from './processMetrics'

function duration(ms: number | null) {
  if (ms === null) return '—'
  if (ms < 1000) return '<1 sec'
  if (ms < 60_000) return Math.round(ms / 1000) + ' sec'
  if (ms < 3_600_000) return Math.round(ms / 60_000) + ' min'
  return (ms / 3_600_000).toFixed(1) + ' hr'
}

const date = (value: string) => new Date(value).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })
type Data = Awaited<ReturnType<typeof processMetrics>>
function Breakdown({ data, days, incidentsAllowed }: { data: Data; days: Period; incidentsAllowed: boolean }) {
  const { tenantNavigate } = useTenantNavigate()
  const { engineId } = data.range
  const run = useGuardedEngineTask(engineId)
  const [opening, setOpening] = React.useState(false)
  const drill = (state: MetricState) => {
    const range = data.range
    if (state !== 'incidents' || !incidentsAllowed || !data.incidents) {
      openProcesses(tenantNavigate, engineId, state, { range })
      return
    }
    setOpening(true)
    void run(id => firstIncident(id, range), {
      onSuccess: group => openProcesses(tenantNavigate, engineId, state, { range, group }),
      onError: () => openProcesses(tenantNavigate, engineId, state, { range }),
    })
  }
  const ended = data.completed + data.canceled
  const states = [
    ['Completed', data.completed, 'blue', 'completed'], ['Active', data.active, 'green', 'active'],
    ['With incidents', data.incidents, 'red', 'incidents'], ['Suspended', data.suspended, 'orange', 'suspended'],
    ['Canceled', data.canceled, 'gray', 'canceled'],
  ] as const
  const maximum = Math.max(...data.starts)
  const largest = Math.max(...states.map(item => item[1]))
  const success = ended ? (data.completed * 100 / ended).toLocaleString(undefined, { maximumFractionDigits: 1 }) + '%' : '—'
  if (!data.total) return (
    <p role="status">
      <span>No processes started in this period.</span>
      {days < 90 && ' Select a longer period to see earlier activity.'}
    </p>
  )
  return <>
    <dl className="eg-process-rates">
      <div><dt>Instances started</dt><dd><button type="button" className="eg-metric-link" onClick={() => drill('all')}
        aria-label={'View all ' + data.total + ' instances started'}>{data.total.toLocaleString()}</button></dd></div>
      <div><dt>Completed</dt><dd><button type="button" className="eg-metric-link" onClick={() => drill('completed')}
        aria-label="View completed instances">{data.completed.toLocaleString()}</button></dd></div>
      <div><dt>Avg. duration</dt><dd>{data.measured ? <button type="button" className="eg-metric-link"
        aria-label="View completion times" onClick={() => drill('completed')}>{duration(data.averageMs)}</button> : '—'}</dd></div>
      <div><dt>Success rate</dt><dd>{ended ? <button type="button" className="eg-metric-link"
        aria-label="View successful instances" onClick={() => drill('completed')}>{success}</button> : '—'}</dd></div>
    </dl>
    <div className="eg-process-charts">
      <div>
        <h3>Instances started <small>{days === 7 ? 'Daily totals' : days === 30 ? '5-day totals' : '10-day totals'}</small></h3>
        <div className="eg-starts-chart" role="group" aria-label="Starts by period">
          {data.buckets.map(bucket => {
            const label = new Date(bucket.startedAfter).toLocaleString() + ' – ' + new Date(bucket.startedBefore).toLocaleString()
            return <button type="button" key={bucket.startedAfter} title={label}
              aria-label={bucket.count + ' starts from ' + label}
              onClick={() => openProcesses(tenantNavigate, engineId, 'all', { range: bucket })}>
              <span>{bucket.count.toLocaleString()}</span>
              <i aria-hidden style={{ height: (bucket.count / maximum * 68) + '%' }} />
              <small>{date(bucket.startedAfter)}</small>
            </button>
          })}
        </div>
      </div>
      <div>
        <h3>Process states <small>Started in period</small></h3>
        <div className="eg-process-states" role="group" aria-label="Process states">
          {states.map(([label, count, tone, state]) => <button key={label} type="button"
            disabled={state === 'incidents' && opening} aria-label={label + ' ' + count.toLocaleString()} onClick={() => drill(state)}>
            {label}<span aria-hidden><i className={'eg-dashboard-chart__bar--' + tone} style={{ width: (100 * count / largest) + '%' }} /></span>
            <strong>{count.toLocaleString()}</strong>
          </button>)}
        </div>
      </div>
    </div>
    <p>{ended ? 'Success rate uses completed and canceled instances.' : 'No instances have ended yet.'}
      {data.measured > 0 && data.measured === data.completed && ' Duration uses completed instances.'}
      {data.completed > 0 && !data.measured && ' Completion times are unavailable.'}
      {data.measured > 0 && data.measured < data.completed && ' Duration uses ' + data.measured + ' valid times from the most recent ' +
        Math.min(metricPageSize, data.completed) + ' completed instances by start date.'}</p>
  </>
}

export function ProcessMetricsPanel({ engineId, name, scope, revision, incidentsAllowed }: {
  engineId: string; name: string; scope: string; revision?: string; incidentsAllowed: boolean
}) {
  const { timePeriod, setTimePeriod } = useDashboardFilterStore()
  const days = periods.find(value => value === timePeriod) ?? 7
  const metrics = useQuery({
    queryKey: ['dashboard-process-overview', scope, revision, engineId, days],
    queryFn: ({ signal }) => processMetrics(engineId, days, signal),
    staleTime: 60_000, refetchInterval: 300_000, retry: false,
  })
  return <section className="eg-process-metrics" aria-label="Engine overview">
    <div className="eg-metrics-period">
      <h2>Engine overview <small>{name}{metrics.isSuccess && ' · ' + date(metrics.data.startedAfter) + ' – ' + date(metrics.data.startedBefore)}</small></h2>
      <div role="group" aria-label="Time period">{periods.map(period =>
        <button key={period} type="button" aria-pressed={days === period}
          onClick={() => setTimePeriod(period)}>{period} days</button>)}</div>
    </div>
    {metrics.isLoading ? <div aria-busy="true" aria-label="Loading process metrics"><SkeletonText paragraph lineCount={3} /></div>
      : metrics.isError || !metrics.data ? <>
        <p role="status">Process metrics are unavailable for this period.</p>
        <Button kind="ghost" size="sm" disabled={metrics.isFetching} onClick={() => void metrics.refetch()}>Retry metrics</Button>
      </> : <Breakdown key={metrics.data.startedAfter} data={metrics.data} days={days} incidentsAllowed={incidentsAllowed} />}
  </section>
}
