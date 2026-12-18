import React from 'react'
import { Tab, TabList, TabPanel, TabPanels, Tabs } from '@carbon/react'
import { evaluateActionSnapshot } from '../../../shared/auth/guards'
import { AuthContext } from '../../../contexts/AuthContext'
import { useEngineSelection } from '../../../components/EngineSelector'
import { JobWorkspace } from './JobsPage'

export function ContextJobs({ children, engineId, instance, version, hidden }: {
  children: React.ReactNode; engineId?: string | null; instance?: string; version?: string | null; hidden?: boolean
}) {
  const permissions = React.useContext(AuthContext)?.permissions ?? null
  const resource = { type: 'engine' as const, id: engineId ?? null }
  const view = evaluateActionSnapshot(permissions, 'engine.runtime.jobs.read', resource)
  const definitions = evaluateActionSnapshot(permissions, 'engine.runtime.job-definitions.read', resource)
  const [active, setActive] = React.useState(false)
  if (hidden || !engineId || !view.allowed || (!instance && (!version || !definitions.allowed))) return <>{children}</>
  return <div className="jobs-context">
    <Tabs selectedIndex={active ? 1 : 0} onChange={e => setActive(e.selectedIndex === 1)}>
      <TabList aria-label={instance ? 'Instance views' : 'Process version views'}>
        <Tab>{instance ? 'Activity details' : 'Process instances'}</Tab>
        <Tab>{instance ? 'Jobs' : 'Job definitions'}</Tab>
      </TabList>
      <TabPanels>
        <TabPanel>{children}</TabPanel>
        <TabPanel>{active && <SelectedJobs engineId={engineId} instance={instance} version={version || undefined} />}</TabPanel>
      </TabPanels>
    </Tabs>
  </div>
}

function SelectedJobs({engineId, instance, version}: {engineId: string; instance?: string; version?: string}) {
  const { engines, scope, selectedEngineId } = useEngineSelection()
  const engine = engines.find(e => e.id === engineId)
  if (!engine || engine.id !== selectedEngineId) return null
  return <JobWorkspace embedded key={[scope, engine.id, instance, version].join(':')}
    scope={scope} engineId={engine.id} name={engine.name} instance={instance} version={version} />
}
