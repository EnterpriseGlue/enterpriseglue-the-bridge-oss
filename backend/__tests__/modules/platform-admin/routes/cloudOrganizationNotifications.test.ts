import { testMessages } from '../../../fixtures/account-messages.js';
import express from 'express';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const send = vi.hoisted(() => vi.fn(async (..._input: unknown[]) => ({ success: true, notConfigured: undefined as true | undefined })));
const lookup = vi.hoisted(() => vi.fn(async (_criteria: unknown): Promise<{ email: string } | null> => ({ email: 'owner@example.test' })));
vi.mock('@enterpriseglue/shared/services/email/config.js', () => ({ sendEmailWithConfig: send }));
vi.mock('@enterpriseglue/shared/db/data-source.js', () => ({ getDataSource: async () => ({ getRepository: () => ({ findOneBy: lookup }) }) }));

import { releaseJournal } from '@enterpriseglue/shared/services/platform-admin/ReleaseEffectJournal.js';
import { config } from '@enterpriseglue/shared/config/index.js';
import { errorHandler } from '@enterpriseglue/shared/middleware/errorHandler.js';
import router from '@enterpriseglue/backend-host/modules/tenancy/routes/tenants.js';

const endpoint = '/api/workloads/cloud/organization-notifications';
const settings = { accountMessages: testMessages, cloudOrganizationReviewEmail: 'review@example.test', tenancyCloudRequired: true, cloudAccountIdentityEnabled: true,
  frontendUrl: 'https://app.example.test', tenantReleaseControllerToken: 'test-controller', tenantPlacementReleaseId: 'release-a' };
const original = Object.fromEntries(Object.keys(settings).map(key => [key, config[key as keyof typeof config]]));
const input = { schemaName: 'cloud-organization-notification', schemaVersion: 1, kind: 'review_requested',
  requestId: '00000000-0000-4000-8000-000000000001', accountId: 'account-one', email: 'owner@example.test', name: 'Test & Co', slug: 'test-co' };
const app = express().use(express.json()).use(router).use(errorHandler);
const post = (release = 'release-a') => request(app).post(endpoint).auth(settings.tenantReleaseControllerToken, { type: 'bearer' })
  .set('x-enterpriseglue-release-id', release);

