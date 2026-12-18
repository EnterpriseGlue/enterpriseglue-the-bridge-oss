import React, { useEffect, useState } from 'react'
import { useLocation } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Accordion, AccordionItem, Button, ContentSwitcher, Dropdown, InlineLoading, InlineNotification, Link, Modal,
  Pagination, ProgressBar, Search, Stack, Switch, Table, TableHead, TableRow, TableHeader, TableBody, TableCell,
  Tab, Tabs, TabList, TabPanels, TabPanel, Tag, TextArea, Tile, StructuredListWrapper, StructuredListBody,
  StructuredListRow, StructuredListCell,
} from '@carbon/react'
import {
  Activity, ArrowLeft, ArrowRight, ChartLine, Checkmark, CheckmarkFilled, ErrorFilled,
  Information, Locked, Notification, Renew, WarningAltFilled,
} from '@carbon/icons-react'
import { AreaChart, LineChart, ScaleTypes } from '@carbon/charts-react'
import '@carbon/charts-react/styles.min.css'
import { consecutive, intervalMs, type Monitoring, type Alert } from '@enterpriseglue/shared/schemas/mission-control/monitoring.js'
import { EngineSelector, useEngineSelection } from '../../../components/EngineSelector'
import { useTenantNavigate } from '../../../shared/hooks/useTenantNavigate'
import { PageLayout, PageHeader } from '../../../shared/components/PageLayout'
import { apiClient, ApiError } from '../../../shared/api/client'
import { useActionDecision } from '../../../shared/auth/guards'
import { EngineAccessError } from '../shared/components/EngineAccessError'
import { rules, states, critical, confidence, status, evidence, destination, fmt, date, utc } from './model'
import './monitoring.css'

