import { describe, expect, it } from 'vitest'
import { consecutive, dayMs, intervalMs } from '@enterpriseglue/shared/schemas/mission-control/monitoring.js'
import { initial, evaluate, type Evidence } from '@modules/mission-control/monitoring/state.js'

const now = Date.UTC(2026,11,18,8)
const observation: Evidence = {
  failed:[], retries:[], batches:[], incidents:0, locks:[], orphans:[],
  window:{enabled:true,start:null,end:null}, removals:{process:0,decision:0,batch:0},
}
const failed = {...observation,retries:['one']}
describe('Monitoring with a controlled clock',()=>{
  it('groups repeated failures, limits reminders and pauses only the acknowledged occurrence',()=>{
    let state=evaluate(initial(),failed,now)
    const id=state.alerts[0].id
    for(let i=1;i<6;i++)state=evaluate(state,failed,now+i*intervalMs)
    expect(state.alerts).toHaveLength(1)
    expect(state.alerts[0]).toMatchObject({id,notifications:1,observations:6})
    state=evaluate(state,failed,now+6*intervalMs)
    expect(state.alerts[0].notifications).toBe(2)
    state.alerts[0].acknowledgment={user:'operator',note:'Checking',at:now+6*intervalMs}
    state=evaluate(state,{...failed,retries:['one','two']},now+12*intervalMs)
    expect(state.alerts.map(a=>a.notifications)).toEqual([2,1])
  })
  it('requires two consecutive fresh successes, then creates a distinct recurrence',()=>{
    let state=evaluate(initial(),failed,now)
    const id=state.alerts[0].id
    state=evaluate(state,observation,now+intervalMs)
    state=evaluate(state,{...observation,retries:null},now+2*intervalMs)
    expect(state.summary.unknown).toContain('retry')
    expect(state.alerts[0].clearChecks).toBe(0)
    state=evaluate(state,observation,now+3*intervalMs)
    state=evaluate(state,observation,now+5*intervalMs)
    expect(state.alerts[0].recovered).toBeUndefined()
    state=evaluate(state,observation,now+6*intervalMs)
    expect(state.alerts[0].recovered).toBe(now+6*intervalMs)
    state=evaluate(state,failed,now+7*intervalMs)
    expect(state.alerts[1].id).not.toBe(id)
    expect(evaluate(state,failed,now+31*dayMs).alerts).toHaveLength(1)
  })
  it('needs stable lock evidence and repeated missing execution references',()=>{
    let state=initial()
    const suspect={...observation,locks:[{id:'j',fingerprint:'a'}],orphans:[{id:'j',fingerprint:'x'}]}
    for(let i=0;i<6;i++) {
      state=evaluate(state,suspect,now+i*intervalMs)
      expect(state.alerts.map(a=>a.rule)).toEqual(i<2?[]:['orphan'])
    }
    expect(evaluate(state,suspect,now+6*intervalMs).alerts.map(a=>a.rule)).toContain('lock')
    expect(evaluate(state,{...suspect,locks:[{id:'j',fingerprint:'b'}]},now+6*intervalMs).alerts.map(a=>a.rule)).not.toContain('lock')
    const missing=evaluate(state,{...observation,locks:null,orphans:null},now+6*intervalMs)
    expect(missing.candidates).toEqual([])
    expect(missing.alerts[0].clearChecks).toBe(0)
  })
  it('keeps lock and orphan occurrences open while rebuilding evidence after a gap',()=>{
    const suspect={...observation,locks:[{id:'j',fingerprint:'l'}],orphans:[{id:'j',fingerprint:'e'}]}
    let state=initial()
    for(let i=0;i<=6;i++)state=evaluate(state,suspect,now+i*intervalMs)
    const ids=state.alerts.map(a=>a.id)
    expect(ids).toHaveLength(2)
    state=evaluate(state,{...observation,locks:null,orphans:null},now+7*intervalMs)
    for(let i=8;i<=14;i++) {
      state=evaluate(state,suspect,now+i*intervalMs)
      expect(state.alerts.map(a=>a.id)).toEqual(ids)
      expect(state.alerts.every(a=>!a.recovered&&!a.clearChecks)).toBe(true)
    }
    state=evaluate(state,observation,now+15*intervalMs)
    state=evaluate(state,observation,now+16*intervalMs)
    expect(state.alerts.every(a=>a.recovered===now+16*intervalMs)).toBe(true)
  })
  it('separates overdue workers, suspended jobs, exhausted cleanup and a failed batch',()=>{
    const worker={id:'due',suspended:false,retries:1,dueDate:new Date(now-16*60_000).toISOString()}
    const input={...observation,failed:[worker,{...worker,id:'disabled',suspended:true},{...worker,id:'failed',retries:0}],
      batches:[{id:'many',failedJobs:501}]}
    const state=evaluate(initial(),input,now)
    expect(state.alerts.map(a=>a.rule)).toEqual(['cleanup','overdue','batch'])
    expect(state.alerts[2].value).toBe(501)
    expect(evaluate(initial(),{...input,window:null},now).alerts.map(a=>a.rule)).not.toContain('overdue')
  })
  it('requires seven contiguous daily samples, preserves unknowns and bounds retention',()=>{
    let state=initial()
    for(let i=0;i<36;i++) {
      const at=now+i*dayMs
      const sample={at,process:i<35?100:115,decision:i===34?null:4,batch:0}
      state=evaluate(state,{...observation,sample},at)
    }
    const last=now+35*dayMs
    expect(state.daily).toHaveLength(30)
    expect(state.alerts).toMatchObject([{rule:'backlog',value:150}])
    expect(consecutive(state.daily,'decision',last,7)).toEqual([4])
    expect(consecutive(state.daily,'process',last+dayMs,7)).toEqual([])
    expect(evaluate(state,observation,last+intervalMs).alerts[0].observations).toBe(1)
  })
})
