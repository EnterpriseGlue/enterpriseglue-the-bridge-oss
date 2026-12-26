import { releaseJournal } from '@enterpriseglue/shared/services/platform-admin/ReleaseEffectJournal.js';
/**
 * Email Provider Adapters
 * Supports multiple email providers: Resend, SendGrid, Mailgun, Mailjet, SMTP
 */

import { Resend } from 'resend';
import * as nodemailer from 'nodemailer';
import { renderMessage } from './email/message-layout.js';
import { logger } from '@enterpriseglue/shared/utils/logger.js';
import {
  fetchAdminIntegrationEndpoint,
  readAdminIntegrationJsonResponse,
} from '@enterpriseglue/shared/services/platform-admin/AdminIntegrationEndpointPolicy.js';

export type EmailProvider = 'resend' | 'sendgrid' | 'mailgun' | 'mailjet' | 'smtp';

export interface SendEmailParams {
  operationKey?: string;
  dispatchKey?: string;
  provider: EmailProvider;
  apiKey: string;
  fromName: string;
  fromEmail: string;
  replyTo?: string;
  to: string;
  subject: string;
  html: string;
  text?: string;
  // SMTP-specific fields
  smtpHost?: string;
  smtpPort?: number;
  smtpSecure?: boolean;
  smtpUser?: string;
}

export interface SendEmailResult {
  success: boolean;
  messageId?: string;
  error?: string;
}

export interface TestEmailParams {
  provider: EmailProvider;
  apiKey: string;
  fromName: string;
  fromEmail: string;
  toEmail: string;
  // SMTP-specific fields
  smtpHost?: string;
  smtpPort?: number;
  smtpSecure?: boolean;
  smtpUser?: string;
}

const EMAIL_PROVIDER_RESPONSE_LIMIT_BYTES = 64 * 1024;

function providerRequestOptions(label: string) {
  return {
    label,
    maxResponseBytes: EMAIL_PROVIDER_RESPONSE_LIMIT_BYTES,
  };
}

function providerHttpError(provider: string, status: number): SendEmailResult {
  return { success: false, error: `${provider} request failed with HTTP ${status}` };
}

/**
 * Send an email using the specified provider
 */
export async function sendEmail(params: SendEmailParams): Promise<SendEmailResult> {
  const effect = params.operationKey !== undefined
    ? await releaseJournal.begin('email_delivery', params.operationKey, params.dispatchKey)
    : await releaseJournal.beginInline('email_delivery', [params.to.trim().toLowerCase(), params.subject, params.html, params.text]);
  const result = await sendOnce(params, effect?.operation);
  if (!effect || !result.success) return result;
  if (!result.messageId?.trim()) return { success: false, error: 'Email acceptance could not be verified' };
  await effect.confirm(JSON.stringify([params.provider, result.messageId]));
  return result;
}

async function sendOnce(params: SendEmailParams, operation?: string): Promise<SendEmailResult> {
  const { provider, apiKey, fromName, fromEmail, replyTo, to, subject, html, text, smtpHost, smtpPort, smtpSecure, smtpUser } = params;

  try {
    switch (provider) {
      case 'resend':
        return await sendWithResend({ operation, apiKey, fromName, fromEmail, replyTo, to, subject, html, text });
      case 'sendgrid':
        return await sendWithSendGrid({ apiKey, fromName, fromEmail, replyTo, to, subject, html, text });
      case 'mailgun':
        return await sendWithMailgun({ apiKey, fromName, fromEmail, replyTo, to, subject, html, text });
      case 'mailjet':
        return await sendWithMailjet({ apiKey, fromName, fromEmail, replyTo, to, subject, html, text });
      case 'smtp':
        return await sendWithSMTP({ apiKey, fromName, fromEmail, replyTo, to, subject, html, text, smtpHost, smtpPort, smtpSecure, smtpUser });
      default:
        return { success: false, error: `Unsupported provider: ${provider}` };
    }
  } catch {
    logger.error(`Email provider request failed (${provider})`);
    return { success: false, error: 'Email provider request failed' };
  }
}

/**
 * Send a test email using the specified provider
 */
export async function sendTestEmail(params: TestEmailParams): Promise<SendEmailResult> {
  const { provider, apiKey, fromName, fromEmail, toEmail, smtpHost, smtpPort, smtpSecure, smtpUser } = params;

  const {subject, html, text} = renderMessage({
    subject: 'EnterpriseGlue - Test Email Configuration',
    heading: 'Email configuration test',
    detail: 'This message confirms that the email provider can send to this address.',
    facts: [['Provider', provider], ['From name', fromName], ['From email', fromEmail], ['Sent at', new Date().toISOString()]],
    actions: [],
  });

  return sendEmail({
    provider,
    apiKey,
    fromName,
    fromEmail,
    to: toEmail,
    subject,
    html,
    text,
    smtpHost,
    smtpPort,
    smtpSecure,
    smtpUser,
  });
}

// Provider-specific implementations

interface ProviderEmailParams {
  operation?: string;
  apiKey: string;
  fromName: string;
  fromEmail: string;
  replyTo?: string;
  to: string;
  subject: string;
  html: string;
  text?: string;
}

async function sendWithResend(params: ProviderEmailParams): Promise<SendEmailResult> {
  const { apiKey, fromName, fromEmail, replyTo, to, subject, html, text } = params;
  
  const resend = new Resend(apiKey);
  
  const result = await resend.emails.send({
    from: `${fromName} <${fromEmail}>`,
    to: [to],
    replyTo: replyTo,
    subject,
    html,
    text,
  }, ...(params.operation ? [{ idempotencyKey: params.operation }] : []));

  if (result.error) {
    return { success: false, error: result.error.message };
  }

  return { success: true, messageId: result.data?.id };
}

