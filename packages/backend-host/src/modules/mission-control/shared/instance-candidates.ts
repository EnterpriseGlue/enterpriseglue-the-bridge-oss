import type { InstanceFilters, ProcessInstance } from '@enterpriseglue/shared/schemas/mission-control/process.js'
import { AppError } from '@enterpriseglue/shared/middleware/errorHandler.js'
import { isCanceledProcessInstance } from './mission-control-service.js'
import { hasRuntime, owns, predicates, RequestBudget, RUNTIME, type BrowseContext, type Partition } from './instance-scope.js'

export interface HistoryRow {
  id: string
  processDefinitionId: string
  processDefinitionKey: string
  processDefinitionVersion?: number
  processDefinitionName?: string | null
  tenantId?: string | null
  startTime: string
  endTime?: string | null
  state?: string | null
  businessKey?: string | null
  deleteReason?: string | null
  superProcessInstanceId?: string | null
  rootProcessInstanceId?: string | null
}

interface RuntimeRow {
  id: string
  definitionId: string
  tenantId?: string | null
  suspended: boolean
  businessKey?: string | null
}

async function liveCandidates(budget: RequestBudget, f: InstanceFilters, part: Partition, live: HistoryRow[]) {
  const result = new Map<string, { row: RuntimeRow, incident: boolean, atActivity?: boolean }>()
  if (!live.length) return result
  const filter = { ...predicates(f, part, false), processInstanceIds: live.map(h => h.id) }
  const [runtime, incidents] = await Promise.all([
    budget.rows<RuntimeRow>(RUNTIME, { ...filter, ...(f.activityId && { activityIdIn: [f.activityId] }) }, live.length),
    budget.rows<RuntimeRow>(RUNTIME, { ...filter, withIncident: true }, live.length),
  ])
  for (const row of runtime) result.set(row.id, { row, incident: false })
  for (const row of incidents) result.set(row.id, { row, incident: true, atActivity: result.has(row.id) })
  return result
}

export function visibleMatch(f: InstanceFilters, row: ProcessInstance) {
  const search = f.search?.trim().toLowerCase()
  return !search || [row.id, row.processDefinitionName, row.processDefinitionKey, row.businessKey, row.superProcessInstanceId]
    .some(value => typeof value === 'string' && value.toLowerCase().includes(search))
}

// Classify only the bounded candidate batch. History supplies the ordering,
// runtime supplies current membership. Keep missing-state legacy completions.
export async function visibleCandidates(ctx: BrowseContext, budget: RequestBudget, part: Partition, f: InstanceFilters, raw: HistoryRow[]) {
  const allowed = raw.filter(h => owns(part, f, h.processDefinitionKey, h.processDefinitionId, h.tenantId) &&
    (!f.superProcessInstanceId || h.superProcessInstanceId === f.superProcessInstanceId))
  const live = await liveCandidates(budget, f, part, hasRuntime(f) ? allowed.filter(h => !h.endTime) : [])
  const candidates: ProcessInstance[] = []
  for (const h of allowed) {
    const current = live.get(h.id)
    const canceled = isCanceledProcessInstance(h)
    if (h.endTime) {
      if (!(canceled ? f.canceled : f.completed)) continue
    } else {
      if (!current || current.row.definitionId !== h.processDefinitionId ||
        (current.row.tenantId ?? null) !== (h.tenantId ?? null)) continue
      if (f.activityId && current.incident) {
        const matches = await budget.get<{ processInstanceId: string, activityId: string }[]>('/incident',
          { processInstanceId: h.id, activityId: f.activityId, maxResults: 1 })
        current.incident = matches.some(i => i.processInstanceId === h.id && i.activityId === f.activityId)
        if (!current.incident && !current.atActivity) continue
      }
      if (!(current.incident ? f.withIncidents : current.row.suspended ? f.suspended : f.active)) continue
    }
    const compound = /^(.+):([1-9][0-9]*):[^:]+$/.exec(h.processDefinitionId)
    if (!h.processDefinitionKey || !h.processDefinitionId || (compound && compound[1] !== h.processDefinitionKey)) {
      throw new AppError('invalid_lineage', 'Invalid process definition identity', 502)
    }
    candidates.push({
      id: h.id, processDefinitionKey: h.processDefinitionKey,
      version: h.processDefinitionVersion ?? (compound ? Number(compound[2]) : undefined),
      ...(f.search && h.processDefinitionName && { processDefinitionName: h.processDefinitionName }),
      tenantId: h.tenantId ?? null, businessKey: current ? current.row.businessKey : h.businessKey,
      startTime: h.startTime, endTime: h.endTime ?? null,
      superProcessInstanceId: h.superProcessInstanceId ?? null, rootProcessInstanceId: h.rootProcessInstanceId ?? null,
      state: current ? current.row.suspended ? 'SUSPENDED' : 'ACTIVE' : canceled ? 'CANCELED' : 'COMPLETED',
      ...(current && { hasIncident: current.incident }),
    })
  }
  const visible = await ctx.redact(candidates)
  return new Map(visible.filter(r => visibleMatch(f, r)).map(r => [r.id, r]))
}

export async function endedAtNode(budget: RequestBudget, row: ProcessInstance, activityId: string) {
  const canceled = row.state === 'CANCELED'
  const activities = await budget.rows<{ processInstanceId: string, activityId: string, activityType: string, endTime: string, canceled: boolean }>(
    '/history/activity-instance', { activityId, processInstanceId: row.id, ...(canceled ? { canceled: true } : { finished: true }) }, 100)
  if (activities.length === 100) throw new AppError('browse_budget', 'Narrow the activity filters', 422)
  return activities.some(a => a.activityId === activityId && a.processInstanceId === row.id &&
    (canceled ? a.canceled : a.activityType?.toLowerCase().includes('endevent') && Math.abs(Date.parse(a.endTime) - Date.parse(row.endTime!)) <= 1000))
}
