import { useState, FormEvent, useCallback, useEffect, useRef } from 'react';
import { useNavigate, useLocation, Link as RouterLink } from 'react-router-dom';
import { ActionableNotification, TextInput, PasswordInput, Button, Link as CarbonLink, InlineLoading, Loading, InlineNotification, SkeletonText, Stack } from '@carbon/react';
import { useAuth } from '../shared/hooks/useAuth';
import { apiClient, ApiError } from '../shared/api/client';
import { parseApiError } from '../shared/api/apiErrorUtils';
import { restoreEmailContinuation } from '../utils/emailContinuation';
import { methodPresentation } from '../enterprise/accountPanels';
import { accountEntry } from '../enterprise/accountEntry';
import CloudAccountMethods from '../shared/components/CloudAccountMethods';
import PublicAuthShell from '../shared/components/PublicAuthShell';
import LoginProviderButton from '../shared/components/LoginProviderButton';
import { toSafeInternalPath } from '../utils/safeNavigation';
import { redirectTo, redirectToApi } from '../utils/redirect';
import { isMultiTenantEnabled } from '../enterprise/extensionRegistry';
import { getTenancyCapabilities } from '../services/tenancy';
import { getCloudAccountProviders, type CloudAccountProvider } from '../features/organizations/cloudAccountProviders';
import {
  ORGANIZATION_SELECTION_PATH, isOrganizationRequestPath, isOrganizationReviewPath, readOrganizationDestination, rememberOrganizationDestination, safeOrganizationDestination, takeOrganizationDestination,
} from '../features/organizations/organizationPaths';
import type {
  PublicLoginMethodsResponse,
  PublicLoginProvider,
} from '@enterpriseglue/shared/schemas/platform-admin/authz.js';
import type { LoginResponse } from '../shared/types/auth';

const DEFAULT_TENANT_SLUG = 'default';

const SSO_AUTO_REDIRECT_BLOCK_UNTIL_KEY = 'eg.sso.autoRedirect.blockUntil';
const TENANT_DISCOVERY_EMAIL_KEY = 'eg.tenancy.discoveryEmail';
const SSO_REDIRECT_TRANSITION_MS = 600;

interface LoginLocationState {
  from?: { pathname?: string; search?: string; hash?: string };
  requireCompanySso?: boolean;
  confirmed?: { email?: boolean; passkey?: boolean };
}

type LoginField = 'email' | 'password' | 'discoveryEmail' | 'workspace' | 'ldapUsername' | 'ldapPassword';
type LoginErrorFocusTarget = 'notification' | 'email' | 'ldap-username';

interface TenantDiscoveryMembership {
  tenantId: string;
  tenantSlug: string;
  tenantName: string;
  tenantStatus: 'active' | 'suspended' | 'deleting';
  role: 'admin' | 'member';
}

type TenantDiscoveryResult =
  | { status: 'resolved'; tenantSlug: string; loginPath: string }
  | { status: 'verification_sent'; message: string };

function sentence(value: string): string {
  const trimmed = value.trim();
  return /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}

function requiredFieldError(value: string, label: string): string | null {
  return value.trim() ? null : `${label} is required`;
}

function emailFieldError(value: string, label: string): string | null {
  const requiredError = requiredFieldError(value, label);
  if (requiredError) return requiredError;
  return /^[^\s@]+@[^\s@]+$/.test(value.trim()) ? null : 'Enter a valid email address';
}

function workspaceSlug(value: string): string | null {
  const normalized = value.trim().toLowerCase();
  return /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(normalized) ? normalized : null;
}

function providerLoginPath(provider: PublicLoginProvider, slug: string | null): string {
  return slug
    ? `/api/t/${encodeURIComponent(slug)}/auth/providers/${encodeURIComponent(provider.id)}/start`
    : `/api/auth/providers/${encodeURIComponent(provider.id)}/start`;
}

function loginMethodsPath(slug: string | null): string {
  return slug
    ? `/api/t/${encodeURIComponent(slug)}/auth/login-methods`
    : '/api/auth/login-methods';
}

function providerPasswordLoginPath(provider: PublicLoginProvider, slug: string | null): string {
  return slug
    ? `/api/t/${encodeURIComponent(slug)}/auth/providers/${encodeURIComponent(provider.id)}/login`
    : `/api/auth/providers/${encodeURIComponent(provider.id)}/login`;
}

/**
 * Login page
 * Handles user authentication
 */
