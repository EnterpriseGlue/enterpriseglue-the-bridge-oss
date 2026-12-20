import React from 'react'
import { useQuery } from '@tanstack/react-query'
import type { LatestProjectDeploymentArtifact } from '@enterpriseglue/shared/schemas/starbase/deployment-query.js'
import { evaluateStarbaseMissionControlBridge } from '../../shared/api/bridgeAuthz'
import { fetchList } from '../../shared/api/fetchList'
import { evaluateActionSnapshot } from '../../shared/auth/guards'
import { useAuth } from '../../shared/hooks/useAuth'
import { selectLatestFileMissionControlTarget } from '../git/utils/missionControlTarget'
import { type RecentFile, validId } from './workHistory'

export function DeploymentStatus({ file, engineId, engineName, scope }: {
  file: RecentFile
  engineId: string
  engineName: string
  scope: string
}) {
  const { permissions } = useAuth()
  const decision = file.type === 'dmn'
  const allowed = !!file.contentHash && (decision || file.type === 'bpmn')
    && evaluateActionSnapshot(permissions, 'project.deployments.read', { type: 'project', id: file.projectId }).allowed
    && evaluateActionSnapshot(permissions, decision ? 'engine.runtime.decisions.read' :
      'engine.runtime.process-definitions.read', { type: 'engine', id: engineId }).allowed

  // Share one deployment read across recent files in the same project.
  const deployments = useQuery({
    queryKey: ['dashboard-deployments', scope, engineId, file.projectId],
    queryFn: () => fetchList<LatestProjectDeploymentArtifact>(
      '/starbase-api/projects/' + encodeURIComponent(file.projectId) + '/engine-deployments/latest'),
    enabled: allowed, retry: false,
  })
  const rows = allowed && deployments.isSuccess && !deployments.isFetching ? deployments.data : []
  const target = selectLatestFileMissionControlTarget(file, rows, engineId)
  const hash = rows.find(row => row.fileId === file.id && row.engineId === engineId)?.fileContentHash
  const changed = !!target && validId(target.definitionId) && !!hash && hash !== file.contentHash
  const approval = useQuery({
    queryKey: ['dashboard-deployment-access', scope, engineId, file.projectId, file.id, target?.identity, file.contentHash],
    enabled: changed, retry: false, gcTime: 0,
    queryFn: async () => {
      if (!target) return false
      const result = await evaluateStarbaseMissionControlBridge({
        projectId: file.projectId, fileId: file.id, engineId,
        kind: target.keyParam, definitionId: target.definitionId, definitionKey: target.key,
        ...(decision ? { decisionDefinitionId: target.definitionId, decisionDefinitionKey: target.key } : {}),
      })
      return result.allowed
    },
  })
  if (!changed || !approval.isSuccess || approval.isFetching || !approval.data) return null
  return <small>Changed since deployment v{target.version} · {engineName}</small>
}
