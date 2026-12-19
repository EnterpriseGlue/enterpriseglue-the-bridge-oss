import React from 'react'
import { useQuery } from '@tanstack/react-query'
import { Button, SkeletonText } from '@carbon/react'
import { ArrowRight, Warning } from '@carbon/icons-react'
import { Link, useLocation, useSearchParams } from 'react-router-dom'
import type { IncidentGroupPage, ProcessInstancePage } from '@enterpriseglue/shared/schemas/mission-control/process.js'
import { AuthContext } from '../../../contexts/AuthContext'
import { useSelectedEngine, EngineSelector } from '../../../components/EngineSelector'
import { useTenantNavigate } from '../../../shared/hooks/useTenantNavigate'
import { apiClient } from '../../../shared/api/client'
import { withEngineContext } from '../shared/engineContext'
import { incidentsPath, processesPath, states, type MetricState } from '../../dashboard/engineActivity'
import { IncidentModel } from './IncidentModel'
import { elapsed, instancePath, investigation, readableEngine, rememberInvestigation, workScope } from '../../dashboard/workHistory'

const size = 10
const labels = { running: 'Running now', active: 'Active', suspended: 'Suspended', completed: 'Completed',
  incidents: 'With incidents', canceled: 'Canceled', all: 'All states' }

function useProcessAccess() {
  const engine = useSelectedEngine()
  const auth = React.useContext(AuthContext)
  const { pathname } = useLocation()
  const scope = workScope(auth?.user, auth?.permissions, pathname)
  const read = readableEngine(auth?.permissions, engine)
  const entry = auth?.permissions?.engines?.find(e => e.resourceId === engine)
  return { engine, scope, read, last: investigation(scope, auth?.permissions),
    diagramAllowed: read && !entry?.actionAvailability?.restrictions?.['engine.runtime.process-definitions.read'],
    inspect: read && !entry?.actionAvailability?.restrictions?.['engine.runtime.process-instances.incidents.read'] }
}

export function ProcessTabs({ incidents }: { incidents: boolean }) {
  const { toTenantPath } = useTenantNavigate()
  const { engine, inspect } = useProcessAccess()
  if (!engine || !inspect) return null
  return <nav className="eg-process-tabs" aria-label="Process views">
    <Link aria-current={!incidents ? 'page' : undefined} to={toTenantPath(withEngineContext(processesPath, engine))}>Instances</Link>
    <Link aria-current={incidents ? 'page' : undefined} to={toTenantPath(incidentsPath(engine))}>Incidents</Link>
  </nav>
}

function Filters({ params, apply }: { params: URLSearchParams; apply: (values: Record<string, string>) => void }) {
  return <form className="eg-incident-filters" onSubmit={e => {
    e.preventDefault()
    const form = new FormData(e.currentTarget)
    apply(Object.fromEntries(['q', 'v', 'step', 'age', 'order'].map(k => [k, String(form.get(k) ?? '').trim()])))
  }}>
    <label>Process key<input name="q" maxLength={255} defaultValue={params.get('q') ?? ''} placeholder="All processes" /></label>
    <label>Version<input name="v" type="number" min="1" defaultValue={params.get('v') ?? ''} placeholder="All" /></label>
    <label>Activity<input name="step" maxLength={255} defaultValue={params.get('step') ?? ''} placeholder="All activities" /></label>
    <label>Oldest incident<select name="age" defaultValue={params.get('age') ?? ''}>
      <option value="">Any age</option><option value="60">1 hour or more</option>
      <option value="1440">1 day or more</option><option value="10080">7 days or more</option>
    </select></label>
    <label>Sort by<select name="order" defaultValue={params.get('order') ?? ''}>
      <option value="">Most affected</option><option value="oldest">Oldest first</option>
    </select></label>
    <Button type="submit" size="sm">Apply</Button>
    <Button type="button" size="sm" kind="ghost" onClick={() => apply({ q: '', v: '', step: '', age: '', order: '' })}>Reset</Button>
  </form>
}

