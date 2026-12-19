import React, { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useParams } from 'react-router-dom'
import {
  Accordion, AccordionItem, Button, Checkbox, ClickableTile, CodeSnippet, Dropdown, InlineLoading, MenuButton,
  MenuItem, Modal, NumberInput, ProgressBar, Search, Stack, Tab, TabList, TabPanel, TabPanels, Tabs, Tag, TextInput, Theme,
} from '@carbon/react'
import { Activity, Add, ArrowLeft, ArrowRight, BatchJob, Close, ErrorFilled, Filter, List, PauseFilled, Renew } from '@carbon/icons-react'
import { CancelIcon, ResumeIcon, RetryIcon, SuspendIcon } from '../shared/components/RuntimeActionIcons'
import {
  creationRoutes, operationKeys, operations, selectionLimit, type Operation, type BatchRow, type FailedJob, type Inventory, type Outcome,
} from '@enterpriseglue/shared/schemas/mission-control/batch-management.js'
import { EngineSelector, useEngineSelection } from '../../../components/EngineSelector'
import { PageHeader, PageLayout } from '../../../shared/components/PageLayout'
import { useTenantNavigate } from '../../../shared/hooks/useTenantNavigate'
import { useActionDecision } from '../../../shared/auth/guards'
import BatchesList from './components/BatchesList'
import { NewBatch } from './NewBatch'
import { Grid, Details, Notice, LinkTo, inventory, problem, submit, when, type Access } from './controls'
import { collect, windowSize } from './inventory-pages'
import './batches.css'

const tabs=['In progress','Completed','EG tracking']
const names:Record<string,string>={
  'instance-deletion':'Delete process instances','instance-set-job-retries':'Set job retries',
  'instance-set-external-task-retries':'Set external task retries','instance-update-suspension-state':'Update process suspension',
  'set-variables':'Set variables','correlate-message':'Correlate message','historic-instance-deletion':'Delete finished process instances',
  'historic-decision-instance-deletion':'Delete decision instances','set-removal-time-to-process-instances':'Set process removal time',
  'set-removal-time-to-decision-instances':'Set decision removal time','set-removal-time-to-batches':'Set batch removal time',
}
const title=(b:BatchRow)=>names[b.type]||b.type
const actions={
  'Suspend batch':['suspension','Pause scheduling. Jobs already executing may finish.'],
  'Resume batch':['suspension','Resume scheduling. Failed jobs still need attention.'],
  'Cancel batch':['cancel','Stop unfinished work. Existing effects remain. Request retention of engine history.'],
  'Remove tracking record':['remove','Remove only this EG record. Engine work, history and audit records remain.'],
  'Delete batch history':['delete-history','Permanently delete the engine batch history and job logs. Keep process and decision records and EG tracking.'],
  'Retry all':['retry','Retry every failed job in the batch, including failures outside this search.'],
  'Retry selected':['retry','Retry only the checked jobs, including selections on other pages.'],
  'Retry job':['retry','Reset retries for this job. Refresh to verify execution.'],
  'Skip failed job':['skip','Delete one failed execution job permanently. Its assigned work will never run in this batch.'],
} as const
type Action=keyof typeof actions
type Review={action:Action;row:BatchRow;ids?:string[];revision?:string}
function Confirm({review,engineId,name,close,done}:{review:Review;engineId:string;name:string;close:()=>void;done:(r:Outcome)=>void}) {
  const {action,row,ids,revision}=review
  const [route,message]=actions[action]
  const nativeRetry=action==='Retry all' && !!ids && ids.length>selectionLimit
  const danger=['cancel','delete-history','remove','skip'].includes(route)
  const [ack,accept]=useState(false),[reason,set]=useState(''),[retries,num]=useState(1)
  const [busy,wait]=useState(false),[error,fail]=useState('')
  const disabled=busy||!!error||!reason.trim()||danger&&!ack||!Number.isInteger(retries)||retries<1||retries>2147483647
  const apply=async()=>{
    if(disabled)return
    wait(true)
    try{
      done(await submit(route,{engineId,batchId:route==='remove'?row.trackingId:row.id,confirmed:true,acknowledge:ack,reason,
        revision:revision||row.revision,jobIds:nativeRetry?undefined:ids,expectedFailures:nativeRetry?ids?.length:undefined,all:action==='Retry all',retries:route==='retry'?retries:undefined,
        suspended:route==='suspension'?action==='Suspend batch':undefined}))
    }catch(e){fail(problem(e))}
    finally{wait(false)}
  }
  return <Modal open size="md" modalLabel={name} modalHeading={action} danger={danger}
    primaryButtonText={action} secondaryButtonText="Back" primaryButtonDisabled={disabled} onRequestSubmit={apply} onRequestClose={()=>!busy&&close()}>
    <Stack gap={5}>
      <Notice kind={danger?'warning':'info'} title={danger?'Review the impact':'Confirm scope'}>{message}</Notice>
      <Details pairs={[[ 'Batch ID',row.id ],['Operation',title(row)],...(ids?[['Selected jobs',ids.length],['Job IDs',ids.join(', ')]] as [string,React.ReactNode][]:[])]}/>
      {route==='cancel'&&<p>Unfinished jobs · {row.remaining??'Unknown'}</p>}
      {route==='skip'&&<p>Work at risk · {row.items?'Up to '+row.items+' items':'The engine did not return an item count'}.</p>}
      {nativeRetry&&<Notice title="Asynchronous retry">The engine will start a separate retry batch for exactly these jobs. Monitor both batches to verify recovery.</Notice>}
      {route==='retry'&&<NumberInput id="retry-count" min={1} label="Retries per job" allowEmpty value={retries} onChange={(_,v)=>num(Number(v.value))}/>}
      <TextInput id="batch-reason" labelText="Reason for change (required)" maxLength={300} value={reason} onChange={e=>set(e.target.value)}/>
      {danger&&<Checkbox id="confirm-impact" checked={ack} labelText={'I understand the impact of '+action.toLowerCase()+'.'} onChange={(_,v)=>accept(v.checked)}/>}
      {busy&&<InlineLoading description="Submitting…"/>}
      {error&&<Notice kind="error" title="Change unconfirmed">{error}</Notice>}
    </Stack>
  </Modal>
}

