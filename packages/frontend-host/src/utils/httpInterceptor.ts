/**
 * HTTP Interceptor
 * Intercepts fetch requests to handle authentication and token refresh
 *
 * Unified Tenant Routing (Option A):
 * - Legacy tenant-scoped APIs are automatically prefixed with /t/:tenantSlug
 * - Native tenant APIs use the canonical /api/t/:tenantSlug shape
 * - OSS single mode resolves the canonical default tenant
 */

import { USER_KEY } from '../constants/storageKeys.js';
import { getErrorMessageFromResponse } from '../shared/api/apiErrorUtils.js';
import { apiFetch, applyApiBaseUrl } from './apiFetch.js';
import { getTenancyCapabilities } from '../services/tenancy.js';
import { getPublicAuthRoutePolicy } from './publicAuthRoute.js';
import { advanceBrowserSessionRevision, getBrowserSessionRevision, BrowserSessionChangedError } from './browserSession.js';

const API_BASE_URL = '/api';
const DEFAULT_TENANT_SLUG = 'default';

// API prefixes that are tenant-scoped (need /t/:tenantSlug prefix)
const TENANT_SCOPED_API_PREFIXES = [
  '/starbase-api/',
  '/mission-control-api/',
  '/engines-api/',
  '/git-api/',
  '/vcs-api/',
  '/api/users',
  '/api/audit',
  '/api/notifications',
  '/api/dashboard',
  '/api/identity/providers',
  '/api/identity/provider-secrets',
  '/api/identity/sso-connection',
];

// API prefixes that are platform-level (no tenant prefix needed)
const PLATFORM_API_PREFIXES = [
  '/api/auth/',
  '/api/admin/',
  '/api/platform-admin/',
  '/api/contact-admin',
  '/api/sso-providers',
  '/api/authz/',
];

function getTenantSlugFromPathname(pathname: string): string {
  const m = pathname.match(/^\/t\/([^/]+)(?:\/|$)/);
  // On unprefixed pooled pages, routing belongs to the verified hostname.
  // Inventing `default` conflicts with that host at the edge and also redirects
  // failed refreshes to the wrong tenant. A neutral hostname still fails closed.
  if (!m?.[1]) return getTenancyCapabilities().mode === 'pooled' ? '' : DEFAULT_TENANT_SLUG;
  try {
    return decodeURIComponent(m[1]);
  } catch {
    return m[1];
  }
}

/**
 * Check if a URL is a tenant-scoped API endpoint
 */
function isTenantScopedUrl(url: string): boolean {
  // Already has tenant prefix
  if (url.startsWith('/t/')) return false;

  // Check if it's a platform-level API (no prefix needed)
  if (PLATFORM_API_PREFIXES.some((prefix) => url.startsWith(prefix))) return false;

  // On a verified tenant hostname, pooled APIs deliberately stay root-shaped;
  // the backend derives the tenant from that hostname. The platform hostname
  // cannot resolve a tenant and therefore fails closed.
  if (getTenancyCapabilities().mode === 'pooled' && !window.location.pathname.match(/^\/t\/[^/]+(?:\/|$)/)) {
    return false;
  }

  // Single-mode platform settings are also mounted under /t/default.
  // Never infer platform scope from the slug alone on a pooled installation.
  if (isIdentityProviderAdminUrl(url)) {
    const path = window.location.pathname;
    if (!/^\/t\/[^/]+(?:\/|$)/.test(path)) return false;
    if (getTenancyCapabilities().mode === 'single'
      && /^\/t\/default\/admin\/settings(?:\/|$)/.test(path)) return false;
  }

  // Check if it's a tenant-scoped API
  return TENANT_SCOPED_API_PREFIXES.some((prefix) => url.startsWith(prefix));
}

function isIdentityProviderAdminUrl(url: string): boolean {
  return url.startsWith('/api/identity/providers') || url.startsWith('/api/identity/provider-secrets') || url.startsWith('/api/identity/sso-connection');
}

/**
 * Add tenant slug prefix to tenant-scoped URLs
 */
function addTenantPrefix(url: string): string {
  if (!isTenantScopedUrl(url)) return url;

  const tenantSlug = getTenantSlugFromPathname(window.location.pathname);
  // Native tenant identity-provider administration uses the canonical API
  // shape. Keep the older /t/:slug prefix only for legacy tenant APIs.
  if (isIdentityProviderAdminUrl(url)) {
    return `/api/t/${encodeURIComponent(tenantSlug)}${url.slice('/api'.length)}`;
  }
  return `/t/${encodeURIComponent(tenantSlug)}${url}`;
}

function getTenantLoginPath(pathname: string): string {
  const tenantSlug = getTenantSlugFromPathname(pathname);
  return tenantSlug ? `/t/${encodeURIComponent(tenantSlug)}/login` : '/login';
}

interface RequestSession {
  readonly key: string;
  isCurrent: () => boolean;
}
type RefreshOutcome = 'refreshed' | 'unauthorized' | 'unavailable';

