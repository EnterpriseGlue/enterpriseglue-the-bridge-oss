import { expect, test, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { getE2ECredentials, getE2EFineGrainedFixture } from '../utils/credentials';

const viewport = { width: 1440, height: 900 };
test.use({ viewport });

async function login(page: Page, email: string, password: string) {
  await page.goto('/login?local=1');
  await page.getByLabel(/email/i).fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Log in', exact: true }).click();
  await expect(page.getByRole('heading', { name: /dashboard/i })).toBeVisible();
}

async function create(page: Page, path: string, data: object) {
  const csrf = await page.request.get('/api/csrf-token');
  const response = await page.request.post(`/t/default/starbase-api/${path}`, {
    headers: { 'X-XSRF-TOKEN': csrf.headers()['x-xsrf-token'] }, data,
  });
  await expect(response).toBeOK();
  return response.json();
}

for (const scenario of ['no EventSource', 'blocked stream'] as const) {
  test(`read-only Starbase follows saves every ten seconds with ${scenario} @smoke`, async ({
    page: editor, baseURL, browserName, playwright, ignoreHTTPSErrors,
  }, testInfo) => {
    const owner = getE2ECredentials();
    const viewer = getE2EFineGrainedFixture();
    test.skip(!owner.email || !owner.password || !viewer.email || !viewer.password, 'Requires two seeded accounts');

    // Use two processes even in a single-engine CI lane.
    const secondEngine = testInfo.config.projects.map(project => project.use.browserName)
      .find(name => name && name !== browserName) ?? browserName;
    const secondBrowser = await playwright[secondEngine].launch();
    try {
      const reader = await secondBrowser.newPage({ baseURL, viewport, ignoreHTTPSErrors });
      const blocked = new Set<Page>();
      for (const page of [editor, reader]) {
        if (scenario === 'no EventSource') {
          await page.addInitScript(() => Object.defineProperty(window, 'EventSource', { value: undefined }));
        } else {
          await page.route('**/git-api/locks/*/events', async route => {
            blocked.add(page);
            await route.fulfill({ status: 204 });
          });
        }
      }
      await login(editor, owner.email!, owner.password!);
      const project = await create(editor, 'projects', { name: `Invoice review ${Date.now()}` });
      const role = scenario === 'no EventSource' ? 'viewer' : 'editor';
      const member = await create(editor, `projects/${project.id}/members`, { email: viewer.email, role });
      expect(member.invited).toBe(false);
      const file = await create(editor, `projects/${project.id}/files`, {
        name: 'Invoice approval.bpmn', type: 'bpmn',
        xml: await readFile('test/e2e/fixtures/mission-control-invoice.bpmn', 'utf8'),
      });
      await login(reader, viewer.email!, viewer.password!);
      const path = `/t/default/starbase/editor/${file.id}`;
      const filePath = `/starbase-api/files/${file.id}`;
      const task = '[data-element-id="approve"].djs-shape';
      await editor.goto(path);
      await expect(editor.getByText('Editing', { exact: true })).toBeVisible();
      await reader.goto(path);
      if (role === 'editor') {
        await reader.getByRole('button', { name: 'Keep read-only' }).click();
        await expect(reader.getByText('Keep read-only', { exact: true })).toBeHidden();
      }
      await expect(reader.getByText('View only', { exact: true })).toBeVisible();
      await expect(reader.locator(task)).toContainText('Approve Invoice');
      if (scenario === 'no EventSource') {
        for (const page of [editor, reader]) {
          expect(await page.evaluate(() => typeof EventSource)).toBe('undefined');
        }
      } else {
        await expect.poll(() => blocked.size).toBe(2);
      }

      const polls: number[] = [];
      const unexpected: string[] = [];
      reader.on('request', request => {
        if (!request.url().endsWith(filePath)) return;
        if (request.method() === 'GET') polls.push(Date.now());
        else unexpected.push(request.method());
      });
      editor.on('request', request => {
        if (request.url().endsWith(filePath) && request.method() === 'GET') unexpected.push('owner GET');
      });
      const capture = async (page: Page, name: string) => {
        await testInfo.attach(name, { body: await page.screenshot({ fullPage: true }), contentType: 'image/png' });
      };
      await capture(reader, 'viewer-before');
      const saved = editor.waitForResponse(response => response.url().endsWith(filePath)
        && response.request().method() === 'PUT');
      await editor.locator(task).dblclick();
      await editor.locator('.djs-direct-editing-content').fill('Review amount');
      await editor.keyboard.press('Enter');
      expect((await saved).ok()).toBe(true);
      await capture(editor, 'editor-saved');
      const displayed = reader.locator(task);
      await expect(displayed).toContainText('Review amount', { timeout: 15_000 });
      await capture(reader, 'viewer-updated');

      // With no further save, the next poll must leave the rendered task intact.
      const element = await displayed.elementHandle();
      const unchanged = await reader.waitForResponse(response => response.url().endsWith(filePath)
        && response.request().method() === 'GET', { timeout: 15_000 });
      await unchanged.finished();
      expect(polls).toHaveLength(2);
      expect(polls[1] - polls[0]).toBeGreaterThanOrEqual(9_500);
      expect(polls[1] - polls[0]).toBeLessThan(13_000);
      await reader.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      expect(await element.evaluate(node => node.isConnected)).toBe(true);
      expect(unexpected).toEqual([]);
      await expect(reader.getByText('View only', { exact: true })).toBeVisible();
      console.log(`SSE disabled: ${browserName} editor, ${secondEngine} viewer, poll interval ${polls[1] - polls[0]}ms`);
    } finally {
      await secondBrowser.close();
    }
  });
}
