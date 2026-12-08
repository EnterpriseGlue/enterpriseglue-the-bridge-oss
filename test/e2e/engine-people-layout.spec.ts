import { expect, test, type Locator } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { captureManualScreenshot } from './utils/manualScreenshots';

type Fixture = { prefix: string; name: string; engineId: string; personId: string; email: string };
function fixture(command: 'create' | 'clean', data?: Fixture) {
  return execFileSync(
    resolve('backend/node_modules/.bin/tsx'),
    ['backend/test/utils/engineAccessBrowserFixture.ts', command, ...(data ? [JSON.stringify(data)] : [])],
    { encoding: 'utf8' },
  ).trim();
}
async function textLeft(locator: Locator) {
  return locator.evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    return range.getBoundingClientRect().left;
  });
}
test.describe('engine access through the real application', () => {
  test.skip(
    process.env.ENGINE_ACCESS_BROWSER_TEST !== '1',
    'Requires an isolated running application and PostgreSQL test database',
  );
  let sample: Fixture;
  test.beforeAll(({baseURL}) => {
    if (!baseURL || !['localhost','127.0.0.1','[::1]'].includes(new URL(baseURL).hostname))
      throw new Error('Use the isolated local application URL for engine access acceptance.');
    sample = JSON.parse(fixture('create').split('\n').at(-1)!);
  });
  test.afterAll(() => {
    if (sample) fixture('clean', sample);
  });
  test('admin assigns the first owner, edits multiple direct roles and verifies the People layout', async ({
    page,
    browserName,
  }) => {
    test.setTimeout(120000);
    page.setDefaultTimeout(15000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/login?local=1');
    await page.getByLabel(/email/i).fill(process.env.ADMIN_EMAIL!);
    await page.getByLabel('Password', { exact: true }).fill(process.env.ADMIN_PASSWORD!);
    await page.getByRole('button', { name: 'Log in', exact: true }).click();
    await page.waitForURL(/\/t\/default(?:\/|$)/);
    await page.goto('/t/default/engines');
    const inventoryRow = page.getByRole('row').filter({ hasText: sample.name });
    await inventoryRow.getByRole('button', { name: 'Manage access' }).click();
    await expect(page).toHaveURL(new URL(`/t/default/engines/${sample.engineId}/access`, page.url()).href);
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Engine access' })).toBeVisible();
    await expect(page.getByText('No owner assigned', { exact: true })).toBeVisible();
    await expect(page.getByText('No delegate assigned (optional)', { exact: true })).toBeVisible();
    const dialog = page.getByRole('dialog');
    async function selectPerson(email = sample.email) {
      await dialog.getByLabel('Person', { exact: true }).fill(email);
      await dialog.getByRole('button', { name: new RegExp(email) }).click();
    }
    await page.getByRole('button', { name: 'Assign owner', exact: true }).click();
    await selectPerson();
    await dialog.getByLabel('Reason for this change').fill('Appoint the accountable owner.');
    await dialog.getByRole('button', { name: 'Review change' }).click();
    await dialog.getByRole('button', { name: 'Confirm change' }).click();
    await expect(page.getByRole('button', { name: 'Transfer ownership' })).toBeVisible();
    await page.getByRole('button', { name: 'Assign delegate', exact: true }).click();
    await selectPerson(process.env.ADMIN_EMAIL!);
    await dialog.getByLabel('Reason for this change').fill('Appoint a deputy.');
    await dialog.getByRole('button', { name: 'Review change' }).click();
    await dialog.getByRole('button', { name: 'Confirm change' }).click();
    await page.getByRole('button', { name: 'Manage delegate' }).click();
    await dialog.getByLabel('Change', { exact: true }).selectOption('remove');
    await dialog.getByLabel('Reason for this change').fill('End the appointment.');
    await dialog.getByRole('button', { name: 'Review change' }).click();
    await dialog.getByRole('button', { name: 'Confirm change' }).click();
    await expect(page.getByText('No delegate assigned (optional)', { exact: true })).toBeVisible();
    const directory = page.getByRole('region', { name: 'People with access' });
    await directory.getByRole('button', { name: 'Assign access' }).click();
    await selectPerson();
    await dialog.getByRole('button', { name: 'Choose access' }).click();
    await expect(dialog.getByRole('button', { name: 'By task' })).toHaveAttribute('aria-pressed', 'true');
    const deploy = dialog.getByLabel('Deploy workflows', { exact: true });
    const monitor = dialog.getByLabel('Monitor running work', { exact: true });
    await deploy.check({ force: true });
    await monitor.check({ force: true });
    await dialog.getByRole('button', { name: 'Compare roles' }).click();
    await expect(dialog.getByRole('table')).toContainText('Engine Deployer');
    await page.keyboard.press('Escape');
    await expect(deploy).toBeChecked();
    await expect(monitor).toBeChecked();
    await dialog.getByRole('button', { name: 'Review changes' }).click();
    await dialog.getByRole('button', { name: 'Save changes' }).click();
    await expect(dialog).toHaveCount(0);
    await page.reload();
    const row = directory.getByRole('row').filter({ hasText: sample.email });
    await expect(row).toContainText('Engine Deployer');
    await expect(row).toContainText('Runtime Viewer');
    await expect(row).toContainText('Ownership');
    const toolbar = directory.locator('.eg-access-toolbar');
    const controls = [
      toolbar.getByRole('heading'),
      toolbar.getByRole('searchbox'),
      toolbar.getByRole('combobox'),
      ...(await toolbar.getByRole('button').all()),
    ];
    const center = async (control: Locator) => {
      const r = (await control.boundingBox())!;
      return r.y + r.height / 2;
    };
    for (const control of controls)
      expect(Math.abs((await center(control)) - (await center(controls[0])))).toBeLessThanOrEqual(1);
    await captureManualScreenshot(page, 'engine-access-' + browserName + '-desktop.jpg');
    for (const width of [1440, 1024, 720, 390, 320]) {
      await page.setViewportSize({ width, height: 900 });
      const inherited = directory
        .getByRole('row')
        .filter({ hasText: 'Maya Chen' })
        .getByRole('button', { name: 'View access' });
      const edit = row.getByRole('button', { name: 'Edit roles' });
      expect(Math.abs((await textLeft(edit)) - (await textLeft(inherited)))).toBeLessThanOrEqual(1);
      if (width >= 720)
        expect(
          Math.abs(
            (await textLeft(directory.getByRole('columnheader', { name: 'Actions' }))) -
              (await textLeft(edit)),
          ),
        ).toBeLessThanOrEqual(1);
      for (const control of controls) {
        const rect = (await control.boundingBox())!;
        expect(rect.x).toBeGreaterThanOrEqual(0);
        expect(rect.x + rect.width).toBeLessThanOrEqual(width + 1);
      }
      if (width === 390)
        await captureManualScreenshot(page, 'engine-access-' + browserName + '-mobile.jpg', {
          stabilize: false,
        });
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    await directory
      .getByRole('row')
      .filter({ hasText: 'Maya Chen' })
      .getByRole('button', { name: 'View access' })
      .click();
    await expect(dialog.getByText('Change the identity mapping to update this role.')).toBeVisible();
    await page.keyboard.press('Escape');
    await directory.getByRole('button', { name: 'Check access' }).click();
    await selectPerson();
    await dialog.getByLabel('Capability').selectOption('engine:deploy');
    await dialog.getByRole('button', { name: 'Check access', exact: true }).click();
    await expect(dialog.getByText('Allowed', { exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await row.getByRole('button', { name: 'Edit roles' }).click();
    await dialog.getByLabel('Engine Deployer', { exact: true }).uncheck({ force: true });
    await dialog.getByRole('button', { name: 'Review changes' }).click();
    await dialog.getByRole('button', { name: 'Save changes' }).click();
    await expect(row).not.toContainText('Engine Deployer');
    await expect(row).toContainText('Runtime Viewer');
    await expect(row).toContainText('Ownership');
    await page.getByRole('button', { name: 'Activity', exact: true }).click();
    await expect(page.getByText(/Updated direct roles/).first()).toBeVisible();
    await page.getByRole('button', { name: 'Invitations & requests' }).click();
    await expect(page.getByRole('heading', { name: 'Invitations', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Roles and permissions' }).click();
    await expect(page.getByRole('table')).toContainText('Runtime Viewer');
  });
});