function State({value}:{value:string}) {
  return <Tag size="sm" type={value==='Blocked'?'red':value==='Suspended'?'purple':value==='Running'?'blue':value==='Completed'?'green':value==='Finishing'?'teal':'gray'}>{value}</Tag>
}
function Progress({row}:{row:BatchRow}) {
  if(row.remaining==null||!row.total)return <span className="meta">Unavailable</span>
  const pct=Math.max(0,Math.min(100,Math.floor((row.total-row.remaining)*100/row.total)))
  return <div className="row progress"><ProgressBar label="Job progress" hideLabel size="small" value={pct} max={100}/>{pct}%</div>
}

type PanelProps={row:BatchRow;access:Access;open:(v:Review)=>void}
function Panel({row:r,access,open,tab,close,drill,removal,follow}:PanelProps&{
  tab:number;close:()=>void;drill:()=>void;removal:()=>void;follow:()=>void
}) {
  const paused=r.state==='Suspended'
  const action:Action=tab===0?'Cancel batch':tab===1?'Delete batch history':'Remove tracking record'
  const allowed=access[actions[action][0]]
  return <Theme theme="white" className="aside"><aside aria-label="Batch details">
    <div className="spread"><code className="meta">Batch {r.id}</code><Button hasIconOnly iconDescription="Close details" size="sm" kind="ghost" renderIcon={Close} onClick={close}/></div>
    <h2>{title(r)}</h2><div className="row"><State value={r.state}/><span className="meta">{r.trackingId?'Tracked in EnterpriseGlue':'Engine batch'}</span></div>
    {tab===0&&<div className={r.failed?'alert':'row'}>
      {!!r.failed&&<><strong className="row"><ErrorFilled/>{r.failed} failed {r.failed===1?'job':'jobs'}</strong><p>Resolve these jobs before the batch can finish.</p></>}
      <LinkTo click={drill}>Review failed jobs <ArrowRight/></LinkTo>
    </div>}
    {!!r.skipped&&<Notice kind="warning" title="Work skipped">{r.skipped} execution {r.skipped===1?'job':'jobs'} removed. Completion excludes this work.</Notice>}
    {r.state==='Finishing'&&<Notice title="Waiting for the monitor">All jobs are accounted for. Check engine history for confirmation.</Notice>}
    <Details pairs={[[ 'Started (UTC)',when(r.started)],['Started by',r.user],
      ...(tab===0?[[ 'Job progress',r.remaining==null||r.total==null?'Unknown':(r.total-r.remaining)+' of '+r.total],['Remaining',r.remaining??'Unknown']]:
      [['Ended (UTC)',when(r.ended)],tab===1?['Removal time',when(r.removal)]:['Tracking ID',r.trackingId]]) as [string,React.ReactNode][]]}/>
    {tab!==2?<Accordion align="start"><AccordionItem title="Engine details">
      <Details pairs={[[ 'Tenant',r.tenant ],['Execution start',when(r.execution)],['Total jobs',r.total],['Jobs created',r.created],
        ['Jobs per seed',r.perSeed],['Items per job',r.items],['Seed definition',r.seed],['Execution definition',r.executionDefinition],['Monitor definition',r.monitor]]}/>
    </AccordionItem></Accordion>:<LinkTo click={follow}>View engine batch</LinkTo>}
    <div className="row wrap">
      {tab===0&&access.suspension&&<Button size="md" renderIcon={paused?ResumeIcon:SuspendIcon}
        onClick={()=>open({row:r,action:paused?'Resume batch':'Suspend batch'})}>{paused?'Resume batch':'Suspend batch'}</Button>}
      {tab===1&&access['removal-time']&&<Button size="md" onClick={removal}>Set removal time</Button>}
      {allowed&&(tab===2?<Button size="md" kind="danger--tertiary" onClick={()=>open({action,row:r})}>{action}</Button>:
        <MenuButton kind="tertiary" label="More actions" size="md" menuAlignment="bottom-end">
          <MenuItem kind="danger" renderIcon={tab===0?CancelIcon:undefined} label={action} onClick={()=>open({action,row:r})}/>
        </MenuButton>)}
    </div>
  </aside></Theme>
}
function Recovery({engineId,row,access,open,data}:PanelProps&{engineId:string;data:Inventory}) {
  const [ids,select]=useState<string[]>([]),[q,search]=useState(''),[id,pick]=useState<string>()
  const [trace,show]=useState<string>()
  const details=useQuery({queryKey:['batch-trace',engineId,row.id,trace,data.revision],
    queryFn:()=>inventory(engineId,'trace',{batchId:row.id,jobId:trace}),enabled:!!trace,retry:false,gcTime:0})
  const list=data.failures.filter(j=>[j.id,j.phase,j.error].join(' ').toLowerCase().includes(q.toLowerCase()))
  const j=list.find(j=>j.id===id)||list[0]
  const disabled=row.state==='Suspended'
  function review(action:Action,jobs:string[]){open({action,row,ids:jobs,revision:data.revision})}
  return <Stack gap={5}>
    <Theme theme="white" className="spread wrap inset"><strong>{title(row)}</strong><code>{row.id}</code>
      <span>Total jobs · {row.total}</span><span>Skipped · {row.skipped??0}</span><span>Failed · {data.total}</span></Theme>
    {disabled&&<Notice title="Batch suspended">Resume the batch before recovering jobs.</Notice>}
    {ids.length>selectionLimit&&<Notice kind="warning" title="Selection limit">Choose up to {selectionLimit} jobs or clear the selection to retry all failures.</Notice>}
    <div className={'split '+(j?'has-panel':'')}>
      <Theme theme="white" className="results">
        <div className="row toolbar">
          <Search size="lg" labelText="Search failures" placeholder="Search job ID, phase or exception" value={q} onChange={e=>{search(e.target.value);select([]);pick(undefined)}}/>
          {access.retry&&!!data.total&&!ids.length&&<Button renderIcon={RetryIcon} size="lg" disabled={disabled||data.incomplete}
            onClick={()=>review('Retry all',data.failures.map(f=>f.id))}>Retry all ({data.total})</Button>}
        </div>
        {!!ids.length&&<div className="spread inset"><span>{ids.length} selected</span><Button size="sm" kind="ghost" onClick={()=>select([])}>Clear</Button>
          <Button size="sm" renderIcon={RetryIcon} disabled={disabled||!access.retry||ids.length>selectionLimit} onClick={()=>review('Retry selected',ids)}>Retry selected</Button></div>}
        <Grid<FailedJob> key={q} caption="Failed batch jobs" rows={list} active={j?.id} open={pick}
          selected={access.retry&&!disabled?ids:undefined} select={select}
          columns={[[ 'Job ID',r=><LinkTo click={()=>pick(r.id)}>{r.id}</LinkTo>],['Phase',r=>r.phase],
            ['Exception',r=>r.error],['Created (UTC)',r=>when(r.time)],['Retries',r=>r.retries]]}/>
      </Theme>
      {j&&<Theme theme="white" className="aside"><aside aria-label="Failure details">
        <code className="meta">Job {j.id}</code><h2>{j.phase} job</h2>
        <div className="alert"><strong>No retries left</strong><p>{j.error}</p><LinkTo click={()=>show(j.id)}>View stack trace</LinkTo></div>
        <Details pairs={[[ 'Batch',row.id ],['Definition',j.definition],['Items per job',row.items]]}/>
        {j.phase!=='Execution'&&<Notice title="Protected job">Seed and monitor jobs cannot be skipped.</Notice>}
        {!ids.length&&<div className="row wrap">
          {access.retry&&<Button size="md" renderIcon={RetryIcon} disabled={disabled} onClick={()=>review('Retry job',[j.id])}>Retry job</Button>}
          {j.eligible&&access.skip&&<Button size="md" kind="danger--tertiary" onClick={()=>review('Skip failed job',[j.id])}>Skip failed job</Button>}
        </div>}
      </aside></Theme>}
    </div>
    <p className="meta">Retry all includes failed jobs outside this search. Refresh to verify execution after retry.</p>
    {trace&&<Modal open passiveModal modalHeading="Redacted stack trace" onRequestClose={()=>show(undefined)}>
      {details.isFetching?<InlineLoading/>:<CodeSnippet type="multi" wrapText>{details.data?.trace?.join('\n')||'No trace available'}</CodeSnippet>}
    </Modal>}
  </Stack>
}


