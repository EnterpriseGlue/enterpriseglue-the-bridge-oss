import { isOrganizationReviewPath, readOrganizationDestination } from '../features/organizations/organizationPaths';
import { restoreEmailContinuation } from '../utils/emailContinuation';
import { AccountConnections } from '../shared/components/AccountConnections';
import { accountEntry } from '../enterprise/accountEntry';
import { methodPresentation } from '../enterprise/accountPanels';
import { lazy, Suspense, useRef, useCallback, useEffect, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { Button, Column, InlineLoading, InlineNotification, Layer, Link as CarbonLink, Stack, TextInput, Tile } from '@carbon/react';
import { Add, ArrowRight, Book, Security, UserAvatar } from '@carbon/icons-react';
import PublicAuthShell from '../shared/components/PublicAuthShell';
import CloudAccountMethods from '../shared/components/CloudAccountMethods';
import { apiClient } from '../shared/api/client';
import { useAuth } from '../shared/hooks/useAuth';
import { clearDocumentationRequest, configuredDocumentationOrigin, documentationAccountLink, documentationTitle, getDocumentationRequest } from '../utils/documentationAccess';

const EmailView = lazy(() => import('./CloudEmailAuth'));
type Provider = { id: string; displayName: string; protocol: 'oidc' | 'saml' };
export default function DocumentationAccess({ onboardingPath }: { onboardingPath?: string } = {}) {
  const location = useLocation();
  const navigate = useNavigate();
  const { user, isAuthenticated, isLoading, hasPlatformPermission } = useAuth();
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
  useEffect(() => {
    if (!accountView) return;
    // The provider returns to the bare access path. Restore just the view
    // before consuming the hint so a reload stays on the account page.
    if (isAuthenticated && !location.search) {
      navigate({ pathname: location.pathname, search: '?view=account', hash: location.hash },
        { replace: true, state: location.state });
    }
    try {
      if (isAuthenticated) sessionStorage.removeItem('enterpriseglue.documentation.account-view');
      else sessionStorage.setItem('enterpriseglue.documentation.account-view', 'true');
    } catch { /* This flag only preserves a view; it grants no access. */ }
  }, [accountView, isAuthenticated, location, navigate]);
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
  const documentationLink = documentationOrigin && isAuthenticated && user?.isEmailVerified === true && !user.mustResetPassword
    ? documentationAccountLink(documentationOrigin)
    : documentationOrigin;
  const connectionError = linkError && isAuthenticated && <InlineNotification kind="error" lowContrast hideCloseButton
    title="We couldn’t connect that sign-in method" subtitle="Choose the same account you verified, or continue without connecting it." />;
  const offerConnection = isAuthenticated && preferred && user?.isEmailVerified === true && !user.session?.tenant?.id;
  if (accountView && !isLoading && isAuthenticated && user && !user.mustResetPassword && user.isEmailVerified !== false && !offerConnection) {
    const entry = accountEntry();
    const showMethods = entry && user.isEmailVerified === true && !user.session?.tenant?.id;
    const canRequest = entry && onboardingPath && hasPlatformPermission?.('platform:tenants:self-create');
    return <PublicAuthShell layout="settings" title="Account settings">
      {(documentationLink || presentation || canRequest) && <Column sm={4} md={8} lg={16}>
        <nav className="eg-settings-links" aria-label="Account navigation">
          {documentationLink && <CarbonLink href={documentationLink} renderIcon={Book}>Back to documentation</CarbonLink>}
          {presentation && <CarbonLink href={request ? '/documentation/access' : '/login'} renderIcon={ArrowRight}>
            {request ? 'Continue reading' : 'Open EnterpriseGlue'}
          </CarbonLink>}
          {canRequest && <CarbonLink as={Link} to={onboardingPath + '?new=1'} renderIcon={Add}>{entry.requestLabel}</CarbonLink>}
        </nav>
      </Column>}
      {error && <Column sm={4} md={8} lg={16}><InlineNotification kind="error" lowContrast hideCloseButton title="Documentation unavailable" subtitle={error} /></Column>}
      {connectionError && <Column sm={4} md={8} lg={16}>{connectionError}</Column>}
      <AccountSettings key={user.id} showMethods={Boolean(showMethods)} />
    </PublicAuthShell>;
  }
  return <PublicAuthShell layout="grid"
    title={guide ? (isAuthenticated ? guide : 'Sign in to read “' + guide + '”')
      : isAuthenticated ? (accountView ? 'Your EnterpriseGlue account' : 'Documentation access') : presentation?.title ?? 'Continue to EnterpriseGlue'}
    description={isAuthenticated || (!request && !accountView) ? undefined
      : guide ? accountEntry()?.guideIntro
        : accountEntry()?.libraryIntro}>
    <Stack gap={5}>
      {error && <InlineNotification kind="error" lowContrast hideCloseButton title="Could not continue" subtitle={error} />}
      {connectionError}
      {guidance && !isAuthenticated && <p>{presentation?.existingHelp}</p>}
      {!request && !accountView ? <><InlineNotification kind="info" lowContrast hideCloseButton title="Start from the documentation site" subtitle="Open the configured documentation site to begin a secure sign-in. Your account remains available without joining an organization." />{documentationLink && <Button as="a" href={documentationLink} kind="primary">Open documentation</Button>}</>
        : isLoading ? <InlineLoading description="Checking your account session…" />
        : isAuthenticated && user?.mustResetPassword ? <Button as={Link} to="/reset-password">Complete required password reset</Button>
        : isAuthenticated && user?.isEmailVerified === false ? <Button as={Link} to="/resend-verification">Verify your email address</Button>
        : offerConnection ? <>
          <p>Signed in as {user.email}</p>
          <AccountConnections key={user.id} preferred={preferred} />
          <Button kind="secondary" onClick={resume}>{review?.skip ?? (request && !destination ? 'Skip and continue reading' : 'Skip for now')}</Button>
        </>
        : isAuthenticated ? <Button disabled={busy} onClick={() => void continueToDocumentation()}>{busy ? 'Opening documentation…' : 'Continue reading'}</Button>
        : <>
          {loadingProviders && <InlineLoading description="Loading sign-in methods…" />}
          <CloudAccountMethods providers={providers} documentation email={!guidance} />
        </>}
    </Stack>
  </PublicAuthShell>;
}

function AccountSettings({ showMethods }: { showMethods: boolean }) {
  const { user, refreshUser } = useAuth();
  const [draft, setDraft] = useState<{ firstName: string; lastName: string }>();
  const [status, setStatus] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  if (!user) return null;
  const profile = { firstName: user.firstName || '', lastName: user.lastName || '' };
  const names = draft ?? profile;
  const dirty = names.firstName !== profile.firstName || names.lastName !== profile.lastName;
  const saving = status === 'saving';
  const edit = (value?: typeof profile) => {
    setDraft(value);
    setStatus('idle');
  };
  const saveProfile = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!dirty || saving) return;
    setStatus('saving');
    try {
      await apiClient.patch('/api/auth/me', names);
      await refreshUser();
      setDraft(undefined);
      setStatus('saved');
    } catch { setStatus('error'); }
  };

  return <>
    <Column sm={4} md={8} lg={8}>
      <Tile className="eg-settings-section">
        <form aria-labelledby="account-profile" onSubmit={saveProfile}>
          <Layer>
            <Stack gap={5}>
              <h2 id="account-profile"><UserAvatar size={20} />Profile</h2>
              <div>
                <p className="eg-settings-label">Email address</p>
                <p>{user.email}</p>
              </div>
              <TextInput id="documentation-first-name" labelText="First name" autoComplete="given-name" maxLength={100}
                readOnly={saving} value={names.firstName} onChange={event => edit({ ...names, firstName: event.target.value })} />
              <TextInput id="documentation-last-name" labelText="Last name" autoComplete="family-name" maxLength={100}
                readOnly={saving} value={names.lastName} onChange={event => edit({ ...names, lastName: event.target.value })} />
              {status === 'error' && <InlineNotification kind="error" lowContrast hideCloseButton title="Your profile could not be saved. Please try again." />}
              {status === 'saved' && <p role="status">Your profile has been updated.</p>}
              <div className="eg-settings-actions">
                <Button type="submit" disabled={saving || !dirty}>{saving ? 'Saving…' : 'Save profile'}</Button>
                {dirty && <Button type="button" kind="ghost" disabled={saving} onClick={() => edit()}>Discard changes</Button>}
              </div>
            </Stack>
          </Layer>
        </form>
      </Tile>
    </Column>
    {showMethods && <Column sm={4} md={8} lg={8}>
      <Tile className="eg-settings-section" role="region" aria-labelledby="account-methods">
        <Layer>
          <Stack gap={5}>
            <h2 id="account-methods"><Security size={20} />Sign-in methods</h2>
            <p className="eg-settings-copy">Use your profile email when you connect a sign-in method.</p>
            {dirty && <p role="status">Save or discard your changes before connecting a sign-in method.</p>}
            <div>
              {methodPresentation()?.offerEnrollmentInSettings && user.accountAccess?.passkeyEnrollment === true &&
                <Suspense fallback={null}><EmailView settings /></Suspense>}
              <AccountConnections settings disabled={saving || dirty} />
            </div>
          </Stack>
        </Layer>
      </Tile>
    </Column>}
  </>;
}