export function ProcessResults({ incidents }: { incidents: boolean }) {
  const { toTenantPath, tenantNavigate } = useTenantNavigate()
  const { engine, scope, read, inspect, diagramAllowed, last } = useProcessAccess()
  const [params, setParams] = useSearchParams()
  const groupId = incidents ? params.get('group') || undefined : undefined
  const pageKey = groupId ? 'members' : 'page'
  const raw = Number(params.get(pageKey))
  const page = Number.isSafeInteger(raw) && raw > 0 && raw < Number.MAX_SAFE_INTEGER / size ? raw : 1
  const firstResult = (page - 1) * size
  const state = params.get('state') as MetricState
  const from = params.get('from'), to = params.get('to')
  const focusFirst = incidents && !groupId && params.get('focus') === 'first'
  const valid = (incidents || Object.prototype.hasOwnProperty.call(states, state)) &&
    ((!from && !to) || (!!from && !!to && Date.parse(from) < Date.parse(to)))
  const allowed = !!engine && !!scope && (incidents ? inspect : read)
  const request = { engineId: engine, firstResult, maxResults: size }
  const path = (values: Record<string, string>) => {
    const next = new URLSearchParams(params)
    for (const [k, v] of Object.entries(values)) v ? next.set(k, v) : next.delete(k)
    return withEngineContext(processesPath + '?' + next, engine)
  }
  const results = useQuery({
    queryKey: ['process-results', scope, engine, params.toString()],
    enabled: allowed && valid, retry: false, refetchOnWindowFocus: false,
    queryFn: async ({ signal }) => incidents
      ? { groups: await apiClient.get<IncidentGroupPage>('/mission-control-api/incident-groups', {
        ...request, groupId, startedAfter: from || undefined, startedBefore: to || undefined,
        process: params.get('q') || undefined, version: params.get('v') || undefined,
        activity: params.get('step') || undefined, minAgeMinutes: params.get('age') || undefined,
        order: params.get('order') || undefined,
      }, { signal }) }
      : { instances: await apiClient.get<ProcessInstancePage>('/mission-control-api/process-instances', {
        ...request, ...states[state], includeTotal: true, startedAfter: from || undefined, startedBefore: to || undefined,
      }, { signal }) },
  })
  const groups = results.data?.groups
  const instances = results.data?.instances
  const group = groupId ? groups?.items[0] : undefined
  const total = groupId ? group?.affected ?? 0 : groups?.total ?? instances?.total ?? 0
  const pages = Math.max(1, Math.ceil(total / size))
  const rows = groups?.members ?? instances?.items ?? []
  const list = React.useRef<HTMLDivElement>(null)
  const location = useLocation()
  React.useEffect(() => {
    if (!results.isSuccess || !allowed || results.isFetching) return
    if (focusFirst && groups?.items[0]) {
      const next = new URLSearchParams(params)
      next.set('group', groups.items[0].id)
      next.delete('focus')
      setParams(next, { replace: true })
    } else if (page > pages) {
      const next = new URLSearchParams(params)
      next.set(pageKey, String(pages))
      setParams(next, { replace: true })
    }
  }, [allowed, page, pageKey, pages, params, setParams, results.isFetching, results.isSuccess, focusFirst, groups])
  React.useLayoutEffect(() => {
    if (results.isSuccess && list.current) list.current.scrollTop = location.state?.scrollTop ?? 0
  }, [location.key, results.isSuccess])
  const open = (index: number, replace = false) => {
    if (!scope || !engine || !rows[index]) return
    rememberInvestigation(scope, engine, rows.map(row => row.id), index, {
      path: path({}), groupId, offset: firstResult, total, pageSize: size, scrollTop: list.current?.scrollTop,
      groupScroll: location.state?.groupScroll,
    })
    tenantNavigate(instancePath(engine, rows[index].id), { replace })
  }
  // At a page boundary re-read the next authorized page. A disappearing
  // group or revoked grant must leave this view in its empty or error state.
  const handled = React.useRef<string | null>(null)
  React.useEffect(() => {
    const edge = location.state?.openEdge
    if (handled.current === location.key || !allowed || !results.isSuccess || results.isFetching ||
        location.state?.sourceScope !== scope || !rows.length || (edge !== 'first' && edge !== 'last')) return
    handled.current = location.key
    open(edge === 'last' ? rows.length - 1 : 0, true)
  })

  const diagram = diagramAllowed && group && new URLSearchParams({ process: group.process, version: String(group.version),
    ...(group.activity ? { node: group.activity } : {}) })
  return <div className="eg-process-results" ref={list}>
    <div className="eg-results-top">
      <Link to={toTenantPath('/')}>Dashboard</Link>
      <EngineSelector label="Engine" size="sm" />
    </div>
    <h1>Processes</h1>
    <ProcessTabs incidents={incidents} />
    {!allowed || !valid ? <p role="status">This selection is unavailable. Choose an accessible engine or clear the filters.</p> :
    <section className="eg-result-sheet">
      {incidents && from && to && <div className="eg-results-title">
        <span>Started {new Date(from).toLocaleString()} – {new Date(to).toLocaleString()}</span>
        <Link to={toTenantPath(path({ from: '', to: '', page: '', members: '', focus: '' }))}>Clear time filter</Link>
      </div>}
      {incidents && !groupId && !focusFirst && <Filters key={location.key} params={params}
        apply={values => tenantNavigate(path({ ...values, page: '' }))} />}
      {groupId && <Link state={{ scrollTop: location.state?.groupScroll }} to={toTenantPath(path({ group: '', members: '' }))}>Back to incidents</Link>}
      {!incidents && <div className="eg-results-title">
        <h2>{labels[state]}</h2>
        {from && to && <span>Started {new Date(from).toLocaleString()} – {new Date(to).toLocaleString()}</span>}
        <Link to={toTenantPath(withEngineContext(processesPath, engine))}>Clear filters</Link>
      </div>}
      {results.isLoading || (focusFirst && groups?.items.length) ? <SkeletonText paragraph lineCount={5} /> : results.isError ?
        <p role="alert">Could not load these results. <Button kind="ghost" size="sm" onClick={() => void results.refetch()}>Retry</Button></p> :
      <>
        {groups && !groupId && <div className="eg-results-title"><h2>{total} incident {total === 1 ? 'group' : 'groups'}</h2>
          <span>{groups.affected} affected {groups.affected === 1 ? 'instance' : 'instances'}</span></div>}
        {group && engine && <>
          <div className="eg-results-title">
            <h2>{group.process} · v{group.version}</h2>
            <span>{group.activity || 'Unspecified activity'} · With incidents</span>
            {diagram && <Link to={toTenantPath(withEngineContext(processesPath + '?' + diagram, engine))}>Explore process</Link>}
          </div>
          {diagramAllowed && <IncidentModel key={JSON.stringify([engine, scope, group.id, group.definitionId])}
            scope={scope} group={group} engine={engine} />}
          <div className="eg-results-title"><h2>{total} affected {total === 1 ? 'instance' : 'instances'}</h2>
            {group.oldest != null && <span>Oldest {elapsed(group.oldest, 'duration')}</span>}</div>
        </>}
        {!total && <p role="status">{groupId ? 'This group is no longer available.' : 'No results match this selection.'}</p>}
        {groups && !groupId && groups.items.map(item =>
          <button type="button" className="eg-work-row" key={item.id} onClick={() =>
            tenantNavigate(path({ group: item.id }), { state: { groupScroll: list.current?.scrollTop } })}>
            <Warning className="eg-work-warning" size={20} aria-hidden />
            <span>{item.activity || 'Unspecified activity'}<small>{item.process} · v{item.version}</small></span>
            <span>{item.affected} affected<small>{item.oldest == null ? 'Age unavailable' : 'Oldest ' + elapsed(item.oldest, 'duration')}</small></span>
            <strong>{diagramAllowed ? 'View model' : 'View instances'} <ArrowRight aria-hidden /></strong>
          </button>)}
        {rows.map((item, index) => {
          const instance = instances?.items[index]
          const age = groups?.members?.[index].oldest
          return <button type="button" className="eg-work-row" key={item.id} onClick={() => open(index)}>
            <span>{instance?.processDefinitionKey ?? group?.process ?? 'Instance'}{instance?.version ? ' · v' + instance.version : ''}
              <small>{item.id}</small></span>
            <span>{instance ? instance.state === 'SUSPENDED' ? 'Suspended' : instance.hasIncident ? 'Incident' : instance.state : age == null ? 'Age unavailable' : 'Oldest ' + elapsed(age, 'duration')}
              {instance?.startTime && <small>{new Date(instance.startTime).toLocaleString()}</small>}</span>
            <strong>{groupId && last?.groupId === groupId && last.engine === engine && last.ids[last.at] === item.id
              ? 'Resume' : 'Open'} <ArrowRight aria-hidden /></strong>
          </button>
        })}
        {total > 0 && <nav aria-label="Results pages" className="eg-results-pages">
          <span>{firstResult + 1}–{Math.min(firstResult + size, total)} of {total}</span>
          <Button size="sm" kind="ghost" disabled={page <= 1} onClick={() => tenantNavigate(path({ [pageKey]: String(page - 1) }))}>Previous page</Button>
          <Button size="sm" kind="ghost" disabled={page >= pages} onClick={() => tenantNavigate(path({ [pageKey]: String(page + 1) }))}>Next page</Button>
        </nav>}
      </>}
    </section>}
  </div>
}
