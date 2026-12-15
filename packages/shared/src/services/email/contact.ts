import { logger } from '@enterpriseglue/shared/utils/logger.js';
import { sendEmailWithConfig } from './config.js';
import { config } from '@enterpriseglue/shared/config/index.js';
import { support } from './default-templates.js';

export interface ContactAdminParams {
  userEmail: string;
  subject: string;
  message: string;
  tenantId?: string;
}

/**
 * Send contact admin email from login page
 */
export async function sendContactAdminEmail(params: ContactAdminParams): Promise<{ success: boolean; error?: string }> {
  const { userEmail, subject, message, tenantId } = params;
  const adminEmail = config.adminEmail || 'admin@enterpriseglue.ai';

  const mail = support({ userEmail, subject, message });
  const result = await sendEmailWithConfig(tenantId, adminEmail, mail.subject, mail.html, mail.text);
  if (result.success) {
    logger.info(`✅ Contact admin email sent from ${userEmail}`);
  } else {
    logger.error(`❌ Failed to send contact admin email from ${userEmail}: ${result.error}`);
  }

  return result;
}