const base = '/mission-control-api/monitoring'
const tabs = ['Alerts','Trends','Rules','Data sources']
const metrics = {process:'Eligible process instances',decision:'Eligible decision instances',batch:'Eligible batches'}
const sources = {cleanup:'Cleanup jobs and metrics',history:'History reports',jobs:'Jobs and incidents',batches:'Batch statistics'}
const groups = ['All severities','Critical','Warning']
const keys = <T extends object>(o:T) => Object.keys(o) as Array<keyof T>
const focus = (id:string) => requestAnimationFrame(() => document.getElementById(id)?.focus())
function Pick({id,label,items,value,change}:{id:string;label:string;items:string[];value:string;change:(v:string)=>void}){
  return <Dropdown id={id} hideLabel titleText={label} label={label} items={items} selectedItem={value}
    onChange={({selectedItem})=>{if(selectedItem)change(selectedItem)}} />
}
function link(text:React.ReactNode, open:()=>void, id?:string) {
  return <Link href="#monitoring" id={id} onClick={e=>{e.preventDefault();open()}}>{text}</Link>
}
function Severity({alert}:{alert:Alert}) {
  return critical(alert) ? <Tag type="red" renderIcon={ErrorFilled}>Critical</Tag> :
    <Tag type="warm-gray" className="warning" renderIcon={WarningAltFilled}>Warning</Tag>
}
function Details({pairs}:{pairs:[string,React.ReactNode][]}) {
  return <StructuredListWrapper aria-label="Evidence" className="detail-list" isCondensed>
    <StructuredListBody>{pairs.map(([name,value])=><StructuredListRow key={name}>
      <StructuredListCell>{name}</StructuredListCell><StructuredListCell>{value}</StructuredListCell>
    </StructuredListRow>)}</StructuredListBody>
  </StructuredListWrapper>
}
function Matrix<T>({rows,label,columns}:{rows:T[];label:string;columns:[string,(r:T)=>React.ReactNode][]}) {
  const [small,set]=useState(false)
  const ref=React.useRef<HTMLDivElement>(null)
  useEffect(()=>{
    if (!ref.current || !window.ResizeObserver) return
    const observer=new ResizeObserver(([box])=>set(box.contentRect.width<800))
    observer.observe(ref.current)
    return ()=>observer.disconnect()
  },[])
  return <div ref={ref}>{small?<div className="cards">{rows.map((r,i)=>
    <div key={i} className="card">{columns.map(([name,render],j)=>
      <div key={name} className="spread">{j!==0&&<span className="meta">{name}</span>}{render(r)}</div>)}</div>)}</div>:
    <Table aria-label={label} size="lg"><TableHead><TableRow>{columns.map(([name])=>
      <TableHeader key={name}>{name}</TableHeader>)}</TableRow></TableHead>
      <TableBody>{rows.map((r,i)=><TableRow key={i}>{columns.map(([name,render])=>
        <TableCell key={name}>{render(r)}</TableCell>)}</TableRow>)}</TableBody></Table>}
  </div>
}
function Chart({values,label,end,tiny=false}:{values:number[];label:string;end:number;tiny?:boolean}) {
  const Plot=tiny?AreaChart:LineChart
  const data=values.map((value,i)=>({group:label,day:date(end-(values.length-i-1)*86400000).slice(8),value}))
  return <div className={tiny?'spark':'chart'} aria-hidden={tiny||undefined}>
    <Plot data={data} options={{
      height:tiny?'70px':'250px',animations:false,accessibility:{svgAriaLabel:label},
      axes:{bottom:{mapsTo:'day',scaleType:ScaleTypes.LABELS,visible:!tiny},left:{mapsTo:'value',includeZero:false,visible:!tiny}},
      points:{enabled:!tiny},grid:{x:{enabled:false},y:{enabled:!tiny}},color:{scale:{[label]:'#0f62fe'}},
      curve:'curveLinear',legend:{enabled:false},toolbar:{enabled:false},tooltip:{enabled:!tiny},
    }}/>
  </div>
}
function Summary({data,go}:{data:Monitoring;go:(tab:number)=>void}) {
  const active=data.alerts.filter(a=>!status(a)), high=active.filter(critical).length
  const current=Object.values(data.coverage).filter(c=>c.current&&!c.partial&&!data.stale).length
  const values=consecutive(data.daily,'process',data.checked,7)
  const change=values.length===7&&values[0]>0?(values[6]/values[0]-1)*100:null
  return <div className="summary">
    <Tile className="stat">
      <div className="spread"><h3>Needs review</h3><Notification size={20}/></div>
      <div className="big">{active.length}</div>
      <div className="row minor"><span className="row"><ErrorFilled className="red"/>{high} critical</span>
        <span className="row"><WarningAltFilled className="amber"/>{active.length-high} {active.length-high===1?'warning':'warnings'}</span></div>
    </Tile>
    <Tile className="stat">
      <div className="spread"><h3>Eligible process instances</h3>
        <Button size="sm" kind="ghost" hasIconOnly iconDescription="View trends" renderIcon={ArrowRight} onClick={()=>go(1)}/></div>
      <div className="graph"><div><div className="big">{fmt(values[values.length-1])}</div>
        <div className="minor">{data.stale?'Last known count':change===null?values.length+' of 7 daily samples':(change>0?'+':'')+change.toFixed(1)+'% over 7 days'}</div></div>
        {values.length===7&&<Chart label={metrics.process} end={data.checked} values={values} tiny/>}</div>
    </Tile>
    <Tile className="stat">
      <div className="spread"><h3>Data sources</h3><Button size="sm" kind="ghost" hasIconOnly iconDescription="View coverage" renderIcon={ArrowRight} onClick={()=>go(3)}/></div>
      <div className="big">{current}<span> / 4</span></div>
      <div className="row minor">{current===4?<><CheckmarkFilled className="green"/>All sources current</>:
        <><WarningAltFilled className="amber"/>{data.stale?'Stale observations':'Partial coverage'}</>}</div>
    </Tile>
  </div>
}

