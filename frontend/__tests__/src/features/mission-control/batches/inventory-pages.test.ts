import { beforeEach, describe, it, expect, vi } from 'vitest'
import { collect } from '@src/features/mission-control/batches/inventory-pages'

const inventory=vi.hoisted(()=>vi.fn())
vi.mock('@src/features/mission-control/batches/controls',()=>({inventory}))

describe('batch inventory paging',()=>{
  beforeEach(()=>{inventory.mockReset()})
  it('collects all seven pages of the same failure snapshot',async()=>{
    inventory.mockImplementation(async (_engine, _view, {offset,limit})=>({
      revision:'review',total:606,rows:[],failures:Array.from({length:Math.min(606-offset,limit)},(_,i)=>({id:String(offset+i)})),
    }))
    const result=await collect('engine','failures','b')
    expect(result.failures).toHaveLength(606)
    expect(result.failures[605].id).toBe('605')
    expect(result.incomplete).toBe(false)
    expect(inventory).toHaveBeenCalledTimes(7)
  })
  it.each(['active','history','tracking'] as const)('finds a record beyond the initial %s window',async view=>{
    inventory.mockImplementation(async (_engine, _view, {offset,limit})=>({
      total:101,failures:[],rows:Array.from({length:Math.min(101-offset,limit)},(_,i)=>({id:String(offset+i)})),
    }))
    const result=await collect('engine',view)
    expect(result.rows[100].id).toBe('100')
    expect(result.incomplete).toBe(false)
  })
  it.each([{revision:'changed'},{failures:[]},{failures:[{id:'first'}]},{total:1},{receipt:{id:'new'}}])(
    'refuses to mix a changed or incomplete snapshot %j',async patch=>{
      const first={total:2,revision:'review',failures:[{id:'first'}]}
      inventory.mockResolvedValueOnce(first).mockResolvedValueOnce({...first,failures:[{id:'second'}],...patch})
      await expect(collect('engine','failures','b')).rejects.toMatchObject({status:409})
    })
})
