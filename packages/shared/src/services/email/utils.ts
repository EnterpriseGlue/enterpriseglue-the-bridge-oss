import { PlatformSettings } from '@enterpriseglue/shared/infrastructure/persistence/entities/PlatformSettings.js';
import { interpolate, isBuiltIn } from './template-catalogue.js';
import { getDataSource } from '@enterpriseglue/shared/db/data-source.js';
import { EmailTemplate } from '@enterpriseglue/shared/infrastructure/persistence/entities/EmailTemplate.js';

export { escapeHtml } from './template-catalogue.js';

export function renderBracesTemplate(template: string, vars: Record<string, string>): string {
  return interpolate(template, vars);
}

export async function getActiveTemplateByType(type: string): Promise<{
  subject: string;
  htmlTemplate: string;
  textTemplate: string | null;
} | null> {
  try {
    const dataSource = await getDataSource();
    const repo = dataSource.getRepository(EmailTemplate);
    const template = await repo.findOneBy({ type }) ??
      (type === 'email_verification' ? await repo.findOneBy({ type: 'verification' }) : null);

    if (!template) return null;
    if (!template.isActive || isBuiltIn(template.type || type, template)) return null;

    return {
      subject: template.subject,
      htmlTemplate: template.htmlTemplate,
      textTemplate: template.textTemplate ?? null,
    };
  } catch {
    return null;
  }
}

export async function getPlatformName(): Promise<string> {
  const source = await getDataSource();
  const platform = await source.getRepository(PlatformSettings).findOneBy({ id: 'default' });
  return platform?.emailPlatformName?.trim() || 'EnterpriseGlue';
}
