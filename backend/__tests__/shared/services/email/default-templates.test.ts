import { describe, it, expect } from 'vitest';
import { accountMessagesSchema, fillMessage } from '@enterpriseglue/shared/services/email/account-messages.js';
import { renderAccountMail, renderInvitation } from '@enterpriseglue/shared/services/email/account-mail.js';
import { defaultTemplates, interpolate, isBuiltIn } from '@enterpriseglue/shared/services/email/template-catalogue.js';
import { testMessages } from '../../../fixtures/account-messages.js';

const url = 'https://app.example.test/invite?token=sample&intent=project';
const to = 'alex+test@example.test';
const name = 'R&D <North> $&';
const params = {to, tenantName:name, inviteUrl:url, resourceType:'project' as const, resourceName:'Order review', invitedByName:'Morgan'};
const account = {to, firstName:'Alex', platformName:'Example', url, temporaryPassword:'sample<&$&'};
const noVariables = (value:string) => expect(value).not.toMatch(/{{[^}]*}}|\b(undefined|null)\b/);

describe('email catalogue and actual message fields', () => {
  it.each(['invite','password_reset','welcome','email_verification'] as const)('fills every %s slot in all alternatives', type => {
    const source = defaultTemplates[type]!;
    expect(isBuiltIn(type,source)).toBe(true);
    const mail = type === 'invite' ? renderInvitation(params,'Example',source) : renderAccountMail(type,account,source);
    for(const text of Object.values(mail)) noVariables(text);
    expect(mail.html).toContain('href="https://app.example.test/invite?token=sample&amp;intent=project"');
    expect(mail.text).toContain(url);
    expect(mail.subject).not.toContain('sample');
    if(type==='welcome'){
      expect(mail.text.split(account.temporaryPassword)).toHaveLength(2);
      expect(mail.html).toContain('sample&lt;&amp;$&amp;');
    }
  });

  it('recognizes the exact SQL seed without confusing an edited template with a default', () => {
    const seed = {subject:"You've been invited to {{platformName}}",
      htmlTemplate:'<h1>Welcome!</h1><p>You have been invited to join {{platformName}}.</p><p><a href="{{inviteUrl}}">Accept Invitation</a></p>',
      textTemplate:'Welcome! You have been invited to join {{platformName}}. Accept here: {{inviteUrl}}'};
    expect(isBuiltIn('invite', seed)).toBe(true);
    expect(isBuiltIn('invite', {...seed, subject:'Custom invitation'})).toBe(false);
  });

  it('supports historical aliases with spacing and escapes values only once', () => {
    const result = renderInvitation(params,'Example',{
      subject:'Invitation from {{ tenantName }}',
      htmlTemplate:'<p>{{organizationName}} · {{resourceName}}</p><a href="{{inviteUrl}}">Open</a>',
      textTemplate:'{{tenantName}} · {{resourceName}} {{inviteLink}}',
    });
    expect(result.subject).toBe('Invitation from '+name);
    expect(result.html).toBe('<p>R&amp;D &lt;North&gt; $&amp; · Order review</p><a href="https://app.example.test/invite?token=sample&amp;intent=project">Open</a>');
    expect(result.text).toBe(name+' · Order review '+url);
    expect(interpolate('{{x}}', {x:'{{second}}',second:'hidden'})).toBe('{{second}}');
  });

  it.each(['{{ typo }}','{{oneTimePassword}}','{{constructor}}','{{missing-key}}','{{}}','{{tenantName','{{{tenantName}}}'])('uses complete fallback for an unresolved %s', slot => {
    const mail=renderInvitation(params,'Example',{subject:slot,htmlTemplate:'<a href="{{inviteUrl}}">Open</a>',textTemplate:'{{inviteLink}}'});
    noVariables(mail.subject+mail.html+mail.text);
    expect(mail.text).toContain('Order review');
    expect(mail.text).toContain(name);
    expect(mail.text).toContain(to);
    expect(mail.text).toContain(url);
  });

  it('disallows unknown placeholders before account messages become active', () => {
    expect(accountMessagesSchema.safeParse(testMessages).success).toBe(true);
    expect(accountMessagesSchema.safeParse({...testMessages,ready:{...testMessages.ready,action:'Open {tenant}'}}).success).toBe(false);
    expect(accountMessagesSchema.safeParse({...testMessages,confirm:'{minutes} minutes {time}'}).success).toBe(false);
    expect(accountMessagesSchema.safeParse({...testMessages,approved:{...testMessages.approved,guide:{label:'Guide',path:'//example.test'}}}).success).toBe(false);
    expect(fillMessage({subject:'{name}',detail:'{name} / {email}',action:'Open {name}'},{name,email:to}))
      .toEqual({subject:name,detail:name+' / '+to,action:'Open '+name});
  });
});
