import React from 'react'
import { Button } from '@carbon/react'
import { useLocation } from 'react-router-dom'
import { AuthContext } from '../../contexts/AuthContext'
import { useTenantNavigate } from '../../shared/hooks/useTenantNavigate'
import { instancePath, investigation, rememberInvestigation, workScope } from './workHistory'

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
  const move = (index: number) => {
    if (disabled || offset + index < 0 || offset + index >= total) return
    if (!queue.ids[index]) {
      if (!queue.path || !queue.pageSize) return
      const [base, search] = queue.path.split('?')
      const params = new URLSearchParams(search)
      params.set(queue.groupId ? 'members' : 'page', String(1 + Math.floor((offset + index) / queue.pageSize)))
      tenantNavigate(base + '?' + params, { state: {
        openEdge: index < 0 ? 'last' : 'first', groupScroll: queue.groupScroll, sourceScope: scope,
      } })
      return
    }
    rememberInvestigation(queue.scope, queue.engine, queue.ids, index, queue)
    tenantNavigate(instancePath(queue.engine, queue.ids[index]))
  }
  return <nav className="eg-investigation" aria-label="Incident investigation">
    <Button size="sm" kind="ghost" disabled={disabled} onClick={() => tenantNavigate('/')}>Dashboard</Button>
    {queue.path && <Button size="sm" kind="ghost" disabled={disabled} onClick={() => tenantNavigate(queue.path!, { state: { scrollTop: queue.scrollTop, groupScroll: queue.groupScroll } })}>
      {queue.groupId ? 'Back to group' : 'Back to results'}
    </Button>}
    {total > 1 && <>
      <Button size="sm" kind="ghost" disabled={disabled || offset + at === 0} onClick={() => move(at - 1)}>Previous</Button>
      <span aria-live="polite">{offset + at + 1} of {total}</span>
      <Button size="sm" kind="ghost" disabled={disabled || offset + at === total - 1} onClick={() => move(at + 1)}>Next instance</Button>
    </>}
  </nav>
}
