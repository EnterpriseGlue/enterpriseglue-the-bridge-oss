import React from 'react'
import { PROCESS_INSTANCE_PAGE_SIZE as size } from '@enterpriseglue/shared/schemas/mission-control/process.js'
import type { useProcessesData } from '../mission-control/processes-overview/hooks/useProcessesData'
import { withEngineContext } from '../mission-control/shared/engineContext'
import { processesPath } from './engineActivity'
import { Button } from '@carbon/react'
import { useLocation } from 'react-router-dom'
import { AuthContext } from '../../contexts/AuthContext'
import { useTenantNavigate } from '../../shared/hooks/useTenantNavigate'
import { instancePath, investigation, rememberInvestigation, workScope } from './workHistory'

// Reuse the overview's authorized page. Never open an adjacent instance if
// the filters, selected engine or signed-in scope changed while away.
export function useInvestigationLinks(engine: string | null | undefined, data: ReturnType<typeof useProcessesData>) {
  const auth = React.useContext(AuthContext)
  const { pathname, state, key } = useLocation()
  const { tenantNavigate } = useTenantNavigate()
  const scope = workScope(auth?.user, auth?.permissions, pathname)
  const { page, setPage, total, filterKey, instQ } = data
  const handled = React.useRef<string | null>(null)
  const remember = (id: string) => {
    if (!scope || !engine || !instQ.data) return
    const ids = instQ.data.map(row => row.id)
    rememberInvestigation(scope, engine, ids, ids.indexOf(id), { filterKey, offset: (page - 1) * size, total })
  }
  React.useEffect(() => {
    const target = state?.investigationIndex
    if (!Number.isSafeInteger(target) || target < 0 || !engine || handled.current === key) return
    const queue = investigation(scope, auth?.permissions)
    if (!queue || engine !== queue.engine || queue.filterKey !== filterKey || target >= (queue.total ?? 0)) return
    const targetPage = Math.floor(target / size) + 1
    if (page !== targetPage) {
      if (total !== undefined && target >= total) { handled.current = key; return }
      setPage(targetPage)
      return
    }
    if (instQ.isFetching || !instQ.isSuccess || instQ.isPlaceholderData) return
    handled.current = key
    const row = instQ.data?.[target % size]
    if (state.openInstance && row) {
      remember(row.id)
      tenantNavigate(instancePath(engine, row.id), { replace: true })
    }
  })
  return remember
}

export function InvestigationNav({ engine, id, disabled }: { engine?: string | null; id: string; disabled: boolean }) {
  const auth = React.useContext(AuthContext)
  const { pathname } = useLocation()
  const { tenantNavigate } = useTenantNavigate()
  const scope = workScope(auth?.user, auth?.permissions, pathname)
  const queue = investigation(scope, auth?.permissions)
  if (!queue || queue.engine !== engine || !scope) return null
  const at = queue.ids.indexOf(id)
  if (at < 0) return null
  const offset = queue.offset ?? 0
  const total = queue.total ?? queue.ids.length
  const overview = (index: number, openInstance: boolean) => {
    tenantNavigate(withEngineContext(processesPath, queue.engine), { state: { investigationIndex: index, openInstance } })
  }
  const move = (index: number) => {
    if (disabled || offset + index < 0 || offset + index >= total) return
    if (!queue.ids[index]) return overview(offset + index, true)
    rememberInvestigation(queue.scope, queue.engine, queue.ids, index, queue)
    tenantNavigate(instancePath(queue.engine, queue.ids[index]))
  }
  return <nav className="eg-investigation" aria-label="Incident investigation">
    <Button size="sm" kind="ghost" disabled={disabled} onClick={() => tenantNavigate('/')}>Dashboard</Button>
    <Button size="sm" kind="ghost" disabled={disabled} onClick={() => overview(offset + at, false)}>
      Back to processes
    </Button>
    {total > 1 && <>
      <Button size="sm" kind="ghost" disabled={disabled || offset + at === 0} onClick={() => move(at - 1)}>Previous</Button>
      <span aria-live="polite">{offset + at + 1} of {total}</span>
      <Button size="sm" kind="ghost" disabled={disabled || offset + at === total - 1} onClick={() => move(at + 1)}>Next instance</Button>
    </>}
  </nav>
}
