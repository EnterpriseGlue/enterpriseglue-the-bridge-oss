import { expect, type Page } from '@playwright/test';
import { getE2ECredentials, getE2ESeedData } from './credentials';

export async function loginForMissionControl(page: Page) {
  const { email, password } = getE2ECredentials();
  if (!email || !password) throw new Error('Missing E2E credentials');

  await page.goto('/login');
  await page.getByLabel(/email/i).fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Log in', exact: true }).click();
  await expect(page.getByRole('heading', { name: /dashboard/i })).toBeVisible();

  // Navigating away during a dashboard request can abort it and contaminate
  // diagnostics for the next page. The seeded operator has live and period access.
  const seed = getE2ESeedData();
  if (seed.email === email && seed.engineId) {
    await expect(page.getByRole('button', { name: /Running now/ })).toBeVisible();
    const overview = page.getByRole('region', { name: 'Engine overview' });
    await expect(overview.getByRole('group', { name: 'Starts by period' })
      .or(overview.getByText('No processes started in this period.', { exact: true }))).toBeVisible();
  }
}
