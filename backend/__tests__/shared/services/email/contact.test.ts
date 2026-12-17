import { it, expect } from 'vitest';
import { support } from '@enterpriseglue/shared/services/email/default-templates.js';

it('keeps the reply address visible, escapes the subject and handles a missing message',()=>{
  const mail = support({userEmail:'alex+help@example.test',subject:'R&D <support>\nQuestion',message:' '});
  expect(mail.subject).toBe('[EnterpriseGlue Support] R&D <support> Question');
  expect(mail.html).toContain('R&amp;D &lt;support&gt;');
  for (const part of [mail.html,mail.text]) {
    expect(part).toContain('alex+help@example.test');
    expect(part).toContain('(No message provided)');
  }
});
