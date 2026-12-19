import React from 'react'
import { Button, Modal } from '@carbon/react'
import { ArrowRight, Compare } from '@carbon/icons-react'
import { useQueries, useQuery } from '@tanstack/react-query'
import { useLocation } from 'react-router-dom'
import type { LatestProjectDeploymentArtifact } from '@enterpriseglue/shared/schemas/starbase/deployment-query.js'
import { evaluateStarbaseMissionControlBridge } from '../../shared/api/bridgeAuthz'
import { apiClient } from '../../shared/api/client'
import { fetchList } from '../../shared/api/fetchList'
import { evaluateActionSnapshot } from '../../shared/auth/guards'
import { useAuth } from '../../shared/hooks/useAuth'
import { useTenantNavigate } from '../../shared/hooks/useTenantNavigate'
import { selectLatestFileMissionControlTarget } from '../git/utils/missionControlTarget'
import { fetchDecisionDefinitionDmnXml, fetchProcessDefinitionXml } from '../mission-control/shared/api/definitions'
import { contentHash, filePath, type RecentFile, validId } from './workHistory'

type Entry = { label: string; value: string; cell?: string }
function entries(xml: string, decision: boolean) {
  const doc = new DOMParser().parseFromString(xml, 'application/xml')
  if (doc.querySelector('parsererror')) throw new Error('Invalid definition')
  const result = new Map<string, Entry>()
  if (decision) {
    Array.from(doc.getElementsByTagNameNS('*', 'rule')).forEach((rule, index) => {
      if (!rule.id) return
      const cells = Array.from(rule.children).filter(e => ['inputEntry', 'outputEntry'].includes(e.localName))
      result.set(rule.id, { label: 'Rule ' + (index + 1), cell: cells[0]?.id,
        value: cells.map(e => e.textContent?.trim() || '–').join(' · ') })
    })
  } else {
    for (const el of Array.from(doc.querySelectorAll('[id]'))) {
      if (el.namespaceURI !== 'http://www.omg.org/spec/BPMN/20100524/MODEL' || !el.hasAttribute('name')) continue
      result.set(el.id, { label: el.localName, value: el.getAttribute('name')! })
    }
  }
  return result
}

// A bounded preview of named BPMN elements and DMN rows, not a semantic diff.
export function compareElements(before: string, after: string, decision: boolean) {
  const old = entries(before, decision)
  const current = entries(after, decision)
  return Array.from(new Set([...current.keys(), ...old.keys()])).flatMap(id => {
    const from = old.get(id), to = current.get(id)
    if (from?.value === to?.value && from?.label === to?.label) return []
    return [{ id, label: to?.label ?? from?.label, from: from?.value, to: to?.value, cell: to?.cell }]
  })
}

function latest(project: string) {
  return fetchList<LatestProjectDeploymentArtifact>('/starbase-api/projects/' + encodeURIComponent(project) + '/engine-deployments/latest')
}

