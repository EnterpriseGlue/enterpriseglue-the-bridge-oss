import { renderAccountMail } from './account-mail.js';
import { getActiveTemplateByType, getPlatformName } from './utils.js';
import { config } from '@enterpriseglue/shared/config/index.js';
import { sendEmailWithConfig } from './config.js';

export interface PasswordResetEmailParams {
  to: string;
  firstName?: string;
  resetToken: string;
  resetUrl?: string;
  tenantId?: string;
}

/**
 * Send password reset email with reset link
 */
export async function sendPasswordResetEmail(params: PasswordResetEmailParams): Promise<{ success: boolean; error?: string }> {
  const { to, firstName, resetToken, resetUrl, tenantId } = params;
  
  const url = resetUrl || new URL('/password-reset?token=' + encodeURIComponent(resetToken), config.frontendUrl).href;
  const mail = renderAccountMail('password_reset', {to, firstName, url, platformName: await getPlatformName()},
    await getActiveTemplateByType('password_reset'));
  return sendEmailWithConfig(tenantId, to, mail.subject, mail.html, mail.text);
}