type Filters = {q:string; severity:string; group:number; page:number; size:number}
const defaults:Filters={q:'',severity:groups[0],group:0,page:1,size:10}
function Queue({data,filters,set,open,go}:{data:Monitoring;filters:Filters;set:(v:Filters)=>void;open:(a:Alert)=>void;go:(n:number)=>void}){
  const {q,group,severity,size}=filters
  const update=(fields:Partial<Filters>)=>set({...filters,page:1,...fields})
  const buckets=states.map((_,i)=>data.alerts.filter(a=>status(a)===i))
  const rows=buckets[group].filter(a=>(severity===groups[0]||severity===(critical(a)?'Critical':'Warning'))&&
    [rules[a.rule].title,rules[a.rule].source,a.target,evidence(a)].join(' ').toLowerCase().includes(q.trim().toLowerCase()))
    .sort((a,b)=>Number(critical(b))-Number(critical(a))||b.first-a.first)
  const page=Math.min(filters.page,Math.ceil(rows.length/size)||1)
  const selected=rows.slice((page-1)*size,page*size)
  return <Stack gap={5}><Summary data={data} go={go}/>
    <Tile className="sheet">
      <div className="spread pad filters"><h2>Alert queue</h2>
        <ContentSwitcher size="md" selectedIndex={group} onChange={v=>update({group:v.index})} aria-label="Alert status">
          {states.map((s,i)=><Switch key={s} name={s} text={s+' ('+buckets[i].length+')'}/>)}
        </ContentSwitcher>
        <div className="compact"><Pick id="alert-group" label="Alert status" items={states} value={states[group]} change={s=>update({group:states.indexOf(s)})}/></div>
      </div>
      <div className="toolbar">
        <Search id="monitor-search" size="md" labelText="Search alerts" placeholder="Search by alert, job or batch ID" value={q} onChange={e=>update({q:e.target.value})} onClear={()=>update({q:''})}/>
        <Pick id="monitor-severity" label="Severity" items={groups} value={severity} change={v=>update({severity:v})}/>
      </div>
      {rows.length?<><Matrix label="Alert queue" rows={selected} columns={[
        ['Alert',a=><div>{link(rules[a.rule].title,()=>open(a),'alert-'+a.id)}<span className="secondary">{rules[a.rule].source} · {a.target}</span></div>],
        ['Severity',a=><Severity alert={a}/>],['Latest evidence',evidence],['Confidence',a=>confidence(a,data)],
        [group===2?'Recovered':group===1?'Acknowledged by':'First seen',a=>group===2?utc(a.recovered!):group===1?a.acknowledgment?.user:utc(a.first)],
      ]}/>
      {rows.length>10&&<Pagination page={page} pageSize={size} pageSizes={[10,25,50]} totalItems={rows.length} onChange={v=>update({page:v.page,size:v.pageSize})}/>}</>:
        <div className="empty"><Information size={32}/><h3>{buckets[group].length?'No matching alerts':group?'No '+states[group].toLowerCase()+' alerts':'No alerts need review'}</h3>
          {buckets[group].length?<Button kind="tertiary" size="sm" onClick={()=>update({q:'',severity:groups[0]})}>Clear filters</Button>:
            <p>Check data sources for missing or delayed observations.</p>}</div>}
    </Tile>
  </Stack>
}

