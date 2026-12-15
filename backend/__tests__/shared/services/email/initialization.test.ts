import {expect, it, vi} from 'vitest';
import {seedInitialData} from '@enterpriseglue/shared/db/run-migrations.js';
import {getDataSource} from '@enterpriseglue/shared/db/data-source.js';
import {EmailTemplate} from '@enterpriseglue/shared/infrastructure/persistence/entities/EmailTemplate.js';

vi.mock('@enterpriseglue/shared/db/data-source.js', () => ({ getDataSource:vi.fn(), adapter:{} }));
vi.mock('@enterpriseglue/shared/services/platform-admin/permissions.js',()=>({
  permissionService:{seedRbacFoundation:async()=>{}},
}));
vi.mock('@enterpriseglue/shared/services/platform-admin/AuthzGroupService.js',()=>({
  authzGroupService:{
    seedDefaultPlatformGroups:async()=>({groups:0,assignments:0}),
    backfillAuthenticatedUserMemberships:async()=>({created:0,scanned:0}),
    backfillLegacyPlatformAdministratorMemberships:async()=>({created:0,scanned:0}),
  },
}));

it('fills only missing templates and keeps saved, disabled and legacy rows across restarts',async()=>{
  const existing = [{type:'invite',subject:'Custom invitation',isActive:false},
    {type:'verification',subject:'Custom verification',isActive:true}];
  const rows = structuredClone(existing);
  const templates = {
    find:async()=>rows,
    insert:vi.fn(async(row:typeof rows[number])=>{rows.push(row)}),
    upsert:vi.fn(),update:vi.fn(),
  };
  const other = {upsert:vi.fn(),findOne:async()=>({}),findOneBy:async()=>({status:'active'})};
  const manager = {getRepository:(entity:unknown)=>entity===EmailTemplate?templates:other};
  vi.mocked(getDataSource).mockResolvedValue({...manager,
    transaction:(fn:(store:typeof manager)=>Promise<unknown>)=>fn(manager),
  } as never);
  await seedInitialData();
  await seedInitialData();
  expect(rows.slice(0,2)).toEqual(existing);
  expect(rows.map(row=>row.type)).toEqual(['invite','verification','password_reset','welcome']);
  expect(templates.insert).toHaveBeenCalledTimes(2);
  expect(templates.upsert).not.toHaveBeenCalled();
  expect(templates.update).not.toHaveBeenCalled();
  for(const [row] of templates.insert.mock.calls)expect(row).toMatchObject({
    htmlTemplate:expect.stringContaining('class="mail"'),textTemplate:expect.any(String),isActive:true,
  });
});