describe('Cloud organization notification transport', () => {
  beforeEach(() => { Object.assign(config, settings); send.mockClear(); lookup.mockClear(); });
  afterEach(() => { Object.assign(config, original); });

  it('binds the delivery to the private controller, exact release and fixed request schema', async () => {
    expect((await request(app).post(endpoint).send(input)).status).toBe(401);
    expect((await post('wrong-release').send(input)).status).toBe(400);
    expect((await post().send({ ...input, recipient: 'someone@example.test' })).status).toBe(400);
    expect(send).not.toHaveBeenCalled();
  });

  it('uses a controller-only receipt route that has no send path even with an invalid body', async () => {
    const saved = config.tenantReleaseEffectCohortEpoch;
    const spy = vi.spyOn(releaseJournal, 'confirmed').mockResolvedValueOnce(false).mockResolvedValueOnce(true).mockResolvedValueOnce(true);
    const body = { accountId: input.accountId, requestId: input.requestId, kind: input.kind,
      attemptId: '00000000-0000-4000-8000-000000000022' };
    const check = (release = 'release-a') => request(app).post(endpoint + '/receipt')
      .auth(settings.tenantReleaseControllerToken, { type: 'bearer' }).set('x-enterpriseglue-release-id', release);
    try {
      config.tenantReleaseEffectCohortEpoch = 139;
      expect((await request(app).post(endpoint + '/receipt').send(body)).status).toBe(401);
      expect((await check('wrong').send(body)).status).toBe(400);
      expect((await check().send(input)).status).toBe(400);
      expect(spy).not.toHaveBeenCalled();
      expect((await check().send(body)).status).toBe(404);
      const result = await check().send(body);
      expect(result.status).toBe(204);
      expect(result.headers['x-enterpriseglue-notification']).toBe('provider-accepted');
      expect(result.headers['cache-control']).toBe('no-store');
      expect(result.headers['x-enterpriseglue-notification-attempt']).toBe(body.attemptId);
      const operation = JSON.stringify(['organization/v1', input.requestId, input.kind, input.accountId]);
      expect(spy).toHaveBeenLastCalledWith('email_delivery', JSON.stringify(['organization-attempt/v1', operation, body.attemptId]));
      expect(send).not.toHaveBeenCalled();
      expect(lookup).not.toHaveBeenCalled();
    } finally { spy.mockRestore(); config.tenantReleaseEffectCohortEpoch = saved; }
  });

  it('checks both durable keys before acknowledging the original named send', async () => {
    const saved = config.tenantReleaseEffectCohortEpoch;
    const spy = vi.spyOn(releaseJournal, 'confirmed').mockResolvedValueOnce(true).mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true).mockResolvedValueOnce(true);
    const attempt = '00000000-0000-4000-8000-000000000022';
    const submit = (id: string) => post().set('x-enterpriseglue-notification-attempt', id).send(input);
    try {
      expect((await submit('invalid')).status).toBe(400);
      expect((await submit(attempt)).status).toBe(409);
      expect(send).not.toHaveBeenCalled();
      config.tenantReleaseEffectCohortEpoch = 139;
      expect((await submit('00000000-0000-4000-8000-000000000033')).status).toBe(503);
      const ack = await submit(attempt);
      expect(ack.status).toBe(204);
      expect(ack.headers['x-enterpriseglue-notification']).toBe('provider-accepted');
      expect(ack.headers['x-enterpriseglue-notification-attempt']).toBe(attempt);
      const operationKey = JSON.stringify(['organization/v1', input.requestId, input.kind, input.accountId]);
      const dispatchKey = JSON.stringify(['organization-attempt/v1', operationKey, attempt]);
      expect(send.mock.calls[send.mock.calls.length - 1]?.[5]).toEqual({ operationKey, dispatchKey });
      expect(spy).toHaveBeenLastCalledWith('email_delivery', dispatchKey);
    } finally { spy.mockRestore(); config.tenantReleaseEffectCohortEpoch = saved; }
  });

  it('cannot accept a message override or send without a deployment template', async () => {
    expect((await post().send({ ...input, subject: 'override' })).status).toBe(400);
    Object.assign(config, {accountMessages:undefined});
    expect((await post().send(input)).status).toBe(409);
    expect(send).not.toHaveBeenCalled();
  });

  it('sends the reviewer a direct request link and escapes submitted values', async () => {
    expect((await post().send(input)).status).toBe(204);
    expect(send).toHaveBeenCalledExactlyOnceWith(undefined, settings.cloudOrganizationReviewEmail, 'Approval needed · Test & Co',
      expect.stringContaining('Test &amp; Co'),
      expect.stringContaining('https://app.example.test/example/review?request=' + input.requestId));
    expect(send.mock.calls[0]?.[3]).toContain('&amp;decision=approve');
    expect(send.mock.calls[0]?.[4]).toContain('&decision=decline');
    for (const part of send.mock.calls[0]!.slice(3, 5)) {
      expect(part).toContain('confirm your decision in the test portal');
      expect(part).toContain(input.email);
      expect(part).toContain('https://app.example.test/t/test-co/');
    }
    expect(lookup).not.toHaveBeenCalled();
  });

  it('escapes the decline reason and links to the original request', async () => {
    const reason = 'Use <work> & apply again.';
    expect((await post().send({ ...input, kind: 'rejected', reason })).status).toBe(204);
    const [, , , html, text] = send.mock.calls[0]!;
    expect(html).toContain('Use &lt;work&gt; &amp; apply again.');
    expect(text).toContain(reason);
    expect(text).toContain('/example/join?request=' + input.requestId);
    expect(text).not.toContain('decision=');
  });

  it('sends the ready link only to the bound active verified requester', async () => {
    expect((await post().send({ ...input, kind: 'ready' })).status).toBe(204);
    expect(lookup).toHaveBeenCalledExactlyOnceWith({ id: input.accountId, isActive: true, isEmailVerified: true });
    const requestUrl = 'https://app.example.test/example/join?request=' + input.requestId;
    expect(send).toHaveBeenCalledExactlyOnceWith(undefined, input.email, 'Test & Co is ready',
      expect.stringContaining(requestUrl), expect.stringContaining(requestUrl));
    lookup.mockResolvedValueOnce({ email: 'different@example.test' });
    expect((await post().send({ ...input, kind: 'ready' })).status).toBe(404);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('distinguishes an unconfigured sender from an uncertain provider result', async () => {
    send.mockResolvedValueOnce({ success: false, notConfigured: true });
    expect((await post().send(input)).status).toBe(409);
    send.mockResolvedValueOnce({ success: false, notConfigured: undefined });
    expect((await post().send(input)).status).toBe(503);
  });
});
