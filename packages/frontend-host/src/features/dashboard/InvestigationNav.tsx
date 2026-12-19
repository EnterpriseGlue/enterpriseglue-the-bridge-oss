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
  const move = (index: number) => {
    if (disabled || !queue.ids[index]) return
    rememberInvestigation(queue.scope, queue.engine, queue.ids, index)
    tenantNavigate(instancePath(queue.engine, queue.ids[index]))
  }
  return <nav className="eg-investigation" aria-label="Incident investigation">
    <Button size="sm" kind="ghost" disabled={disabled} onClick={() => tenantNavigate('/')}>Dashboard</Button>
    {queue.ids.length > 1 && <>
      <Button size="sm" kind="ghost" disabled={disabled || at === 0} onClick={() => move(at - 1)}>Previous</Button>
      <span aria-live="polite">{at + 1} of {queue.ids.length}</span>
      <Button size="sm" kind="ghost" disabled={disabled || at === queue.ids.length - 1} onClick={() => move(at + 1)}>Next instance</Button>
    </>}
  </nav>
}
