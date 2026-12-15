import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest';
import request from 'supertest';
import express from 'express';
import emailTemplatesRouter from '../../../../../packages/backend-host/src/modules/admin/routes/email-templates.js';
import { getDataSource } from '@enterpriseglue/shared/db/data-source.js';
import { PlatformSettings } from '@enterpriseglue/shared/db/entities/PlatformSettings.js';
import { permissionService, PlatformPermissions } from '@enterpriseglue/shared/services/platform-admin/permissions.js';
import { errorHandler } from '@enterpriseglue/shared/middleware/errorHandler.js';

vi.mock('@enterpriseglue/shared/db/data-source.js', () => ({
  getDataSource: vi.fn(),
}));

vi.mock('@enterpriseglue/shared/middleware/auth.js', () => ({
  requireAuth: (req: any, _res: any, next: any) => {
    req.user = { userId: 'user-1', platformRole: 'admin' };
    next();
  },
}));

vi.mock('@enterpriseglue/shared/services/platform-admin/permissions.js', () => ({
  PlatformPermissions: {
    SETTINGS_MANAGE: 'platform:settings:manage',
  },
  permissionService: {
    hasPermission: vi.fn().mockResolvedValue(true),
  },
}));

vi.mock('@enterpriseglue/shared/services/audit.js', () => ({
  logAudit: vi.fn(),
  AuditActions: { USER_UPDATE: 'user.update' },
}));

vi.mock('@enterpriseglue/shared/services/platform-admin/PlatformSettingsSectionOwnershipService.js', () => ({
  platformSettingsSectionOwnershipService: {
    list: vi.fn().mockResolvedValue([]),
  },
}));

const claim = vi.hoisted(() => vi.fn());
vi.mock('@enterpriseglue/shared/services/platform-admin/AdminConfigObjectOwnershipService.js', () => ({
  adminConfigObjectOwnershipService: {
    listForObjectType: async () => [], findForObject: async () => undefined, claimManualMutation: claim,
  },
  adminConfigOwnershipFields: () => ({}),
}));

describe('email template administration', () => {
  let app: express.Application;

  beforeEach(() => {
    app = express();
    app.disable('x-powered-by');
    app.use(express.json());
    app.use(emailTemplatesRouter);
    app.use(errorHandler);
    vi.clearAllMocks();
    (permissionService.hasPermission as unknown as Mock).mockResolvedValue(true);
  });

  it('keeps the editor, preview and reset on the delivery catalogue', async () => {
    const row = {id:'sample', type:'invite', name:'Custom', isActive:true, variables:'["inviteUrl"]',
      subject:'Invitation from {{inviterName}}',
      htmlTemplate:'<a href="{{inviteUrl}}">Join {{tenantName}}</a>',
      textTemplate:'Join {{tenantName}} {{inviteUrl}}',
    };
    const storage = {
      getRepository: (entity:unknown) => entity===PlatformSettings
        ? {findOne:async()=>({emailPlatformName:'Example'})}
        : {find:async()=>[row],findOne:async()=>row,findOneBy:async()=>row,
           update:async (_id:unknown,changes:unknown)=>Object.assign(row,changes)},
    };
    (getDataSource as Mock).mockResolvedValue({...storage,transaction:(fn:(manager:typeof storage)=>Promise<void>)=>fn(storage)});
    const endpoint='/api/admin/email-templates/sample';
    const custom=await request(app).post(endpoint+'/preview').send({variables:{
      inviteUrl:'https://app.example.test/start?x=1&y=2',inviterName:'Morgan',tenantName:'A & B',
    }}).expect(200);
    expect(custom.body).toEqual({subject:'Invitation from Morgan',
      html:'<a href="https://app.example.test/start?x=1&amp;y=2">Join A &amp; B</a>',
      text:'Join A & B https://app.example.test/start?x=1&y=2'});
    await request(app).post(endpoint+'/preview').send({variables:{inviteUrl:'javascript:invalid'}}).expect(400);
    await request(app).post(endpoint+'/reset').send({}).expect(200);
    expect(claim).toHaveBeenCalledWith(storage,'email_template','sample');
    const one=await request(app).get(endpoint).expect(200);
    const all=await request(app).get('/api/admin/email-templates').expect(200);
    expect(all.body[0]).toEqual(one.body);
    expect(one.body.variables).toContain('inviteLink');
    expect(one.body.htmlTemplate).toContain('class="mail"');
    const preview=await request(app).post(endpoint+'/preview').send({}).expect(200);
    expect(preview.body.html).toContain('class="mail"');
    expect(preview.body.text).toContain('Northwind Labs');
    expect(preview.body.text).toContain('Order review');
    expect(JSON.stringify(preview.body)).not.toContain('{{');
    await request(app).patch(endpoint).send({subject:'Welcome to {{tenantName}}'}).expect(200);
    expect(claim).toHaveBeenCalledTimes(2);
    const edited=await request(app).post(endpoint+'/preview').send({}).expect(200);
    expect(edited.body.subject).toBe('Welcome to Northwind Labs');
  });

  it('returns email platform name', async () => {
    const settingsRepo = {
      findOne: vi.fn().mockResolvedValue({ emailPlatformName: 'Test Platform' }),
    };

    (getDataSource as unknown as Mock).mockResolvedValue({
      getRepository: (entity: unknown) => {
        if (entity === PlatformSettings) return settingsRepo;
        throw new Error('Unexpected repository');
      },
    });

    const response = await request(app).get('/api/admin/email-platform-name');

    expect(response.status).toBe(200);
    expect(response.body.emailPlatformName).toBe('Test Platform');
    expect(response.body.ownership).toBeNull();
    expect(permissionService.hasPermission).toHaveBeenCalledWith(
      PlatformPermissions.SETTINGS_MANAGE,
      expect.objectContaining({
        userId: 'user-1',
        resourceType: 'platform',
        tenantId: null,
      })
    );
  });

  it('denies email platform name without settings permission', async () => {
    (permissionService.hasPermission as unknown as Mock).mockResolvedValue(false);

    const response = await request(app).get('/api/admin/email-platform-name');

    expect(response.status).toBe(403);
    expect(response.body.error).toContain('platform.settings.read');
    expect(getDataSource).not.toHaveBeenCalled();
  });

  it('returns default name when settings not found', async () => {
    const settingsRepo = {
      findOne: vi.fn().mockResolvedValue(null),
    };

    (getDataSource as unknown as Mock).mockResolvedValue({
      getRepository: (entity: unknown) => {
        if (entity === PlatformSettings) return settingsRepo;
        throw new Error('Unexpected repository');
      },
    });

    const response = await request(app).get('/api/admin/email-platform-name');

    expect(response.status).toBe(200);
    expect(response.body.emailPlatformName).toBe('EnterpriseGlue');
  });
});
