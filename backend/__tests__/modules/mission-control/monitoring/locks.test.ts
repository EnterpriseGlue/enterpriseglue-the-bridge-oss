import { describe, expect, it, vi } from 'vitest'
import { observeLocks } from '@modules/mission-control/monitoring/locks.js'

const now = Date.UTC(2026, 11, 18)
const jobs = [{id:'one'}, {id:'two'}]
const lock = {id:'one', locked:true, expiresAt:now+3600000, token:'a'.repeat(64)}
const free = {id:'two', locked:false}
const read = (rows: object[]) => async () => ({version:1, jobs:rows})

describe('Job lock evidence', () => {
  it('preserves native observations and excludes expired leases', async () => {
    const fetch = vi.fn()
    const native = (id:string, end:number) => ({id, lockOwner:'private-owner',lockExpirationTime:new Date(end).toISOString()})
    const result = await observeLocks([native('a',now+1),native('b',now)],now,fetch)
    expect(result).toEqual([{id:'a',fingerprint:expect.stringMatching(/^[a-f0-9]{64}$/)}])
    expect(fetch).not.toHaveBeenCalled()
  })
  it('accepts an explicitly empty inventory, never missing or mismatched evidence', async () => {
    expect(await observeLocks([],now,read([]))).toEqual([])
    for (const rows of [[lock], [lock,lock], [lock,{...free,id:'foreign'}], []]) {
      expect(await observeLocks(jobs,now,read(rows))).toBeNull()
    }
    for (const rows of [[{...lock,token:''},free], [{...lock,expiresAt:undefined},free], [{...free,owner:'unexpected'}]]) {
      await expect(observeLocks(jobs,now,read(rows))).rejects.toThrow()
    }
    await expect(observeLocks(jobs,now,async()=>({version:2,jobs:[]}))).rejects.toThrow()
  })
  it('tracks one lease, resets on reacquisition or a changed expiry and drops expired locks', async () => {
    const first = await observeLocks(jobs,now,read([lock,free]))
    expect(first).toHaveLength(1)
    expect(first).toEqual(await observeLocks(jobs,now+1,read([free,lock])))
    expect(JSON.stringify(first)).not.toContain(lock.token)
    for (const change of [{token:'b'.repeat(64)},{expiresAt:lock.expiresAt+1}]) {
      expect(await observeLocks(jobs,now,read([{...lock,...change},free]))).not.toEqual(first)
    }
    expect(await observeLocks(jobs,lock.expiresAt,read([lock,free]))).toEqual([])
  })
})
