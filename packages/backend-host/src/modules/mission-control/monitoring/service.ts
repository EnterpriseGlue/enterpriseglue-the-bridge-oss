import { randomUUID } from 'node:crypto'
import { In, Like } from 'typeorm'
import { getDataSource } from '@enterpriseglue/shared/db/data-source.js'
import { Engine } from '@enterpriseglue/shared/infrastructure/persistence/entities/Engine.js'
import { EngineHealth } from '@enterpriseglue/shared/infrastructure/persistence/entities/EngineHealth.js'
import { AuditLog } from '@enterpriseglue/shared/infrastructure/persistence/entities/AuditLog.js'
import { Notification } from '@enterpriseglue/shared/infrastructure/persistence/entities/Notification.js'
import { Errors } from '@enterpriseglue/shared/middleware/errorHandler.js'
import {
  intervalMs, staleMs, sampleDay, MonitoringResponse, type Acknowledgment,
} from '@enterpriseglue/shared/schemas/mission-control/monitoring.js'
import { digest } from '../shared/operation-receipts.js'
import { collect } from './collect.js'
import { evaluate, initial, RecordData, type State } from './state.js'

// Each diagnostic row is bounded independently. The summary row is the
// compare-and-swap token for the entire snapshot across worker replicas.
const status = 'monitoring-v1'
const conflict = () => Errors.conflict('Monitoring changed. Refresh and review the current alert.')
const binding = (e: Engine) => digest([status, e.tenantId, e.id, e.type, e.baseUrl, e.connectionMode, e.createdAt])
export function eligible(e: Engine) {
  return !!e.tenantId && !!e.baseUrl && e.tenancyMode === 'dedicated' && e.runtimeAccessScope === 'engine_wide'
    && e.tenantResolutionStatus === 'ready' && (!e.lifecycleStatus || e.lifecycleStatus === 'active')
    && (!e.type || e.type === 'camunda7' || e.type === 'operaton')
}

async function load(e: Engine) {
  if (!eligible(e)) throw Errors.forbidden('Monitoring requires an active dedicated engine.')
  const db = await getDataSource()
  const prefix = binding(e)
  const rows = await db.getRepository(EngineHealth).findBy({engineId:e.id, status, id: Like(prefix + '-%')})
  const state = initial()
  let version = 0
  for (const row of rows) {
    if (!row.id.startsWith(prefix + '-')) continue
    const record = RecordData.parse(JSON.parse(row.message!))
    if (record.kind === 'summary') {
      state.summary = record.value
      version = row.updatedAt!
    } else if (record.kind === 'alert') state.alerts.push(record.value)
    else if (record.kind === 'day') state.daily.push(record.value)
    else state.candidates.push(record.value)
  }
  state.daily.sort((a,b) => a.at - b.at)
  return {state, version, rows, prefix}
}

type Snapshot = Awaited<ReturnType<typeof load>>
function present(e: Engine, snapshot: Snapshot, now: number) {
  const {state, prefix, version} = snapshot
  return MonitoringResponse.parse({
    engineId:e.id, revision:digest([prefix, version]), ...state.summary, daily:state.daily,
    stale: now - state.summary.checked >= staleMs || now < state.summary.checked,
    alerts:state.alerts.sort((a,b) => b.first-a.first || a.id.localeCompare(b.id)),
  })
}

