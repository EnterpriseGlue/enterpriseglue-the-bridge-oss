import { it, expect } from 'vitest';
import { renderInvitation } from '@enterpriseglue/shared/services/email/account-mail.js';

it.each(['tenant','engine','platform_user','project'] as const)('provides complete %s invitation details without an inviter name',resourceType=>{
  const url = 'https://app.example.test/invite';
  const mail = renderInvitation({ resourceType, tenantName:'Northwind', invitedByName:' ', inviteUrl:url,
    to:'alex@example.test',resourceName:'Review',oneTimePassword:'123456' },'Example',{
    subject:'Access {{oneTimePassword}}',htmlTemplate:'<a href="{{inviteUrl}}">Open</a>',textTemplate:'{{inviteUrl}}',
  });
  expect(mail.subject).not.toContain('123456');
  for (const part of [mail.html,mail.text]){
    expect(part.split('123456')).toHaveLength(2);
    expect(part).toContain('An administrator');
    expect(part).toContain(url);
    expect(part).toContain('24 hours');
    if(resourceType!=='platform_user')expect(part).toContain('Northwind');
    if(resourceType==='engine'||resourceType==='project')expect(part).toContain('Review');
  }
});
