import { beforeEach, describe, expect, it } from 'vitest'
import type { CurrentUserPermissions, User } from '@src/shared/types/auth'
import { elapsed, readableEngine, recentProjects, recordFile, recordProject, selectionLabel, selectionStorageKey, workRefs, workScope } from '@src/features/dashboard/workHistory'
import { advanceBrowserSessionRevision } from '@src/utils/browserSession'

const user = { id: 'member', session: { tenant: { id: 'org', slug: 'west' } } } as User
const permissions = {
  userId: 'member', tenantId: 'org', authorizationVersion: 'v1',
  engines: [{ resourceId: 'engine', runtimePermissions: [], permissions: ['engine:instance:view'] }],
  platform: [], projects: [], generatedAt: 0,
} as CurrentUserPermissions
const scope = () => workScope(user, permissions, '/t/west/')!

describe('Workspace continuation', () => {
  beforeEach(() => sessionStorage.clear())

  it('distinguishes the time a file was opened from an incident duration', () => {
    const now = Date.now()
    expect(elapsed(now)).toBe('Just now')
    expect(elapsed(now - 42 * 60_000)).toBe('42 min ago')
    expect(elapsed(now - 42 * 60_000, 'duration')).toBe('42 min')
    expect(elapsed(now - 86_400_000, 'duration')).toBe('1 day')
  })

  it('keeps only the three newest unique references and rejects unsafe or invalid storage', () => {
    for (const id of ['a', 'b', 'c', 'd', 'b', '..', '../secret', '']) recordFile(scope(), id, 'project')
    expect(workRefs(scope()).map(item => item.id)).toEqual(['b', 'd', 'c'])
    expect(Object.keys(workRefs(scope())[0]).sort()).toEqual(['id', 'opened', 'projectId'])
    sessionStorage.setItem('eg:recent:' + scope(), '{')
    expect(workRefs(scope())).toEqual([])
  })

  it('ranks visits to projects and files before new projects without trusting stored metadata', () => {
    const projects = ['a', 'b', 'c', 'd'].map((id, createdAt) => ({ id, createdAt }))
    const order = () => recentProjects(scope(), projects).map(p => p.id)
    expect(order()).toEqual(['d', 'c', 'b'])
    recordProject(scope(), 'a')
    recordFile(scope(), 'model', 'b')
    recordProject(scope(), 'a')
    recordProject(scope(), '..')
    expect(order()).toEqual(['a', 'b', 'd'])
    recordProject(scope(), 'revoked')
    expect(order()).toEqual(['a', 'b', 'd'])
    expect(recentProjects(scope(), projects.slice(1)).map(p => p.id)).toEqual(['b', 'd', 'c'])
    expect(recentProjects(null, projects).map(p => p.id)).toEqual(['d', 'c', 'b'])
    expect(projects.map(p => p.id)).toEqual(['a', 'b', 'c', 'd'])
    sessionStorage.setItem('eg:projects:' + scope(), '{')
    expect(order()).toEqual(['d', 'c', 'b'])
  })

  it('separates users, organizations, permission revisions and sessions', () => {
    recordFile(scope(), 'a', 'project')
    expect(workScope(user, permissions, '/t/east/')).toBeNull()
    expect(workScope(user, { ...permissions, userId: 'other' }, '/t/west/')).toBeNull()
    expect(workScope(user, { ...permissions, tenantId: 'other' }, '/t/west/')).toBeNull()
    expect(workRefs(workScope(user, { ...permissions, authorizationVersion: 'v2' }, '/t/west/'))).toEqual([])
    const projects = [{ id: 'project', createdAt: 1 }, { id: 'new', createdAt: 2 }]
    expect(recentProjects(scope(), projects)[0].id).toBe('project')
    advanceBrowserSessionRevision()
    expect(workRefs(scope())).toEqual([])
    expect(recentProjects(scope(), projects)[0].id).toBe('new')
  })

  it('shares history across the single-tenant root and its default alias only', () => {
    const member = { id: user.id } as User
    const local = { ...permissions, tenantId: null }
    const root = workScope(member, local, '/starbase/editor/intake')
    expect(root).toBe(workScope(member, local, '/t/default/'))
    expect(root).not.toBe(workScope(member, local, '/t/other/'))
  })

  it('checks the current engine grant before offering runtime links', () => {
    expect(readableEngine(permissions, 'engine')).toBe(true)
    expect(readableEngine(permissions, 'other')).toBe(false)
    expect(readableEngine({ ...permissions, engines: [] }, 'engine')).toBe(false)
  })

  it('uses only the current model for the last selected label or rule number', () => {
    sessionStorage.setItem(selectionStorageKey(scope(), 'model'), 'pay')
    expect(selectionLabel(scope(), 'model', 'bpmn', '<task id="pay" name="Take payment"/>')).toBe('Take payment')
    expect(selectionLabel(scope(), 'model', 'bpmn', '<task id="new" name="Other"/>')).toBeUndefined()
    const xml = '<decisionTable><input/><rule/><rule><inputEntry id="pay"/></rule></decisionTable>'
    expect(selectionLabel(scope(), 'model', 'dmn', xml)).toBe('Rule 2')
    expect(selectionLabel(scope(), 'other', 'dmn', xml)).toBeUndefined()
    expect(selectionLabel(scope(), 'model', 'dmn', '<invalid')).toBeUndefined()
  })
})
