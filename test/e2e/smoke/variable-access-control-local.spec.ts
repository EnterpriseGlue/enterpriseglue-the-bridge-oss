import { Pool } from 'pg';
import { resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { getE2EVariableAccessFixture } from '../utils/credentials';

const fixture = getE2EVariableAccessFixture();
const shouldSkip = !fixture.engineId
  || !fixture.processInstanceId
  || !fixture.deniedProcessInstanceId
  || !fixture.metadataEmail
  || !fixture.metadataPassword
  || !fixture.valueEmail
  || !fixture.valuePassword
  || !fixture.editorEmail
  || !fixture.editorPassword;

const viewerHeaders = { Prefer: 'java-object-view=fields' };
const secretValue = 'ACME-42';
const browserVariableName = 'e2eBrowserVariable';
const browserVariableValue = 'visible-after-authorized-browser-edit';

// The browser lane exercises these guarded server actions through a real local
// Docker stack and the synthetic Camunda engine, including their denial paths.
const coveredActions = [
  'engine.runtime.process-instances.variables.read',
  'engine.runtime.process-instances.variables.update',
  'engine.runtime.history.variables.read',
] as const;

async function loginAs(page: Page, email: string, password: string) {
  await page.goto('/login?local=1');
  await page.getByLabel(/email/i).fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Log in', exact: true }).click();
  await expect(page.getByRole('heading', { name: /dashboard/i })).toBeVisible();
}

async function request(page: Page, path: string, init?: RequestInit) {
  return page.evaluate(async ({ path, init }) => {
    // A variable response is deliberately non-cacheable. Explicitly bypass
    // any prior browser entry here so this assertion proves the next request
    // reaches the backend and then the engine, rather than React Query's UI
    // cache or a browser's same-URL cache.
    const response = await fetch(path, { cache: 'no-store', ...init });
    return { status: response.status, body: await response.json().catch(() => null) };
  }, { path, init });
}

async function backendRequest(page: Page, path: string) {
  // The request context shares the authenticated browser cookies while
  // bypassing UI and React Query caches.  Resolve the configured local API
  // target instead of the runner's loopback address: Firefox/WebKit execute
  // inside an isolated container where localhost is the runner, not the app.
  const apiBaseUrl = process.env.E2E_API_BASE_URL || 'http://localhost:8787';
  const response = await page.context().request.get(new URL(path, apiBaseUrl).toString(), {
    headers: { 'Cache-Control': 'no-store' },
  });
  return { status: response.status(), body: await response.json().catch(() => null) };
}

async function openInstance(page: Page) {
  await page.evaluate((engineId) => {
    window.localStorage.setItem('engine-selector', JSON.stringify({ state: { selectedEngineId: engineId }, version: 0 }));
    window.localStorage.setItem('mission-control-show-instance-counts', '1');
  }, fixture.engineId);
  await page.goto(`/mission-control/processes/instances/${fixture.processInstanceId}`);
  await expect(page.getByText('Variables', { exact: true })).toBeVisible();
}

async function readTimeline(page: Page, variableInstanceId: string) {
  return request(page, `/mission-control-api/process-instances/${fixture.processInstanceId}/variable-history?variableInstanceId=${variableInstanceId}&engineId=${fixture.engineId}`, { headers: viewerHeaders });
}

async function setInvestigatorExpiry(expiresAt: number | null) {
  const schema = process.env.POSTGRES_SCHEMA || 'main';
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(schema) || !fixture.downgradeAssignmentId) {
    throw new Error('Missing isolated variable grant fixture');
  }
  const pool = new Pool({
    host: process.env.POSTGRES_HOST,
    port: Number(process.env.POSTGRES_PORT || 5432),
    user: process.env.POSTGRES_USER,
    password: process.env.POSTGRES_PASSWORD,
    database: process.env.POSTGRES_DATABASE,
    ssl: process.env.POSTGRES_SSL === 'true' ? { rejectUnauthorized: false } : false,
  });
  try {
    const result = await pool.query(
      `UPDATE "${schema}".role_assignments SET expires_at = $2
       WHERE id = $1 AND role_id = 'system.engine.runtime_investigator'
       AND source = 'system' AND source_ref LIKE 'e2e-fine-grained-fixture:%'`,
      [fixture.downgradeAssignmentId, expiresAt],
    );
    expect(result.rowCount).toBe(1);
  } finally {
    await pool.end();
  }
}

