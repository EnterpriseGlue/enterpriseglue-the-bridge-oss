-- Disposable Operaton test schema only. Run after template.mjs.
\set ON_ERROR_STOP on
do $$ begin
  if current_user <> 'scale' or current_database() <> 'scale'
    or (select count(*) from act_hi_procinst where proc_def_key_ = 'ScaleOrders') <> 1
  then raise exception 'Expected a fresh scale fixture'; end if;
end $$;
\timing on
insert into ACT_HI_PROCINST (ID_,PROC_INST_ID_,BUSINESS_KEY_,PROC_DEF_KEY_,PROC_DEF_ID_,START_TIME_,END_TIME_,DURATION_,START_ACT_ID_,END_ACT_ID_,ROOT_PROC_INST_ID_,STATE_)
select ident,ident,ident,proc_def_key_,proc_def_id_,ts,ts+interval '1 second',1000,start_act_id_,end_act_id_,ident,state_
from (select 'scale-'||lpad(i::text,9,'0') ident,t.start_time_- ((i+3)/4)*interval '30 seconds' ts, t.* from ACT_HI_PROCINST t cross join generate_series(1,9999999) i where t.proc_def_key_='ScaleOrders' and business_key_='scale-real') s;
vacuum analyze ACT_HI_PROCINST;
select count(*),count(STATE_),min(start_time_),max(start_time_) from ACT_HI_PROCINST where PROC_DEF_KEY_='ScaleOrders';
analyze ACT_RE_PROCDEF;
analyze ACT_RU_EXECUTION;