export default function Login() {
  const navigate = useNavigate();
  const location = useLocation();
  const { login, setAuthenticatedUser, refreshPermissions, user, isAuthenticated, isLoading: isAuthLoading } = useAuth();

  const tenantSlugMatch = location.pathname.match(/^\/t\/([^/]+)(?:\/|$)/);
  const rawTenantSlug = tenantSlugMatch?.[1] ? decodeURIComponent(tenantSlugMatch[1]) : null;
  const tenantSlug = rawTenantSlug && /^[a-zA-Z0-9_-]+$/.test(rawTenantSlug) ? rawTenantSlug : null;
  const isAdministratorRecovery = /(?:^|\/)admin-recovery\/?$/.test(location.pathname);
  const tenancyCapabilities = getTenancyCapabilities();
  const managedMfaRecovery = isAdministratorRecovery && tenancyCapabilities.cloudPlatformAdminMfaRequired === true;
  const isOrganizationFinder = tenancyCapabilities.mode === 'pooled'
    && tenancyCapabilities.organizationDiscoveryEnabled
    && !tenantSlug
    && !isAdministratorRecovery;
  const forgotPasswordPath = tenantSlug ? `/t/${encodeURIComponent(tenantSlug)}/forgot-password` : '/forgot-password';

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [workspace, setWorkspace] = useState('');
  const [cloudAccountAvailable, setCloudAccountAvailable] = useState<boolean | null>(null);
  const [requestedTeamFinder, setFindingTeam] = useState(false);
  const findingTeam = requestedTeamFinder || cloudAccountAvailable === false;
  const [organizationStep, setOrganizationStep] = useState<'email' | 'workspace' | 'tenants'>('email');
  const [organizationChoices, setOrganizationChoices] = useState<TenantDiscoveryMembership[]>([]);
  const [organizationNotice, setOrganizationNotice] = useState<string | null>(null);
  const [organizationError, setOrganizationError] = useState<string | null>(null);
  const [organizationLoading, setOrganizationLoading] = useState(false);
  const [cloudAccountProviders, setCloudAccountProviders] = useState<CloudAccountProvider[]>([]);
  const [cloudProviderError, setCloudProviderError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [recoverySessionActive, setRecoverySessionActive] = useState(false);
  const [loginMethods, setLoginMethods] = useState<PublicLoginMethodsResponse | null>(null);
  const [directLdapProvider, setDirectLdapProvider] = useState<PublicLoginProvider | null>(null);
  const [loginStep, setLoginStep] = useState<'discover' | 'methods' | 'local'>('methods');
  const [discoveredProviderIds, setDiscoveredProviderIds] = useState<string[] | null>(null);
  const [ssoLoading, setSsoLoading] = useState(true);
  const [loginMethodsUnavailable, setLoginMethodsUnavailable] = useState(false);
  const [loginError, setLoginError] = useState<string | null>(null);
  // A provider sign-in that reached an existing account through a method the
  // account has not connected. The message stays until the visitor acts and
  // never names the account's connected method.
  const [loginErrorLinkRequired, setLoginErrorLinkRequired] = useState(false);
  useEffect(() => { if (!loginError) setLoginErrorLinkRequired(false); }, [loginError]);
  const [loginErrorFocusTarget, setLoginErrorFocusTarget] = useState<LoginErrorFocusTarget>('notification');
  const [touchedFields, setTouchedFields] = useState<Partial<Record<LoginField, boolean>>>({});
  const [redirectingProvider, setRedirectingProvider] = useState<PublicLoginProvider | null>(null);
  const hasTriggeredAutoSsoRedirect = useRef(false);
  const redirectTimerRef = useRef<number | null>(null);
  const transitionHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const chooserHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const errorRef = useRef<HTMLDivElement | null>(null);
  const hasAppliedFirstFocusableState = useRef(false);
  const hasExchangedDiscoveryToken = useRef(false);
  const transitioningToPicker = useRef(false);
  const loginState = location.state as LoginLocationState | null;
  const requested = loginState?.from;
  const requireCompanySso = loginState?.requireCompanySso === true;
  const requestedOrganizationPath = requested?.pathname
    ? safeOrganizationDestination(`${requested.pathname}${requested.search ?? ''}${requested.hash ?? ''}`)
    : undefined;

  const presentation = methodPresentation();
  const [existing] = useState(() => new URLSearchParams(location.search).get('existing') === '1');
  const [confirmed] = useState(() => loginState?.confirmed);
  const [attempted] = useState(() => presentation?.selectedMethod?.());
  const [guideRecovery] = useState(() => new URLSearchParams(location.search).get('intent') === 'documentation');
  const [restored, setRestored] = useState(false);
  useEffect(() => {
    if (!existing || restored) return;
    restoreEmailContinuation(new URLSearchParams(location.search).get('flow'), false);
    setRestored(true);
    navigate('/login', {replace: true});
  }, [existing, restored, location.search, navigate]);
  const intended = requestedOrganizationPath ?? readOrganizationDestination();
  const review = !guideRecovery && intended && isOrganizationReviewPath(intended) ? presentation?.review : undefined;
  const touchFields = useCallback((...fields: LoginField[]) => {
    setTouchedFields((current) => {
      const next = { ...current };
      fields.forEach((field) => { next[field] = true; });
      return next;
    });
  }, []);

  const updateEmail = (value: string) => {
    setEmail(value);
    setLoginError(null);
  };

  const updatePassword = (value: string) => {
    setPassword(value);
    setLoginError(null);
  };

  const emailError = touchedFields.email ? emailFieldError(email, 'Email') : null;
  const passwordError = touchedFields.password ? requiredFieldError(password, 'Password') : null;
  const discoveryEmailError = touchedFields.discoveryEmail ? emailFieldError(email, 'Email address') : null;
  const workspaceError = touchedFields.workspace && !workspaceSlug(workspace)
    ? 'Use 1–63 lowercase letters, numbers, or hyphens'
    : null;
  const ldapUsernameError = touchedFields.ldapUsername ? requiredFieldError(email, 'Username') : null;
  const ldapPasswordError = touchedFields.ldapPassword ? requiredFieldError(password, 'Password') : null;
  
  // The public contract contains only policy-resolved, sanitized login methods.
  const loadLoginMethods = useCallback(() => {
    if (isOrganizationFinder) {
      setSsoLoading(false);
      setLoginMethodsUnavailable(false);
      setLoginMethods(null);
      return;
    }
    if (isAdministratorRecovery) {
      setSsoLoading(false);
      setLoginMethodsUnavailable(false);
      setLoginMethods(null);
      setLoginStep('local');
      return;
    }
    setSsoLoading(true);
    setLoginMethodsUnavailable(false);
    apiClient.get<PublicLoginMethodsResponse>(loginMethodsPath(tenantSlug))
      .then((methods) => {
        setLoginMethods(methods);
        setLoginStep(methods.providerSelection === 'progressive' && methods.providers.length > 0 ? 'discover' : 'methods');
      })
      .catch(() => {
        setLoginMethods(null);
        setLoginMethodsUnavailable(true);
      })
      .finally(() => setSsoLoading(false));
  }, [isAdministratorRecovery, isOrganizationFinder, tenantSlug]);

  useEffect(() => {
    loadLoginMethods();
  }, [loadLoginMethods]);

  const loadCloudAccountProviders = useCallback((fresh = false) => {
    if (!isOrganizationFinder) return;
    if (!accountEntry()) { setCloudAccountAvailable(false); return; }
    setCloudProviderError(null);
    getCloudAccountProviders(fresh)
      .then((providers) => {
        setCloudAccountProviders(providers);
        setCloudAccountAvailable(true);
      })
      .catch((cause) => {
        setCloudAccountAvailable(false);
        if (cause instanceof ApiError && cause.status === 404) return;
        setCloudProviderError('Work-account sign-in is temporarily unavailable.');
      });
  }, [isOrganizationFinder]);

  useEffect(() => { loadCloudAccountProviders(); }, [loadCloudAccountProviders]);

  useEffect(() => {
    if (!tenantSlug) return;
    try {
      const discoveredEmail = window.sessionStorage.getItem(TENANT_DISCOVERY_EMAIL_KEY);
      if (!email && discoveredEmail) setEmail(discoveredEmail);
      window.sessionStorage.removeItem(TENANT_DISCOVERY_EMAIL_KEY);
    } catch {
      // Browser storage is an optional convenience and never tenant authority.
    }
  }, [email, tenantSlug]);

  useEffect(() => {
    if (isAuthLoading || !isAuthenticated || isOrganizationFinder || managedMfaRecovery || requireCompanySso) return;

    const params = new URLSearchParams(location.search);
    if (params.get('error')) return;

    const fallback = tenantSlug ? `/t/${encodeURIComponent(tenantSlug)}/` : `/t/${DEFAULT_TENANT_SLUG}/`;
    navigate(toSafeInternalPath(requestedOrganizationPath, fallback), { replace: true });
  }, [isAuthLoading, isAuthenticated, isOrganizationFinder, location.search, location.state, managedMfaRecovery, navigate, requestedOrganizationPath, requireCompanySso, tenantSlug]);

  // Handle OAuth error messages (success now redirects directly to root)
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const error = params.get('error');
    const errorMessage = params.get('message');

    if (error) {
      try {
        window.sessionStorage.setItem(SSO_AUTO_REDIRECT_BLOCK_UNTIL_KEY, String(Date.now() + 60_000));
      } catch {
        // ignore
      }

      setLoginErrorFocusTarget('notification');
      setLoginError(error === 'PLATFORM_ADMINISTRATOR_MFA_REQUIRED'
        ? 'Sign in with a method that verifies a second factor.' : errorMessage || error);
      setLoginErrorLinkRequired(error === 'account_link_required');
      // Clean up URL
      navigate(toSafeInternalPath(location.pathname, '/login'), { replace: true });
    }
  }, [location, navigate]);

  const openTenantLogin = useCallback((slugValue: string, prefillEmail?: string) => {
    const slug = workspaceSlug(slugValue);
    if (!slug) {
      setOrganizationError('Enter a valid organization name using letters, numbers, or hyphens.');
      return;
    }
    if (prefillEmail) {
      try { window.sessionStorage.setItem(TENANT_DISCOVERY_EMAIL_KEY, prefillEmail.trim().toLowerCase()); }
      catch { /* optional convenience only */ }
    }
    navigate(`/t/${encodeURIComponent(slug)}/login`, { replace: true });
  }, [navigate]);

  useEffect(() => {
    if (!isOrganizationFinder || isAuthLoading || !isAuthenticated || loginError || (existing && !restored) || transitioningToPicker.current) return;
    if (new URLSearchParams(location.search).has('error')) return;
    transitioningToPicker.current = true;
    if (methodPresentation()?.pendingMethod?.() && !user?.session?.tenant?.id) {
      navigate('/documentation/access?view=account', { replace: true });
      return;
    }
    const destination = requestedOrganizationPath ?? takeOrganizationDestination();
    if (destination && isOrganizationRequestPath(destination)) {
      navigate(destination, { replace: true });
    } else {
      navigate(ORGANIZATION_SELECTION_PATH, { replace: true, state: { destination } });
    }
  }, [isOrganizationFinder, isAuthLoading, isAuthenticated, loginError, existing, restored, location.search, navigate, requestedOrganizationPath]);

  useEffect(() => {
    if (!isOrganizationFinder || isAuthLoading || isAuthenticated || hasExchangedDiscoveryToken.current) return;
    const token = new URLSearchParams(location.hash.replace(/^#/, '')).get('discovery_token');
    if (!token) return;
    hasExchangedDiscoveryToken.current = true;
    navigate('/login', { replace: true });
    setOrganizationLoading(true);
    setOrganizationError(null);
    apiClient.post<{ tenants: TenantDiscoveryMembership[] }>('/api/auth/tenant-discovery/exchange', { token })
      .then(({ tenants }) => {
        const active = tenants.filter((tenant) => tenant.tenantStatus === 'active');
        if (active.length === 1) {
          openTenantLogin(active[0].tenantSlug);
          return;
        }
        if (active.length > 1) {
          setOrganizationChoices(active);
          setOrganizationStep('tenants');
          return;
        }
        setOrganizationError('No active organization is available for this link. Try your email address or organization name.');
      })
      .catch(() => setOrganizationError('This organization link is invalid or has expired. Request a new link.'))
      .finally(() => setOrganizationLoading(false));
  }, [isOrganizationFinder, isAuthLoading, isAuthenticated, location.hash, navigate, openTenantLogin]);

  const handleOrganizationEmailSubmit = async (event: FormEvent) => {
    event.preventDefault();
    touchFields('discoveryEmail');
    if (emailFieldError(email, 'Email address')) {
      window.requestAnimationFrame(() => document.getElementById('organization-discovery-email')?.focus({ preventScroll: true }));
      return;
    }
    setOrganizationLoading(true);
    setOrganizationError(null);
    setOrganizationNotice(null);
    try {
      const result = await apiClient.post<TenantDiscoveryResult>('/api/auth/tenant-discovery', { email: email.trim().toLowerCase() });
      if (result.status === 'resolved') {
        openTenantLogin(result.tenantSlug, email);
        return;
      }
      setOrganizationNotice(result.message);
    } catch (error) {
      setOrganizationError(parseApiError(error, 'Organization discovery is unavailable').message);
    } finally {
      setOrganizationLoading(false);
    }
  };

  const handleWorkspaceSubmit = (event: FormEvent) => {
    event.preventDefault();
    touchFields('workspace');
    if (!workspaceSlug(workspace)) {
      setOrganizationError('Enter a valid organization name using letters, numbers, or hyphens.');
      window.requestAnimationFrame(() => document.getElementById('organization-slug')?.focus({ preventScroll: true }));
      return;
    }
    setOrganizationError(null);
    openTenantLogin(workspace);
  };

  const beginProviderRedirect = useCallback((provider: PublicLoginProvider) => {
    if (redirectTimerRef.current !== null) window.clearTimeout(redirectTimerRef.current);
    setLoginError(null);
    setRedirectingProvider(provider);
    redirectTimerRef.current = window.setTimeout(() => {
      redirectTimerRef.current = null;
      try {
        redirectToApi(providerLoginPath(provider, tenantSlug));
      } catch {
        setRedirectingProvider(null);
        setLoginError('Unable to start sign-in. Check the application API configuration.');
      }
    }, SSO_REDIRECT_TRANSITION_MS);
  }, [tenantSlug]);

  const cancelProviderRedirect = useCallback(() => {
    if (redirectTimerRef.current !== null) {
      window.clearTimeout(redirectTimerRef.current);
      redirectTimerRef.current = null;
    }
    try {
      window.sessionStorage.setItem(SSO_AUTO_REDIRECT_BLOCK_UNTIL_KEY, String(Date.now() + 60_000));
    } catch {
      // ignore
    }
    setRedirectingProvider(null);
    setDiscoveredProviderIds(null);
    setLoginStep('methods');
  }, []);

  useEffect(() => () => {
    if (redirectTimerRef.current !== null) window.clearTimeout(redirectTimerRef.current);
  }, []);

  useEffect(() => {
    if (hasTriggeredAutoSsoRedirect.current) return;
    if (ssoLoading || !loginMethods?.autoRedirectProviderId) return;
    const provider = loginMethods.providers.find((item) => item.id === loginMethods.autoRedirectProviderId);
    if (!provider || provider.loginMethod !== 'redirect') return;

    const params = new URLSearchParams(location.search);
    if (params.get('no_sso_redirect') === '1') return;

    try {
      const raw = window.sessionStorage.getItem(SSO_AUTO_REDIRECT_BLOCK_UNTIL_KEY);
      if (raw) {
        const blockUntil = Number(raw);
        if (Number.isFinite(blockUntil) && Date.now() < blockUntil) {
          return;
        }
        window.sessionStorage.removeItem(SSO_AUTO_REDIRECT_BLOCK_UNTIL_KEY);
      }
    } catch {
      // ignore
    }

    hasTriggeredAutoSsoRedirect.current = true;
    beginProviderRedirect(provider);
  }, [
    beginProviderRedirect,
    ssoLoading,
    loginMethods,
    location.search,
  ]);

  const submitLogin = async () => {
    if (isLoading) return;
    setLoginError(null);
    setIsLoading(true);

    try {
      const response = isAdministratorRecovery
        ? await apiClient.post<LoginResponse>('/api/auth/recovery/login', { email, password })
        : await login({ email, password });

      if (isAdministratorRecovery) {
        setAuthenticatedUser(response.user);
        await refreshPermissions();
      }

      if (response?.emailVerificationRequired || response?.user?.isEmailVerified === false) {
        const resendPath = tenantSlug ? `/t/${encodeURIComponent(tenantSlug)}/resend-verification` : '/resend-verification';
        navigate(resendPath, { replace: true, state: { email } });
        return;
      }

      // Redirect to the page they tried to visit or home
      const fallback = tenantSlug ? `/t/${encodeURIComponent(tenantSlug)}/` : `/t/${DEFAULT_TENANT_SLUG}/`;
      const fromRaw = (location.state as LoginLocationState | null)?.from?.pathname;
      navigate(toSafeInternalPath(fromRaw, fallback), { replace: true });
    } catch (err) {
      const parsed = parseApiError(err, 'Login failed');
      setPassword('');
      setTouchedFields((current) => ({ ...current, password: false }));
      setLoginErrorFocusTarget('email');
      setLoginError(parsed.message);
    } finally {
      setIsLoading(false);
    }
  };

  const openMfaRecovery = async () => {
    if (isLoading || recoverySessionActive) return;
    setLoginError(null);
    setIsLoading(true);
    try {
      await apiClient.post('/api/auth/recovery/session', {});
      setRecoverySessionActive(true);
    } catch (err) {
      setLoginErrorFocusTarget('notification');
      setLoginError(parseApiError(err, 'Recovery login failed').message);
    } finally {
      setIsLoading(false);
    }
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    touchFields('email', 'password');
    const invalidEmail = emailFieldError(email, 'Email');
    const invalidPassword = requiredFieldError(password, 'Password');
    if (invalidEmail || invalidPassword) {
      window.requestAnimationFrame(() => {
        document.getElementById(invalidEmail ? 'email' : 'password')?.focus({ preventScroll: true });
      });
      return;
    }
    submitLogin();
  };

  const handleSsoLogin = (provider: PublicLoginProvider) => {
    setLoginError(null);
    if (provider.loginMethod === 'password') {
      setPassword('');
      setTouchedFields((current) => ({ ...current, ldapUsername: false, ldapPassword: false }));
      setDirectLdapProvider(provider);
      return;
    }
    beginProviderRedirect(provider);
  };

  const continueLoginDiscovery = () => {
    const domain = email.trim().toLowerCase().split('@')[1] || '';
    const matchingProviders = (loginMethods?.providers || []).filter((provider) => provider.loginDomains.some((candidate) => (
      domain === candidate || domain.endsWith(`.${candidate}`)
    )));
    if (matchingProviders.length === 1) {
      handleSsoLogin(matchingProviders[0]);
      return;
    }
    if (matchingProviders.length > 1) {
      setDiscoveredProviderIds(matchingProviders.map((provider) => provider.id));
      setLoginStep('methods');
      return;
    }
    if (loginMethods?.localPassword.enabled) {
      setLoginStep('local');
      return;
    }
    setDiscoveredProviderIds(null);
    setLoginStep('methods');
  };

  const handleDiscoverySubmit = (event: FormEvent) => {
    event.preventDefault();
    touchFields('discoveryEmail');
    if (emailFieldError(email, 'Work email')) {
      window.requestAnimationFrame(() => {
        document.getElementById('login-discovery-email')?.focus({ preventScroll: true });
      });
      return;
    }
    continueLoginDiscovery();
  };

  const submitDirectLdapLogin = async () => {
    if (!directLdapProvider || isLoading) return;
    setLoginError(null);
    setIsLoading(true);
    try {
      await apiClient.post(providerPasswordLoginPath(directLdapProvider, tenantSlug), { username: email, password });
      redirectTo(tenantSlug ? `/t/${encodeURIComponent(tenantSlug)}/` : `/t/${DEFAULT_TENANT_SLUG}/`);
    } catch (err) {
      const parsed = parseApiError(err, 'Directory login failed');
      setPassword('');
      setTouchedFields((current) => ({ ...current, ldapPassword: false }));
      setLoginErrorFocusTarget('ldap-username');
      setLoginError(parsed.message);
    } finally {
      setIsLoading(false);
    }
  };

  const handleDirectLdapSubmit = (event: FormEvent) => {
    event.preventDefault();
    touchFields('ldapUsername', 'ldapPassword');
    const invalidUsername = requiredFieldError(email, 'Username');
    const invalidPassword = requiredFieldError(password, 'Password');
    if (invalidUsername || invalidPassword) {
      window.requestAnimationFrame(() => {
        document.getElementById(invalidUsername ? 'ldap-username' : 'ldap-password')?.focus({ preventScroll: true });
      });
      return;
    }
    submitDirectLdapLogin();
  };

  const headerHomePath = tenantSlug ? `/t/${encodeURIComponent(tenantSlug)}/` : '/';

  const availableProviders = loginMethods?.providers || [];
  const visibleProviders = discoveredProviderIds
    ? availableProviders.filter((provider) => discoveredProviderIds.includes(provider.id))
    : availableProviders;
  const localPasswordEnabled = isAdministratorRecovery || Boolean(loginMethods?.localPassword.enabled);
  const showLocalForm = !directLdapProvider && localPasswordEnabled
    && (isAdministratorRecovery || loginStep === 'local' || loginMethods?.providerSelection !== 'progressive');
  const showProviderChooser = !isAdministratorRecovery && !directLdapProvider && !ssoLoading
    && visibleProviders.length > 0 && loginStep === 'methods';
  const showProgressiveDiscovery = !isAdministratorRecovery && !directLdapProvider && !ssoLoading
    && loginMethods?.providerSelection === 'progressive' && loginStep === 'discover';
  const primaryProviderId = !showLocalForm
    ? visibleProviders.find((provider) => provider.preferred)?.id
      || (visibleProviders.length === 1 ? visibleProviders[0].id : null)
    : null;

  useEffect(() => {
    if (ssoLoading) return;
    const isFirstFocusableState = !hasAppliedFirstFocusableState.current;
    hasAppliedFirstFocusableState.current = true;
    window.requestAnimationFrame(() => {
      if (loginError) {
        if (loginErrorFocusTarget === 'notification' && errorRef.current) {
          errorRef.current.focus({ preventScroll: true });
        } else {
          document.getElementById(loginErrorFocusTarget)?.focus({ preventScroll: true });
        }
        return;
      }
      if (redirectingProvider && transitionHeadingRef.current) {
        transitionHeadingRef.current.focus({ preventScroll: true });
        return;
      }
      const inputId = directLdapProvider
        ? 'ldap-username'
        : showProgressiveDiscovery
          ? 'login-discovery-email'
          : showLocalForm
            ? 'email'
            : null;
      if (inputId) {
        document.getElementById(inputId)?.focus({ preventScroll: true });
        return;
      }
      if (showProviderChooser && !isFirstFocusableState) chooserHeadingRef.current?.focus({ preventScroll: true });
    });
  }, [
    directLdapProvider,
    loginError,
    loginErrorFocusTarget,
    loginStep,
    redirectingProvider,
    showLocalForm,
    showProgressiveDiscovery,
    showProviderChooser,
    ssoLoading,
  ]);

  useEffect(() => {
    if (!isOrganizationFinder || organizationLoading || isAuthLoading) return;
    const id = organizationStep === 'email'
      ? (findingTeam ? 'organization-discovery-email' : 'public-auth-page-title')
      : organizationStep === 'workspace'
        ? 'organization-slug'
        : 'public-auth-page-title';
    window.requestAnimationFrame(() => document.getElementById(id)?.focus({ preventScroll: true }));
  }, [isOrganizationFinder, isAuthLoading, organizationLoading, organizationStep, findingTeam]);

  if (isOrganizationFinder) {
    return (
      <PublicAuthShell
        title={organizationStep === 'tenants' ? 'Choose an organization' : cloudAccountAvailable === false ? 'Login' : review?.title ?? presentation?.title ?? 'Continue to EnterpriseGlue'}
        homePath="/"
        layout="grid"
      >
        {loginError && <InlineNotification
          kind={loginErrorLinkRequired ? 'info' : 'error'}
          lowContrast
          hideCloseButton
          title={loginErrorLinkRequired ? methodPresentation()?.recoveryTitle ?? 'This sign-in method isn’t connected to your account' : 'Work-account sign-in failed'}
          subtitle={loginErrorLinkRequired
            ? accountEntry()?.linkHelp ?? 'Sign in with the method you used before.'
            : sentence(loginError)}
        />}
        {organizationError && <InlineNotification
          kind="error"
          lowContrast
          hideCloseButton
          title="Organization unavailable"
          subtitle={organizationError}
        />}
        {organizationNotice && <InlineNotification
          kind="info"
          lowContrast
          hideCloseButton
          title="Check your email"
          subtitle={organizationNotice}
        />}
        {(isAuthLoading || isAuthenticated || organizationLoading || cloudAccountAvailable === null) && <div role="status" aria-label="Checking your account">
          <SkeletonText paragraph lineCount={3} />
        </div>}

        {!isAuthenticated && !isAuthLoading && organizationStep !== 'tenants' && cloudAccountAvailable && !findingTeam && <Stack gap={4}>
          {!loginErrorLinkRequired && <p className="eg-login-grid-copy">{existing ? presentation?.existingHelp : review?.intro ?? accountEntry()?.intro}</p>}
          <CloudAccountMethods providers={cloudAccountProviders} recovery={loginErrorLinkRequired}
            exclude={loginErrorLinkRequired ? attempted : undefined}
            email={!review && !existing && confirmed?.email !== false}
            passkey={confirmed?.passkey !== false}
            beforeContinue={() => rememberOrganizationDestination(guideRecovery ? undefined : intended)} />
          {review ? <>
            <p className="eg-login-grid-copy">{review.help}</p>
            <Button as={RouterLink} kind="ghost" to="/admin-recovery"
              onClick={() => rememberOrganizationDestination(intended)}>{review.recovery}</Button>
          </> : <Button kind="ghost" onClick={() => setFindingTeam(true)}>{presentation?.alternateLabel ?? 'Find an existing organization'}</Button>}
        </Stack>}
        {!isAuthenticated && organizationStep !== 'tenants' && cloudProviderError && <ActionableNotification
          kind="error"
          lowContrast
          hideCloseButton
          inline
          actionButtonLabel="Retry"
          onActionButtonClick={() => loadCloudAccountProviders(true)}
          title="Work-account sign-in unavailable"
          subtitle={cloudProviderError}
        />}

        {!isAuthenticated && !isAuthLoading && !organizationLoading && findingTeam && organizationStep === 'email' && <form onSubmit={handleOrganizationEmailSubmit} noValidate>
          <Stack gap={5}>
            <Stack gap={3}>
              <h2 className="eg-login-grid-subheading">Continue with email</h2>
              <p className="eg-login-grid-copy">Use the email linked to your organization. A verified work domain can take you directly to sign-in.</p>
            </Stack>
            <TextInput
              id="organization-discovery-email"
              labelText="Email address"
              placeholder="name@example.com"
              type="email"
              autoComplete="email"
              value={email}
              onChange={(event) => { updateEmail(event.target.value); setOrganizationNotice(null); setOrganizationError(null); }}
              invalid={Boolean(discoveryEmailError)}
              invalidText={discoveryEmailError || undefined}
              required
            />
            <Button type="submit" kind="primary" size="md" className="eg-login-primary-action">Continue</Button>
            <Stack gap="0" className="eg-login-grid-actions">
              <Button type="button" kind="ghost" size="md" onClick={() => { setOrganizationError(null); setOrganizationNotice(null); setOrganizationStep('workspace'); }}>
                Use an organization name instead
              </Button>
              {cloudAccountAvailable && <Button kind="ghost" size="md" onClick={() => setFindingTeam(false)}>Other login methods</Button>}
            </Stack>
          </Stack>
        </form>}

        {!isAuthenticated && !isAuthLoading && !organizationLoading && organizationStep === 'workspace' && <form onSubmit={handleWorkspaceSubmit} noValidate>
          <Stack gap={5}>
            <Stack gap={3}>
              <h2 className="eg-login-grid-subheading">Enter your organization name</h2>
              <p className="eg-login-grid-copy">Use the name from your EnterpriseGlue URL, for example <strong>acme</strong> from <strong>/t/acme</strong>.</p>
            </Stack>
            <TextInput
              id="organization-slug"
              labelText="Organization name"
              placeholder="acme"
              autoComplete="organization"
              value={workspace}
              onChange={(event) => { setWorkspace(event.target.value.toLowerCase()); setOrganizationError(null); }}
              invalid={Boolean(workspaceError)}
              invalidText={workspaceError || undefined}
              required
            />
            <Button type="submit" kind="primary" size="md" className="eg-login-primary-action">Continue</Button>
            <Stack gap="0" className="eg-login-grid-actions">
              <Button type="button" kind="ghost" size="md" onClick={() => { setOrganizationError(null); setOrganizationStep('email'); }}>
                Use email instead
              </Button>
            </Stack>
          </Stack>
        </form>}

        {!isAuthenticated && !isAuthLoading && !organizationLoading && organizationStep === 'tenants' && <Stack gap={5}>
          <p className="eg-login-grid-copy">You’ll complete that organization’s own login and SSO requirements next.</p>
          <Stack gap={3}>
            {organizationChoices.map((tenant) => <Button
              key={tenant.tenantId}
              type="button"
              kind="tertiary"
              size="md"
              className="eg-login-provider-button"
              onClick={() => openTenantLogin(tenant.tenantSlug)}
            >
              <span className="eg-login-provider-button__action">{tenant.tenantName}</span>
            </Button>)}
          </Stack>
          <Stack gap="0" className="eg-login-grid-actions">
            <Button type="button" kind="ghost" size="md" onClick={() => { setOrganizationChoices([]); setOrganizationStep('email'); }}>
              Use a different email
            </Button>
          </Stack>
        </Stack>}
      </PublicAuthShell>
    );
  }

  return (
    <PublicAuthShell
      title={isAdministratorRecovery ? 'Log in for administrator recovery' : 'Log in'}
      homePath={headerHomePath}
      appearance="process"
    >

        {isAdministratorRecovery && <InlineNotification
          kind="warning"
          lowContrast
          hideCloseButton
          title="Administrator recovery"
          subtitle={managedMfaRecovery
            ? 'Sign in with your independent platform administrator method, then use that verified session for recovery.'
            : 'Only the designated platform administrator can use this emergency login with a local password. Use it only if your organization’s login provider is unavailable.'}
          style={{ marginBottom: 'var(--spacing-5)' }}
        />}

        {managedMfaRecovery && (tenantSlug
          ? <Button as={RouterLink} to="/admin-recovery">Open platform recovery</Button>
          : isAuthenticated && user?.accountAccess?.platformAdministrator === true
            ? recoverySessionActive
              ? <InlineNotification kind="success" lowContrast hideCloseButton title="Recovery session active"
                  subtitle="Use the recovery session within five minutes." />
              : <Button disabled={isLoading} onClick={() => void openMfaRecovery()}>Start recovery session</Button>
            : <Button as={RouterLink} to="/login">Sign in as platform administrator</Button>)}

        {loginMethods?.configurationStatus === 'no_login_method' && !isAdministratorRecovery && <InlineNotification
          kind="error"
          lowContrast
          hideCloseButton
          title="No login method is available"
          subtitle="Ask a platform administrator to enable work-account login or local password login."
          style={{ marginBottom: 'var(--spacing-5)' }}
        />}

        {loginMethodsUnavailable && !isAdministratorRecovery && <ActionableNotification
          kind="error"
          lowContrast
          hideCloseButton
          inline
          actionButtonLabel="Retry"
          onActionButtonClick={loadLoginMethods}
          title="Login methods could not be loaded"
          subtitle="Try again or contact a platform administrator. Login remains unavailable until EnterpriseGlue can verify your organization’s login settings."
          style={{ marginBottom: 'var(--spacing-5)' }}
        />}

        {loginError && <div ref={errorRef} tabIndex={-1}>
          <InlineNotification
            kind="error"
            lowContrast
            hideCloseButton
            title={loginErrorLinkRequired ? 'This sign-in method isn’t connected to your account' : isAdministratorRecovery ? 'Recovery login failed' : 'Log in failed'}
            subtitle={loginErrorLinkRequired ? sentence(loginError) : `${sentence(loginError)} Check the entered details or choose another login method.`}
            style={{ marginBottom: 'var(--spacing-5)' }}
          />
        </div>}

        {/* Login form */}
        {redirectingProvider ? (
          <div role="status" aria-live="polite" className="eg-login-redirect-status">
            <h2 ref={transitionHeadingRef} tabIndex={-1} style={{ fontSize: 'var(--text-18)', margin: '0 0 var(--spacing-3)' }}>
              Opening {redirectingProvider.displayName}
            </h2>
            {redirectingProvider.organization && <p className="eg-login-supporting-copy">{redirectingProvider.organization}</p>}
            <InlineLoading description="Connecting to your organization’s login…" />
            <Button type="button" kind="ghost" size="md" onClick={cancelProviderRedirect} className="eg-login-secondary-action">
              Choose another login method
            </Button>
          </div>
        ) : directLdapProvider ? (
          <form onSubmit={handleDirectLdapSubmit} noValidate>
            <h2 ref={chooserHeadingRef} tabIndex={-1} className="eg-login-section-heading">Log in with {directLdapProvider.displayName}</h2>
            <div style={{ marginBottom: 'var(--spacing-5)' }}>
              <TextInput
                id="ldap-username"
                labelText="Username"
                placeholder="Enter your directory username"
                autoComplete="username"
                value={email}
                onChange={(event) => updateEmail(event.target.value)}
                onBlur={() => touchFields('ldapUsername')}
                invalid={Boolean(ldapUsernameError)}
                invalidText={ldapUsernameError || undefined}
                required
                disabled={isLoading}
              />
            </div>
            <div style={{ marginBottom: 'var(--spacing-6)' }}>
              <PasswordInput
                id="ldap-password"
                labelText="Password"
                placeholder="Enter your directory password"
                autoComplete="current-password"
                showPasswordLabel="Show password"
                hidePasswordLabel="Hide password"
                value={password}
                onChange={(event) => updatePassword(event.target.value)}
                onBlur={() => touchFields('ldapPassword')}
                invalid={Boolean(ldapPasswordError)}
                invalidText={ldapPasswordError || undefined}
                required
                disabled={isLoading}
              />
            </div>
            <Button type="submit" kind="primary" size="md" disabled={isLoading} className="eg-login-primary-action">{isLoading ? 'Logging in…' : 'Log in'}</Button>
            <Button type="button" kind="ghost" size="md" disabled={isLoading} onClick={() => { setDirectLdapProvider(null); setPassword(''); setLoginError(null); setLoginStep('methods'); }} className="eg-login-secondary-action">Choose another login method</Button>
          </form>
        ) : showProgressiveDiscovery ? (
          <form onSubmit={handleDiscoverySubmit} noValidate>
            <h2 ref={chooserHeadingRef} tabIndex={-1} className="eg-login-section-heading eg-login-section-heading--with-copy">Use your work email</h2>
            <p className="eg-login-intro-copy">Enter your work email and we’ll direct you to the right login method.</p>
            <div style={{ marginBottom: 'var(--spacing-6)' }}>
              <TextInput
                id="login-discovery-email"
                labelText="Work email"
                placeholder="name@example.com"
                type="email"
                autoComplete="email"
                value={email}
                onChange={(event) => updateEmail(event.target.value)}
                onBlur={() => touchFields('discoveryEmail')}
                invalid={Boolean(discoveryEmailError)}
                invalidText={discoveryEmailError || undefined}
                required
                disabled={isLoading}
              />
            </div>
            <Button type="submit" kind="primary" size="md" disabled={isLoading} className="eg-login-primary-action">Continue</Button>
            <Button type="button" kind="ghost" size="md" onClick={() => { setDiscoveredProviderIds(null); setLoginError(null); setLoginStep('methods'); }} className="eg-login-secondary-action">Choose a login method instead</Button>
          </form>
        ) : showLocalForm && !managedMfaRecovery ? (
          <form onSubmit={handleSubmit} noValidate>
            {isAdministratorRecovery && <h2 ref={chooserHeadingRef} tabIndex={-1} className="eg-login-section-heading">Recovery credentials</h2>}
            <div style={{ marginBottom: 'var(--spacing-5)' }}>
              <TextInput
                id="email"
                labelText="Email"
                placeholder="Enter your email"
                type="email"
                autoComplete="username"
                value={email}
                onChange={(event) => updateEmail(event.target.value)}
                onBlur={() => touchFields('email')}
                invalid={Boolean(emailError)}
                invalidText={emailError || undefined}
                required
                disabled={isLoading}
              />
            </div>

            <div style={{ marginBottom: 'var(--spacing-6)' }}>
              <PasswordInput
                id="password"
                labelText="Password"
                placeholder="Enter your password"
                autoComplete="current-password"
                showPasswordLabel="Show password"
                hidePasswordLabel="Hide password"
                value={password}
                onChange={(event) => updatePassword(event.target.value)}
                onBlur={() => touchFields('password')}
                invalid={Boolean(passwordError)}
                invalidText={passwordError || undefined}
                required
                disabled={isLoading}
              />
            </div>

            <Button
              type="submit"
              kind="primary"
              size="md"
              disabled={isLoading || ssoLoading}
              className="eg-login-primary-action"
            >
              {isLoading ? 'Logging in…' : isAdministratorRecovery ? 'Log in for recovery' : 'Log in'}
            </Button>
            {!isAdministratorRecovery && <div className="eg-login-forgot-password">
              <CarbonLink as={RouterLink} to={forgotPasswordPath} size="sm">
                Forgot password?
              </CarbonLink>
            </div>}
          </form>
        ) : null}

        {/* SSO Providers */}
        {ssoLoading ? (
          <div role="status" aria-live="polite" style={{ display: 'flex', justifyContent: 'center', padding: 'var(--spacing-4)' }}>
            <Loading small withOverlay={false} description="Loading login options…" />
          </div>
        ) : showProviderChooser && !redirectingProvider && (
          <>
            {showLocalForm && <div style={{
              display: 'flex',
              alignItems: 'center',
              margin: 'var(--spacing-6) 0',
              textAlign: 'center'
            }}>
              <div style={{ flex: 1, height: '1px', backgroundColor: 'var(--cds-border-subtle)' }} />
              <span style={{ padding: '0 var(--spacing-4)', color: 'var(--cds-text-secondary)', fontSize: 'var(--text-14)' }}>
                or
              </span>
              <div style={{ flex: 1, height: '1px', backgroundColor: 'var(--cds-border-subtle)' }} />
            </div>}

            {!showLocalForm && <div style={{ marginBottom: 'var(--spacing-5)' }}>
              <h2 ref={chooserHeadingRef} tabIndex={-1} className="eg-login-section-heading eg-login-section-heading--with-copy">Choose how to log in</h2>
              <p style={{ margin: 'var(--spacing-2) 0 0', color: 'var(--cds-text-secondary)' }}>Use your work account.</p>
            </div>}
            <div className="eg-login-provider-list">
              {visibleProviders.map((provider) => <LoginProviderButton
                key={provider.id}
                provider={provider}
                primary={provider.id === primaryProviderId}
                disabled={isLoading}
                onClick={() => handleSsoLogin(provider)}
              />)}
            </div>
            {loginMethods?.providerSelection === 'progressive' && <Button type="button" kind="ghost" size="md" onClick={() => { setDiscoveredProviderIds(null); setLoginError(null); setLoginStep('discover'); }} className="eg-login-secondary-action">Use a different email</Button>}
            {loginMethods?.localPassword.enabled && !showLocalForm && <Button type="button" kind="ghost" size="md" onClick={() => { setLoginError(null); setLoginStep('local'); }} className="eg-login-secondary-action">Use a local password</Button>}
          </>
        )}

        {/* Footer */}
        {isMultiTenantEnabled() && (
          <div style={{
            marginTop: 'var(--spacing-6)',
            paddingTop: 'var(--spacing-5)',
            borderTop: '1px solid var(--cds-border-subtle)',
            textAlign: 'center'
          }}>
            <p style={{ fontSize: 'var(--text-14)', color: 'var(--cds-text-secondary)', marginBottom: 'var(--spacing-3)' }}>
              Need an account?{' '}
              <CarbonLink as={RouterLink} to="/signup" inline>
                Create account
              </CarbonLink>
            </p>
          </div>
        )}
    </PublicAuthShell>
  );
}