test.describe('Smoke: browser variable data authorization', () => {
  test.describe.configure({ mode: 'serial' });
  test.skip(shouldSkip, 'Variable-access E2E fixture is unavailable');

  test.beforeAll(() => {
    expect(coveredActions).toHaveLength(3);
  });

  test('metadata-only access redacts runtime and historic values before they reach the browser', async ({ page }) => {
    await loginAs(page, fixture.metadataEmail!, fixture.metadataPassword!);

    const variables = await request(page, `/mission-control-api/process-instances/${fixture.processInstanceId}/variables?engineId=${fixture.engineId}`, { headers: viewerHeaders });
    expect(variables.status, JSON.stringify(variables.body)).toBe(200);
    expect(variables.body.customerId).toMatchObject({ type: 'String', value: null, valueRedacted: true });
    expect(JSON.stringify(variables.body)).not.toContain(secretValue);
    expect(variables.body.largeReview).toEqual({ type: 'Object', valueRedacted: true, value: null });
    expect(variables.body.samplePdf).toEqual({ type: 'File', valueRedacted: true, value: null });
    expect(JSON.stringify(variables.body)).not.toContain('binaryPreview');
    expect(variables.body.reviewDetails).toEqual({ type: 'Object', valueRedacted: true, value: null });
    expect(variables.body.documentDetails).toMatchObject({ type: 'Object', valueRedacted: true, value: null });
    expect(JSON.stringify(variables.body)).not.toMatch(/javaPreview|valueInfo|submission\.pdf|DocumentDetails|rO0AB/);

    const siblingVariables = await request(page, `/mission-control-api/process-instances/${fixture.deniedProcessInstanceId}/variables?engineId=${fixture.engineId}`);
    expect([403, 404]).toContain(siblingVariables.status);

    const historic = await request(page, `/mission-control-api/history/variable-instances?engineId=${fixture.engineId}&processInstanceId=${fixture.processInstanceId}`, { headers: viewerHeaders });
    expect(historic.status, JSON.stringify(historic.body)).toBe(200);
    expect(historic.body.length).toBeGreaterThan(0);
    expect(historic.body.every((entry: { value: unknown; valueRedacted?: boolean }) => entry.value === null && entry.valueRedacted === true)).toBe(true);
    expect(JSON.stringify(historic.body)).not.toContain(secretValue);
    expect(JSON.stringify(historic.body)).not.toMatch(/javaPreview|valueInfo|submission\.pdf|DocumentDetails|rO0AB/);

    const timeline = await readTimeline(page, 'variable-document-details');
    expect(timeline.status).toBe(200);
    expect(timeline.body).toEqual([expect.objectContaining({ value: null, valueRedacted: true })]);
    expect(JSON.stringify(timeline.body)).not.toMatch(/javaPreview|valueInfo|submission\.pdf|DocumentDetails|rO0AB/);

    const valueFilter = await request(page, `/mission-control-api/history/variables?engineId=${fixture.engineId}&variableValue=${encodeURIComponent(secretValue)}`);
    expect(valueFilter.status).toBe(403);

    const mutation = await request(page, `/mission-control-api/process-instances/${fixture.processInstanceId}/variables`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ engineId: fixture.engineId, modifications: { denied: { type: 'String', value: 'must-not-reach-engine' } } }),
    });
    expect(mutation.status).toBe(403);

    await openInstance(page);
    await expect(page.getByText('customerId', { exact: true })).toBeVisible();
    await expect(page.getByText('Restricted', { exact: true }).first()).toBeVisible();
    await expect(page.getByText(secretValue, { exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: /View object|View partial object|View JSON|Why\?/ })).toHaveCount(0);
    await page.locator('.djs-element[data-element-id="StartEvent_1"]').first().click();
    await expect(page.getByRole('row').filter({ hasText: 'intakeDocument' })).toContainText('Restricted');
    await expect(page.getByRole('button', { name: 'View object intakeDocument' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Add variable +' })).toBeDisabled();
  });

  test('a value reader receives values but still cannot modify them', async ({ page }) => {
    await loginAs(page, fixture.valueEmail!, fixture.valuePassword!);

    const variables = await request(page, `/mission-control-api/process-instances/${fixture.processInstanceId}/variables?engineId=${fixture.engineId}`, { headers: viewerHeaders });
    expect(variables.status, JSON.stringify(variables.body)).toBe(200);
    expect(variables.body.customerId).toMatchObject({ type: 'String', value: secretValue });
    expect(variables.body.customerId.valueRedacted).not.toBe(true);
    const legacy = await request(page, `/mission-control-api/process-instances/${fixture.processInstanceId}/variables?engineId=${fixture.engineId}`);
    expect(legacy.status).toBe(200);
    for (const response of [variables, legacy]) {
      expect(response.body.protectedRecord).toEqual({ type: 'Object', valueRedacted: true, value: null });
    }
    expect(variables.body.documentDetails.javaPreview).toMatchObject({
      status: 'available',
      fields: expect.arrayContaining([{ path: ['document', 'sizeBytes'], type: 'int' }]),
    });

    const historic = await request(page, `/mission-control-api/history/variable-instances?engineId=${fixture.engineId}&processInstanceId=${fixture.processInstanceId}`, { headers: viewerHeaders });
    expect(historic.status, JSON.stringify(historic.body)).toBe(200);
    expect(historic.body.some((entry: { value: unknown }) => entry.value === secretValue)).toBe(true);

    const mutation = await request(page, `/mission-control-api/process-instances/${fixture.processInstanceId}/variables`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ engineId: fixture.engineId, modifications: { denied: { type: 'String', value: 'must-not-reach-engine' } } }),
    });
    expect(mutation.status).toBe(403);

    await openInstance(page);
    await expect(page.getByText(secretValue, { exact: true })).toBeVisible();
    await page.setViewportSize({ width: 1440, height: 900 });
    const opener = page.getByRole('button', { name: 'View object documentDetails' });
    await opener.click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('button', { name: 'document', exact: true }).click();
    await expect(dialog.getByText('submission.pdf', { exact: true })).toBeVisible();
    await expect(dialog.getByTitle('java.time.LocalDate')).toHaveText('LocalDate');
    await expect(dialog.getByText('Null', { exact: true })).toBeVisible();
    if (process.env.EG_VIEWER_SCREENSHOTS) {
      await page.screenshot({ path: resolve(process.env.EG_VIEWER_SCREENSHOTS, 'document.png') });
    }
    await dialog.getByRole('searchbox').fill('33367');
    await expect(dialog.getByText('sizeBytes', { exact: true })).toBeVisible();
    await expect(dialog.getByText('submission.pdf', { exact: true })).toHaveCount(0);
    await dialog.getByRole('searchbox').clear();
    await dialog.getByRole('button', { name: 'Expand all' }).click();
    await expect(dialog.getByText('Intake team', { exact: true })).toBeVisible();
    await dialog.getByRole('button', { name: 'Collapse all' }).click();
    await page.setViewportSize({ width: 320, height: 700 });
    await expect(dialog.getByRole('searchbox')).toBeVisible();
    expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    if (process.env.EG_VIEWER_SCREENSHOTS) {
      await page.screenshot({ path: resolve(process.env.EG_VIEWER_SCREENSHOTS, 'mobile.png') });
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    await dialog.getByRole('button', { name: 'JSON', exact: true }).click();
    expect(JSON.parse(await dialog.locator('pre').innerText())).toEqual(variables.body.documentDetails.value);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(page.getByRole('button', { name: 'Add variable +' })).toBeDisabled();

    await page.getByRole('button', { name: 'Actions for documentDetails' }).click();
    await page.getByRole('menuitem', { name: 'History' }).click();
    const previous = dialog.getByRole('row').getByRole('button', { name: 'View object documentDetails' });
    await expect(previous).toBeVisible();
    await previous.click();
    await expect(page.getByText('DocumentDetails · History · 7 fields', { exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    if (await dialog.isVisible()) await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();

    // Hold the session and engine constant. Simulate a scoped grant being
    // revoked between successful reads, without a new permission snapshot.
    await opener.click();
    await dialog.getByRole('button', { name: 'JSON', exact: true }).click();
    await expect(dialog.locator('pre')).toContainText('submission.pdf');
    await page.route('**/process-instances/*/variables?*', route =>
      route.fulfill({ status: 403, json: { error: 'Forbidden' } }));
    const deniedRefresh = page.waitForResponse(response =>
      response.url().includes('/variables?') && response.status() === 403);
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange', { bubbles: true })));
    await deniedRefresh;
    await expect(page.getByText(/no longer have permission to view these variables/i)).toBeVisible();
    await expect(dialog).toHaveCount(0);
    await expect(opener).toHaveCount(0);
    await expect(page.getByText(secretValue, { exact: true })).toHaveCount(0);
  });

  test('separates local, protected, invalid and JSON objects and ignores another process snapshot', async ({ page }) => {
    await loginAs(page, fixture.valueEmail!, fixture.valuePassword!);
    const wrongProcess = await readTimeline(page, 'variable-seq-index');
    expect(wrongProcess).toEqual({ status: 200, body: [] });
    const local = await readTimeline(page, 'variable-local-intake');
    expect(local.status).toBe(200);
    expect(local.body[0]).toMatchObject({ variableName: 'intakeDocument', javaPreview: { status: 'available' } });

    await openInstance(page);
    const dialog = page.getByRole('dialog');
    await expect(page.getByRole('row').filter({ hasText: 'protectedRecord' })).toContainText('Restricted');
    await page.getByRole('button', { name: 'Why? brokenRecord' }).click();
    await expect(dialog).toContainText('incomplete or invalid');
    await expect(dialog.getByRole('button', { name: /Copy|JSON/ })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'View JSON jsonRecord' }).click();
    await dialog.getByRole('button', { name: 'JSON', exact: true }).click();
    expect(JSON.parse(await dialog.locator('pre').innerText()).nested[0].ready).toBe(true);
    await page.keyboard.press('Escape');
    await page.locator('.djs-element[data-element-id="StartEvent_1"]').first().click();
    await page.getByRole('button', { name: 'View object intakeDocument' }).click();
    await expect(dialog).toContainText('Local variable');
    await dialog.getByRole('button', { name: 'document', exact: true }).click();
    await expect(dialog.getByText('submission.pdf', { exact: true })).toBeVisible();
  });

  test('keeps safe fields around an unsupported value in current and historic objects', async ({ page }) => {
    await loginAs(page, fixture.valueEmail!, fixture.valuePassword!);
    const history = await request(page,
      `/mission-control-api/history/variable-instances?engineId=${fixture.engineId}&processInstanceId=${fixture.processInstanceId}`,
      { headers: viewerHeaders });
    expect(history.status).toBe(200);
    expect(history.body).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'reviewDetails', isProcessExecution: true }),
      expect.objectContaining({ name: 'intakeDocument', isProcessExecution: false }),
    ]));
    await openInstance(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    const opener = page.getByRole('button', { name: 'View partial object reviewDetails' });
    await opener.click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('status')).toContainText('Partial preview');
    await expect(dialog.getByText('Custom serialization', { exact: true })).toBeVisible();
    await expect(dialog.getByText('Null', { exact: true })).toHaveCount(1);
    await expect(dialog.getByText('2026-03-04T12:34:56.123456789Z')).toBeVisible();
    await expect(dialog).toContainText('Review · Global variable');
    await dialog.getByRole('button', { name: 'Details', exact: true }).click();
    await expect(dialog.getByText('JavaPreviewCases$Review', { exact: true })).toBeVisible();
    await dialog.getByRole('button', { name: 'Fields', exact: true }).click();
    await expect(dialog.getByText('In review', { exact: true })).toBeVisible();
    await expect(dialog.getByRole('button', { name: /JSON|Copy/ })).toHaveCount(0);
    await expect(dialog).not.toContainText(/opaque-payload|rO0AB/);
    await page.setViewportSize({ width: 320, height: 700 });
    expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Actions for reviewDetails' }).click();
    await expect(page.getByRole('menuitem', { name: 'Copy value' })).toBeDisabled();
    await page.getByRole('menuitem', { name: 'History' }).click();
    await dialog.getByRole('row').getByRole('button', { name: 'View partial object reviewDetails' }).click();
    await expect(page.getByText('Partial preview', { exact: true })).toBeVisible();
    await expect(page.getByText('Custom serialization', { exact: true })).toBeVisible();
    await expect(page.getByText('2026-03-04T12:34:56.123456789Z', { exact: true })).toBeVisible();
    const historyView = page.getByRole('group', { name: 'Object view' });
    await historyView.getByRole('button', { name: 'Details', exact: true }).click();
    await expect(page.getByText('JavaPreviewCases$Review', { exact: true })).toBeVisible();
    await historyView.getByRole('button', { name: 'Fields', exact: true }).click();
    await expect(page.getByText('In review', { exact: true })).toBeVisible();
  });

  test('loads large Java values on demand and keeps files, bytes and bad data out of the viewer', async ({ page }) => {
    await loginAs(page, fixture.valueEmail!, fixture.valuePassword!);
    const target = `/mission-control-api/process-instances/${fixture.processInstanceId}/variables?engineId=${fixture.engineId}`;
    const initial = await request(page, target, { headers: viewerHeaders });
    expect(initial.status).toBe(200);
    expect(initial.body.largeReview).toMatchObject({ value: null,
      binaryPreview: { kind: 'Java', status: 'deferred', ref: expect.stringMatching(/^[a-p]{64}$/) } });
    expect(initial.body.samplePdf).toMatchObject({ value: null, binaryPreview: { kind: 'PDF', sizeBytes: 18 } });
    expect(initial.body.sampleImage).toMatchObject({ value: null, binaryPreview: { kind: 'PNG' } });
    expect(initial.body.invalidBytes.binaryPreview.status).toBe('invalid');
    expect(initial.body.restrictedBytes).toEqual({ value: null, type: 'Bytes', valueRedacted: true });
    expect(JSON.stringify(initial.body)).not.toMatch(/rO0AB|synthetic-only-|JVBER|iVBOR|private-file/);
    const loads: string[] = [];
    page.on('request', req => {
      if (req.headers().prefer?.includes('java-object-ref=')) loads.push(req.url());
    });
    await openInstance(page);
    const opener = page.getByRole('button', { name: 'Load object largeReview' });
    await expect(opener).toBeVisible();
    await expect(page.getByRole('row').filter({ hasText: 'samplePdf' })).toContainText('PDF · 18 B');
    await expect(page.getByRole('row').filter({ hasText: 'sampleImage' })).toContainText('PNG');
    expect(loads).toHaveLength(0);
    await opener.click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByText('In review', { exact: true })).toBeVisible();
    await expect(dialog.getByText('2026-03-04T12:34:56.123456789Z')).toBeVisible();
    expect(loads).toHaveLength(1);
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Actions for largeReview' }).click();
    await expect(page.getByRole('menuitem', { name: 'Copy value' })).toBeDisabled();
    await page.getByRole('menuitem', { name: 'History' }).click();
    await dialog.getByRole('row').getByRole('button', { name: 'Load object largeReview' }).click();
    await expect(page.getByText('Partial preview', { exact: true })).toBeVisible();
    expect(loads).toHaveLength(2);
    expect(loads[1]).toContain('/variable-history?');
  });

  test('isolates concurrent readers and refuses replay of another user’s deferred object', async ({ browser }) => {
    const target = `/mission-control-api/process-instances/${fixture.processInstanceId}/variables?engineId=${fixture.engineId}`;
    const users = [
      [fixture.valueEmail, fixture.valuePassword],
      [fixture.editorEmail, fixture.editorPassword],
      [fixture.metadataEmail, fixture.metadataPassword],
    ];
    const pages = await Promise.all(users.map(() => browser.newPage()));
    try {
      await Promise.all(pages.map((page, i) => loginAs(page, users[i][0]!, users[i][1]!)));
      const lists = await Promise.all(pages.map(page => request(page, target, { headers: viewerHeaders })));
      for (const list of lists) {
        expect(list.status).toBe(200);
        expect(JSON.stringify(list.body)).not.toMatch(/rO0AB|synthetic-only-|JVBER|iVBOR|private-file/);
      }
      const refs = lists.slice(0, 2).map(list => list.body.largeReview.binaryPreview.ref);
      expect(refs[0]).not.toEqual(refs[1]);
      expect(lists[2].body.largeReview).toEqual({ value: null, type: 'Object', valueRedacted: true });
      const open = (i: number, ref: string) => request(pages[i], target,
        { headers: { Prefer: `java-object-view=fields, java-object-ref=${ref}` } });
      const [reader, editor, denied, replay] = await Promise.all([
        open(0, refs[0]), open(1, refs[1]), open(2, refs[0]), open(1, refs[0]),
      ]);
      for (const result of [reader, editor, denied, replay]) expect(result.status).toBe(200);
      for (const result of [reader, editor]) {
        const row = result.body.largeReview;
        expect(row.binaryPreview.status).toBe('loaded');
        expect(row.javaPreview.className).toBe('JavaPreviewCases$Review');
        expect(row.value.updated).toBe('2026-03-04T12:34:56.123456789Z');
        expect(JSON.stringify(result.body)).not.toMatch(/rO0AB|JVBER|iVBOR|private-file/);
      }
      expect(denied.body.largeReview).toEqual(lists[2].body.largeReview);
      expect(replay.body.largeReview).toEqual(lists[1].body.largeReview);
      const invalid = await open(0, 'malformed');
      expect(invalid.status).toBe(400);
      expect(JSON.stringify(invalid.body)).not.toMatch(/rO0AB|synthetic-only-|JVBER|private-file/);
    } finally {
      await Promise.all(pages.map(page => page.close()));
    }
  });

  for (const label of ['View object documentDetails', 'View partial object reviewDetails', 'Load object largeReview']) {
    test(`an expired investigator grant clears ${label} on metadata refresh`, async ({ page }) => {
      await loginAs(page, fixture.downgradeEmail!, fixture.downgradePassword!);
      await openInstance(page);
      const opener = page.getByRole('button', { name: label });
      await opener.click();
      const dialog = page.getByRole('dialog');
      if (label === 'View object documentDetails') {
        await dialog.getByRole('button', { name: 'JSON', exact: true }).click();
        await expect(dialog.locator('pre')).toContainText('submission.pdf');
      } else {
        await expect(dialog).toContainText('In review');
      }

      await setInvestigatorExpiry(Date.now() - 1);
      try {
        const refreshed = page.waitForResponse(response =>
          response.url().includes(`/process-instances/${fixture.processInstanceId}/variables?`)
          && response.request().method() === 'GET');
        await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange', { bubbles: true })));
        const response = await refreshed;
        expect(response.status()).toBe(200);
        const data = await response.json();
        expect(data.reviewDetails).toEqual({ type: 'Object', value: null, valueRedacted: true });
        expect(data.documentDetails).toMatchObject({ value: null, valueRedacted: true });
        expect(JSON.stringify(data)).not.toMatch(/javaPreview|valueInfo|submission\.pdf|fixture-only|test-token-813|rO0AB/);
        await expect(dialog).toHaveCount(0);
        await expect(opener).toHaveCount(0);
        await expect(page.getByRole('row').filter({ hasText: 'documentDetails' })).toContainText('Restricted');
        await expect(page.getByRole('row').filter({ hasText: 'reviewDetails' })).toContainText('Restricted');
        await expect(page.getByText(secretValue, { exact: true })).toHaveCount(0);
        const history = await readTimeline(page, 'variable-document-details');
        expect(history.status).toBe(200);
        expect(history.body).toEqual([expect.objectContaining({ value: null, valueRedacted: true })]);
      } finally {
        await setInvestigatorExpiry(null);
      }
    });
  }

  test('an editor can add a value through the browser and the next backend read returns it', async ({ page }) => {
    await loginAs(page, fixture.editorEmail!, fixture.editorPassword!);
    await openInstance(page);

    const addButton = page.getByRole('button', { name: 'Add variable +' });
    await expect(addButton).toBeEnabled();
    await addButton.click();

    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await dialog.getByLabel('Name', { exact: true }).fill(browserVariableName);
    await dialog.getByLabel('Value', { exact: true }).fill(browserVariableValue);
    await dialog.getByRole('button', { name: 'Add variable', exact: true }).click();

    await expect(dialog).toBeHidden();
    await expect(page.getByText(browserVariableName, { exact: true })).toBeVisible();
    await expect(page.getByText(browserVariableValue, { exact: true })).toBeVisible();

    await expect.poll(async () => {
      const variables = await backendRequest(page, `/mission-control-api/process-instances/${fixture.processInstanceId}/variables?engineId=${fixture.engineId}`);
      expect(variables.status, JSON.stringify(variables.body)).toBe(200);
      return variables.body?.[browserVariableName]?.value;
    }, {
      message: 'the engine-backed variable read should converge after the accepted browser write',
      timeout: 10_000,
    }).toBe(browserVariableValue);
  });
});
