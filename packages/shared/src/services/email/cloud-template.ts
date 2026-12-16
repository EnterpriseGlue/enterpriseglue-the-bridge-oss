import { CLOUD_EMAIL_LINK_MINUTES, MICROSOFT_SIGN_IN_MINUTES } from '../../schemas/auth/cloud-link-lifetimes.js';
import { config } from '@enterpriseglue/shared/config/index.js';
import { renderMessage, type MessageContent } from './message-layout.js';

export const unexpectedSignIn = 'If you didn’t request this link, you can ignore this email.';

export function renderCloudEmail({ cloud = true, ...message }: MessageContent & { cloud?: boolean }) {
  const origin = cloud && URL.canParse(config.frontendUrl) ? new URL(config.frontendUrl) : null;
  return renderMessage({
    ...message,
    edition: cloud ? config.accountMessages?.edition : undefined,
    markUrl: origin?.protocol === 'https:' ? origin.origin + '/favicon-light.png' : undefined,
  });
}
export function renderSignIn(url: string, reading = false) {
  const catalog = config.accountMessages;
  const action = reading ? catalog?.read ?? 'Continue reading' : catalog?.signIn ?? 'Continue to EnterpriseGlue';
  const subject = reading ? catalog?.readSubject ?? 'Continue reading your EnterpriseGlue guide' : catalog?.signInSubject ?? action;
  return renderCloudEmail({
    subject,
    detail: catalog?.confirm.replace(/\{minutes\}/g, String(CLOUD_EMAIL_LINK_MINUTES)) ?? 'Open this one-time link and confirm your sign-in. The link expires in ' +
      CLOUD_EMAIL_LINK_MINUTES + ' minutes. If you requested several links, use the latest one.',
    actions: [{ label: action, url }],
    note: unexpectedSignIn,
  });
}

export function renderExistingAccount(url: string) {
  return renderCloudEmail({
    subject: config.accountMessages?.existing.subject ?? 'EnterpriseGlue account sign-in',
    detail: config.accountMessages?.existing.detail ?? 'You already have an account with this email address. To log in, choose the method you used when you signed up.',
    actions: [{ label: config.accountMessages?.existing.action ?? 'Choose a sign-in method', url }],
    note: unexpectedSignIn,
  });
}

export function renderMicrosoftVerification(url: string) {
  return renderCloudEmail({
    subject: 'Verify your email for Microsoft sign-in',
    detail: 'Open this link in the same browser. You have ' +
      MICROSOFT_SIGN_IN_MINUTES + ' minutes from the start of Microsoft verification. If you already have an account, sign in with your usual method before connecting Microsoft.',
    actions: [{ label: 'Verify email address', url }],
    note: unexpectedSignIn,
  });
}

export function renderDiscovery(url: string, firstName?: string) {
  const greeting = firstName?.trim() ? `Hi ${firstName.trim()},` : 'Hello,';
  return renderCloudEmail({
    cloud: Boolean(config.tenancyCloudRequired),
    subject: 'Find your EnterpriseGlue organization',
    detail: greeting + ' use this one-time link to choose an organization linked to your account. This link expires in 15 minutes.',
    actions: [{ label: 'Choose an organization', url }],
    note: unexpectedSignIn,
  });
}
