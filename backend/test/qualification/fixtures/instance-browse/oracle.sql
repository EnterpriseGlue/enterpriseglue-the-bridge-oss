-- Disposable Operaton test schema only. Run after template.mjs.
whenever sqlerror exit failure
set timing on
declare
  template ACT_HI_PROCINST%rowtype;
  existing integer;
begin
  select count(*) into existing from ACT_HI_PROCINST where PROC_DEF_KEY_=N'ScaleOrders';
  if user <> 'SCALE' or existing <> 1 then raise_application_error(-20122,'Expected a fresh scale fixture'); end if;
  select * into template from ACT_HI_PROCINST where PROC_DEF_KEY_=N'ScaleOrders' and BUSINESS_KEY_=N'scale-real' and STATE_=N'COMPLETED';
  insert /*+ append */ into ACT_HI_PROCINST
      (ID_,PROC_INST_ID_,BUSINESS_KEY_,PROC_DEF_KEY_,PROC_DEF_ID_,START_TIME_,END_TIME_,DURATION_,START_ACT_ID_,END_ACT_ID_,ROOT_PROC_INST_ID_,STATE_)
    select ident, ident, ident, template.PROC_DEF_KEY_,template.PROC_DEF_ID_,ts,ts+numtodsinterval(1,'SECOND'),1000,
      template.START_ACT_ID_,template.END_ACT_ID_,ident,template.STATE_ from
      (select 'scale-'||to_char(level,'FM000000000') ident, template.START_TIME_ - numtodsinterval(ceil(level/4)*30,'SECOND') ts
       from dual connect by level<=1999999);
  if sql%rowcount != 1999999 then raise_application_error(-20123,'unexpected fixture size'); end if;
  commit;
end;
/
begin
  dbms_stats.gather_table_stats(user,'ACT_HI_PROCINST',cascade=>true);
  dbms_stats.gather_table_stats(user,'ACT_RE_PROCDEF',cascade=>true);
end;
/
select count(*), count(STATE_),min(start_time_),max(start_time_) from ACT_HI_PROCINST where PROC_DEF_KEY_=N'ScaleOrders';