function Trends({data,go}:{data:Monitoring;go:(i:number)=>void}){
  const [key,pick]=useState<keyof typeof metrics>('process')
  const [days,range]=useState(7)
  const values=consecutive(data.daily,key,data.checked,days)
  const current=values[values.length-1],delta=current-values[0]
  const project=values.length>=7&&!data.stale
  const rows=data.daily.slice(-days).reverse()
  return <div className="columns">
    <Tile className="pad"><Stack gap={4}>
      <div className="spread filters"><h2>Eligible history</h2><div className="range">
        <Pick id="monitor-range" label="Time range" items={['7 days','14 days']} value={days+' days'} change={s=>range(parseInt(s))}/>
      </div></div>
      <div className="pickmetric"><Pick id="monitor-metric" label="Measure" items={Object.values(metrics)} value={metrics[key]}
        change={v=>pick(keys(metrics).find(k=>metrics[k]===v)!)}/></div>
      <div className="row wrap"><span className="big">{fmt(current)}</span>
        {project&&<Tag type="blue">{delta>0?'+':''}{fmt(delta)} across {values.length} samples</Tag>}</div>
      {project?<><p className="muted">{date(data.checked-(values.length-1)*86400000)} – {date(data.checked)} · UTC</p>
        <Chart key={key+days} label={metrics[key]} values={values} end={data.checked}/></>:
        <div className="empty"><ChartLine size={32}/><h3>{data.stale?'Stale observations':'Building a baseline'}</h3>
          <p>Seven consecutive daily counts and a current observation are required for a projection.</p></div>}
      <Accordion><AccordionItem title="View daily counts">
        <Matrix label="Daily counts" rows={rows} columns={[['Observation',r=>utc(r.at)],['Eligible',r=>fmt(r[key])]]}/>
      </AccordionItem></Accordion>
    </Stack></Tile>
    <Stack gap={5}>
      <Tile className="pad"><Stack gap={4}>
        <div className="spread"><h3>7-day projection</h3><ChartLine size={20}/></div>
        {project?<><div className="big">{fmt(Math.max(0,Math.round(current+7*delta/(values.length-1))))}</div>
          <p>{metrics[key]} on {date(data.checked+7*86400000)} if the average daily change continues. Cleanup and retention changes can alter this estimate.</p></>:
          <p>{data.stale?'Refresh observations to resume projections.':'Insufficient data'}</p>}
        <p className="muted">Counts only. Storage size is unavailable.</p>
      </Stack></Tile>
      <Tile className="pad"><Stack gap={4}><h3>Sample coverage</h3>
        <ProgressBar label={values.length+' of '+days+' consecutive daily samples'} value={values.length*100/days}/>
        <p>Daily counts are kept for 30 days for this tenant and engine.</p>
        {link('Check data sources',()=>go(3))}
      </Stack></Tile>
    </Stack>
  </div>
}

function Rules({data}:{data:Monitoring}){
  return <div className="columns">
    <Tile className="sheet">
      <div className="pad"><h2>Alert rules</h2><p className="muted gap">Select a condition to inspect its evidence requirements.</p></div>
      <Accordion size="lg">{keys(rules).map(id=><AccordionItem key={id}
        title={<span className="row"><span>{rules[id].title}</span>{data.unknown.includes(id)&&<Tag size="sm" type="gray">Insufficient evidence</Tag>}</span>}>
        <Stack gap={4}><p>{rules[id].condition}</p><p>{rules[id].advice}</p></Stack>
      </AccordionItem>)}</Accordion>
    </Tile>
    <Stack gap={5}>
      <Tile className="pad"><Stack gap={4}><h3>Repeat notifications</h3>
        <p>Repeated checks update one alert per tenant, engine, rule and target. In-app reminders to the engine owner wait at least 30 minutes.</p>
        <p>Acknowledgement stops reminders for this occurrence. Two clear checks confirm recovery. A later failure opens a new alert.</p>
      </Stack></Tile>
      <Tile className="pad"><Stack gap={4}><h3>Cleanup schedule</h3><div><Tag renderIcon={Locked} type="gray">Read-only</Tag></div>
        <p>{!data.window?'Schedule unavailable':!data.window.enabled?'Cleanup disabled':data.window.start&&data.window.end?
          utc(Date.parse(data.window.start))+' – '+utc(Date.parse(data.window.end)):'No window reported'}</p>
        <p className="muted">The engine owner manages this window.</p>
      </Stack></Tile>
    </Stack>
  </div>
}
function Sources({data}:{data:Monitoring}){
  return <Stack gap={5}>
    <Tile className="sheet"><div className="pad"><h2>Observation coverage</h2></div>
      <Matrix label="Observation coverage" rows={keys(sources)} columns={[
        ['Source',key=>sources[key]],['Frequency',key=>key==='history'?'Daily':'Every 5 min'],
        ['Last success',key=>utc(data.coverage[key].success)],
        ['Status',key=>data.stale?<Tag type="gray">Stale</Tag>:!data.coverage[key].current?<Tag type="red">Unavailable</Tag>:
          data.coverage[key].partial?<Tag type="warm-gray">Partial</Tag>:<Tag type="green">Current</Tag>],
      ]}/>
    </Tile>
    <Tile className="pad"><Stack gap={4}><h3>Collection boundaries</h3>
      <p>Only this tenant’s authorized engine is included. Missing evidence cannot clear an alert.</p>
      {data.unknown.length>0&&<p>Insufficient evidence for {data.unknown.map(k=>rules[k].title.toLowerCase()).join(', ')}.</p>}
      {data.unknown.includes('lock')
        ? <p>Lock monitoring needs complete lock data. For stock Camunda Run and Operaton Run, check the read-only job locks extension and its permissions.</p>
        : <p>Lock monitoring checks for the same active job lock over 30 minutes. Monitoring never releases a lock.</p>}
      <Details pairs={[['Failed job incidents',fmt(data.incidents)],...keys(metrics).map(k=>
        [metrics[k].replace('Eligible ','')+' removed today (UTC)',fmt(data.removals?.[k])] as [string,string])]}/>
    </Stack></Tile>
  </Stack>
}

