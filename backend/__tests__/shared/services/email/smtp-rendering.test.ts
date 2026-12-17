import {sendPasswordResetEmail} from '@enterpriseglue/shared/services/email/password.js';
import {sendContactAdminEmail} from '@enterpriseglue/shared/services/email/contact.js';
import {sendWelcomeEmail} from '@enterpriseglue/shared/services/email/auth.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SendMailOptions, TransportOptions } from 'nodemailer';
import { getDataSource } from '@enterpriseglue/shared/db/data-source.js';
import { EmailSendConfig } from '@enterpriseglue/shared/infrastructure/persistence/entities/EmailSendConfig.js';
import { Tenant } from '@enterpriseglue/shared/infrastructure/persistence/entities/Tenant.js';
import { User } from '@enterpriseglue/shared/infrastructure/persistence/entities/User.js';
import { sendVerificationEmail } from '@enterpriseglue/shared/services/email/auth.js';
import { sendCloudOrganizationNotification, sendMembershipDecisionEmail } from '@enterpriseglue/shared/services/email/cloud-organization.js';
import { sendInvitationEmail } from '@enterpriseglue/shared/services/email/invitation.js';
import { sendTenantDiscoveryEmail } from '@enterpriseglue/shared/services/email/tenant-discovery.js';
import { renderCloudEmail } from '@enterpriseglue/shared/services/email/cloud-template.js';
import { encrypt } from '@enterpriseglue/shared/utils/crypto.js';

const { messages, transportOptions } = vi.hoisted(() => ({
  messages: [] as string[],
  transportOptions: [] as TransportOptions[],
}));

vi.mock('nodemailer', async (importOriginal) => {
  const actual = await importOriginal<typeof import('nodemailer')>();
  return {
    ...actual,
    createTransport(options: TransportOptions) {
      transportOptions.push(options);
      const transport = actual.createTransport({ ...options, streamTransport: true, buffer: true });
      return {
        async sendMail(mail: SendMailOptions) {
          const result = await transport.sendMail(mail);
          messages.push(result.message.toString());
          return result;
        },
      };
    },
  };
});

vi.mock('@enterpriseglue/shared/db/data-source.js', () => ({ getDataSource: vi.fn() }));
vi.mock('@enterpriseglue/shared/config/index.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@enterpriseglue/shared/config/index.js')>();
  return { ...actual, config: { ...actual.config, documentationOrigin:'https://docs.example.test', cloudOrganizationReviewEmail:'review@example.test',
    accountMessages: ((messages) => ({...messages, ready:{...messages.ready,guide:{path:'/docs/first-project',label:'First project'}}}))(
      (await import('../../../fixtures/account-messages.js')).testMessages), tenancyCloudRequired: true,
    cloudAccountIdentityEnabled: true, frontendUrl: 'https://app.example.test' } };
});

const inbox = 'reader@example.test';
const organizationName = 'Research & <Training>';
const verificationUrl = 'https://app.example.test/verify?token=sample&intent=signup';
const inviteUrl = 'https://app.example.test/invite?token=sample&intent=project';

function messageBody(message: string, type: 'text/plain' | 'text/html') {
  const part = message.split('\r\n--').find((entry) => entry.includes(`\r\nContent-Type: ${type};`));
  expect(part, `Expected a ${type} MIME part`).toBeDefined();
  const headerEnd = part!.indexOf('\r\n\r\n');
  const headers = part!.slice(0, headerEnd);
  const body = part!.slice(headerEnd + 4);
  if (headers.includes('Content-Transfer-Encoding: base64')) return Buffer.from(body, 'base64').toString('utf8');
  if (headers.includes('Content-Transfer-Encoding: quoted-printable')) {
    return Buffer.from(body.replace(/=\r\n/g, '').replace(/=([0-9A-F]{2})/g, (_, hex) =>
      String.fromCharCode(parseInt(hex, 16))), 'latin1').toString('utf8');
  }
  return body;
}

