import type { Locator, Page, Request, Response } from '@playwright/test';

// Only the initial application document can be opened a second time. In
// particular, never repeat an IdP start URL, callback, login or sync request.
export async function openIdentityLogin(
  page: Page,
  baseUrl: string,
  path: '/admin-recovery' | '/login' | '/login?no_sso_redirect=1',
  ready: Locator,
): Promise<void> {
  const target = new URL(path, baseUrl);
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(target.hostname);
  for (let attempt = 0; attempt < 2; attempt++) {
    let canRepeat = local && attempt === 0;
    let failure = '';
    let signal!: () => void;
    const interrupted = new Promise<void>(resolve => { signal = resolve; });

    function asset(request: Request) {
      const url = new URL(request.url());
      return url.origin === target.origin && url.pathname.startsWith('/assets/')
        && ['script', 'stylesheet'].includes(request.resourceType());
    }
    function onRequest(request: Request) {
      if (request.method() !== 'GET' || (request.isNavigationRequest() && request.url() !== target.href)) {
        canRepeat = false;
      }
    }
    function fail(message: string, transient = false) {
      if (!transient) canRepeat = false;
      if (!failure || !transient) failure = message;
      signal();
    }
    function onFailed(request: Request) {
      if (!asset(request)) {
        canRepeat = false;
        return;
      }
      const code = request.failure()?.errorText;
      fail(new URL(request.url()).pathname + ' ' + (code || 'request failed'),
        request.method() === 'GET' && code === 'net::ERR_NETWORK_CHANGED');
    }
    function onResponse(response: Response) {
      if (response.status() >= 400 && asset(response.request())) {
        fail(new URL(response.url()).pathname + ' HTTP ' + response.status());
      }
    }
    function onPageError(error: Error) {
      // Vite reports a rejected dynamic import after the browser reports
      // the failed dependency. A module error alone never permits a retry.
      if (failure && /^(Failed to fetch dynamically imported module:|Unable to preload CSS for )/.test(error.message)) return;
      fail('JavaScript error during login page startup');
    }

    page.on('request', onRequest);
    page.on('requestfailed', onFailed);
    page.on('response', onResponse);
    page.on('pageerror', onPageError);
    try {
      const response = await page.goto(path);
      if (!response?.ok()) throw new Error(path + ' returned HTTP ' + response?.status());
      if (!failure) await Promise.race([ready.waitFor({ state: 'visible' }), interrupted]);
      if (!failure) return;
      // One network change can fail several pending downloads. Keep collecting
      // this document's errors until the burst ends before opening another.
      // Normal page readiness always depends on the specified login control.
      if (canRepeat) {
        await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => { canRepeat = false; });
      }
      const message = 'Identity test could not load ' + path + ' (' + failure + ')';
      if (!canRepeat || page.url() !== target.href) throw new Error(message);
      console.warn(message + '. Opening the page once more before sign-in.');
    } finally {
      page.off('request', onRequest);
      page.off('requestfailed', onFailed);
      page.off('response', onResponse);
      page.off('pageerror', onPageError);
    }
  }
}
