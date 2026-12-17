import { renderMessage } from './message-layout.js';

export interface TemplateVars {
  [key: string]: string;
}

export function welcome(params: { to: string; firstName?: string; temporaryPassword: string; loginUrl: string; platformName?: string }) {
  const brand = params.platformName || 'EnterpriseGlue';
  return renderMessage({
    brand, subject: 'Welcome to ' + brand,
    detail: greeting(params.firstName) + ' use this temporary password to sign in. Choose a new password when prompted.',
    facts: [['Email', params.to], ['Temporary password', params.temporaryPassword]],
    actions: [{label: 'Sign in', url: params.loginUrl}],
    note: 'If you weren’t expecting this account, contact your administrator.',
  });
}

function greeting(name?: string) {
  return name?.trim() ? 'Hi ' + name.trim() + ',' : 'Hello,';
}

export function verification(params: {firstName?: string; verificationUrl: string; platformName?: string}) {
  const brand = params.platformName || 'EnterpriseGlue';
  return renderMessage({
    brand, subject: 'Verify your email for ' + brand, heading: 'Welcome to ' + brand + '!',
    detail: greeting(params.firstName) + ' confirm your email address within 24 hours to finish setting up your account.',
    actions: [{label: 'Verify email address', url: params.verificationUrl}],
    note: 'If you didn’t create this account, you can ignore this email.',
  });
}

export function passwordReset(params: {firstName?: string; resetUrl: string; platformName?: string}) {
  const brand = params.platformName || 'EnterpriseGlue';
  return renderMessage({
    brand, subject: 'Reset your ' + brand + ' password', heading: 'Reset your password',
    detail: greeting(params.firstName) + ' use this link within one hour to choose a new password for ' + brand + '.',
    actions: [{label: 'Reset password', url: params.resetUrl}],
    note: 'If you didn’t request a reset, ignore this email. Your password won’t change.',
  });
}

export function support(params: {userEmail: string; subject: string; message?: string}) {
  return renderMessage({
    subject: '[EnterpriseGlue Support] ' + params.subject, heading: 'Support request',
    detail: 'A user contacted you from the sign-in page.',
    facts: [['From', params.userEmail], ['Subject', params.subject], ['Message', params.message?.trim() || '(No message provided)']],
    actions: [], note: 'Reply directly to the sender using the email address above.',
  });
}

function invitation(params: {platformName: string; inviterName: string; inviteLink: string; resourceLabel: string; expiresIn?: string; tenantName?: string}) {
  return renderMessage({
    brand: params.platformName, subject: 'Invitation to ' + params.platformName,
    detail: params.inviterName + ' invited you to ' + params.resourceLabel + (params.tenantName ? ' in ' + params.tenantName : '') + '.',
    actions: [{label: 'Accept invitation', url: params.inviteLink}],
    note: 'This invitation expires in ' + (params.expiresIn || '24 hours') + '.',
  });
}

// Preserve the individual HTML and plain-text exports for package consumers.
export function getWelcomeEmailHtml(params: {
  to: string;
  firstName?: string;
  temporaryPassword: string;
  loginUrl: string;
}): string {
  return welcome(params).html;
}

export function getWelcomeEmailText(params: {
  to: string;
  firstName?: string;
  temporaryPassword: string;
  loginUrl: string;
}): string {
  return welcome(params).text;
}

export function getVerificationEmailHtml(params: {
  firstName?: string;
  verificationUrl: string;
}): string {
  return verification(params).html;
}

export function getVerificationEmailText(params: {
  firstName?: string;
  verificationUrl: string;
}): string {
  return verification(params).text;
}

export function getPasswordResetEmailHtml(params: {
  firstName?: string;
  resetUrl: string;
}): string {
  return passwordReset(params).html;
}

export function getPasswordResetEmailText(params: {
  firstName?: string;
  resetUrl: string;
}): string {
  return passwordReset(params).text;
}

export function getInvitationEmailHtml(params: {
  platformName: string;
  inviterName: string;
  inviteLink: string;
  resourceLabel: string;
  expiresIn: string;
}): string {
  return invitation(params).html;
}

export function getInvitationEmailText(params: {
  platformName: string;
  inviterName: string;
  inviteLink: string;
  tenantName: string;
  resourceLabel: string;
}): string {
  return invitation(params).text;
}

export function getContactAdminEmailHtml(params: {
  userEmail: string;
  subject: string;
  message?: string;
}): string {
  return support(params).html;
}

export function getContactAdminEmailText(params: {
  userEmail: string;
  subject: string;
  message?: string;
}): string {
  return support(params).text;
}