export function DeploymentChanges({ files, engineId, scope }: { files: RecentFile[]; engineId: string; scope: string | null }) {
  const { permissions } = useAuth()
  const { tenantNavigate } = useTenantNavigate()
  const location = useLocation()
  const [opened, setOpened] = React.useState<string | null>()
  const candidates = files.filter(f => f.contentHash && ['bpmn', 'dmn'].includes(f.type)
    && evaluateActionSnapshot(permissions, 'project.deployments.read', { type: 'project', id: f.projectId }).allowed
    && evaluateActionSnapshot(permissions, f.type === 'dmn' ? 'engine.runtime.decisions.read' :
      'engine.runtime.process-definitions.read', { type: 'engine', id: engineId }).allowed)
  const projects = [...new Set(candidates.map(f => f.projectId))]
  const deployments = useQueries({ queries: projects.map(project => ({
    queryKey: ['dashboard-deployments', scope, engineId, project],
    enabled: !!scope, queryFn: () => latest(project), retry: false,
  })) })
  const changes = candidates.flatMap(file => {
    const query = deployments[projects.indexOf(file.projectId)]
    if (!query.isSuccess || query.isFetching) return []
    const target = selectLatestFileMissionControlTarget(file, query.data, engineId)
    const hash = query.data.find(row => row.fileId === file.id && row.engineId === engineId)?.fileContentHash
    if (!target || !validId(target.definitionId) || !hash || hash === file.contentHash) return []
    return [{ file, target }]
  })
  const back = location.state?.comparison
  const returning = opened === undefined && back?.scope === scope && back?.engineId === engineId
  const { file, target } = (returning && changes.find(c => c.file.id === back.fileId) || changes[0]) ?? {}
  const decision = target?.keyParam === 'decision'
  const key = JSON.stringify([scope, file?.id, file?.contentHash, target?.identity])
  const visible = !!file && (opened === key || (returning && file.id === back.fileId))
  const comparison = useQuery({
    queryKey: ['dashboard-compare', key], enabled: visible, retry: false, gcTime: 0,
    queryFn: async () => {
      if (!file || !target || !scope) throw new Error('Missing selection')
      const fresh = selectLatestFileMissionControlTarget(file, await latest(file.projectId), engineId)
      if (fresh?.identity !== target.identity) throw new Error('Deployment changed')
      const approval = await evaluateStarbaseMissionControlBridge({
        projectId: file.projectId, fileId: file.id, engineId,
        kind: target.keyParam, definitionId: target.definitionId, definitionKey: target.key,
        ...(decision ? { decisionDefinitionId: target.definitionId, decisionDefinitionKey: target.key } : {}),
      })
      if (!approval.allowed) throw new Error('Comparison unavailable')
      const [current, deployed] = await Promise.all([
        apiClient.get<{ id: string; projectId: string; xml: string }>('/starbase-api/files/' + encodeURIComponent(file.id)),
        decision ? fetchDecisionDefinitionDmnXml(target.definitionId, engineId)
          : fetchProcessDefinitionXml(encodeURIComponent(target.definitionId), engineId),
      ])
      if (current.id !== file.id || current.projectId !== file.projectId || !current.xml || !deployed ||
        await contentHash(current.xml) !== file.contentHash) throw new Error('File changed')
      return compareElements(deployed, current.xml, decision)
    },
  })
  if (!file || !target) return null
  const openFile = (focus?: { focusCellId?: string; focusElementId?: string }) => tenantNavigate(filePath(file.id), {
    state: { ...focus, comparison: { scope, fileId: file.id, engineId } },
  })
  return <>
    <button type="button" className="eg-work-row" onClick={() => setOpened(key)}>
      <Compare size={22} aria-hidden /><span>{file.name}<small>Changed since deployment v{target.version}</small></span>
      <strong>Compare <ArrowRight size={18} aria-hidden /></strong>
    </button>
    {visible && <Modal open passiveModal modalHeading={file.name} modalLabel={'Deployment v' + target.version + ' and current Starbase file'}
      onRequestClose={() => setOpened(null)}>
      {comparison.isFetching ? <p>Comparing versions…</p> : !comparison.isSuccess ?
        <p>Unable to verify these versions. Refresh the dashboard and try again.</p> : <>
        <p>{decision ? 'Changed decision rows' : 'Changed BPMN labels'} · {comparison.data.length}</p>
        {comparison.data.slice(0, 10).map(change => <div key={change.id} className="eg-work-change">
          <strong>{change.label}</strong>
          <span>{change.from ?? 'Added'} → {change.to ?? 'Removed'}</span>
          {change.to != null && <Button size="sm" kind="ghost" onClick={() => openFile(
            decision ? { focusCellId: change.cell } : { focusElementId: change.id },
          )}>Open in Starbase</Button>}
        </div>)}
        <Button size="sm" onClick={() => openFile()}>Open current file</Button>
      </>}
    </Modal>}
  </>
}