describe('transactional emails over SMTP', () => {
  beforeEach(() => {
    messages.length = 0;
    transportOptions.length = 0;
    const config = {
      provider: 'smtp', apiKeyEncrypted: encrypt('test-only'), fromName: 'EnterpriseGlue R&D',
      fromEmail: 'notifications@example.test', smtpHost: 'smtp.example.test', smtpPort: 465,
    };
    vi.mocked(getDataSource).mockResolvedValue({
      getRepository: (entity: unknown) => ({
        findOneBy: async () => entity === EmailSendConfig ? config : entity === User ? { email: inbox } : entity === Tenant ? { name: organizationName, slug: 'research' } : null,
      }),
    } as never);
  });

  it('sends consistent welcome, reset and support bodies with no missing fields', async () => {
    await sendWelcomeEmail({to:inbox,temporaryPassword:'sample<&>'});
    await sendPasswordResetEmail({to:inbox,resetToken:'one+two'});
    await sendContactAdminEmail({userEmail:inbox,subject:'Help & support',message:'A < B'});
    expect(messages).toHaveLength(3);
    for (const raw of messages) {
      expect(messageBody(raw,'text/html')).toContain('class="mail"');
      for (const part of ['text/plain','text/html'] as const)
        expect(messageBody(raw,part)).not.toMatch(/{{|undefined|localhost|linear-gradient/);
    }
    expect(messageBody(messages[0]!,'text/html')).toContain('sample&lt;&amp;&gt;');
    expect(messageBody(messages[0]!,'text/plain')).toContain('https://app.example.test/login');
    expect(messageBody(messages[1]!,'text/plain')).toContain('/password-reset?token=one%2Btwo');
    expect(messageBody(messages[2]!,'text/html')).toContain('A &lt; B');
  });

  it('keeps approval and decline decisions and addresses distinct', async () => {
    const requestId='51e4c1fd-08a0-4b13-b944-c7a8db607ef1';
    const common={schemaName:'cloud-organization-notification',schemaVersion:1,requestId,accountId:'reader',name:organizationName,email:inbox,slug:'research'} as const;
    await sendCloudOrganizationNotification({...common,kind:'review_requested'});
    await sendCloudOrganizationNotification({...common,kind:'rejected',reason:'Choose a new name <please>'});
    expect(messages[0]).toContain('To: review@example.test');
    expect(messages[1]).toContain('To: '+inbox);
    for(const decision of ['approve','decline']){
      const prefix='https://app.example.test/example/review?request='+requestId;
      expect(messageBody(messages[0]!,'text/plain')).toContain(prefix+'&decision='+decision);
      expect(messageBody(messages[0]!,'text/html')).toContain(prefix+'&amp;decision='+decision);
    }
    expect(messageBody(messages[1]!,'text/html')).toContain('new name &lt;please&gt;');
    expect(messageBody(messages[1]!,'text/plain')).not.toContain('decision=');
  });

  it('renders the signup email with EnterpriseGlue branding and a verification link', async () => {
    await expect(sendVerificationEmail({ to: inbox, firstName: organizationName, verificationUrl }))
      .resolves.toMatchObject({ success: true });
    expect(transportOptions[0]).toMatchObject({ secure: true, disableFileAccess: true, disableUrlAccess: true });
    const message = messages[0]!;
    expect(message).toContain('Content-Type: multipart/alternative;');
    expect(message).toMatch(/From: "?EnterpriseGlue R&D"? <notifications@example\.test>/);
    const html = messageBody(message, 'text/html');
    expect(html).toContain('Welcome to EnterpriseGlue!');
    expect(html).toContain('Hi Research &amp; &lt;Training&gt;,');
    expect(html).toContain('href="https://app.example.test/verify?token=sample&amp;intent=signup"');
    const plain = messageBody(message, 'text/plain');
    expect(plain).toContain(verificationUrl);
    expect(plain).toContain('Welcome to EnterpriseGlue!');
  });

  it.each([
    ['received', 'View request', '/example/join?request=51e4c1fd-08a0-4b13-b944-c7a8db607ef1'],
    ['approved', 'View request', '/example/join?request=51e4c1fd-08a0-4b13-b944-c7a8db607ef1'],
    ['ready', 'Open Research &amp; &lt;Training&gt;', '/example/join?request=51e4c1fd-08a0-4b13-b944-c7a8db607ef1'],
  ] as const)('renders the organization %s email with a usable link', async (kind, action, path) => {
    await sendCloudOrganizationNotification({
      kind, schemaName: 'cloud-organization-notification', schemaVersion: 1,
      requestId: '51e4c1fd-08a0-4b13-b944-c7a8db607ef1', accountId: 'reader',
      email: inbox, name: organizationName, slug: 'research',
    });
    const link = `https://app.example.test${path}`;
    const message = messages[0]!;
    const html = messageBody(message, 'text/html');
    expect(html).toContain('Research &amp; &lt;Training&gt;');
    expect(html).toContain('src="https://app.example.test/favicon-light.png"');
    expect(html).toContain('<strong>EnterpriseGlue</strong>');
    if (kind === 'ready') {
      for (const body of [html, messageBody(message, 'text/plain')]) {
        expect(body).toContain('Sign in as ' + inbox + ' to open your organization.');
        expect(body).not.toContain('/t/research/login');
      }
    }
    expect(html).toContain(`<a href="${link}"`);
    expect(html).toContain(`>${action}</a>`);
    expect([...html.matchAll(/<a href="([^"]+)"/g)].map(match=>match[1])).toEqual(
      kind === 'ready' ? [link, 'https://docs.example.test/docs/first-project'] : [link],
    );
    expect(html).toContain('<strong>EnterpriseGlue</strong> Test');
    const plain = messageBody(message, 'text/plain');
    expect(plain).toContain(organizationName);
    expect(plain).toContain(link);
    if (kind === 'ready') {
      expect(plain).toContain('https://docs.example.test/docs/first-project');
      expect(html).toContain('href="https://docs.example.test/docs/first-project"');
    }
    expect(plain).not.toContain('<p>');
  });

  it.each([
    ['approve', '/t/research/', 'approved'],
    ['decline', '/example/join?view=organizations', 'declined'],
  ] as const)('sends the %s membership decision with an account-scoped link', async (decision, path, outcome) => {
    await expect(sendMembershipDecisionEmail('research-id', 'reader', decision)).resolves.toBe(true);
    expect(messages).toHaveLength(1);
    expect(messageBody(messages[0]!, 'text/plain')).toContain(outcome);
    expect(messageBody(messages[0]!, 'text/plain')).toContain('https://app.example.test' + path);
    expect(messageBody(messages[0]!, 'text/html')).toContain('Research &amp; &lt;Training&gt;');
  });

  it('renders the invitation button and keeps punctuation in the subject', async () => {
    await expect(sendInvitationEmail({
      to: inbox, tenantName: 'Research', invitedByName: organizationName, inviteUrl, resourceType: 'project',
    })).resolves.toMatchObject({ success: true });
    const message = messages[0]!;
    expect(message).toContain("Subject: You've been invited to EnterpriseGlue\r\n");
    const html = messageBody(message, 'text/html');
    expect(html).toContain('Research &amp; &lt;Training&gt; invited you');
    expect(html).toContain('href="https://app.example.test/invite?token=sample&amp;intent=project"');
    expect(html).toContain('Accept invitation');
    expect(messageBody(message, 'text/plain')).toContain(inviteUrl);
  });

  it('uses the browser-bound Microsoft deadline in both parts', async () => {
    await sendVerificationEmail({ to: inbox, purpose: 'cloud-microsoft', verificationUrl });
    for (const type of ['text/html', 'text/plain'] as const) {
      const body = messageBody(messages[0]!, type);
      expect(body).toContain('Verify your email for Microsoft sign-in');
      expect(body).toContain('same browser');
      expect(body).toContain('10 minutes from the start');
      expect(body).not.toContain('24 hours');
      expect(body.match(/token=sample/g)).toHaveLength(1);
    }
  });

  it('escapes the discovery recipient and keeps the one-time address intact', async () => {
    await sendTenantDiscoveryEmail({ to: inbox, firstName: organizationName, discoveryUrl: verificationUrl });
    const html = messageBody(messages[0]!, 'text/html');
    expect(html).toContain('Hi Research &amp; &lt;Training&gt;');
    expect(html).toContain('Choose an organization');
    expect(html).toContain('15 minutes');
    expect(messageBody(messages[0]!, 'text/plain')).toContain(verificationUrl);
  });

  it('rejects non-web destinations and keeps titles on a single subject line', () => {
    const mail = { subject: 'An\r\norganization', detail: 'Details', actions: [{ label: 'Open', url: 'javascript:invalid' }] };
    expect(() => renderCloudEmail(mail)).toThrow('Invalid Cloud email destination');
    expect(renderCloudEmail({ ...mail, actions: [] }).subject).toBe('An organization');
  });

  it('includes an optional organization invitation password once per part', async () => {
    await sendInvitationEmail({ to: inbox, tenantName: organizationName, invitedByName: 'Alex', inviteUrl,
      resourceType: 'tenant', oneTimePassword: 'example-code', expiresIn: '2 hours' });
    for (const type of ['text/html', 'text/plain'] as const) {
      const body = messageBody(messages[0]!, type);
      expect(body).toContain('Alex invited you to join Research');
      expect(body.match(/example-code/g)).toHaveLength(1);
      expect(body).toContain('2 hours');
    }
  });
});
