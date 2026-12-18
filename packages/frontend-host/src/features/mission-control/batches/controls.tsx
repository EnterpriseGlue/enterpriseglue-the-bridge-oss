import React, { useState } from 'react'
import { Checkbox, InlineNotification, Link, Pagination, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, Theme } from '@carbon/react'
import { apiClient } from '../../../shared/api/client'
import type { Inventory, InventoryQuery, Outcome, Preview, Selection } from '@enterpriseglue/shared/schemas/mission-control/batch-management.js'

export const base = '/mission-control-api/batch-management'
export function inventory(engineId:string,view:InventoryQuery['view'],params:Partial<InventoryQuery>={},signal?:AbortSignal) {
  return apiClient.get<Inventory>(base,{engineId,view,...params},{credentials:'include',cache:'no-store',signal})
}
export const preview = (input:Preview) => apiClient.post<Selection>(base+'/preview',input,{credentials:'include'})
export const submit = (route:string,input:object) => apiClient.post<Outcome>(base+'/'+route,input,{credentials:'include'})
export function when(value?:string|null) {
  return value ? new Date(value).toLocaleString('en-GB',{timeZone:'UTC',day:'2-digit',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'}) : '—'
}
export function problem(error:unknown) {
  const status = (error as {status?:number})?.status
  if (status === 409) return 'The selection changed. Refresh the records and review again.'
  if (status === 403) return 'Access denied. Check the engine and operation permissions.'
  if (status === 400) return 'Check the settings and selection size, including related records.'
  return 'Could not verify the engine response. Check the receipt before repeating a change.'
}
export function Notice({title,children,kind='info'}:{title:string;children?:React.ReactNode;kind?:'error'|'warning'|'info'|'success'}) {
  return <InlineNotification kind={kind} lowContrast title={title} hideCloseButton>{children}</InlineNotification>
}
export function LinkTo({children,click}:{children:React.ReactNode;click:()=>void}) {
  return <Link href="#batches" onClick={e=>{e.preventDefault();click()}}>{children}</Link>
}
export function Details({pairs}:{pairs:[string,React.ReactNode][]}) {
  return <dl>{pairs.map(([k,v])=><div key={k}><dt>{k}</dt><dd>{v??'—'}</dd></div>)}</dl>
}
export type Access = Record<string,boolean>
type Item = { id:string }
export function Grid<T extends Item>({rows,columns,active,open,selected,select,limit=5,caption}:{
  rows:T[];columns:[string,(r:T)=>React.ReactNode][];active?:string;open?:(id:string)=>void
  selected?:string[];select?:(ids:string[])=>void;limit?:number;caption:string
}) {
  const host=React.useRef<HTMLDivElement>(null)
  const [cards,compact]=useState(false)
  React.useEffect(()=>{
    if(!host.current||typeof ResizeObserver==='undefined')return
    const observer=new ResizeObserver(([entry])=>compact(entry.contentRect.width<630))
    observer.observe(host.current)
    return ()=>observer.disconnect()
  },[rows.length>0])
  const [index,set]=useState(1)
  const [size,resize]=useState(limit)
  const page=Math.min(index,Math.max(1,Math.ceil(rows.length/size)))
  const visible=rows.slice((page-1)*size,page*size)
  const ids=visible.map(r=>r.id)
  const chosen=ids.filter(id=>selected?.includes(id))
  function toggle(keys:string[],checked:boolean){
    select?.(checked?[...new Set([...(selected||[]),...keys])]:(selected||[]).filter(id=>!keys.includes(id)))
  }
  if(!rows.length)return <p className="inset">No matching records</p>
  return <Theme theme="white" className="grid">
    <div ref={host}>{cards?<div aria-label={caption} className="cards">
      {selected&&<Checkbox id="pick-page" labelText="Select page" disabled={!select} checked={chosen.length===ids.length}
        indeterminate={!!chosen.length&&chosen.length<ids.length} onChange={(_,v)=>toggle(ids,v.checked)}/>}
      {visible.map(r=><div className={r.id===active?'inset examined':'inset'} key={r.id}>
        <div className="row">
          {selected&&<Checkbox id={'pick-'+r.id} labelText={'Select '+r.id} hideLabel disabled={!select} checked={selected.includes(r.id)}
            onChange={(_,v)=>toggle([r.id],v.checked)}/>}
          <div>{columns[0][1](r)}</div>
        </div>
        {columns.slice(1).map(([name,render])=><div key={name} className="spread"><span className="meta">{name}</span><div>{render(r)}</div></div>)}
      </div>)}
    </div>:<Table size="lg" aria-label={caption}>
      <TableHead><TableRow>{selected&&<TableHeader className="check">
        <Checkbox id="pick-page" labelText="Select page" hideLabel disabled={!select} checked={chosen.length===ids.length}
          indeterminate={!!chosen.length&&chosen.length<ids.length} onChange={(_,v)=>toggle(ids,v.checked)} />
      </TableHeader>}{columns.map(([key])=><TableHeader key={key}>{key}</TableHeader>)}</TableRow></TableHead>
      <TableBody>{visible.map(r=><TableRow key={r.id} className={r.id===active?'examined':''}
        onClick={e=>{if(!(e.target as Element).closest('a,button,input,label,.check'))open?.(r.id)}}>
        {selected&&<TableCell className="check"><Checkbox id={'pick-'+r.id} labelText={'Select '+r.id} hideLabel disabled={!select}
          checked={selected.includes(r.id)} onChange={(_,v)=>toggle([r.id],v.checked)}/></TableCell>}
        {columns.map(([name,render])=><TableCell key={name} data-label={name}>{render(r)}</TableCell>)}
      </TableRow>)}</TableBody>
    </Table>}</div>
    <Pagination page={page} pageSizes={[limit,limit*2,limit*4]} pageSize={size} totalItems={rows.length}
      onChange={e=>{set(e.page);resize(e.pageSize);open?.(rows[(e.page-1)*e.pageSize]?.id)}} />
  </Theme>
}
