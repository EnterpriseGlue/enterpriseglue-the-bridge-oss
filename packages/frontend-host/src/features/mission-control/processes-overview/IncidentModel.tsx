import React from 'react'
import { useQuery } from '@tanstack/react-query'
import { Button, SkeletonText } from '@carbon/react'
import type { IncidentGroupPage } from '@enterpriseglue/shared/schemas/mission-control/process.js'
import type { ViewerApi } from '../../shared/components/viewer/viewerTypes'
import { createCountBadge, getBadgePosition, hasBpmnDiagramLayout } from '../../shared/components/viewer/viewerUtils'
import { fetchProcessDefinitionXml } from '../shared/api/definitions'

const Viewer = React.lazy(() => import('../../shared/components/Viewer'))

// Bind to the exact deployment returned by the authorized group. A key and
// version alone can identify different diagrams on a shared engine.
export function IncidentModel({ engine, group, scope }: {
  engine: string; group: IncidentGroupPage['items'][number]; scope: string | null
}) {
  const [viewer, setViewer] = React.useState<ViewerApi | null>(null)
  const [revision, setRevision] = React.useState(0)
  const [missing, setMissing] = React.useState(false)
  const onImport = React.useCallback(() => setRevision(value => value + 1), [])
  const xml = useQuery({
    queryKey: ['incident-model', scope, engine, group.definitionId],
    queryFn: () => fetchProcessDefinitionXml(encodeURIComponent(group.definitionId), engine),
    enabled: Boolean(scope && group.definitionId), staleTime: 300_000, retry: false,
  })

  React.useEffect(() => {
    const container = viewer?.getContainerRef().current
    if (!viewer || !container || typeof ResizeObserver === 'undefined') return
    // Keep the selected activity visible after a mobile rotation or sidebar resize.
    // Do not reset an operator's zoom when only the incident count changes.
    let width = container.clientWidth
    const observer = new ResizeObserver(() => {
      if (container.clientWidth && container.clientWidth !== width) {
        width = container.clientWidth
        viewer.fitViewport()
      }
    })
    observer.observe(container)
    return () => observer.disconnect()
  }, [viewer])

  React.useEffect(() => {
    if (!viewer || !revision) return
    // Diagram coordinates are independent of screen pixels. Center the model
    // on the actual viewport and allow room for the controls at its right edge.
    const { canvas, container } = viewer.getInternals()
    canvas.zoom('fit-viewport', 'auto')
    canvas.zoom(canvas.zoom() * (container.clientWidth < 480 ? 0.78 : 0.92))
  }, [viewer, revision])

  React.useEffect(() => {
    if (!viewer || !revision || !group.activity) return
    const id = group.activity
    const element = viewer.getInternals().elementRegistry.get(id)
    setMissing(!element)
    if (!element) return
    viewer.selectElement(id)
    viewer.addBadge(id, createCountBadge(group.affected, 'incidents'), getBadgePosition('incidents'))
    return () => viewer.clearBadges()
  }, [viewer, revision, group.activity, group.affected])

  const loading = <div aria-busy="true" aria-label="Loading process model"><SkeletonText paragraph lineCount={4} /></div>
  if (xml.isLoading) return loading
  if (xml.isError || !xml.data || !hasBpmnDiagramLayout(xml.data)) return <div role="status">
    The deployed diagram is unavailable. Affected instances are listed below.
    {xml.isError && <Button size="sm" kind="ghost" onClick={() => void xml.refetch()}>Retry diagram</Button>}
  </div>
  return <>
    <div className="eg-incident-model" role="region" aria-label="Deployed process model">
      <React.Suspense fallback={loading}>
        <Viewer xml={xml.data} onReady={setViewer} onDiagramReset={onImport} selectedElementId={group.activity ?? null} />
      </React.Suspense>
    </div>
    {missing && <p role="status">This activity has no visible shape in the deployed model.</p>}
  </>
}
