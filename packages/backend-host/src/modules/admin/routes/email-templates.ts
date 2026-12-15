/**
 * Email Templates API Routes
 * Platform admin only - manages email templates
 */

import { Router, Request, Response } from 'express';
import { apiLimiter } from '@enterpriseglue/shared/middleware/rateLimiter.js';
import { logger } from '@enterpriseglue/shared/utils/logger.js';
import { z } from 'zod';
import { requireAuth } from '@enterpriseglue/shared/middleware/auth.js';
import { requireAction } from '@enterpriseglue/shared/middleware/requireAction.js';
import { asyncHandler, AppError, Errors } from '@enterpriseglue/shared/middleware/errorHandler.js';
import { validateBody, validateParams } from '@enterpriseglue/shared/middleware/validate.js';
import { getDataSource } from '@enterpriseglue/shared/db/data-source.js';
import { emailTemplateService } from '@enterpriseglue/shared/services/admin/EmailTemplateService.js';
import { PlatformSettings } from '@enterpriseglue/shared/infrastructure/persistence/entities/PlatformSettings.js';
import { logAudit, AuditActions } from '@enterpriseglue/shared/services/audit.js';
import {
  adminConfigObjectOwnershipService,
  adminConfigOwnershipFields,
} from '@enterpriseglue/shared/services/platform-admin/AdminConfigObjectOwnershipService.js';
import { platformSettingsService } from '@enterpriseglue/shared/services/platform-admin/PlatformSettingsService.js';
import { platformSettingsSectionOwnershipService } from '@enterpriseglue/shared/services/platform-admin/PlatformSettingsSectionOwnershipService.js';
import {
  EmailTemplatePreviewRequestSchema,
  EmailTemplatePreviewResponseSchema,
  UpdateEmailPlatformNameRequestSchema,
  UpdateEmailTemplateRequestSchema,
} from '@enterpriseglue/shared/schemas/platform-admin/email-administration.js';

const router = Router();

const idParamSchema = z.object({
  id: z.string().min(1),
});

router.get('/api/admin/email-platform-name', apiLimiter, requireAuth, requireAction('platform.settings.read'), asyncHandler(async (_req: Request, res: Response) => {
  const dataSource = await getDataSource();
  const settingsRepo = dataSource.getRepository(PlatformSettings);
  const settings = await settingsRepo.findOne({
    where: { id: 'default' },
    select: ['emailPlatformName'],
  });

  const ownership = (await platformSettingsSectionOwnershipService.list(dataSource))
    .find((row) => row.section === 'general') || null;
  res.json({ emailPlatformName: settings?.emailPlatformName || 'EnterpriseGlue', ownership });
}));

router.put('/api/admin/email-platform-name', apiLimiter, requireAuth, requireAction('platform.settings.manage'), validateBody(UpdateEmailPlatformNameRequestSchema), asyncHandler(async (req: Request, res: Response) => {
  try {
    const body = req.body;
    await platformSettingsService.update({ emailPlatformName: body.emailPlatformName }, req.user!.userId);

    await logAudit({
      action: AuditActions.USER_UPDATE,
      userId: req.user!.userId,
      resourceType: 'platform_settings',
      resourceId: 'default',
      details: { updated: ['emailPlatformName'] },
      ipAddress: req.headers['x-forwarded-for'] as string || req.socket?.remoteAddress,
      userAgent: req.headers['user-agent'],
    });

    res.json({ success: true });
  } catch (error: any) {
    if (error instanceof AppError) throw error;
    if (error instanceof z.ZodError) {
      throw Errors.validation('Validation failed');
    }
    logger.error('Update email platform name error:', error);
    throw Errors.internal('Failed to update email platform name');
  }
}));

/**
 * GET /api/admin/email-templates
 * List all email templates (platform admin only)
 */
router.get('/api/admin/email-templates', apiLimiter, requireAuth, requireAction('platform.settings.read'), asyncHandler(async (req: Request, res: Response) => {
  const dataSource = await getDataSource();
  const [templates, ownershipRows] = await Promise.all([
    emailTemplateService.list(),
    adminConfigObjectOwnershipService.listForObjectType(dataSource, 'email_template'),
  ]);
  const ownershipById = new Map(ownershipRows.map((row) => [row.objectId, row]));

  const parsed = templates.map((t) => ({
    ...t,
    ...adminConfigOwnershipFields(ownershipById.get(t.id)),
  }));

  res.json(parsed);
}));

/**
 * GET /api/admin/email-templates/:id
 * Get a single email template (platform admin only)
 */
router.get('/api/admin/email-templates/:id', apiLimiter, requireAuth, requireAction('platform.settings.read'), validateParams(idParamSchema), asyncHandler(async (req: Request, res: Response) => {
  const id = String(req.params.id);
  const dataSource = await getDataSource();
  const template = await emailTemplateService.getById(id);
  res.json({
    ...template,
    ...adminConfigOwnershipFields(await adminConfigObjectOwnershipService.findForObject(dataSource, 'email_template', template.id)),
  });
}));

/**
 * PATCH /api/admin/email-templates/:id
 * Update an email template (platform admin only)
 */
router.patch('/api/admin/email-templates/:id', apiLimiter, requireAuth, requireAction('platform.settings.manage'), validateParams(idParamSchema), validateBody(UpdateEmailTemplateRequestSchema), asyncHandler(async (req: Request, res: Response) => {
  try {
    const id = String(req.params.id);
    const body = req.body;
    await emailTemplateService.update(id, { ...body, userId: req.user!.userId });

    await logAudit({
      action: AuditActions.USER_UPDATE,
      userId: req.user!.userId,
      resourceType: 'email_template',
      resourceId: id,
      details: { updated: Object.keys(body) },
      ipAddress: req.headers['x-forwarded-for'] as string || req.socket?.remoteAddress,
      userAgent: req.headers['user-agent'],
    });

    res.json({ success: true });
  } catch (error: any) {
    if (error instanceof AppError) throw error;
    if (error instanceof z.ZodError) {
      throw Errors.validation('Validation failed');
    }
    logger.error('Update email template error:', error);
    throw Errors.internal('Failed to update email template');
  }
}));

/**
 * POST /api/admin/email-templates/:id/reset
 * Reset an email template to default (platform admin only)
 */
router.post('/api/admin/email-templates/:id/reset', apiLimiter, requireAuth, requireAction('platform.settings.manage'), validateParams(idParamSchema), asyncHandler(async (req: Request, res: Response) => {
  const id = String(req.params.id);
  await emailTemplateService.reset(id, req.user!.userId);
  res.json({ success: true });
}));

/**
 * POST /api/admin/email-templates/:id/preview
 * Preview an email template with sample data (platform admin only)
 */
router.post('/api/admin/email-templates/:id/preview', apiLimiter, requireAuth, requireAction('platform.settings.read'), validateParams(idParamSchema), validateBody(EmailTemplatePreviewRequestSchema), asyncHandler(async (req: Request, res: Response) => {
  const id = String(req.params.id);
  const { variables } = req.body as { variables?: Record<string, string> };
  const preview = await emailTemplateService.preview(id, variables);
  res.json(EmailTemplatePreviewResponseSchema.parse(preview));
}));

export default router;