const groups=[['All batches',List],['Needs attention',ErrorFilled],['Running',Activity],['Suspended',PauseFilled]] as const
function Workspace({engineId,name,scope,access}:{engineId:string;name:string;scope:string;access:Access}) {
  const {tenantNavigate}=useTenantNavigate()
  const params=new URLSearchParams(location.search)
  const initial=operationKeys.find(k=>k===params.get('operation')&&access[creationRoutes[k]]&&params.get('engineId')===engineId)
  const [draft,start]=useState<{op:Operation;record?:string}|undefined>(initial?{op:initial}:undefined)
  const [tab,view]=useState(0),[group,narrow]=useState(0),[id,pick]=useState<string|null>()
  const [source,origin]=useState('Any source')
  const [q,search]=useState(params.get('engineId')===engineId ? params.get('batchId') || '' : ''),[type,filter]=useState(''),[expanded,expand]=useState(false)
  const [recover,drill]=useState<string>(),[dialog,open]=useState<Review>()
  const [note,report]=useState<Outcome>()
  const [startAt,offset]=useState(0),[linked,focusBatch]=useState<string>()
  const section=recover?'failures':tab===1?'history':tab===2?'tracking':'active'
  const key=recover||linked
  const across=!!(recover||linked||tab===0||q.trim()||type||source!=='Any source'||expanded)
  const from=across?0:startAt
  const data=useQuery({queryKey:['batch-management',scope,engineId,section,key,from,across],enabled:!draft,
    queryFn:()=>collect(engineId,section,key,from,across),gcTime:0,retry:false,refetchOnWindowFocus:false})
  if((data.error as {status?:number})?.status===403)return <><EngineSelector size="sm"/><BatchesList/></>
  const result=data.data
  const all=result?.rows||[]
  const groupsByState=[all,all.filter(b=>!!b.failed),all.filter(b=>b.state==='Running'),all.filter(b=>b.state==='Suspended')]
  const rows=groupsByState[group].filter(b=>(source==='Any source'||!!b.trackingId===(source==='EnterpriseGlue'))&&(!type||type===b.type)&&[title(b),b.type,b.id,b.user,b.trackingId,b.tenant,b.state].join(' ').toLowerCase().includes(q.trim().toLowerCase()))
  const active=rows.find(b=>b.id===id)||(id===null?undefined:rows[0])
  function reset(index=tab,target?:string) {
    focusBatch(target);offset(0);search('');filter('');origin('Any source');pick(target);narrow(0);view(index);expand(false);drill(undefined);start(undefined)
  }
  const unknown=!!result?.receipt&&['pending','unknown'].includes(result.receipt.status)
  const permissions=unknown?{}:access
  const newOp=operationKeys.find(k=>permissions[creationRoutes[k]])
  function done(outcome:Outcome) {
    open(undefined);report(outcome);data.refetch()
  }
  const actions=<div className="row wrap"><EngineSelector size="sm"/>
    {!recover&&!draft&&<Button renderIcon={Add} disabled={!newOp||data.isLoading} size="md"
      onClick={()=>newOp&&start({op:access.retries?'jobs':newOp})}>New batch</Button>}</div>
  const failed=note?.status==='failed'||note?.status==='unknown'
  return <PageLayout className="batches-page">
    <div className="eg-batches">
    <PageHeader title={draft?'New batch':recover?'Failed jobs':'Batches'} variant="productive" icon={BatchJob} actions={actions}/>
    {draft?<NewBatch engineId={engineId} scope={scope} name={name} initial={draft.op} record={draft.record} access={access}
      close={()=>reset()} monitor={target=>reset(0,target)}/>:<>
      {recover&&<div className="spread">
        <Button size="sm" kind="ghost" renderIcon={ArrowLeft} onClick={()=>{drill(undefined);pick(recover);report(undefined)}}>Back to batches</Button>
        <Button size="sm" kind="ghost" renderIcon={Renew} onClick={()=>data.refetch()}>Refresh</Button>
      </div>}
      {data.isFetching&&<InlineLoading description="Refreshing batches…"/>}
      {data.error?<Notice title="Batch details unavailable" kind="warning">{tab===1?'Completed batches require full history and permission to read it. ':''}{problem(data.error)}
        <Button size="sm" kind="ghost" onClick={()=>reset(0)}>Back to batches</Button><Button size="sm" kind="ghost" onClick={()=>data.refetch()}>Retry</Button>
      </Notice>:<>
      {unknown&&<Notice kind="warning" title="Submission unconfirmed">Check the last request {result?.receipt?.id} with the engine operator before resubmitting.</Notice>}
      {note&&<Notice kind={failed?'error':note.rejected?.length?'warning':'success'} title={failed?'Change unconfirmed':note.rejected?.length?'Partial retry':note.status==='verified'?'Change verified':'Change submitted'}>
        {note.accepted&&note.accepted.length+' accepted. '}{note.rejected?.length?'Rejected jobs '+note.rejected.join(', '):''}
        {note.status==='accepted'?' Refresh to check the engine outcome.':''}
        {note.action==='retry'&&note.resultId&&note.resultId!==note.target&&<Button kind="ghost" size="sm"
          onClick={()=>{report(undefined);reset(0,note.resultId)}}>Monitor retry batch {note.resultId}</Button>}
      </Notice>}
      {recover?result?.rows[0]&&<Recovery key={result.revision} row={result.rows[0]} engineId={engineId} data={result} access={permissions} open={open}/>:
      <Tabs selectedIndex={tab} onChange={e=>{report(undefined);reset(e.selectedIndex)}}>
        <TabList aria-label="Batch views">{tabs.map(t=><Tab key={t}>{t}</Tab>)}</TabList>
        <TabPanels>{tabs.map((t,i)=><TabPanel key={t} className="workspace">{tab===i&&<>
          {linked&&<div className="row wrap"><code>Batch {linked}</code>
            {!all.length&&!data.isFetching&&<span>Unavailable in this view.</span>}
            <Button kind="ghost" size="sm" onClick={()=>reset(tab)}>Show all batches</Button>
            {!all.length&&!data.isFetching&&<Button kind="ghost" size="sm" onClick={()=>reset(tab===0?1:0,linked)}>{tab===0?'Check history':'Check runtime'}</Button>}
          </div>}
          {result?.incomplete&&<div className="spread wrap">
            <span>Showing {all.length?startAt+1:0}–{all.length?startAt+all.length:0} of {result.total}. Search and filters cover all groups.</span>
            <div className="row">
              <Button kind="ghost" size="sm" disabled={!startAt} onClick={()=>{pick(undefined);offset(startAt-windowSize)}}>Previous group</Button>
              <Button kind="ghost" size="sm" disabled={startAt+windowSize>=result.total} onClick={()=>{pick(undefined);offset(startAt+windowSize)}}>Next group</Button>
            </div>
          </div>}
          {tab===0?<div className="metrics">{groups.map(([label,Icon],index)=>
            <ClickableTile key={label} role="button" aria-pressed={index===group} className={'stat stat-'+index+(group===index?' current':'')}
              onClick={()=>{narrow(index);pick(undefined)}}><span className="row"><Icon size={18}/>{label}</span>
              <span className="quantity">{groupsByState[index].length}</span></ClickableTile>)}</div>:
            <p className="caption">{tab===1?'Finished and canceled batches retained in engine history. Full history is required.':'Local tracking records. Removing one leaves engine work and history intact.'}</p>}
          <div className={'split '+(active?'has-panel':'')}>
            <Theme theme="white" className="results">
              <div className="row toolbar">
                <Search labelText="Search batches" size="lg" placeholder="Search operation, batch ID or user" value={q}
                  onChange={e=>{search(e.target.value);pick(undefined);offset(0)}} onClear={()=>search('')}/>
                <Button size="lg" kind="ghost" renderIcon={Filter} onClick={()=>expand(!expanded)}>Filters{type||source!=='Any source'?' ('+(Number(!!type)+Number(source!=='Any source'))+')':''}</Button>
                <Button size="lg" kind="ghost" hasIconOnly iconDescription="Refresh batches" renderIcon={Renew} onClick={()=>data.refetch()}/>
              </div>
              {expanded&&<div className="row wrap inset"><Dropdown id="op-filter" titleText="Operation" items={['',...new Set(all.map(b=>b.type))]}
                label="All operations" selectedItem={type} itemToString={v=>v?names[v]||v:'All operations'} onChange={v=>filter(v.selectedItem||'')}/>
                {tab!==2&&<Dropdown id="source" titleText="Tracking" label="Tracking" items={['Any source','EnterpriseGlue','Engine only']}
                  selectedItem={source} onChange={v=>origin(v.selectedItem||'Any source')}/>}
                <Button kind="ghost" size="sm" onClick={()=>reset()}>Clear filters</Button></div>}
              <Grid<BatchRow> key={[group,q,type,source,from].join('/')} caption={t} limit={6} rows={rows} active={active?.id} open={pick}
                columns={[[ 'Operation / ID',r=><><LinkTo click={()=>pick(r.id)}>{title(r)}</LinkTo><code className="secondary">{r.id}</code></>],
                  ['Started (UTC)',r=><>{when(r.started)}<span className="secondary">{r.user}</span></>],
                  ...((tab===0?[['Progress',r=><Progress row={r}/>],['Failed',r=>r.failed?<LinkTo click={()=>drill(r.id)}><span className="failed-link"><ErrorFilled/>{r.failed}</span></LinkTo>:r.failed??'—']]:
                    tab===1?[['Ended (UTC)',r=>when(r.ended)],['Removal time',r=>when(r.removal)]]:[['Tracking ID',r=>r.trackingId]]) as [string,(r:BatchRow)=>React.ReactNode][]),
                  ['State',r=><State value={r.state}/>]]}/>
            </Theme>
            {active&&<Panel key={active.id} row={active} tab={tab} open={open} access={permissions} close={()=>pick(null)}
              drill={()=>{report(undefined);drill(active.id)}} removal={()=>start({op:'batchRemoval',record:active.id})}
              follow={()=>reset(active.ended?1:0,active.id)}/>}
          </div>
          <div className="spread wrap"><p className="caption">Times are UTC. Progress counts execution jobs. Engine history confirms completion.</p>
          {access.cleanup&&<Button size="sm" kind="ghost" onClick={()=>tenantNavigate('/mission-control/history-cleanup?category=batch&engineId='+encodeURIComponent(engineId))}>View cleanup</Button>}</div>
        </>}</TabPanel>)}</TabPanels>
      </Tabs>}
      </>}
    </>}
    {dialog&&<Confirm review={dialog} engineId={engineId} name={name} done={done} close={()=>open(undefined)}/>}
    </div>
  </PageLayout>
}

