import { sendEmailWithConfig } from './config.js';
import { config } from '@enterpriseglue/shared/config/index.js';
import { renderCloudEmail, unexpectedSignIn } from './cloud-template.js';

export interface TenantDiscoveryEmailParams {
  to: string;
  firstName?: string;
  discoveryUrl: string;
}

export async function sendTenantDiscoveryEmail(params: TenantDiscoveryEmailParams): Promise<{ success: boolean; error?: string }> {
  const greeting = params.firstName?.trim() ? `Hi ${params.firstName.trim()},` : 'Hello,';
  const mail = renderCloudEmail({
    cloud: Boolean(config.tenancyCloudRequired),
    subject: 'Find your EnterpriseGlue organization',
    detail: greeting + ' use this one-time link to choose an organization linked to your account. This link expires in 15 minutes.',
    actions: [{ label: 'Choose an organization', url: params.discoveryUrl }],
    note: unexpectedSignIn,
  });
  return sendEmailWithConfig(undefined, params.to, mail.subject, mail.html, mail.text);
}
