import { useQueries } from '@tanstack/react-query'
import { apiClient } from '../../shared/api/client'
import { evaluateActionSnapshot } from '../../shared/auth/guards'
import { EnginePermission } from '../../shared/auth/permissions'
import type { CurrentUserPermissions, User } from '../../shared/types/auth'
import { permissionSnapshotMatchesSession } from '../../contexts/authSessionPermissions'
import { getBrowserSessionRevision } from '../../utils/browserSession'
import { getTenancyCapabilities } from '../../services/tenancy'
import { withEngineContext } from '../mission-control/shared/engineContext'

export function workScope(user: User | null | undefined, permissions: CurrentUserPermissions | null | undefined, path: string) {
  if (!user || !permissionSnapshotMatchesSession(user, permissions)) return null
  const tenancy = getTenancyCapabilities()
  const root = tenancy.mode === 'single' && tenancy.rootTenantAliasesEnabled ? 'default' : ''
  const route = path.match(/^\/t\/([^/]+)/)?.[1] ?? root
  if (user.session?.tenant.slug && route !== encodeURIComponent(user.session.tenant.slug)) return null
  return JSON.stringify([user.id, user.session?.tenant.id, route, permissions?.authorizationVersion, getBrowserSessionRevision()])
}

export function readableEngine(permissions: CurrentUserPermissions | null | undefined, id: string | null | undefined) {
  const entry = permissions?.engines?.find(e => e.resourceId === id)
  const action = 'engine.runtime.process-instances.read'
  if (!entry || entry.actionAvailability?.restrictions?.[action]) return false
  return evaluateActionSnapshot(permissions, action, { type: 'engine', id: entry.resourceId }).allowed ||
    Boolean(entry.runtimePermissions?.includes(EnginePermission.INSTANCE_VIEW))
}

type WorkRef = { id: string; projectId: string; opened: number }
export type RecentFile = WorkRef & { name: string; type: string; projectName?: string; contentHash?: string; selection?: string }
export const validId = (value: unknown): value is string => typeof value === 'string' && value.length > 0 &&
  value.length <= 512 && value !== '.' && value !== '..' && !/[\\/?#\u0000-\u001f]/.test(value)

// Persist routing references only. Every display resolves current file metadata
// through the authorized file read, including after move, deletion or revocation.
export function workRefs(scope: string | null): WorkRef[] {
  if (!scope) return []
  try {
    const items = JSON.parse(sessionStorage.getItem('eg:recent:' + scope) ?? '[]')
    return Array.isArray(items) ? items.filter(v => validId(v?.id) && validId(v.projectId) && Number.isFinite(v.opened)).slice(0, 3) : []
  } catch { return [] }
}

export function recordFile(scope: string | null, id: string, projectId: string) {
  if (!scope || !validId(id) || !validId(projectId)) return
  const next = [{ id, projectId, opened: Date.now() }, ...workRefs(scope).filter(f => id !== f.id)].slice(0, 3)
  try { sessionStorage.setItem('eg:recent:' + scope, JSON.stringify(next)) } catch { /* browser storage disabled */ }
}

export async function contentHash(xml: string) {
  if (!globalThis.crypto?.subtle) return undefined
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(xml))
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('')
}

export function selectionStorageKey(scope: string, id: string) {
  return 'starbase:lastSelection:' + scope + ':' + id
}

// Use the current authorized model for labels. Stored IDs can outlive a
// rename, a deleted task or a reordered decision table.
export function selectionLabel(scope: string, id: string, type: string, xml?: string) {
  if (!xml || !['bpmn', 'dmn'].includes(type)) return
  try {
    const selected = sessionStorage.getItem(selectionStorageKey(scope, id))
    if (!selected) return
    const doc = new DOMParser().parseFromString(xml, 'application/xml')
    if (doc.querySelector('parsererror')) return
    const node = doc.getElementById(selected)
    if (type === 'bpmn') return node?.getAttribute('name')?.trim() || undefined
    const rule = node?.parentElement
    if (rule?.localName !== 'rule' || !rule.parentElement) return
    const rules = Array.from(rule.parentElement.children).filter(child => child.localName === 'rule')
    return 'Rule ' + (rules.indexOf(rule) + 1)
  } catch { return undefined }
}

export function useRecentFiles(scope: string | null, permissions: CurrentUserPermissions | null | undefined) {
  const refs = workRefs(scope).filter(ref => evaluateActionSnapshot(permissions,
    'project.files.read', { type: 'project', id: ref.projectId }).allowed)
  const queries = useQueries({ queries: refs.map(ref => ({
    queryKey: ['workspace-recent', scope, ref.projectId, ref.id, ref.opened],
    queryFn: async (): Promise<RecentFile | null> => {
      const file = await apiClient.get<RecentFile & { xml?: string }>('/starbase-api/files/' + encodeURIComponent(ref.id))
      if (file.id !== ref.id || file.projectId !== ref.projectId || !file.name) return null
      return { ...ref, name: file.name, projectName: file.projectName, type: file.type,
        selection: scope ? selectionLabel(scope, ref.id, file.type, file.xml) : undefined,
        contentHash: file.xml ? await contentHash(file.xml) : undefined }
    },
    retry: false, refetchOnMount: 'always' as const, staleTime: 20_000, gcTime: 60_000,
  })) })
  return queries.flatMap(q => q.isSuccess && !q.isFetching && q.data ? [q.data] : [])
}

export function filePath(id: string) {
  return '/starbase/editor/' + encodeURIComponent(id)
}

export function instancePath(engine: string, id: string) {
  return withEngineContext('/mission-control/processes/instances/' + encodeURIComponent(id), engine)
}

// The list is a short-lived navigation aid, never permission to read an instance.
type ReturnContext = { path?: string; pageSize?: number; scrollTop?: number; groupScroll?: number; groupId?: string; offset?: number; total?: number }
export type Investigation = ReturnContext & { scope: string; engine: string; ids: string[]; at: number }
let last: Investigation | undefined
export function rememberInvestigation(scope: string, engine: string, ids: string[], at: number, context: ReturnContext = {}) {
  if (ids.length <= 50 && ids.every(validId) && ids[at]) last = { ...context, scope, engine, ids, at }
}

export function investigation(scope: string | null, permissions: CurrentUserPermissions | null | undefined) {
  return last && scope === last.scope && readableEngine(permissions, last.engine) ? last : undefined
}

export function elapsed(at: number, format: 'relative' | 'duration' = 'relative') {
  const minutes = Math.max(0, Math.floor((Date.now() - at) / 60000))
  const relative = format === 'relative'
  if (minutes < 1) return relative ? 'Just now' : '<1 min'
  const suffix = relative ? ' ago' : ''
  if (minutes < 60) return minutes + ' min' + suffix
  if (minutes < 1440) return Math.floor(minutes / 60) + ' hr' + suffix
  const days = Math.floor(minutes / 1440)
  return relative ? new Date(at).toLocaleDateString() : days + (days === 1 ? ' day' : ' days')
}