function Investigation({data,a,name,engineId,back,refresh,allowed,busy,submit,message,uncertain,remember}:{
  data:Monitoring; a:Alert; name:string; engineId:string; back:()=>void; refresh:()=>void; allowed:boolean
  busy:boolean; submit:(input:{alertId:string;revision:string;reason:string})=>Promise<void>; message:string; uncertain:boolean; remember:()=>void
}){
  const {tenantNavigate,tenantSlug}=useTenantNavigate()
  const [revision,review]=useState(''),[note,setNote]=useState('')
  const rule=rules[a.rule],ack=a.acknowledgment
  const scope=(tenantSlug||'default')+' · '+name
  const blocked=!allowed?'Read-only access':data.stale||data.unknown.includes(a.rule)?'Current evidence required':uncertain?'Check status before continuing':''
  const changed=revision!==data.revision
  const close=()=>{if(!busy){review('');setNote('');focus('monitor-ack')}}
  const events:[number,string,string][]=[
    ...(a.recovered?[[a.recovered,'Recovered','Two observations confirmed recovery.'] as [number,string,string]]:[]),
    [a.last,'Latest evidence',evidence(a)],
    ...(ack?[[ack.at,'Acknowledged by '+ack.user,ack.note] as [number,string,string]]:[]),
    [a.first,'Alert opened',rule.condition],
  ]
  return <Stack gap={5}>
    <div>{link(<><ArrowLeft/>Back to alerts</>,back)}</div>
    <div className="spread wrap"><div><h2 id="monitor-title" tabIndex={-1}>{rule.title}</h2>
      <div className="row wrap gap"><Severity alert={a}/><Tag type={a.recovered?'green':ack?'purple':'blue'}>{states[status(a)]}</Tag>
        <span className="meta">{scope}</span></div></div>
      {!ack&&!a.recovered&&<div><Button size="md" id="monitor-ack" disabled={!!blocked||busy} renderIcon={Checkmark} onClick={()=>review(data.revision)}>Acknowledge</Button>
        {blocked&&<p className="muted gap">{blocked}</p>}</div>}
    </div>
    {message&&<InlineNotification kind="warning" lowContrast hideCloseButton title={message}/>}
    {uncertain&&<Button size="md" kind="tertiary" renderIcon={Renew} onClick={refresh}>Check status</Button>}
    {a.recovered?<InlineNotification kind="success" lowContrast hideCloseButton title="Recovery confirmed" subtitle="Two clear observations closed this occurrence."/>:
      ack?<InlineNotification kind="success" lowContrast hideCloseButton title="Acknowledged" subtitle={ack.note+' · Reminders paused while monitoring continues.'}/>:null}
    <div className="columns investigation">
      <Stack gap={5}>
        <Tile className="pad"><Stack gap={4}>
          <div className="spread wrap"><h2>Evidence</h2><Tag type={confidence(a,data)==='High'?'green':'gray'}>{confidence(a,data)} confidence</Tag></div>
          <p>{evidence(a)}</p>
          <Details pairs={[[rule.source,a.target],['Rule',rule.condition],['Last successful observation',utc(a.last)],['First seen',utc(a.first)],
            ['Observations grouped',a.observations],['Last notification',utc(a.notified)],
            ['Reminders',a.recovered?'Stopped after recovery':ack?'Paused for this occurrence':'At most once every 30 minutes']]}/>
        </Stack></Tile>
        <Tile className="pad"><h2>Activity</h2><ol className="timeline">
          {events.sort((x,y)=>y[0]-x[0]).map(([at,title,detail])=><li key={title}><span className="when">{utc(at)}</span>
            <div><h4>{title}</h4><p className="muted">{detail}</p></div></li>)}
        </ol></Tile>
      </Stack>
      <Stack gap={5}>
        <Tile className="pad"><Stack gap={4}><h3>{a.recovered?'Follow-up':'Recommended next step'}</h3>
          <p>{a.recovered?'Review the confirmed result with the engine owner.':rule.advice}</p>
          <Button size="md" kind="tertiary" renderIcon={ArrowRight} onClick={()=>{remember();tenantNavigate(destination(engineId,a))}}>Open {rule.source}</Button>
          <p className="muted boundary">Opens {a.target} on {name}. No engine action runs here.</p>
        </Stack></Tile>
        <Tile className="pad"><Stack gap={4}><h3>Recovery safeguards</h3>
          <div><Tag renderIcon={Locked} type="blue">Recommendations only</Tag></div>
          <p>Review the target and confirm changes separately with current permissions. Acknowledgement cannot authorize recovery.</p>
        </Stack></Tile>
      </Stack>
    </div>
    {revision&&<Modal open size="sm" modalHeading="Acknowledge alert" modalLabel={scope}
      primaryButtonText="Acknowledge" secondaryButtonText="Cancel" selectorPrimaryFocus="#monitor-note"
      primaryButtonDisabled={!!blocked||busy||changed||!note.trim()} onRequestClose={close}
      onRequestSubmit={async()=>{await submit({revision,alertId:a.id,reason:note.trim()});review('');setNote('');focus('monitor-title')}}>
      <Stack gap={5}><div><h3>{rule.title}</h3><p>{rule.source} · {a.target}</p></div>
        <p>Pause reminders for this occurrence for everyone on this engine. Monitoring continues until two checks confirm recovery.</p>
        <p>Your user ID, time and note will appear in the activity log. The engine stays unchanged.</p>
        <TextArea id="monitor-note" labelText="Handoff note" helperText="Keep personal data and secrets out of the note." rows={3}
          maxLength={180} enableCounter value={note} onChange={e=>setNote(e.target.value.replace(/[\r\n]/g,' '))}/>
        {changed&&<p role="alert">Evidence changed. Close and review the current alert.</p>}
        {busy&&<InlineLoading description="Saving acknowledgement…"/>}
      </Stack>
    </Modal>}
  </Stack>
}

