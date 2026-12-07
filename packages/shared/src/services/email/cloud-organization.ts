import escapeHtml from 'escape-html';
import { config } from '@enterpriseglue/shared/config/index.js';
import { getDataSource } from '@enterpriseglue/shared/db/data-source.js';
import { User } from '@enterpriseglue/shared/infrastructure/persistence/entities/User.js';
import { Errors } from '@enterpriseglue/shared/middleware/errorHandler.js';
import { CloudOrganizationNotificationSchema, type CloudOrganizationNotification } from '@enterpriseglue/shared/schemas/platform-admin/cloud-organization-notification.js';
import { sendEmailWithConfig } from './config.js';

export async function sendCloudOrganizationNotification(input: CloudOrganizationNotification): Promise<void> {
  const message = CloudOrganizationNotificationSchema.parse(input);
  if (!config.tenancyCloudRequired || !config.cloudAccountIdentityEnabled) throw Errors.notFound('Cloud organization email');
  const url = new URL(config.frontendUrl);
  if (url.protocol !== 'https:') throw Errors.conflict('Cloud organization email requires the HTTPS app origin');

  let recipient: string;
  if (message.kind === 'review_requested') {
    if (!config.cloudOrganizationReviewEmail) throw Errors.conflict('Cloud organization review address is unavailable');
    recipient = config.cloudOrganizationReviewEmail;
  } else {
    const source = await getDataSource();
    const user = await source.getRepository(User).findOneBy({ id: message.accountId, isActive: true, isEmailVerified: true });
    if (!user || user.email.trim().toLowerCase() !== message.email.trim().toLowerCase()) throw Errors.notFound('Verified organization requester');
    recipient = user.email;
  }
  const review = '/cloud/organizations/requests?request=' + message.requestId;
  const { subject, detail, action } = content(message);
  const links = message.kind === 'review_requested'
    ? [{ label: 'Approve', path: review + '&decision=approve' }, { label: 'Decline', path: review + '&decision=decline' }]
    : [{ label: action, path: message.kind === 'ready' ? '/t/' + message.slug + '/login' : '/cloud/onboarding?request=' + message.requestId }];
  const destinations = links.map(link => ({ label: link.label, url: new URL(link.path, url).href }));
  const text = [detail, ...destinations.map(link => link.label + '\n' + link.url)].join('\n\n');
  const html = '<p>' + escapeHtml(detail) + '</p>' + destinations.map(link =>
    '<p><a href="' + escapeHtml(link.url) + '">' + escapeHtml(link.label) + '</a></p>').join('');
  const sent = await sendEmailWithConfig(undefined, recipient, subject.replace(/[\r\n]+/g, ' '), html, text);
  if (sent.notConfigured) throw Errors.conflict('Cloud organization email is not configured');
  if (!sent.success) throw Errors.serviceUnavailable('Cloud organization email delivery');
}

function content(message: CloudOrganizationNotification): { subject: string; detail: string; action: string } {
  switch (message.kind) {
    case 'review_requested':
      return { subject: 'Approval needed · ' + message.name, detail: message.email + ' requested ' + message.name + ' (' + message.slug + '). Confirm your decision in EnterpriseGlue Cloud.', action: '' };
    case 'received':
      return { subject: 'We received your request for ' + message.name, detail: 'Your request is awaiting approval. We’ll email you when there’s a decision.', action: 'View request for ' + message.name };
    case 'approved':
      return { subject: 'We’re setting up ' + message.name, detail: 'Your request was approved. We’ll email you when you can open your organization.', action: 'View request for ' + message.name };
    case 'rejected':
      return { subject: 'Your request for ' + message.name + ' was declined', detail: 'The reviewer gave this reason: ' + message.reason, action: 'View request for ' + message.name };
    case 'ready':
      return { subject: message.name + ' is ready to open', detail: 'Setup is complete. Open your organization with ' + message.email + '.', action: 'Open ' + message.name };
  }
}
