-- Optional follow-up in the same disposable fixture after live.mjs.
update ACT_HI_PROCINST set STATE_=null, DELETE_REASON_='synthetic cancellation'
 where PROC_DEF_KEY_='ScaleOrders' and PROC_INST_ID_='scale-000000001' and BUSINESS_KEY_=PROC_INST_ID_;
update ACT_HI_PROCINST set STATE_=null
 where PROC_DEF_KEY_='ScaleOrders' and PROC_INST_ID_='scale-000000002' and BUSINESS_KEY_=PROC_INST_ID_;
commit;