function Workspace({engineId,scope,name}:{engineId:string;scope:string;name:string}){
  const resource={type:'engine' as const,id:engineId}
  const read=useActionDecision('engine.runtime.monitoring.read',resource)
  const view=useActionDecision('engine.instances.read',resource)
  const allowed=useActionDecision('engine.runtime.monitoring.acknowledge',resource).allowed
  const client=useQueryClient()
  const location=useLocation()
  const returnKey=['monitoring-return',scope,engineId,location.key]
  const [saved]=useState(()=>client.getQueryData<{filters:Filters;selected:string}>(returnKey))
  const [filters,set]=useState(saved?.filters??defaults),[selected,select]=useState(saved?.selected??''),[tab,go]=useState(0)
  const remember=()=>client.setQueryData(returnKey,{filters,selected})
  const [busy,wait]=useState(false),[message,notify]=useState(''),[uncertain,verify]=useState('')
  const key=['mission-control','monitoring',scope,engineId]
  const query=useQuery({
    queryKey:key,enabled:read.allowed&&view.allowed,gcTime:0,retry:false,refetchInterval:intervalMs,
    queryFn:async({signal})=>{
      const result=await apiClient.get<Monitoring>(base,{engineId},{credentials:'include',cache:'no-store',signal})
      if(result.engineId!==engineId)throw new Error('Unexpected engine')
      return result
    },
  })
  if(!read.allowed||!view.allowed||query.error instanceof ApiError&&[403,404].includes(query.error.status))return <EngineAccessError status={403}/>
  if(query.isError)return <Tile><Stack gap={4}><InlineNotification kind="error" hideCloseButton lowContrast title="Monitoring unavailable" subtitle="The alert count is unknown. Check the connection and access."/>
    <Button size="sm" kind="tertiary" onClick={()=>void query.refetch()}>Check status</Button></Stack></Tile>
  if(!query.data)return <InlineLoading description="Loading observations and alerts…"/>
  const data = query.data
  const a=data.alerts.find(item=>item.id===selected)
  const refresh=async()=>{
    const result=await query.refetch()
    if(result.isSuccess){verify('');notify('')}
  }
  const submit=async(input:{alertId:string;revision:string;reason:string})=>{
    if(busy||!allowed||uncertain===input.alertId||input.revision!==data.revision)return
    wait(true)
    try {
      const saved=await apiClient.post<Monitoring>(base+'/acknowledge',{engineId,...input,confirmed:true},{credentials:'include'})
      if(saved.engineId!==engineId||!saved.alerts.some(v=>v.id===input.alertId&&v.acknowledgment))throw new Error('Unverified')
      client.setQueryData(key,saved)
      notify('')
    }catch(error){
      if(error instanceof ApiError&&error.status<500){
        notify('Acknowledgement rejected. Review the refreshed evidence and your permissions.')
        await query.refetch()
      }else{
        verify(input.alertId)
        notify('Acknowledgement unconfirmed. Check the saved status before trying again.')
      }
    }finally{wait(false)}
  }
  const open=(item:Alert)=>{select(item.id);notify(item.id===uncertain?'Acknowledgement unconfirmed. Check the saved status.':'');focus('monitor-title')}
  const back=()=>{
    if(a)set({...filters,group:status(a),page:filters.group===status(a)?filters.page:1})
    select('');notify('');focus('alert-'+selected)
  }
  return <div id="monitoring">
    {data.stale&&<InlineNotification kind="warning" lowContrast hideCloseButton title="Stale observations" subtitle="Projections and acknowledgements are paused."/>}
    {!Object.values(data.coverage).some(c=>c.current)&&<InlineNotification kind="error" lowContrast hideCloseButton title="No current observations" subtitle="Existing alerts stay open. The current count is unknown."/>}
    {a?<Investigation key={a.id} {...{data,a,name,engineId,back,refresh,allowed,busy,submit,message,remember}} uncertain={uncertain===a.id}/>:
      <Tabs selectedIndex={tab} onChange={e=>go(e.selectedIndex)}>
        <div className="spread tabbar">
          <TabList aria-label="Monitoring views">{tabs.map(t=><Tab key={t}>{t}</Tab>)}</TabList>
          <div className="row checked" role="status"><span className="meta">Updated {utc(data.checked)}</span>
            <Button kind="ghost" size="sm" hasIconOnly iconDescription="Refresh observations" tooltipAlignment="end"
              renderIcon={Renew} disabled={query.isFetching} onClick={()=>void refresh()}/></div>
        </div>
        <TabPanels>{tabs.map((title,i)=><TabPanel className="workspace" key={title}>{tab===i&&(
          i===0?<Queue {...{filters,set,data,open,go}}/>:i===1?<Trends {...{data,go}}/>:i===2?<Rules data={data}/>:<Sources data={data}/>
        )}</TabPanel>)}</TabPanels>
      </Tabs>}
  </div>
}
export default function MonitoringPage(){
  const {selectedEngineId,engines,scope,isResolving}=useEngineSelection()
  const engine=engines.find(e=>e.id===selectedEngineId)
  if(isResolving)return <InlineLoading description="Loading engines…"/>
  if(!engine)return <EngineAccessError status={404}/>
  return <PageLayout className="eg-monitor">
    <PageHeader title="Monitoring" icon={Activity} variant="productive" actions={<EngineSelector size="sm" style={{width:'100%'}}/>}/>
    <Workspace key={scope+':'+engine.id} engineId={engine.id} name={engine.name} scope={scope}/>
  </PageLayout>
}
