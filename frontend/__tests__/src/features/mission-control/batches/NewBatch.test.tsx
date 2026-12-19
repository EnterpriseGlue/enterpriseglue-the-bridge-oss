import React from 'react'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { NewBatch } from '@src/features/mission-control/batches/NewBatch'

const client = vi.hoisted(()=>({get:vi.fn(),post:vi.fn()}))
vi.mock('@src/shared/api/client',()=>({apiClient:client}))

describe('Carbon batch review',()=>{
  it('restores shared private field requirements before requesting a preview',async()=>{
    const oldURL=window.location.href
    window.history.replaceState(null,'','?engineId=engine&operation=suspend&keys=invoice&required=business,variable,values')
    try{
      client.post.mockReset().mockResolvedValueOnce({rows:[],truncated:false})
      render(<NewBatch engineId="engine" name="Invoices" scope="tenant" initial="suspend" access={{suspend:true,values:true}} close={vi.fn()} monitor={vi.fn()}/>)
      fireEvent.click(document.querySelector('#batch-continue')!)
      expect(await screen.findByText('Complete the saved filters')).toBeVisible()
      const apply=screen.getByRole('button',{name:'Apply filters'})
      expect(apply).toBeDisabled()
      for(const [field,value] of [['business','private'],['variable','region'],['values','West,East']]){
        fireEvent.change(document.querySelector('#filter-'+field)!,{target:{value}})
      }
      expect(apply).toBeEnabled()
      expect(client.post).not.toHaveBeenCalled()
      await act(async()=>{fireEvent.click(apply)})
      expect(client.post.mock.calls[0][1].filters).toEqual({keys:['invoice'],business:['private'],variable:'region',values:['West','East']})
    }finally{
      window.history.replaceState(null,'',oldURL)
      client.post.mockReset()
    }
  })
  it('recovers a lost response only from a matching receipt without resubmission',async()=>{
    const record = 'test-record'
    const scope = {rows:[{id:record,key:'invoices',name:'Invoices'}],revision:'review',related:[],warning:false}
    const receipt = {id:'receipt',action:'suspend',target:scope.revision,resultId:'native',status:'accepted',submittedAt:'2026-12-18T01:01:01Z'}
    client.post.mockResolvedValueOnce(scope).mockResolvedValueOnce(scope).mockRejectedValueOnce(new Error('Connection closed'))
    client.get.mockResolvedValueOnce({receipt:{...receipt,target:'different'}}).mockResolvedValueOnce({receipt})
    const monitor=vi.fn()
    render(<NewBatch engineId="engine" name="Invoices" scope="tenant" initial="suspend" record={record} access={{suspend:true}} close={vi.fn()} monitor={monitor}/>)
    const advance=async()=>{
      const next=document.querySelector('#batch-continue')!
      await waitFor(()=>expect(next).toBeEnabled())
      await act(async()=>{fireEvent.click(next)})
    }
    await advance()
    await screen.findByText('Apply filters')
    await advance()
    await waitFor(()=>expect(document.querySelector('#review-reason')).toBeInTheDocument())
    expect(screen.getByRole('heading',{name:'1 record in scope'})).toBeInTheDocument()
    fireEvent.change(document.querySelector('#review-reason')!,{target:{value:'Retry billing'}})
    await advance()
    const check=await screen.findByText('Check status')
    await act(async()=>{fireEvent.click(check)})
    await screen.findByText(/No matching receipt found/)
    expect(document.querySelector('#batch-continue')).toBeDisabled()
    await act(async()=>{fireEvent.click(screen.getByText('Check status'))})
    fireEvent.click(await screen.findByText('Monitor batch'))
    expect(monitor).toHaveBeenCalledExactlyOnceWith('native')
    expect(client.post.mock.calls.filter(([url])=>url.endsWith('/suspend'))).toHaveLength(1)
  })
})
