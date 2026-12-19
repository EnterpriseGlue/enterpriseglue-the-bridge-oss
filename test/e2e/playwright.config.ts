// @ts-nocheck
import { defineConfig } from '@playwright/test';

const baseURL = process.env.PLAYWRIGHT_BASE_URL || 'http://localhost:5173';
const requestedBrowsers = (process.env.PLAYWRIGHT_BROWSERS || 'chromium').split(',').map((name) => name.trim()).filter(Boolean);
const supportedBrowsers = new Set(['chromium', 'firefox', 'webkit']);
if (requestedBrowsers.some((name) => !supportedBrowsers.has(name))) {
  throw new Error(`Unsupported PLAYWRIGHT_BROWSERS value: ${requestedBrowsers.join(', ')}`);
}

export default defineConfig({
  testDir: './',
  // Browser fixtures and the native adapter suites both import the compiled
  // shared package during discovery. Let Node load its ESM exports directly.
  build: { external: ['**/packages/shared/dist/**'] },
  // Keep Playwright's automatic cleanup inside its own directory so retained
  // release evidence from earlier lanes is never removed at test startup.
  outputDir: process.env.PLAYWRIGHT_OUTPUT_DIR || '../results/playwright',
  preserveOutput: process.env.ENGINE_TENANCY_LOCAL_EVIDENCE === 'true' ? 'always' : 'failures-only',
  globalSetup: './setup/global-setup.ts',
  globalTeardown: './setup/global-teardown.ts',
  timeout: 60_000,
  expect: {
    // Native Oracle and the IdP share a small disposable runner. Permission
    // snapshots can exceed ten seconds while both services are warming up.
    timeout: process.env.IDENTITY_PROTOCOL_REHEARSAL_DATABASE === 'oracle-nne' ? 30_000 : 10_000,
  },
  use: {
    baseURL,
    ignoreHTTPSErrors: process.env.PLAYWRIGHT_IGNORE_HTTPS_ERRORS === 'true',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
  },
  ...(process.env.PLAYWRIGHT_WORKERS ? { workers: Number(process.env.PLAYWRIGHT_WORKERS) } : {}),
  projects: requestedBrowsers.map((browserName) => ({ name: browserName, use: { browserName } })),
});
