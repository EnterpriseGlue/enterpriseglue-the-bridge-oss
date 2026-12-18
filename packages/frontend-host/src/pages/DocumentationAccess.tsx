import { isOrganizationReviewPath, readOrganizationDestination } from '../features/organizations/organizationPaths';
import { restoreEmailContinuation } from '../utils/emailContinuation';
import { AccountConnections } from '../shared/components/AccountConnections';
import { accountEntry } from '../enterprise/accountEntry';
import { methodPresentation } from '../enterprise/accountPanels';
import { lazy, Suspense, useRef, useCallback, useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Button, InlineLoading, InlineNotification, Stack, TextInput } from '@carbon/react';
import PublicAuthShell from '../shared/components/PublicAuthShell';
import CloudAccountMethods from '../shared/components/CloudAccountMethods';
import { apiClient } from '../shared/api/client';
import { useAuth } from '../shared/hooks/useAuth';
import { clearDocumentationRequest, configuredDocumentationOrigin, documentationAccountLink, documentationTitle, getDocumentationRequest } from '../utils/documentationAccess';

const EmailView = lazy(() => import('./CloudEmailAuth'));
type Provider = { id: string; displayName: string; protocol: 'oidc' | 'saml' };
export default function DocumentationAccess({ onboardingPath }: { onboardingPath?: string } = {}) {
  const location = useLocation();
  const { user, isAuthenticated, isLoading, refreshUser, hasPlatformPermission } = useAuth();
  const params = new URLSearchParams(location.search);
  const guidance = params.get('existing') === '1';
  const linked = params.get('linked') === '1';
  const linkError = params.get('linkError') === '1';
  const [accountView] = useState(() => {
    const query = new URLSearchParams(location.search);
    if (query.has('state') || query.has('challenge')) {
      try { sessionStorage.removeItem('enterpriseglue.documentation.account-view'); } catch { /* View only. */ }
      return false;
    }
    if (query.get('view') === 'account') return true;
    try { return sessionStorage.getItem('enterpriseglue.documentation.account-view') === 'true'; } catch { return false; }
  });
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [saved, setSaved] = useState(false);
  useEffect(() => { setFirstName(user?.firstName || ''); setLastName(user?.lastName || ''); }, [user]);
  useEffect(() => {
    if (!accountView) return;
    try {
      if (isAuthenticated) sessionStorage.removeItem('enterpriseglue.documentation.account-view');
      else sessionStorage.setItem('enterpriseglue.documentation.account-view', 'true');
    } catch { /* This flag only preserves a view; it grants no access. */ }
  }, [accountView, isAuthenticated]);
  const [request, setRequest] = useState(() => getDocumentationRequest(location.search));
  useEffect(() => {
    if (!guidance) return;
    restoreEmailContinuation(new URLSearchParams(location.search).get('flow'), true);
    setRequest(getDocumentationRequest(''));
  }, [guidance, location.search]);
  const presentation = methodPresentation();
  const preferred = accountView ? presentation?.pendingMethod?.() : undefined;
  const destination = readOrganizationDestination();
  const review = destination && isOrganizationReviewPath(destination) ? presentation?.review : undefined;
  const resume = () => {
    presentation?.clearPending?.();
    window.location.replace(destination || !request ? '/login' : '/documentation/access');
  };
  useEffect(() => {
    // The callback indicates when to resume, never which account is allowed.
    if (linked && preferred && isAuthenticated && !isLoading) resume();
  }, [linked, preferred, isAuthenticated, isLoading]);
  const guide = accountView ? undefined : documentationTitle(request);
  const [providers, setProviders] = useState<Provider[]>([]);
  const [loadingProviders, setLoadingProviders] = useState(true);
  const [busy, setBusy] = useState(false);
  const [documentationOrigin, setDocumentationOrigin] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (request && !accountView) return;
    let active = true;
    void apiClient.get<{documentationOrigin: string}>('/api/auth/documentation/configuration').then((value) => {
      const origin = configuredDocumentationOrigin(value.documentationOrigin);
      if (active) setDocumentationOrigin(origin);
    }).catch(() => { if (active) setError('Documentation access is not available yet. Please return to the documentation link supplied to you.'); });
    return () => { active = false; };
  }, [request, accountView]);
  const continueToDocumentation = useCallback(async () => {
    if (!request) return;
    setBusy(true); setError(null);
    try {
      const result = await apiClient.post<{ callbackUrl: string }>('/api/auth/documentation/grant', { state: request.state, challenge: request.challenge });
      const callback = new URL(result.callbackUrl);
      // The server pins the canonical origin. Reject malformed callback URLs before navigation.
      if (callback.protocol !== 'https:' || callback.pathname !== '/auth/callback') throw new Error();
      clearDocumentationRequest();
      window.location.assign(callback.toString());
    } catch { setBusy(false); setError('We could not open documentation. Try again, or return to the documentation site to restart sign-in.'); }
  }, [request]);
  const opened = useRef(false);
  useEffect(() => {
    if (!presentation?.resumeGuide || opened.current || !request || accountView || isLoading ||
        !isAuthenticated || user?.isEmailVerified !== true || user.mustResetPassword) return;
    opened.current = true;
    void continueToDocumentation();
  }, [presentation, request, accountView, isLoading, isAuthenticated, user, continueToDocumentation]);
  useEffect(() => {
    if (isLoading || isAuthenticated || (!request && !accountView)) return;
    let active = true;
    void apiClient.get<Provider[]>('/api/auth/cloud-signup/providers')
      .then((value) => { if (active) setProviders(value); })
      .catch(() => { if (active) setError('Account sign-in is temporarily unavailable. Please try again later.'); })
      .finally(() => { if (active) setLoadingProviders(false); });
    return () => { active = false; };
  }, [isLoading, isAuthenticated, request, accountView]);
  const saveProfile = async (event: React.FormEvent) => {
    event.preventDefault(); setBusy(true); setError(null); setSaved(false);
    try {
      await apiClient.patch('/api/auth/me', { firstName, lastName });
      await refreshUser(); setSaved(true);
    } catch { setError('Your profile could not be saved. Please try again.'); }
    finally { setBusy(false); }
  };
  const documentationLink = documentationOrigin && isAuthenticated && user?.isEmailVerified === true && !user.mustResetPassword
    ? documentationAccountLink(documentationOrigin)
    : documentationOrigin;
  return <PublicAuthShell layout="grid"
    title={guide ? (isAuthenticated ? guide : 'Sign in to read “' + guide + '”')
      : isAuthenticated ? (accountView ? 'Your EnterpriseGlue account' : 'Documentation access') : presentation?.title ?? 'Continue to EnterpriseGlue'}
    description={isAuthenticated || (!request && !accountView) ? undefined
      : guide ? accountEntry()?.guideIntro
        : accountEntry()?.libraryIntro}>
    <Stack gap={5}>
      {error && <InlineNotification kind="error" lowContrast hideCloseButton title="Could not continue" subtitle={error} />}
      {linkError && isAuthenticated && <InlineNotification kind="error" lowContrast hideCloseButton
        title="We couldn’t connect that sign-in method" subtitle="Choose the same account you verified, or continue without connecting it." />}
      {guidance && !isAuthenticated && <p>{presentation?.existingHelp}</p>}
      {!request && !accountView ? <><InlineNotification kind="info" lowContrast hideCloseButton title="Start from the documentation site" subtitle="Open the configured documentation site to begin a secure sign-in. Your account remains available without joining an organization." />{documentationLink && <Button as="a" href={documentationLink} kind="primary">Open documentation</Button>}</>
        : isLoading ? <InlineLoading description="Checking your account session…" />
        : isAuthenticated && user?.mustResetPassword ? <Button as={Link} to="/reset-password">Complete required password reset</Button>
        : isAuthenticated && user?.isEmailVerified === false ? <Button as={Link} to="/resend-verification">Verify your email address</Button>
        : isAuthenticated && preferred && user?.isEmailVerified === true && !user.session?.tenant?.id ? <>
          <p>Signed in as {user.email}</p>
          <AccountConnections key={user.id} preferred={preferred} />
          <Button kind="secondary" onClick={resume}>{review?.skip ?? (request && !destination ? 'Skip and continue reading' : 'Skip for now')}</Button>
        </>
        : isAuthenticated && accountView ? <form onSubmit={event => void saveProfile(event)}>
          <Stack gap={5}>
            <p style={{ overflowWrap: 'anywhere' }}>{user?.email}</p>
            <TextInput id="documentation-first-name" labelText="First name" autoComplete="given-name" maxLength={100} value={firstName} onChange={event => { setFirstName(event.target.value); setSaved(false); }} />
            <TextInput id="documentation-last-name" labelText="Last name" autoComplete="family-name" maxLength={100} value={lastName} onChange={event => { setLastName(event.target.value); setSaved(false); }} />
            {saved && <p role="status">Your profile has been updated.</p>}
            <Button type="submit" disabled={busy || (firstName === (user?.firstName || '') && lastName === (user?.lastName || ''))}>{busy ? 'Saving…' : 'Save profile'}</Button>
            {accountEntry() && user?.isEmailVerified === true && !user.session?.tenant?.id && <>
              <h2 className="cds--type-heading-compact-01">Sign-in methods</h2>
              {presentation?.offerEnrollmentInSettings && user.accountAccess?.passkeyEnrollment === true && <Suspense fallback={null}><EmailView settings /></Suspense>}
              <AccountConnections key={user.id} disabled={busy || firstName !== (user.firstName || '') || lastName !== (user.lastName || '')}/>
            </>}
            {presentation && <Button type="button" onClick={() => window.location.assign(request ? '/documentation/access' : '/login')}>{request ? 'Continue reading' : 'Open EnterpriseGlue'}</Button>}
            {documentationLink && <Button as="a" href={documentationLink} kind="ghost">Back to documentation</Button>}
            {onboardingPath && hasPlatformPermission?.('platform:tenants:self-create') && <Button as={Link} to={onboardingPath + '?new=1'} kind="tertiary">{accountEntry()?.requestLabel}</Button>}
          </Stack>
        </form>
        : isAuthenticated ? <Button disabled={busy} onClick={() => void continueToDocumentation()}>{busy ? 'Opening documentation…' : 'Continue reading'}</Button>
        : <>
          {loadingProviders && <InlineLoading description="Loading sign-in methods…" />}
          <CloudAccountMethods providers={providers} documentation email={!guidance} />
        </>}
    </Stack>
  </PublicAuthShell>;
}
