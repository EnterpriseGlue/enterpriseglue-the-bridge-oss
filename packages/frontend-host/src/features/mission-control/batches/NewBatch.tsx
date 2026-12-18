import React, { useState } from 'react'
import { Accordion, AccordionItem, Button, Checkbox, CodeSnippet, Dropdown, InlineLoading, Modal, NumberInput,
  ProgressIndicator, ProgressStep, RadioButton, RadioButtonGroup, Stack, TextInput, Theme } from '@carbon/react'
import { Add, ArrowRight, BatchJob, Copy, Save, TrashCan } from '@carbon/icons-react'
import {
  BatchOptions, BatchFilters, operations, operationKeys, creationRoutes, selectionLimit,
  type Operation, type Options, type Outcome, type Preview, type Selection,
} from '@enterpriseglue/shared/schemas/mission-control/batch-management.js'
import { Details, Grid, Notice, preview, problem, submit, when, type Access, inventory } from './controls'

const modes = {calculated:'Calculate from retention',absolute:'Set a fixed time',cleared:'Clear removal time'}
const split = (value:string) => value.split(',').map(t=>t.trim()).filter(Boolean)
type Query = Record<string,string>
const privateFields = ['business','variable','values']
function portableQuery(q:Query):Query {
  // A link can carry a list of fields that must be supplied again, never their values.
  const required = privateFields.filter(k=>q[k]?.trim() || q.required?.split(',').includes(k))
  return {ids:q.ids||'', keys:q.keys||'', required:required.join(',')}
}
function missingInputs(q:Query) {
  return privateFields.filter(k=>q.required?.split(',').includes(k) && !q[k]?.trim())
}
function filters(q:Query):Preview['filters'] {
  const entries = Object.entries(q).filter(([key,value])=>key!=='required' && value.trim())
  return BatchFilters.parse(Object.fromEntries(entries.map(([k,v])=>[k,k==='variable'?v.trim():split(v)])))
}
function defaults(op:Operation):Options {
  if (op.endsWith('Removal')) return {mode:'calculated'}
  if (op==='variables') return {variables:[{name:'',value:''}]}
  if (op==='jobs'||op==='external') return {retries:1}
  if (op==='message') return {messageName:''}
  return {}
}
const kinds=['String','Integer','Boolean']
function Settings({op,o,update}:{op:Operation;o:Options;update:(next:Options)=>void}) {
  const field=(v:Options)=>update({...o,...v})
  const [types,setTypes]=useState<string[]>([])
  return <Theme theme="white" className="box"><Stack gap={5}>
    <span className="meta">Operation settings</span><h2>{operations[op][0]}</h2><p>{operations[op][2]}</p>
    {o.mode&&<>
      <RadioButtonGroup name="mode" legendText="Removal time" orientation="vertical" valueSelected={o.mode}
        onChange={mode=>field({mode:mode as Options['mode'],date:undefined})}>
        {Object.entries(modes).map(([k,v])=><RadioButton id={'mode-'+k} key={k} value={k} labelText={v}/>)}
      </RadioButtonGroup>
      {o.mode==='absolute'?<TextInput id="removal-date" type="datetime-local" labelText="Removal time (UTC)"
        value={o.date?.slice(0,16)||''} onChange={e=>field({date:e.target.value?new Date(e.target.value+'Z').toISOString():undefined})}/>:
        <p>{o.mode==='cleared'?'Removing a scheduled date can retain data indefinitely.':'Use the retention period and reference time configured on the engine.'}</p>}
      {op!=='batchRemoval'&&<Checkbox id="hierarchy" checked={!!o.hierarchical} onChange={(_,v)=>field({hierarchical:v.checked})}
        labelText={op==='processRemoval'?'Apply to the full root process hierarchy':'Include related decision evaluations'}/>}
    </>}
    {o.retries!==undefined&&<NumberInput id="retries" min={1} label="Retries per job or task" value={o.retries} allowEmpty
      onChange={(_,v)=>field({retries:Number(v.value)})}/>}
    {op==='cancelInstances'&&<Checkbox id="skip-listeners" labelText="Skip custom listeners" checked={!!o.skipCustomListeners}
      onChange={(_,v)=>field({skipCustomListeners:v.checked})}/>}
    {op==='message'&&<TextInput id="message" labelText="Message name" value={o.messageName} onChange={e=>field({messageName:e.target.value})}/>}
    {o.variables?.map((v,i,rows)=>{
      const set=(patch:Partial<typeof v>)=>field({variables:rows.map((r,j)=>i===j?{...r,...patch}:r)})
      const type=types[i]|| (typeof v.value==='number'?'Integer':typeof v.value==='boolean'?'Boolean':'String')
      return <div key={i} className="row wrap">
        <TextInput id={'key-'+i} labelText="Name" value={v.name} onChange={e=>set({name:e.target.value})}/>
        <Dropdown id={'type-'+i} titleText="Type" label="Type" selectedItem={type} items={kinds} onChange={({selectedItem:t})=>{
          const next=types.slice()
          next[i]=t||'String'
          setTypes(next)
          set({value:t==='Integer'?0:t==='Boolean'?false:''})
        }}/>
        {type==='Boolean'?<Checkbox id={'value-'+i} checked={v.value===true} labelText="True" onChange={(_,x)=>set({value:x.checked})}/>:
          <TextInput id={'value-'+i} type={type==='Integer'?'number':'text'} labelText="Value" value={String(v.value)}
            onChange={e=>set({value:type==='Integer'?Number(e.target.value):e.target.value})}/>}
        {rows.length>1&&<Button hasIconOnly iconDescription="Remove variable" kind="ghost" renderIcon={TrashCan} onClick={()=>{
          field({variables:rows.filter((_,j)=>i!==j)});setTypes([])
        }}/>}
      </div>
    })}
    {o.variables&&<Button size="sm" kind="ghost" renderIcon={Add} onClick={()=>field({variables:[...o.variables!,{name:'',value:''}]})}>Add variable</Button>}
    {(op.startsWith('delete')||op==='cancelInstances')&&<Notice kind="warning" title="Permanent change">Review affected records and confirm deletion before submission.</Notice>}
  </Stack></Theme>
}

