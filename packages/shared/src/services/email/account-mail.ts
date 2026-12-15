import { config } from '@enterpriseglue/shared/config/index.js';
import { renderCloudEmail } from './cloud-template.js';
import { passwordReset, verification, welcome } from './default-templates.js';
import { escapeHtml, renderOverride, type TemplateBody } from './template-catalogue.js';
import type { InvitationEmailParams } from './invitation.js';

export function renderInvitation(params: InvitationEmailParams, platformName: string, template?: TemplateBody | null) {
  const { to, inviteUrl, oneTimePassword, resourceType } = params;
  const tenantName = params.tenantName.trim();
  const inviterName = params.invitedByName.trim() || 'An administrator';
  const resourceName = params.resourceName?.trim();
  const expiresIn = params.expiresIn?.trim() || '24 hours';
  const cloud = Boolean(config.tenancyCloudRequired && config.cloudAccountIdentityEnabled && platformName === 'EnterpriseGlue');
  const brand = cloud && config.accountMessages ? platformName + ' ' + config.accountMessages.edition : platformName;
  const resource = resourceName ? 'the ' + resourceType + ' “' + resourceName + '”' : 'a ' + resourceType;
  const detail = resourceType === 'tenant' ? inviterName + ' invited you to join ' + (tenantName || brand) + '.'
    : resourceType === 'platform_user' ? inviterName + ' invited you to ' + brand + '.'
    : inviterName + ' invited you to ' + resource + (tenantName ? ' in ' + tenantName : '') + '.';
  const instructions = oneTimePassword ? 'Enter the one-time password when prompted.' : 'Use ' + to + ' to accept this invitation.';
  const fallback = renderCloudEmail({
    cloud, brand: platformName, subject: "You've been invited to " + platformName,
    heading: resourceName && resourceType === 'project' ? 'Join ' + resourceName
      : resourceName && resourceType === 'engine' ? 'Access ' + resourceName : undefined,
    detail: detail + ' ' + instructions,
    facts: oneTimePassword ? [['One-time password', oneTimePassword]] : [],
    actions: [{label: 'Accept invitation', url: inviteUrl}],
    note: 'This invitation expires in ' + expiresIn + '.',
  });
  if (!template) return fallback;
  const mail = renderOverride(template, {
    platformName, inviterName, inviteLink: inviteUrl, email: to, tenantName, organizationName: tenantName,
    invitationDetail: detail, verificationInstructions: oneTimePassword ? instructions + ' ' + oneTimePassword : instructions,
    resourceType, resourceName: resourceName || tenantName, expiresIn, oneTimePassword: oneTimePassword || '',
    accessMethod: oneTimePassword ? 'otp' : 'magic-link',
  }, fallback);
  if (oneTimePassword && (mail.subject.includes(oneTimePassword) || !mail.text.includes(oneTimePassword) ||
      !mail.html.includes(escapeHtml(oneTimePassword)))) return fallback;
  return mail;
}

export function renderAccountMail(type: 'password_reset' | 'welcome' | 'email_verification', params: {
  platformName: string; to: string; firstName?: string; url: string; temporaryPassword?: string;
}, template?: TemplateBody | null) {
  const {platformName, to, firstName, url, temporaryPassword} = params;
  const fields = {
    platformName, email: to, firstName: firstName?.trim() || to, userName: firstName?.trim() || to,
    greeting: firstName?.trim() ? 'Hi ' + firstName.trim() + ',' : 'Hello,',
  };
  if (type === 'welcome') {
    if (!temporaryPassword) throw Error('A temporary password is required');
    // Keep credentials out of editable subjects, headers and URLs.
    const fallback = welcome({to, firstName, platformName, temporaryPassword, loginUrl: url});
    if (!template) return fallback;
    const custom = renderOverride(template, {...fields, loginLink: url}, fallback);
    if (custom === fallback) return fallback;
    const block = '<p>Temporary password</p><p><strong>' + escapeHtml(temporaryPassword) + '</strong></p>';
    const html = /<\/body>/i.test(custom.html) ? custom.html.replace(/<\/body>/i, () => block + '</body>') : custom.html + block;
    return {...custom, html, text: custom.text + '\n\nTemporary password\n' + temporaryPassword};
  }
  const reset = type === 'password_reset';
  const fallback = reset ? passwordReset({firstName, platformName, resetUrl: url})
    : verification({firstName, platformName, verificationUrl: url});
  return template ? renderOverride(template, {
    ...fields, [reset ? 'resetLink' : 'verifyLink']: url, expiresIn: reset ? '1 hour' : '24 hours',
  }, fallback) : fallback;
}
