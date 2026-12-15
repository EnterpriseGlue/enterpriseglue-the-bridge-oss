import { expect, it, vi } from 'vitest';
import { getDataSource } from '@enterpriseglue/shared/db/data-source.js';
import { emailTemplateService } from '@enterpriseglue/shared/services/admin/EmailTemplateService.js';
import { renderAccountMail, renderInvitation } from '@enterpriseglue/shared/services/email/account-mail.js';
import { getActiveTemplateByType } from '@enterpriseglue/shared/services/email/utils.js';
import { defaultTemplates } from '@enterpriseglue/shared/services/email/template-catalogue.js';

vi.mock('@enterpriseglue/shared/db/data-source.js', () => ({ getDataSource: vi.fn() }));
vi.mock('@enterpriseglue/shared/services/platform-admin/AdminConfigObjectOwnershipService.js', () => ({
  adminConfigObjectOwnershipService: {},
}));

const url = 'https://app.example.test/invite?test=1&mode=preview';
const to = 'alex+test@example.test';
const name = 'R&D Studio';

it.each([
  ['invite','inviteUrl'], ['welcome','loginUrl'], ['password_reset','resetUrl'],
  ['verification','verificationUrl'], ['email_verification','verifyLink'],
] as const)('renders the same saved %s fields in preview and delivery', async (type, key) => {
  const row = { id:'sample', type, isActive:true, variables:'[]',
    subject:'{{platformName}} for {{email}}',
    htmlTemplate:'<a href="{{ '+key+' }}">{{platformName}}</a>',
    textTemplate:'{{platformName}} {{'+key+'}}',
  };
  vi.mocked(getDataSource).mockResolvedValue({
    getRepository: () => ({
      findOne: async () => ({ emailPlatformName: name }),
      findOneBy: async (query:{id?:string;type?:string}) => query.id===row.id || query.type===type ? row : null,
    }),
  } as never);
  const canonical = type === 'verification' ? 'email_verification' : type;
  expect((await emailTemplateService.getById('sample')).type).toBe(canonical);
  const preview = await emailTemplateService.preview('sample',{[key]:url,email:to});
  const override = await getActiveTemplateByType(canonical);
  const sent = canonical==='invite'
    ? renderInvitation({to,inviteUrl:url,invitedByName:'Morgan',tenantName:name,resourceType:'tenant'},name,override)
    : renderAccountMail(canonical,{to,platformName:name,url,temporaryPassword:'Example only'},override);
  expect(preview).toEqual(sent);
  expect(sent.subject).toBe(name+' for '+to);
  expect(sent.html).toContain('href="https://app.example.test/invite?test=1&amp;mode=preview">R&amp;D Studio</a>');
  expect(sent.text).toContain(name+' '+url);
  if (canonical==='welcome') {
    for (const part of [preview.html,preview.text]) expect(part.split('Example only')).toHaveLength(2);
  }
  row.isActive=false;
  expect(await getActiveTemplateByType(canonical)).toBeNull();
});

it('previews defaults with sample data, including the project and its organization',async()=>{
  const row = {...defaultTemplates.invite!,id:'sample',type:'invite',isActive:true};
  vi.mocked(getDataSource).mockResolvedValue({getRepository:()=>({
    findOne:async()=>null,findOneBy:async()=>row,
  })} as never);
  expect(await getActiveTemplateByType('invite')).toBeNull();
  const mail=await emailTemplateService.preview('sample');
  for(const field of ['Order review','Northwind Labs','Morgan','alex@example.test','24 hours']){
    expect(mail.html).toContain(field);
    expect(mail.text).toContain(field);
  }
});