async function save(e: Engine, previous: Snapshot, next: State, now: number, actor?: string) {
  const {prefix, version, rows} = previous
  const db = await getDataSource()
  const updatedAt = Math.max(version + 1, now)
  const summaryId = prefix + '-summary'
  const common = {engineId: e.id, status}
  const stored = new Map(rows.map(row => [row.id, row.message]))
  const changes = [
    ...next.daily.map(value => ({key:'day-'+sampleDay(value.at), kind:'day', value})),
    ...next.alerts.map(value => ({key:'alert-'+value.id, kind:'alert', value})),
    ...next.candidates.map(value => ({key:digest([value.kind, value.target]), kind:'candidate', value})),
  ]
  await db.transaction(async manager => {
    const engine = await manager.getRepository(Engine).findOneBy({id:e.id, tenantId:e.tenantId!})
    if (!engine || !eligible(engine) || binding(engine) !== prefix) throw conflict()
    const repo = manager.getRepository(EngineHealth)
    const fields = {updatedAt, checkedAt:next.summary.checked}
    const summary = {...fields, message:JSON.stringify({kind:'summary', value:next.summary})}
    if (version) {
      const result = await repo.update({...common, id:summaryId, updatedAt:version}, summary)
      if (result.affected !== 1) throw conflict()
    } else {
      await repo.insert({...common, ...summary, id:summaryId, createdAt:now})
    }
    stored.delete(summaryId)
    for (const {key, kind, value} of changes) {
      const id = prefix+'-'+key
      const message = JSON.stringify({kind, value})
      if (stored.has(id)) {
        if (stored.get(id) !== message) await repo.update({...common, id}, {...fields, message})
        stored.delete(id)
      } else await repo.insert({...common, ...fields, id, message, createdAt:now})
    }
    const expired = [...stored.keys()]
    while (expired.length) await repo.delete({...common, id:In(expired.splice(0,200))})
    const byId = new Map(previous.state.alerts.map(a => [a.id,a]))
    let reminders = 0
    for (const alert of next.alerts) {
      const prior = byId.get(alert.id)
      if (alert.notified !== prior?.notified) reminders++
      const event = !prior ? 'opened' : alert.recovered && !prior.recovered ? 'recovered'
        : alert.acknowledgment && !prior.acknowledgment ? 'acknowledged' : null
      if (event) await manager.getRepository(AuditLog).insert({
        id:randomUUID(), tenantId:engine.tenantId, userId:actor ?? null, createdAt:now,
        action:'mission-control.monitoring.'+event, resourceType:'engine', resourceId:e.id,
        details:JSON.stringify({alertId:alert.id, rule:alert.rule, targetHash:digest(alert.target)}),
      })
    }
    if (reminders && engine.ownerId) await manager.getRepository(Notification).insert({
      id:randomUUID(), userId:engine.ownerId, tenantId:engine.tenantId, createdAt:now,
      state:'warning', title:'Mission Control needs review',
      subtitle:'Open Monitoring to review active alerts for your engines.',
    })
  })
  return present(e, {...previous,state:next,version:updatedAt}, now)
}

export async function monitor(e: Engine, now = Date.now()) {
  const previous = await load(e)
  if (previous.version > 0 && now - previous.state.summary.checked < intervalMs) return present(e,previous,now)
  const daily = previous.state.daily[previous.state.daily.length - 1]
  const evidence = await collect(e, now, !daily || sampleDay(daily.at) !== sampleDay(now))
  const next = evaluate(previous.state, evidence, now)
  try { return await save(e,previous,next,now) }
  catch (error) {
    // A concurrent observer or acknowledgement won. Never replay a write.
    const current = await load(e)
    if (current.version > previous.version) return present(e,current,now)
    throw error
  }
}

export async function acknowledge(e: Engine, input: Acknowledgment, user: string, now = Date.now()) {
  const snapshot = await load(e)
  const current = present(e,snapshot,now)
  const alert = current.alerts.find(a => a.id === input.alertId)
  if (current.stale || !alert || alert.recovered || alert.acknowledgment || current.unknown.includes(alert.rule)
    || input.engineId !== e.id || current.revision !== input.revision || !input.confirmed) throw conflict()
  const note = input.reason.replace(/(?:bearer\s+|(?:password|token|secret|key)\s*[:=]\s*)\S+/gi,'[redacted]')
  const alerts = current.alerts.map(a => a.id === alert.id ? {...a, acknowledgment:{at:now,user,note}} : a)
  return save(e,snapshot,{...snapshot.state, alerts},now,user)
}
