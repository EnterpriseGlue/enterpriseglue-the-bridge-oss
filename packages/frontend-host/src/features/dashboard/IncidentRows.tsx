import React from 'react'
import { ArrowRight, Warning } from '@carbon/icons-react'
import { useTenantNavigate } from '../../shared/hooks/useTenantNavigate'
import { useGuardedEngineTask } from '../mission-control/shared/engineContext'
import { openProcesses, singleIncidentPath, type IncidentGroup } from './engineActivity'
import { elapsed } from './workHistory'

export function IncidentRows({ engineId, groups, diagramAllowed }: {
  engineId: string
  groups: IncidentGroup[]
  diagramAllowed: boolean
}) {
  const { tenantNavigate } = useTenantNavigate()
  const run = useGuardedEngineTask(engineId)
  const [opening, setOpening] = React.useState<string>()

  function open(group: IncidentGroup) {
    const overview = () => openProcesses(tenantNavigate, engineId, 'incidents', { group: diagramAllowed ? group : undefined })
    if (!diagramAllowed || group.affected !== 1) return overview()
    setOpening(group.id)
    void run(id => singleIncidentPath(id, group), {
      onSuccess: path => path ? tenantNavigate(path) : overview(),
      onError: overview,
    }).finally(() => setOpening(undefined))
  }

  return <>{groups.map(group => {
    const definition = group.process + ' v' + group.version
    const action = !diagramAllowed ? 'View instances' : group.affected === 1 ? 'View instance' : 'View model'
    return <button key={group.id} className="eg-work-row" type="button" onClick={() => open(group)}
      disabled={opening !== undefined}>
      <Warning size={22} aria-hidden className="eg-work-warning" />
      <span>{group.activity || definition}
        <small>{group.affected} affected {group.affected === 1 ? 'instance' : 'instances'}
          {group.oldest != null && <> · <span>Oldest {elapsed(group.oldest, 'duration')}</span></>}
          {group.activity && <> · {definition}</>}
        </small></span>
      <strong aria-busy={opening === group.id}>{opening === group.id ? 'Opening…' : action} <ArrowRight size={18} aria-hidden /></strong>
    </button>
  })}</>
}
