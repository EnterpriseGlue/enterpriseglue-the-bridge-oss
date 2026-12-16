import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Button, InlineNotification, Stack, TextInput } from '@carbon/react';
import { CloudMicrosoftEmailCompleteSchema } from '@enterpriseglue/shared/schemas/auth/cloud-microsoft-email.js';
import PublicAuthShell from '../shared/components/PublicAuthShell';
import { CloudInbox } from '../shared/components/CloudInbox';
import { MICROSOFT_SIGN_IN_MINUTES } from '@enterpriseglue/shared/schemas/auth/cloud-link-lifetimes.js';
import { apiClient } from '../shared/api/client';
import { parseApiError } from '../shared/api/apiErrorUtils';
import { restoreEmailContinuation, saveEmailContinuation } from '../utils/emailContinuation';
import { accountPanels } from '../enterprise/accountPanels';

export default function CloudMicrosoftEmail() {
  const navigate = useNavigate();
  const [parameters] = useSearchParams();
  const verified = parameters.get('verified') === '1';
  const flow = parameters.get('flow');
  const documentation = parameters.get('intent') === 'documentation';
  const [expired, setExpired] = useState(false);
  useEffect(() => {
    if (verified) restoreEmailContinuation(flow, documentation);
  }, [verified, flow, documentation]);
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function sendLink(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    if (flow) saveEmailContinuation(documentation, flow);
    setBusy(true);
    setError(null);
    try {
      await apiClient.post('/api/auth/cloud-signup/microsoft/email/request', { email: email.trim().toLowerCase() });
      setSent(true);
    } catch (failure) {
      if (parseApiError(failure).status === 401) setExpired(true);
      else setError('We could not send the verification link. Check your email address and try again.');
    } finally {
      setBusy(false);
    }
  }

  async function continueSignIn() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const result = await apiClient.post('/api/auth/cloud-signup/microsoft/email/complete', {});
      window.location.assign(CloudMicrosoftEmailCompleteSchema.parse(result).destination);
    } catch (failure) {
      const { status, payload } = parseApiError(failure);
      if (status === 409) {
        // This proof has been consumed. Offer original methods, never a retry
        // or an automatic link. No email, token or return URL enters history.
        if (typeof payload?.providerId === 'string') accountPanels()?.onSelection?.(payload.providerId);
        navigate('/login?error=account_link_required' + (documentation ? '&intent=documentation' : ''), {
          replace: true, state: { confirmed: { email: payload?.email, passkey: payload?.passkey } },
        });
      } else if (status === 401 && payload?.error === 'PLATFORM_ADMINISTRATOR_MFA_REQUIRED') {
        navigate('/login?error=PLATFORM_ADMINISTRATOR_MFA_REQUIRED', {replace: true});
      } else if (status === 401 || status === 410) setExpired(true);
      else setError('We could not finish signing you in. Go back and try signing in again.');
    } finally {
      setBusy(false);
    }
  }

  if (expired || parameters.get('invalid') === '1') {
    return <PublicAuthShell layout="grid" title="We couldn’t verify this link"
      description="Open the latest email link in the same browser and browser profile you used to sign in with Microsoft.">
      <p>If the link has expired or you already used it, start again and choose Microsoft.</p>
      <Button as={Link} to={documentation ? '/documentation/access' : '/login'}>Back to login</Button>
    </PublicAuthShell>;
  }

  return <PublicAuthShell layout="grid" title={verified ? 'Finish Microsoft sign-in' : sent ? 'Check your email' : 'Verify your email address'}
    description={verified ? 'Your email is verified. Continue to sign in or confirm an existing account.' : sent ? undefined
      : `Enter the email address you use for EnterpriseGlue. Open the link in this browser within ${MICROSOFT_SIGN_IN_MINUTES} minutes.`}>
    <Stack gap={5}>
      {error && <InlineNotification kind="error" lowContrast hideCloseButton title="Could not continue" subtitle={error} />}
      {verified ? !error && <Button disabled={busy} onClick={() => void continueSignIn()}>Continue</Button>
        : sent ? <CloudInbox email={email} microsoft onChange={() => setSent(false)} />
        : <form onSubmit={(event) => void sendLink(event)}>
          <Stack gap={5}>
            <TextInput id="microsoft-email" labelText="Email address" type="email" autoComplete="email" required
              disabled={busy} value={email} onChange={(event) => setEmail(event.target.value)} />
            <Button type="submit" disabled={busy}>{busy ? 'Sending…' : 'Email me a verification link'}</Button>
          </Stack>
        </form>}
      <Button as={Link} kind="ghost" to={documentation ? '/documentation/access' : '/login'}>Other login methods</Button>
    </Stack>
  </PublicAuthShell>;
}
