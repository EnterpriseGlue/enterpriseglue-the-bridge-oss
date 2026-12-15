import { config } from '@enterpriseglue/shared/config/index.js';
import { renderAccountMail } from './account-mail.js';
import { getActiveTemplateByType, getPlatformName } from './utils.js';
import { sendEmailWithConfig } from './config.js';
import { renderMicrosoftVerification } from './cloud-template.js';

export interface WelcomeEmailParams {
  to: string;
  firstName?: string;
  temporaryPassword: string;
  loginUrl?: string;
  tenantId?: string;
}

/**
 * Send welcome email to new user with temporary password
 */
export async function sendWelcomeEmail(params: WelcomeEmailParams): Promise<{ success: boolean; error?: string }> {
  const { to, firstName, temporaryPassword, loginUrl, tenantId } = params;
  const url = loginUrl || new URL('/login', config.frontendUrl).href;
  const mail = renderAccountMail('welcome', {to, firstName, temporaryPassword, url, platformName: await getPlatformName()},
    await getActiveTemplateByType('welcome'));
  return sendEmailWithConfig(tenantId, to, mail.subject, mail.html, mail.text);
}

export interface VerificationEmailParams {
  purpose?: 'cloud-microsoft';
  to: string;
  firstName?: string;
  verificationUrl: string;
  tenantId?: string;
}

/**
 * Send email verification link to user
 */
export async function sendVerificationEmail(params: VerificationEmailParams): Promise<{ success: boolean; error?: string }> {
  const { to, firstName, verificationUrl, tenantId } = params;
  if (params.purpose === 'cloud-microsoft') {
    const mail = renderMicrosoftVerification(verificationUrl);
    return sendEmailWithConfig(tenantId, to, mail.subject, mail.html, mail.text);
  }

  const mail = renderAccountMail('email_verification', {
    to, firstName, url: verificationUrl, platformName: await getPlatformName(),
  }, await getActiveTemplateByType('email_verification'));
  return sendEmailWithConfig(tenantId, to, mail.subject, mail.html, mail.text);
}