function requestSessionKey(): string {
  let storedUser: string | null = null;
  try { storedUser = localStorage.getItem(USER_KEY); } catch { /* Session revision still fences unavailable storage. */ }
  return JSON.stringify([getBrowserSessionRevision(), storedUser, window.location.origin,
    getTenantSlugFromPathname(window.location.pathname)]);
}

/** Local continuation identity only; never server authentication or authority. */
export function captureRequestSession(): RequestSession {
  const key = requestSessionKey();
  return { key, isCurrent: () => requestSessionKey() === key };
}

// Only concurrent requests from the same session may share a refresh result.
let pendingRefresh: { session: RequestSession; promise: Promise<RefreshOutcome> } | null = null;

/**
 * Clear authentication and redirect to login
 */
function handleAuthFailure(): void {
  advanceBrowserSessionRevision();
  // Clear local user data (tokens are in httpOnly cookies, cleared server-side on logout)
  localStorage.removeItem(USER_KEY);

  // Only redirect if not already on login page
  const loginPath = getTenantLoginPath(window.location.pathname);
  if (window.location.pathname !== loginPath) {
    window.location.href = loginPath;
  }
}

/**
 * Attempt to refresh the access token
 */
async function refreshAccessToken(session: RequestSession): Promise<RefreshOutcome> {
  try {
    const response = await apiFetch(applyApiBaseUrl(`${API_BASE_URL}/auth/refresh`), {
      method: 'POST',
      credentials: 'include',
      // The SaaS edge uses this as a bounded shard-routing hint. It is not
      // tenant authority: the backend still validates the tenant-bound refresh
      // token and active membership before issuing a new access token.
      headers: getAuthHeaders(),
    });

    if (!session.isCurrent()) return 'unavailable';
    if (!response.ok) {
      const message = await getErrorMessageFromResponse(response);
      if (!session.isCurrent()) return 'unavailable';
      console.warn('Token refresh failed:', message);
      return response.status === 401 || response.status === 403 ? 'unauthorized' : 'unavailable';
    }

    return 'refreshed';
  } catch (error) {
    if (session.isCurrent()) console.error('Token refresh failed:', error);
    return 'unavailable';
  }
}

/**
 * Intercepted fetch function with automatic token refresh on 401
 * Also handles automatic tenant URL prefixing for unified routing (Option A)
 */
export async function interceptedFetch(
  url: string,
  options: RequestInit = {}
): Promise<Response> {
  const session = captureRequestSession();
  // Add tenant prefix to tenant-scoped URLs
  const prefixedUrl = addTenantPrefix(url);
  const requestUrl = applyApiBaseUrl(prefixedUrl);

  // Don't intercept auth endpoints (login, refresh, logout)
  const isAuthEndpoint = ['/auth/login', '/auth/refresh', '/auth/logout'].some((path) =>
    prefixedUrl.includes(path),
  );

  // Don't intercept on public routes - let them handle 401s naturally
  const onPublicRoute = getPublicAuthRoutePolicy(window.location.pathname) !== null;

  // Ensure credentials are included so cookies are sent
  const fetchOptions: RequestInit = { ...options, credentials: 'include' };

  // Make the original request with prefixed URL
  let response = await apiFetch(requestUrl, fetchOptions);

  // If we get a 401 and it's not an auth endpoint and not on a public route, try to refresh the token
  if (response.status === 401 && !isAuthEndpoint && !onPublicRoute) {
    const assertCurrent = () => {
      if (!session.isCurrent()) throw new BrowserSessionChangedError();
      if (fetchOptions.signal?.aborted) throw fetchOptions.signal.reason ?? new DOMException('Request aborted', 'AbortError');
    };
    assertCurrent();
    // Do not let another session adopt a refresh that is still settling.
    if (pendingRefresh && pendingRefresh.session.key !== session.key) throw new BrowserSessionChangedError();
    if (!pendingRefresh) {
      const owned = { session, promise: Promise.resolve<RefreshOutcome>('unavailable') };
      owned.promise = refreshAccessToken(session).finally(() => { if (pendingRefresh === owned) pendingRefresh = null; });
      pendingRefresh = owned;
    }
    const outcome = await pendingRefresh.promise;
    assertCurrent();
    if (outcome === 'unauthorized') {
      // Session probes are owned by AuthProvider. Let the router keep the
      // requested path so sign-in can return to a member's deep link.
      if (prefixedUrl !== `${API_BASE_URL}/auth/me`) handleAuthFailure();
    } else if (outcome === 'refreshed') {
      const headers = new Headers(getAuthHeaders());
      new Headers(fetchOptions.headers).forEach((value, name) => headers.set(name, value));
      assertCurrent();
      response = await apiFetch(requestUrl, { ...fetchOptions, headers });
    }
  }

  return response;
}

/**
 * Helper to create content and tenant headers; apiFetch adds the current XSRF token.
 */
export function getAuthHeaders(): Record<string, string> {
  const tenantSlug = getTenantSlugFromPathname(window.location.pathname);
  return {
    'Content-Type': 'application/json',
    ...(tenantSlug ? { 'X-Tenant-Slug': tenantSlug } : {}),
  };
}
