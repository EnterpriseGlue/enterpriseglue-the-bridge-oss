import { sendEmailWithConfig } from './config.js';
import { renderDiscovery } from './cloud-template.js';

export interface TenantDiscoveryEmailParams {
  to: string;
  firstName?: string;
  discoveryUrl: string;
}

export async function sendTenantDiscoveryEmail(params: TenantDiscoveryEmailParams): Promise<{ success: boolean; error?: string }> {
  const mail = renderDiscovery(params.discoveryUrl, params.firstName);
  return sendEmailWithConfig(undefined, params.to, mail.subject, mail.html, mail.text);
}
