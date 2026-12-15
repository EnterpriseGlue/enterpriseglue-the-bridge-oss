import { fillMessage } from './account-messages.js';
import { renderCloudEmail } from './cloud-template.js';
import { config } from '@enterpriseglue/shared/config/index.js';
import { getDataSource } from '@enterpriseglue/shared/db/data-source.js';
import { runWithPlatformDatabaseCapability } from '../platform-database-context.js';
import { Tenant } from '../../infrastructure/persistence/entities/Tenant.js';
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
    const user = await runWithPlatformDatabaseCapability({ kind: 'authenticated-account', userId: message.accountId }, () =>
      source.getRepository(User).findOneBy({ id: message.accountId, isActive: true, isEmailVerified: true }));
    if (!user || user.email.trim().toLowerCase() !== message.email.trim().toLowerCase()) throw Errors.notFound('Verified organization requester');
    recipient = user.email;
  }
  const catalog = config.accountMessages;
  if (!catalog) throw Errors.conflict('Account messages are not configured');
  const review = catalog.reviewPath + '?request=' + message.requestId;
  const { subject, detail, action } = fillMessage(catalog[message.kind], message);
  const links = message.kind === 'review_requested'
    ? [{ label: action, path: review + '&decision=approve' }, { label: catalog.review_requested.secondary, path: review + '&decision=decline' }]
    : [{ label: action, path: message.kind === 'ready' ? '/t/' + message.slug + '/login' : catalog.requestPath + '?request=' + message.requestId }];
  const destinations = links.map(link => ({ label: link.label, url: new URL(link.path, url).href }));
  const guide = message.kind === 'review_requested' ? undefined : catalog[message.kind].guide;
  if (guide && config.documentationOrigin) {
    const docs = new URL(config.documentationOrigin);
    if (docs.protocol === 'https:') destinations.push({label: guide.label, url: new URL(guide.path, docs.origin).href});
  }
  const mail = renderCloudEmail({
    subject, detail, actions: destinations,
    facts: message.kind === 'review_requested'
      ? [['Requested by', message.email], ['Web address', new URL('/t/' + message.slug + '/', url).href]]
      : message.kind === 'rejected' ? [['Reason for declining', message.reason]] : [],
  });
  const sent = await sendEmailWithConfig(undefined, recipient, mail.subject, mail.html, mail.text);
  if (sent.notConfigured) throw Errors.conflict('Cloud organization email is not configured');
  if (!sent.success) throw Errors.serviceUnavailable('Cloud organization email delivery');
}

export async function sendMembershipDecisionEmail(tenantId: string, userId: string, decision: 'approve' | 'decline') {
  if (!config.tenancyCloudRequired || !config.cloudAccountIdentityEnabled) return false;
  const origin = new URL(config.frontendUrl);
  if (origin.protocol !== 'https:') return false;
  const source = await getDataSource();
  const [organization, user] = await Promise.all([
    source.getRepository(Tenant).findOneBy({ id: tenantId, status: 'active' }),
    runWithPlatformDatabaseCapability({ kind: 'authenticated-account', userId }, () =>
      source.getRepository(User).findOneBy({ id: userId, isActive: true, isEmailVerified: true })),
  ]);
  if (!organization || !user || user.mustResetPassword) return false;
  const approved = decision === 'approve';
  const catalog = config.accountMessages;
  if (!catalog) throw Errors.conflict('Account messages are not configured');
  const {subject, detail, action} = fillMessage(approved ? catalog.joined : catalog.declined,
    {name: organization.name, email: user.email});
  const url = new URL(approved ? '/t/' + encodeURIComponent(organization.slug) + '/' : catalog.requestPath + '?view=organizations', origin).href;
  const mail = renderCloudEmail({ subject, detail, actions: [{ label: action, url }] });
  return (await sendEmailWithConfig(undefined, user.email, mail.subject, mail.html, mail.text)).success;
}
