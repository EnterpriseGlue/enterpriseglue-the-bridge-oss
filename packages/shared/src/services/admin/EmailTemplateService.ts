import { defaultTemplates, isBuiltIn, linkAliases } from '../email/template-catalogue.js';
import { renderAccountMail, renderInvitation } from '../email/account-mail.js';
import { getDataSource } from '@enterpriseglue/shared/db/data-source.js';
import { EmailTemplate } from '@enterpriseglue/shared/infrastructure/persistence/entities/EmailTemplate.js';
import { adminConfigObjectOwnershipService } from '@enterpriseglue/shared/services/platform-admin/AdminConfigObjectOwnershipService.js';
import { PlatformSettings } from '@enterpriseglue/shared/infrastructure/persistence/entities/PlatformSettings.js';
import { Errors } from '@enterpriseglue/shared/interfaces/middleware/errorHandler.js';

export interface EmailTemplateResult {
  id: string;
  type: string;
  name: string;
  subject: string;
  htmlTemplate: string;
  textTemplate: string | null;
  variables: string[];
  isActive: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface UpdateEmailTemplateInput {
  name?: string;
  subject?: string;
  htmlTemplate?: string;
  textTemplate?: string | null;
  isActive?: boolean;
  userId: string;
}

export interface EmailPreviewResult {
  subject: string;
  html: string;
  text: string;
}

class EmailTemplateServiceImpl {
  async getEmailPlatformName(): Promise<string> {
    const dataSource = await getDataSource();
    const settingsRepo = dataSource.getRepository(PlatformSettings);
    const settings = await settingsRepo.findOne({
      where: { id: 'default' },
      select: ['emailPlatformName'],
    });
    return settings?.emailPlatformName?.trim() || 'EnterpriseGlue';
  }

  async updateEmailPlatformName(name: string, userId: string): Promise<void> {
    const dataSource = await getDataSource();
    const settingsRepo = dataSource.getRepository(PlatformSettings);
    const now = Date.now();
    await settingsRepo.update({ id: 'default' }, {
      emailPlatformName: name,
      updatedAt: now,
      updatedById: userId,
    });
  }

  async list(): Promise<EmailTemplateResult[]> {
    const dataSource = await getDataSource();
    const templateRepo = dataSource.getRepository(EmailTemplate);
    const templates = await templateRepo.find({
      select: ['id', 'type', 'name', 'subject', 'htmlTemplate', 'textTemplate', 'variables', 'isActive', 'createdAt', 'updatedAt'],
      order: { type: 'ASC' },
    });

    return templates.map(effectiveTemplate);
  }

  async getById(id: string): Promise<EmailTemplateResult> {
    const dataSource = await getDataSource();
    const templateRepo = dataSource.getRepository(EmailTemplate);
    const template = await templateRepo.findOneBy({ id });
    if (!template) throw Errors.notFound('Email template');

    return effectiveTemplate(template);
  }

  async update(id: string, input: UpdateEmailTemplateInput): Promise<void> {
    const dataSource = await getDataSource();
    const now = Date.now();

    const updates: Record<string, unknown> = {
      updatedAt: now,
      updatedByUserId: input.userId,
    };

    if (input.name !== undefined) updates.name = input.name;
    if (input.subject !== undefined) updates.subject = input.subject;
    if (input.htmlTemplate !== undefined) updates.htmlTemplate = input.htmlTemplate;
    if (input.textTemplate !== undefined) updates.textTemplate = input.textTemplate;
    if (input.isActive !== undefined) updates.isActive = input.isActive;

    await dataSource.transaction(async (manager) => {
      const templateRepo = manager.getRepository(EmailTemplate);
      const existing = await templateRepo.findOneBy({ id });
      if (!existing) throw Errors.notFound('Email template');
      await adminConfigObjectOwnershipService.claimManualMutation(manager, 'email_template', id);
      await templateRepo.update({ id }, updates);
    });
  }

  async reset(id: string, userId: string): Promise<void> {
    const dataSource = await getDataSource();
    const now = Date.now();
    await dataSource.transaction(async (manager) => {
      const templateRepo = manager.getRepository(EmailTemplate);
      const existing = await templateRepo.findOne({ where: { id }, select: ['type'] });
      if (!existing) throw Errors.notFound('Email template');
      await adminConfigObjectOwnershipService.claimManualMutation(manager, 'email_template', id);
      const defaultTemplate = defaultTemplates[existing.type];
      if (!defaultTemplate) throw Errors.validation('No default template available for this type');
      await templateRepo.update({ id }, { ...defaultTemplate, updatedAt: now, updatedByUserId: userId });
    });
  }

  async preview(id: string, variables?: Record<string, string>): Promise<EmailPreviewResult> {
    const dataSource = await getDataSource();
    const templateRepo = dataSource.getRepository(EmailTemplate);

    const template = await templateRepo.findOneBy({ id });
    if (!template) throw Errors.notFound('Email template');

    const platformName = await this.getEmailPlatformName();

    const type = template.type === 'verification' ? 'email_verification' : template.type;
    const custom = isBuiltIn(template.type, template) ? undefined : template;
    const sample = linkAliases(variables ?? {});
    for (const key of ['inviteLink','loginLink','verifyLink','resetLink']) {
      const url = sample[key];
      if (url && (!URL.canParse(url) || !['http:', 'https:'].includes(new URL(url).protocol))) {
        throw Errors.validation('Preview links must be HTTP or HTTPS URLs');
      }
    }
    const to = sample.email || 'alex@example.test';
    const brand = sample.platformName || platformName;
    if (type === 'invite') {
      return renderInvitation({
        to, tenantName: sample.tenantName || sample.organizationName || 'Northwind Labs',
        invitedByName: sample.inviterName || 'Morgan', inviteUrl: sample.inviteLink || 'https://app.example.test/t/northwind/invite/sample',
        resourceName: sample.resourceName || 'Order review', resourceType: sample.resourceType === 'tenant' ? 'tenant'
          : sample.resourceType === 'engine' ? 'engine' : sample.resourceType === 'platform_user' ? 'platform_user' : 'project',
        expiresIn: sample.expiresIn || '24 hours', oneTimePassword: sample.oneTimePassword,
      }, brand, custom);
    }
    if (type !== 'password_reset' && type !== 'welcome' && type !== 'email_verification') {
      throw Errors.validation('Unsupported email template');
    }
    const url = type === 'welcome' ? sample.loginLink || 'https://app.example.test/login'
      : type === 'password_reset' ? sample.resetLink || 'https://app.example.test/password-reset?token=sample'
      : sample.verifyLink || 'https://app.example.test/verify-email?token=sample';
    return renderAccountMail(type, {to, firstName: sample.firstName || sample.userName || 'Alex', platformName: brand,
      url, temporaryPassword: 'Example only'}, custom);
  }
}

function effectiveTemplate(row: EmailTemplate) {
  const values = isBuiltIn(row.type, row) ? { ...row, ...defaultTemplates[row.type] } : row;
  return { ...values, type: row.type === 'verification' ? 'email_verification' : row.type, variables: JSON.parse(values.variables || '[]') };
}

export const emailTemplateService = new EmailTemplateServiceImpl();