export function NewBatch({engineId,name,scope,access,initial,record,close,monitor}:{
  engineId:string;name:string;scope:string;access:Access;initial:Operation;record?:string;close:()=>void;monitor:(id:string)=>void
}) {
  const [step,move]=useState(0)
  const [op,choose]=useState<Operation>(initial)
  const [options,setOptions]=useState<Options>(defaults(initial))
  const [query,filter]=useState<Query>(()=>{
    const params=new URLSearchParams(location.search)
    if (record) return {ids:record}
    if(params.get('engineId')===engineId&&params.get('operation')===initial) return Object.fromEntries(['ids','keys','required'].map(k=>[k,params.get(k)||'']))
    return {} as Query
  })
  const [ids,select]=useState<string[]>(record?[record]:[])
  const [all,entire]=useState(false)
  const [list,load]=useState<Selection>(),[review,lock]=useState<Selection>()
  const [why,reason]=useState(''),[ack,accept]=useState(false)
  const [busy,wait]=useState(false),[error,fail]=useState(''),[stale,block]=useState(false)
  const [receipt,received]=useState<Outcome>()
  const [save,dialog]=useState(false),[title,type]=useState(''),[copied,copy]=useState(false)
  const [saved,setSaved]=useState<Record<string,Query>>({})
  const key=JSON.stringify(['batch-filters',scope,engineId,op])
  React.useEffect(()=>{
    try{setSaved(JSON.parse(localStorage.getItem(key)||'{}'))}catch{setSaved({})}
  },[key])
  const [label,,kind]=operations[op]
  const fields:Query=op==='batchRemoval'?{ids:'Batch ID',keys:'Started by'}:kind==='Decision history'?{ids:'Decision instance ID',keys:'Decision key'}:
    {ids:'Instance ID',business:'Business key',keys:'Definition key',...(access.values?{variable:'Variable name',values:'Variable value'}:{})}
  function change(q:Query){filter(q);select([]);entire(false);load(undefined);fail('');copy(false)}
  const missing = missingInputs(query)
  const needsInput = missing.length>0
  const invalidVariable = !!query.variable?.trim() !== !!query.values?.trim()
  const impactCount=review ? review.rows.length+review.related.length : 0
  const impactLabel=impactCount+(impactCount===1?' record':' records')+' in scope'
  const count=all?list?.rows.length||0:ids.length
  const valid=BatchOptions.safeParse(options).success && (options.mode!=='absolute'||!!options.date) &&
    (!options.variables || new Set(options.variables.map(v=>v.name.trim())).size===options.variables.length)
  const allowed=access[creationRoutes[op]]
  const heading=React.useRef<HTMLHeadingElement>(null)
  React.useLayoutEffect(()=>{heading.current?.focus()},[step])
  function go(s:number){move(s)}
  async function proceed(to:number) {
    if(busy)return
    wait(true);fail('')
    try {
      if(needsInput||invalidVariable){
        load(undefined);select([]);entire(false);go(1)
        return
      }
      let applied: Preview['filters']
      try {applied=filters(query)}
      catch {fail('Provide 1 to 100 non-empty alternatives in each filter. Check the IDs and lengths.');return}
      const input:Preview={engineId,operation:op,options,filters:applied}
      if(to===1){
        load(await preview(input));block(false);go(1)
      }else{
        if(all)input.all=true
        else input.selected=ids
        if(to===2){
          const next=await preview(input)
          if(!next.rows.length)throw new Error()
          lock(next);accept(false);block(false);go(2)
        }else if(review){
          block(true)
          const result=await submit(creationRoutes[op],{...input,reason:why.trim(),confirmed:true,acknowledge:ack,revision:review.revision})
          received(result);go(3)
        }
      }
    }catch(e){fail(problem(e))}
    finally{wait(false)}
  }
  async function checkStatus(){
    if(!review||busy)return
    wait(true)
    try{
      const {receipt:latest}=await inventory(engineId,'receipt')
      // A review revision also binds the predecessor, engine and full selection.
      if(!latest||latest.action!==op||latest.target!==review.revision||receipt&&receipt.id!==latest.id){
        fail('No matching receipt found. Verify the engine inventory before starting another batch.')
        return
      }
      received(latest);go(3)
      fail(['pending','unknown'].includes(latest.status)?'The engine outcome is still unconfirmed. Contact the engine operator before retrying.':'')
    }catch(e){fail(problem(e))}
    finally{wait(false)}
  }
  const disabled=!allowed||busy||!valid||step===1&&(needsInput||invalidVariable||!list||!count||!!(all&&list.truncated))||
    step===2&&(stale||!why.trim()||!!review?.warning&&!ack)
  const share=async()=>{
    const url=new URL(location.href)
    url.hash=''
    url.search=new URLSearchParams({engineId,operation:op,...portableQuery(query)}).toString()
    try{await navigator.clipboard.writeText(url.href);copy(true)}catch{fail('Clipboard unavailable. Check browser permissions.')}
  }
  return <Stack gap={5}>
    <ProgressIndicator currentIndex={step} spaceEqually className="steps">
      {['Operation','Select targets','Review','Receipt'].map(t=><ProgressStep key={t} label={t}/>)}
    </ProgressIndicator>
    <div className="spread wrap stepbar"><h2 ref={heading} tabIndex={-1}>{['Configure operation','Select targets','Review batch','Operation receipt'][step]}
      {step===1&&' · '+count+' selected'}</h2>
      <div className="row"><Button disabled={busy} size="md" kind="ghost" onClick={()=>{
        if(step===0||step===3)return close()
        fail('')
        if(step===2&&stale)change(query)
        go(step-1)
      }}>{step===0?'Cancel':step===3?'Back to batches':'Back'}</Button>
      {step<3&&<Button id="batch-continue" size="md" disabled={disabled} kind={step===2&&(op.startsWith('delete')||op==='cancelInstances')?'danger':'primary'}
        renderIcon={step===2?BatchJob:ArrowRight} onClick={()=>proceed(step+1)}>{['Select targets','Review batch','Create batch'][step]}</Button>}</div>
    </div>
    {busy&&<InlineLoading description="Checking engine…"/>}
    {error&&<Notice kind="error" title="Review required">{error}</Notice>}
    {stale&&step===2&&!busy&&<Button size="md" kind="tertiary" onClick={checkStatus}>Check status</Button>}
    {step===0&&<div className="split wizard">
      <Theme theme="white" className="box">
        <h2>Choose an operation</h2>
        <div className="op-compact"><Dropdown disabled={busy} id="operation-mobile" titleText="Operation" label="Choose an operation"
          items={operationKeys.filter(k=>access[creationRoutes[k]])} itemToString={v=>v?operations[v][0]:''} selectedItem={op}
          onChange={({selectedItem:v})=>{if(v){choose(v);setOptions(defaults(v));change({});reason('')}}}/></div>
        <div className="op-choices">{['Process instances','Historical data'].map((section,i)=>
          <div key={section}><h4>{section}</h4>
            {operationKeys.slice(i?7:0,i?undefined:7).map(k=><RadioButton name="batch-operation" key={k} id={'operation-'+k}
              labelText={operations[k][0]} checked={op===k} value={k} disabled={busy||!access[creationRoutes[k]]}
              onChange={()=>{choose(k);setOptions(defaults(k));change({});reason('')}}/>)}
          </div>)}</div>
      </Theme>
      <Settings key={op} op={op} o={options} update={v=>{if(!busy){setOptions(v);load(undefined)}}}/>
    </div>}
    {step===1&&<div className="split has-panel">
      <Theme theme="white" className="results">
        <div className="spread wrap inset"><h2>{kind}</h2><div className="row wrap">
          <Button size="sm" kind="ghost" renderIcon={Save} onClick={()=>{dialog(true);type('')}}>Save query</Button>
          <Button size="sm" kind="ghost" renderIcon={Copy} onClick={share}>Share query</Button>
          <Button size="sm" kind="ghost" disabled={busy} onClick={()=>change({})}>Reset</Button></div></div>
        {copied&&<Notice title="Link copied">Private filters must be entered again when opening the link.</Notice>}
        {needsInput&&<Notice kind="warning" title="Complete the saved filters">
          Re-enter {missing.map(k=>fields[k]||'restricted variable filter').join(', ')} before searching. Reset clears all criteria.
        </Notice>}
        {invalidVariable&&!needsInput&&<Notice kind="warning" title="Incomplete filter">Enter both the variable name and its value.</Notice>}
        <div className="fields">{Object.entries(fields).map(([k,v])=><TextInput key={k} id={'filter-'+k} labelText={v} value={query[k]||''}
          disabled={busy} onChange={e=>change({...query,[k]:e.target.value})}/>)}</div>
        <div className="spread wrap inset"><span className="meta">Use commas for alternatives. All fields must match.</span>
          <Button size="sm" kind="tertiary" disabled={busy||needsInput||invalidVariable} onClick={()=>proceed(1)}>Apply filters</Button></div>
        {Object.keys(saved).map(s=><div key={s} className="row inset">
          <Button kind="ghost" size="sm" disabled={busy} onClick={()=>change(portableQuery(saved[s]))}>{s}</Button>
          <Button hasIconOnly kind="ghost" size="sm" renderIcon={TrashCan} iconDescription={'Remove saved query '+s} onClick={()=>{
            const next={...saved}
            delete next[s]
            try {localStorage.setItem(key,JSON.stringify(next));setSaved(next)} catch {fail('Browser storage unavailable.')}
          }}/>
        </div>)}
        {list&&<>
          {list.truncated&&<Notice kind="warning" title="Partial results">Narrow your filters to select all matches.</Notice>}
          <RadioButtonGroup className="inset" name="batch-selection" legendText="Selection" valueSelected={all?'all':'selected'}
            onChange={v=>{select([]);entire(v==='all')}}>
            <RadioButton id="specific" value="selected" labelText="Specific records"/>
            <RadioButton id="everything" value="all" disabled={list.truncated} labelText={'All matches ('+list.rows.length+')'}/>
          </RadioButtonGroup>
          <Grid caption="Matching records" rows={list.rows} selected={all?list.rows.map(t=>t.id):ids} select={all?undefined:select}
            columns={[[kind,t=><><strong>{t.name}</strong><code className="secondary">{t.id}</code></>],
              [fields.keys,t=>t.key||'—'],[fields.business?'Business key':'Removal time',t=>fields.business?t.business:when(t.removal)],
              ['Time (UTC)',t=>when(t.time)]]}/>
        </>}
      </Theme>
      <Theme theme="white" className="box"><Stack gap={5}><h2>{label}</h2><h3>{count} selected</h3>
        <Details pairs={[[ 'Engine',name ],['Eligibility',kind],['Limit',selectionLimit+' records including related records']]}/>
        <p>Review freezes the IDs. Changing filters clears your selection. The heading checkbox selects a single page.</p>
      </Stack></Theme>
      {save&&<Modal open size="sm" modalHeading="Save query" primaryButtonText="Save" secondaryButtonText="Cancel"
        primaryButtonDisabled={!title.trim()} onRequestClose={()=>dialog(false)} onRequestSubmit={()=>{
          const next={...saved,[title.trim()]:portableQuery(query)}
          try{localStorage.setItem(key,JSON.stringify(next));setSaved(next);dialog(false)}catch{fail('Browser storage unavailable.');dialog(false)}
        }}><TextInput labelText="Query name" id="save-name" value={title} onChange={e=>type(e.target.value)} helperText="Saves IDs and keys in this browser. Re-enter business keys and variables when reopening."/></Modal>}
    </div>}
    {step===2&&review&&<div className="split wizard review">
      <Theme theme="white" className="box"><Stack gap={5}>
        <h2>{label}</h2>
        <Details pairs={[[ 'Engine',name ],['Target',kind],['Selection',all?'All matches at review':'Specific IDs'],
          ['Settings',options.mode ? modes[options.mode]+' '+(options.date||'') : options.messageName||options.retries||options.variables?.map(x=>x.name).join(', ')||
          (options.skipCustomListeners?'Skip custom listeners':'Default')]]}/>
        <Accordion align="start">
          <AccordionItem title={'Review '+impactLabel}>
            <code>{review.rows.map(t=>t.id).join(', ')}</code>
            {!!review.related.length&&<p>Related records {review.related.join(', ')}</p>}
          </AccordionItem>
          <AccordionItem title="Engine request"><CodeSnippet type="multi" wrapText hideCopyButton>{review.request||''}</CodeSnippet></AccordionItem>
        </Accordion>
        <TextInput id="review-reason" labelText="Reason for change (required)" maxLength={300} value={why} onChange={e=>reason(e.target.value)}/>
        {review.warning&&<Checkbox id="confirm-review" checked={ack} labelText="I understand the permanent impact on the selected data." onChange={(_,v)=>accept(v.checked)}/>}
      </Stack></Theme>
      <Theme theme="white" className="box impact"><Stack gap={5}><h2>Estimated impact</h2><h3>{impactLabel}</h3>
        <Details pairs={[[ 'Selected',review.rows.length ],['Related',review.related.length],['Execution','Asynchronous']]}/>
        <Notice kind={review.warning?'warning':'info'} title={options.mode?'Retention impact':review.warning?'Permanent deletion':'Before submission'}>
          {options.mode==='cleared'?'Records may be retained indefinitely.':options.mode?'Past dates can make history immediately eligible for cleanup.':
            review.warning?'This deletion cannot be undone.':'The selection and permissions will be checked again.'}
        </Notice>
      </Stack></Theme>
    </div>}
    {step===3&&receipt&&<Theme theme="white" className="box"><Stack gap={5}>
      <h2>{receipt.status==='accepted'?'Batch accepted':receipt.status==='failed'?'Batch rejected':'Submission unconfirmed'}</h2>
      <Details pairs={[[ 'Engine',name ],['Operation',label],['Receipt',receipt.id],['Batch ID',receipt.resultId],['Time (UTC)',when(receipt.submittedAt)],['Reason',why]]}/>
      {receipt.status==='failed'&&<Notice kind="error" title="The engine rejected this request">Verify your permissions and target settings. Return to batches to start a new review.</Notice>}
      {receipt.trackingFailed&&<Notice kind="warning" title="Tracking unavailable">Use the engine batch ID to monitor this operation.</Notice>}
      {receipt.resultId?<Button size="md" renderIcon={ArrowRight} onClick={()=>monitor(receipt.resultId!)}>Monitor batch</Button>:
        receipt.status!=='failed'&&<Button size="md" disabled={busy} onClick={checkStatus}>Check status</Button>}
    </Stack></Theme>}
  </Stack>
}
