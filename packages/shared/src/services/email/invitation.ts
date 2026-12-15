import { renderInvitation } from './account-mail.js';
import { getActiveTemplateByType, getPlatformName } from './utils.js';
import { sendEmailWithConfig } from './config.js';

export interface InvitationEmailParams {
  to: string;
  tenantName: string;
  inviteUrl: string;
  resourceType: 'platform_user' | 'tenant' | 'project' | 'engine';
  invitedByName: string;
  tenantId?: string;
  oneTimePassword?: string;
  expiresIn?: string;
  resourceName?: string;
}

export async function sendInvitationEmail(params: InvitationEmailParams): Promise<{ success: boolean; error?: string }> {
  try {
    const mail = renderInvitation(params, await getPlatformName(), await getActiveTemplateByType('invite'));
    return await sendEmailWithConfig(params.tenantId, params.to, mail.subject, mail.html, mail.text);
  } catch {
    return {success: false, error: 'Could not send invitation'};
  }
}
