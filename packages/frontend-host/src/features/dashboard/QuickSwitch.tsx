import React from 'react'
import { useLocation } from 'react-router-dom'
import { HeaderGlobalAction, Modal } from '@carbon/react'
import { ArrowRight, Switcher } from '@carbon/icons-react'
import { useAuth } from '../../shared/hooks/useAuth'
import { useTenantNavigate } from '../../shared/hooks/useTenantNavigate'
import { hasMissionControlUiAccess, hasStarbaseUiAccess } from '../../shared/auth/permissions'
import { canReadDashboard } from './dashboardQueries'
import { filePath, instancePath, investigation, useRecentFiles, workScope } from './workHistory'

export function QuickSwitch() {
  const { user, permissions } = useAuth()
  const { pathname } = useLocation()
  const { tenantNavigate, effectivePathname } = useTenantNavigate()
  const scope = workScope(user, permissions, pathname)
  const [active, setActive] = React.useState<string | null>(null)
  const enabled = !!scope && canReadDashboard(permissions) &&
    (hasStarbaseUiAccess(permissions) || hasMissionControlUiAccess(permissions))
  const open = enabled && active === scope
  const files = useRecentFiles(open ? scope : null, permissions)
  const last = investigation(scope, permissions)
  React.useEffect(() => {
    if (!enabled) return
    function key(event: KeyboardEvent) {
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== 'k') return
      if (event.defaultPrevented || event.repeat) return
      // Carbon keeps inactive dialogs mounted and hides them with CSS.
      if (!open && Array.from(document.querySelectorAll('[aria-modal="true"]')).some(dialog =>
        dialog.getClientRects().length > 0 && getComputedStyle(dialog).visibility === 'visible' &&
        !dialog.closest('[aria-hidden="true"], .cds--modal:not(.is-visible)'))) return
      event.preventDefault()
      setActive(open ? null : scope)
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [scope, enabled, open])
  React.useEffect(() => setActive(null), [scope, pathname])
  if (!enabled) return null
  const links = [
    ...(last ? [{ path: instancePath(last.engine, last.ids[last.at]), name: 'Return to investigation', detail: 'Instance ' + last.ids[last.at] }] : []),
    ...files.map(file => ({ path: filePath(file.id), name: file.name, detail: file.projectName || file.type.toUpperCase() })),
    ...(effectivePathname === '/' ? [] : [{ path: '/', name: 'Dashboard', detail: 'Workspace' }]),
    ...(hasStarbaseUiAccess(permissions) ? [{ path: '/starbase', name: 'Projects', detail: 'Starbase' }] : []),
    ...(hasMissionControlUiAccess(permissions) ? [{ path: '/mission-control/processes', name: 'Processes', detail: 'Mission Control' }] : []),
  ].filter(link => link.path !== effectivePathname)
  return <>
    <HeaderGlobalAction aria-label="Quick switch (Ctrl or ⌘ K)" aria-keyshortcuts="Control+k Meta+k" onClick={() => setActive(scope)}>
      <Switcher size={20} />
    </HeaderGlobalAction>
    {open && <Modal open passiveModal size="sm" modalHeading="Quick switch" selectorPrimaryFocus=".eg-switch-list button"
      onRequestClose={() => setActive(null)}>
      <div className="eg-switch-list" onKeyDown={event => {
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
        event.preventDefault()
        const buttons = Array.from(event.currentTarget.querySelectorAll('button'))
        const index = buttons.indexOf(document.activeElement as HTMLButtonElement)
        buttons[(index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length]?.focus()
      }}>
        {links.map(link => <button className="eg-work-row" type="button" key={link.path} onClick={() => {
          setActive(null)
          tenantNavigate(link.path, { state: { resumeWork: true } })
        }}><span>{link.name}<small>{link.detail}</small></span><ArrowRight aria-hidden /></button>)}
      </div>
    </Modal>}
  </>
}
