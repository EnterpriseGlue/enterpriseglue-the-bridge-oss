import { it, expect } from 'vitest';
import { renderAccountMail } from '@enterpriseglue/shared/services/email/account-mail.js';

it.each(['{{resetUrl}}','<a href="https://example.test/">Reset</a><!--{{resetUrl}}-->','<a href="{{resetUrl}}">{{unknown}}</a>'])(
  'uses a usable reset action when saved markup is incomplete (%s)',htmlTemplate=>{
    const url = 'https://app.example.test/reset?token=sample';
    const mail=renderAccountMail('password_reset',{platformName:'Example',to:'alex@example.test',url},
      {subject:'Edited',htmlTemplate,textTemplate:'{{resetUrl}}'});
    expect(mail.subject).toBe('Reset your Example password');
    expect(mail.html).toContain('href="'+url+'"');
    expect(mail.text).toContain(url);
    expect(mail.text).toContain('Hello,');
  });
