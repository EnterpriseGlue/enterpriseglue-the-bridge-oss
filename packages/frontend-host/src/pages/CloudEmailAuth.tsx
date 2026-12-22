import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { startAuthentication, startRegistration, browserSupportsWebAuthn } from '../shared/auth/cloudWebAuthn';
import { isDocumentationIntent, accountDestination } from '../utils/documentationAccess';
import type { PublicKeyCredentialCreationOptionsJSON, PublicKeyCredentialRequestOptionsJSON } from '@simplewebauthn/browser';
import { Add, FingerprintRecognition } from '@carbon/icons-react';
import { Button, InlineLoading, InlineNotification, Link as CarbonLink, Stack, TextInput } from '@carbon/react';
import PublicAuthShell from '../shared/components/PublicAuthShell';
import { CloudInbox } from '../shared/components/CloudInbox';
import EmailSignupTurnstile from '../shared/components/EmailSignupTurnstile';
import { apiClient } from '../shared/api/client';
import { restoreEmailContinuation, saveEmailContinuation } from '../utils/emailContinuation';
import { parseApiError } from '../shared/api/apiErrorUtils';

type Mode = 'request' | 'register' | 'signin' | 'continue';

import { methodPresentation } from '../enterprise/accountPanels';
type EmailView = { embedded?: { documentation: boolean; label: string; beforeSend: () => void }; settings?: boolean };
export default function CloudEmailAuth({ embedded, settings }: EmailView = {}) {
  const location = useLocation();
  const path = location.pathname;
  const documentation = embedded?.documentation ?? isDocumentationIntent(location.search);
  const intentQuery = documentation ? "?intent=documentation" : "";
  const mode: Mode = settings ? 'continue' : embedded ? 'request' : path.endsWith('/passkey') ? 'register' : path.endsWith('/signin') ? 'signin'
    : path.endsWith('/continue') ? 'continue' : 'request';
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [emailSignedIn, setEmailSignedIn] = useState(false);
  const [error, setError] = useState<string | null>(new URLSearchParams(location.search).get('expired') === '1' ? 'Your email link has expired. Enter your email to receive a new link.' : null);
  const [options, setOptions] = useState<PublicKeyCredentialCreationOptionsJSON | PublicKeyCredentialRequestOptionsJSON | null>(null);
  const [siteKey, setSiteKey] = useState<string | null | undefined>();
  const [challengeToken, setChallengeToken] = useState<string | null>(null);
  const [challengeAttempt, setChallengeAttempt] = useState(0);
  const supported = browserSupportsWebAuthn();
  useEffect(() => { if (!embedded && !settings) restoreEmailContinuation(new URLSearchParams(location.search).get('flow'), documentation); }, [location.search, documentation, embedded, settings]);
  const challengeUnavailable = useCallback(() => setError('Verification could not load. Reload this page or choose another sign-up method.'), []);

  useEffect(() => {
    if (mode !== 'request') return;
    let active = true;
    void apiClient.get<{ siteKey: string | null }>('/api/auth/cloud-signup/email/challenge').then(challenge => {
      if (!active) return;
      if (challenge.siteKey === null || (typeof challenge.siteKey === 'string' && challenge.siteKey)) setSiteKey(challenge.siteKey);
      else challengeUnavailable();
    }).catch(() => { if (active) challengeUnavailable(); });
    return () => { active = false; };
  }, [mode, challengeUnavailable]);

  const loadOptions = useCallback(async () => {
    if (!supported || mode === 'request' || mode === 'continue') return;
    setError(null);
    try {
      const result = mode === 'register'
        ? await apiClient.post<PublicKeyCredentialCreationOptionsJSON>('/api/auth/cloud-signup/email/passkey/options', {})
        : await apiClient.post<PublicKeyCredentialRequestOptionsJSON>('/api/auth/cloud-passkey/options', {});
      setOptions(result);
    } catch {
      setOptions(null);
      setError(mode === 'register' ? 'We could not prepare your passkey. Request a new email link or try again.' : 'Passkey sign-in is temporarily unavailable.');
    }
  }, [mode, supported]);

  useEffect(() => { void loadOptions(); }, [loadOptions]);

  async function requestEmail(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || siteKey === undefined || (siteKey && !challengeToken)) return;
    setBusy(true);
    setError(null);
    try {
      embedded?.beforeSend();
      const flow = saveEmailContinuation(documentation);
      await apiClient.post('/api/auth/cloud-signup/email/request', {
        ...(flow ? { flow } : {}),
        email: email.trim().toLowerCase(),
        ...(documentation ? { intent: 'documentation' } : {}),
        ...(challengeToken ? { turnstileToken: challengeToken } : {}),
      });
      setSent(true);
    } catch (failure) {
      const parsed = parseApiError(failure);
      setError(parsed.status === 400 ? parsed.message : 'We could not send the email right now. Please try again.');
    } finally {
      setBusy(false);
      setChallengeToken(null);
      setChallengeAttempt(attempt => attempt + 1);
    }
  }

  async function usePasskey() {
    if (!options) return;
    setBusy(true);
    setError(null);
    try {
      if (mode === 'register') {
        const result = await startRegistration({ optionsJSON: options as PublicKeyCredentialCreationOptionsJSON });
        await apiClient.post('/api/auth/cloud-signup/email/passkey/complete', result);
        window.location.assign(accountDestination(documentation));
      } else {
        const result = await startAuthentication({ optionsJSON: options as PublicKeyCredentialRequestOptionsJSON });
        await apiClient.post('/api/auth/cloud-passkey/complete', result);
        window.location.assign(accountDestination(documentation));
      }
    } catch {
      setError('The passkey could not be verified. Try again or choose another sign-in method.');
      setOptions(null);
    } finally { setBusy(false); }
  }

  async function finishEmailLink() {
    setBusy(true);
    setError(null);
    try {
      await apiClient.post('/api/auth/cloud-signup/email/complete', {});
      if (supported && !methodPresentation()?.offerEnrollmentInSettings) setEmailSignedIn(true);
      else window.location.assign(accountDestination(documentation));
    } catch (failure) {
      const { status, message } = parseApiError(failure);
      if (status === 401) {
        setError('Your email link is invalid or has expired. Request a new link.');
      } else if (status === 403 && message === 'Invalid CSRF token') {
        setError('We could not verify this browser. Reopen the link from your email and try again.');
      } else {
        setError('We could not finish signing you in. Please try again.');
      }
    } finally { setBusy(false); }
  }

  async function enrollPasskey() {
    setBusy(true);
    setError(null);
    try {
      const optionsJSON = await apiClient.post<PublicKeyCredentialCreationOptionsJSON>('/api/auth/cloud-passkey/register/options', {});
      const result = await startRegistration({ optionsJSON });
      await apiClient.post('/api/auth/cloud-passkey/register/complete', result);
      if (settings) { setEmailSignedIn(true); return; }
      window.location.assign(accountDestination(documentation));
    } catch {
      setError(settings ? 'Sign in using an email link first, then try again in your account settings.' : 'We could not add a passkey. You can try again or continue to your account.');
    } finally { setBusy(false); }
  }

  const title = mode === 'request' ? (sent ? 'Check your email' : 'Continue with email')
    : mode === 'register' ? 'Create your passkey' : mode === 'signin' ? 'Sign in with a passkey'
      : emailSignedIn ? 'Add a passkey' : 'Sign in with your email link';
  const description = mode === 'request'
    ? sent ? undefined : 'We’ll send a one-time sign-in link to your email address.'
    : mode === 'register'
      ? options
        ? 'Your email is verified. Save a passkey to this device or password manager to secure your EnterpriseGlue account.'
        : 'Use your email sign-in link to prepare a passkey for your EnterpriseGlue account.'
      : mode === 'signin' ? 'Use the passkey you created for your EnterpriseGlue account.'
        : emailSignedIn ? 'A passkey is optional. Use it to log in with your device or password manager next time.'
          : documentation ? 'Confirm your sign-in to return to the guide.' : 'Confirm your sign-in to continue to EnterpriseGlue.';
  if (settings) return supported ? <Stack gap={3}>
    {emailSignedIn ? <p role="status">Passkey added.</p> :
      <Button type="button" kind="ghost" className="eg-settings-method" renderIcon={Add} disabled={busy} onClick={() => void enrollPasskey()}>
        <FingerprintRecognition size={20} />Add a passkey
      </Button>}
    {error && <p role="alert">{error}</p>}
  </Stack> : null;
  const content = (
    <Stack gap={5}>
      {error && <InlineNotification kind="error" lowContrast hideCloseButton title="Could not continue" subtitle={error} />}
      {embedded && sent && <h2 className="eg-login-grid-subheading">{title}</h2>}
      {mode === 'request' ? sent
        ? <CloudInbox email={email} onChange={() => setSent(false)} />
        : <form onSubmit={(event) => void requestEmail(event)}>
            <Stack gap={5}>
              <TextInput id="cloud-signup-email" labelText="Email address" type="email" autoComplete="email" required
                disabled={busy} value={email} onChange={(event) => setEmail(event.target.value)} />
              {siteKey && <EmailSignupTurnstile key={challengeAttempt} siteKey={siteKey}
                onToken={setChallengeToken} onError={challengeUnavailable} />}
              <Button type="submit" disabled={busy || siteKey === undefined || (!!siteKey && !challengeToken)}>
                {busy ? 'Sending…' : embedded?.label ?? 'Continue with email'}
              </Button>
            </Stack>
          </form>
        : mode === 'continue' ? emailSignedIn ? <>
            <Button disabled={busy} onClick={() => void enrollPasskey()}>Add a passkey</Button>
            <Button kind="ghost" disabled={busy} onClick={() => window.location.assign(accountDestination(documentation))}>Continue to your account</Button>
          </> : <>
            <Button disabled={busy} onClick={() => void finishEmailLink()}>Sign in with email</Button>
            {error && <Button as={Link} kind="ghost" to={`/signup/email${intentQuery}`}>Request a new link</Button>}
          </>
        : !supported
          ? <InlineNotification kind="warning" lowContrast hideCloseButton title="Passkeys unavailable" subtitle="Use a supported browser or choose another sign-in method." />
          : <>
              {!options && !error && <InlineLoading description="Preparing secure passkey options…" />}
              <Button disabled={!options || busy} onClick={() => void usePasskey()}>
                {busy ? 'Verifying…' : mode === 'register' ? 'Create passkey and account' : 'Sign in with passkey'}
              </Button>
              {!options && <Button kind="ghost" onClick={() => void loadOptions()}>Try again</Button>}
              {mode === 'register' && !options && error && <CarbonLink as={Link} to={`/signup/email${intentQuery}`}>Request a new email link</CarbonLink>}
            </>}
      {!embedded && !emailSignedIn && <Button as={Link} kind="ghost" to={accountDestination(documentation)}>
        Other login methods
      </Button>}
      {!embedded && mode === 'request' && !sent && <Button as={Link} kind="ghost" to={`/signup/email/signin${intentQuery}`}>Log in with a passkey</Button>}
    </Stack>
  );
  return embedded ? content : <PublicAuthShell layout="grid" title={title} description={description}>{content}</PublicAuthShell>;
}
