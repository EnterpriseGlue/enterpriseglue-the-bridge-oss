import { beforeEach, describe, expect, it } from 'vitest'
import type { CurrentUserPermissions, User } from '@src/shared/types/auth'
import { compareElements } from '@src/features/dashboard/DeploymentChanges'
import { elapsed, investigation, recordFile, rememberInvestigation, selectionLabel, selectionStorageKey, workRefs, workScope } from '@src/features/dashboard/workHistory'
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

  it('separates users, organizations, permission revisions and sessions', () => {
    recordFile(scope(), 'a', 'project')
    expect(workScope(user, permissions, '/t/east/')).toBeNull()
    expect(workScope(user, { ...permissions, userId: 'other' }, '/t/west/')).toBeNull()
    expect(workScope(user, { ...permissions, tenantId: 'other' }, '/t/west/')).toBeNull()
    expect(workRefs(workScope(user, { ...permissions, authorizationVersion: 'v2' }, '/t/west/'))).toEqual([])
    advanceBrowserSessionRevision()
    expect(workRefs(scope())).toEqual([])
  })

  it('shares history across the single-tenant root and its default alias only', () => {
    const member = { id: user.id } as User
    const local = { ...permissions, tenantId: null }
    const root = workScope(member, local, '/starbase/editor/intake')
    expect(root).toBe(workScope(member, local, '/t/default/'))
    expect(root).not.toBe(workScope(member, local, '/t/other/'))
  })

  it('does not offer an investigation after its engine grant or session changes', () => {
    rememberInvestigation(scope(), 'engine', ['one', 'two'], 1)
    expect(investigation(scope(), permissions)?.at).toBe(1)
    expect(investigation(scope(), { ...permissions, engines: [] })).toBeUndefined()
    advanceBrowserSessionRevision()
    expect(investigation(scope(), permissions)).toBeUndefined()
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

  it('previews changed labels and navigable decision rows by stable element id', () => {
    const bpmn = '<task xmlns="http://www.omg.org/spec/BPMN/20100524/MODEL" id="task" name="Review" />'
    expect(compareElements(bpmn, bpmn.replace('Review', 'Confirm'), false)).toEqual([
      expect.objectContaining({ id: 'task', from: 'Review', to: 'Confirm' }),
    ])
    const dmn = '<rule id="row"><inputEntry id="cell"><text>10</text></inputEntry></rule>'
    expect(compareElements(dmn, dmn.replace('10', '20'), true)).toEqual([
      expect.objectContaining({ id: 'row', from: '10', to: '20', cell: 'cell' }),
    ])
    expect(() => compareElements(dmn, '<bad', true)).toThrow('Invalid definition')
  })
})