export default function BatchesPage(){
  const {selectedEngineId,engines,scope,isResolving}=useEngineSelection()
  const engine=engines.find(e=>e.id===selectedEngineId)
  const {batchId}=useParams()
  const resource={type:'engine' as const,id:engine?.id??null}
  const allowed=useActionDecision('engine.runtime.batches.manage',resource).allowed
  const access:Access={
    'suspend':useActionDecision('engine.runtime.batches.process-instances.suspend',resource).allowed,
    'activate':useActionDecision('engine.runtime.batches.process-instances.activate',resource).allowed,
    'retries':useActionDecision('engine.runtime.batches.jobs.retry',resource).allowed,
    'variables':useActionDecision('engine.runtime.process-instances.variables.update',resource).allowed,
    'message':useActionDecision('engine.runtime.messages.correlate',resource).allowed,
    'cancel-instances':useActionDecision('engine.runtime.batches.process-instances.delete',resource).allowed,
    'delete-instances':useActionDecision('engine.runtime.batches.history.delete',resource).allowed,
    'removal-time':useActionDecision('engine.runtime.batches.removal-time',resource).allowed,
    'suspension':useActionDecision('engine.runtime.batches.suspension.update',resource).allowed,
    'retry':useActionDecision('engine.runtime.batches.jobs.retry',resource).allowed,
    'skip':useActionDecision('engine.runtime.batches.jobs.skip',resource).allowed,
    'cancel':useActionDecision('engine.runtime.batches.cancel',resource).allowed,
    'remove':useActionDecision('engine.runtime.batches.record.delete',resource).allowed,
    'delete-history':useActionDecision('engine.runtime.batches.history.delete',resource).allowed,
    values:useActionDecision('engine.runtime.variables.value.read',resource).allowed,
    cleanup:useActionDecision('engine.runtime.history-cleanup.read',resource).allowed,
  }
  access.variables=access.variables&&access.values
  if(isResolving)return <InlineLoading description="Loading engines…"/>
  if(!engine||!allowed||batchId)return <><EngineSelector size="sm"/><BatchesList/></>
  return <Workspace key={scope+engine.id} engineId={engine.id} name={engine.name} scope={scope} access={access}/>
}