async function sendWithSendGrid(params: ProviderEmailParams): Promise<SendEmailResult> {
  const { apiKey, fromName, fromEmail, replyTo, to, subject, html, text } = params;

  const response = await fetchAdminIntegrationEndpoint('https://api.sendgrid.com/v3/mail/send', {
    method: 'POST',
    // lgtm[js/file-access-to-http] Reviewed credential sink: the shared endpoint policy restricts this request to SendGrid's exact built-in HTTPS host, pins production DNS, rejects redirects, and bounds time and response size.
    headers: {
      'Authorization': `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      personalizations: [{ to: [{ email: to }] }],
      from: { email: fromEmail, name: fromName },
      reply_to: replyTo ? { email: replyTo } : undefined,
      subject,
      content: [
        { type: 'text/plain', value: text || '' },
        { type: 'text/html', value: html },
      ],
    }),
  }, providerRequestOptions('SendGrid email provider'));

  if (!response.ok) {
    return providerHttpError('SendGrid', response.status);
  }

  const messageId = response.headers.get('x-message-id');
  return { success: true, messageId: messageId || undefined };
}

async function sendWithMailgun(params: ProviderEmailParams): Promise<SendEmailResult> {
  const { apiKey, fromName, fromEmail, replyTo, to, subject, html, text } = params;

  // Mailgun API key format: api:key-xxxxx or just the key
  // Domain is typically extracted from fromEmail
  const domain = fromEmail.slice(fromEmail.lastIndexOf('@') + 1).trim().toLowerCase();
  if (!domain || !/^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?$/.test(domain)) {
    return { success: false, error: 'Mailgun sender domain is invalid' };
  }
  
  const formData = new URLSearchParams();
  formData.append('from', `${fromName} <${fromEmail}>`);
  formData.append('to', to);
  formData.append('subject', subject);
  formData.append('html', html);
  if (text) formData.append('text', text);
  if (replyTo) formData.append('h:Reply-To', replyTo);

  const response = await fetchAdminIntegrationEndpoint(
    `https://api.mailgun.net/v3/${encodeURIComponent(domain)}/messages`,
    {
      method: 'POST',
      // lgtm[js/file-access-to-http] Reviewed credential sink: the shared endpoint policy restricts this request to Mailgun's exact built-in HTTPS host, pins production DNS, rejects redirects, and bounds time and response size.
      headers: {
        'Authorization': `Basic ${Buffer.from(`api:${apiKey}`).toString('base64')}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: formData.toString(),
    },
    providerRequestOptions('Mailgun email provider'),
  );

  if (!response.ok) {
    return providerHttpError('Mailgun', response.status);
  }

  const result = await readAdminIntegrationJsonResponse<{ id?: unknown }>(response, 'Mailgun email provider');
  return { success: true, messageId: typeof result.id === 'string' ? result.id : undefined };
}

async function sendWithMailjet(params: ProviderEmailParams): Promise<SendEmailResult> {
  const { apiKey, fromName, fromEmail, replyTo, to, subject, html, text } = params;

  // Mailjet uses API key:secret format
  const [apiKeyPart, secretKey] = apiKey.includes(':') ? apiKey.split(':') : [apiKey, ''];
  
  const response = await fetchAdminIntegrationEndpoint('https://api.mailjet.com/v3.1/send', {
    method: 'POST',
    // lgtm[js/file-access-to-http] Reviewed credential sink: the shared endpoint policy restricts this request to Mailjet's exact built-in HTTPS host, pins production DNS, rejects redirects, and bounds time and response size.
    headers: {
      'Authorization': `Basic ${Buffer.from(`${apiKeyPart}:${secretKey}`).toString('base64')}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      Messages: [
        {
          From: { Email: fromEmail, Name: fromName },
          To: [{ Email: to }],
          ReplyTo: replyTo ? { Email: replyTo } : undefined,
          Subject: subject,
          TextPart: text || '',
          HTMLPart: html,
        },
      ],
    }),
  }, providerRequestOptions('Mailjet email provider'));

  if (!response.ok) {
    return providerHttpError('Mailjet', response.status);
  }

  const result = await readAdminIntegrationJsonResponse<{
    Messages?: Array<{ To?: Array<{ MessageID?: unknown }> }>;
  }>(response, 'Mailjet email provider');
  const messageId = result.Messages?.[0]?.To?.[0]?.MessageID;
  return { success: true, messageId: messageId?.toString() };
}

interface SMTPEmailParams extends ProviderEmailParams {
  smtpHost?: string;
  smtpPort?: number;
  smtpSecure?: boolean;
  smtpUser?: string;
}

async function sendWithSMTP(params: SMTPEmailParams): Promise<SendEmailResult> {
  const { apiKey, fromName, fromEmail, replyTo, to, subject, html, text, smtpHost, smtpPort, smtpSecure, smtpUser } = params;

  if (!smtpHost) {
    return { success: false, error: 'SMTP host is required' };
  }

  const transporter = nodemailer.createTransport({
    host: smtpHost,
    port: smtpPort || 587,
    secure: smtpSecure ?? (smtpPort === 465),
    disableFileAccess: true,
    disableUrlAccess: true,
    auth: {
      user: smtpUser || fromEmail,
      pass: apiKey, // apiKey stores the SMTP password
    },
  });

  try {
    const info = await transporter.sendMail({
      from: { name: fromName, address: fromEmail },
      to,
      replyTo,
      subject,
      html,
      text,
    });

    return { success: true, messageId: info.messageId };
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : 'SMTP send failed' };
  }
}
