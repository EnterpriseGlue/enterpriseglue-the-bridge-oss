import { useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Button, InlineNotification, Stack, TextInput } from '@carbon/react';
import { CloudMicrosoftEmailCompleteSchema } from '@enterpriseglue/shared/schemas/auth/cloud-microsoft-email.js';
import PublicAuthShell from '../shared/components/PublicAuthShell';
import { CloudInbox } from '../shared/components/CloudInbox';
import { MICROSOFT_SIGN_IN_MINUTES } from '@enterpriseglue/shared/schemas/auth/cloud-link-lifetimes.js';
import { apiClient } from '../shared/api/client';
import { parseApiError } from '../shared/api/apiErrorUtils';

export default function CloudMicrosoftEmail() {
  const [parameters] = useSearchParams();
  const verified = parameters.get('verified') === '1';
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function sendLink(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await apiClient.post('/api/auth/cloud-signup/microsoft/email/request', { email: email.trim().toLowerCase() });
      setSent(true);
    } catch (failure) {
      setError(parseApiError(failure).status === 401
        ? 'Your verification session expired. Go back and sign in with Microsoft again.'
        : 'We could not send the verification link. Check your email address and try again.');
    } finally {
      setBusy(false);
    }
  }

  async function continueSignIn() {
    setBusy(true);
    setError(null);
    try {
      const result = await apiClient.post('/api/auth/cloud-signup/microsoft/email/complete', {});
      window.location.assign(CloudMicrosoftEmailCompleteSchema.parse(result).destination);
    } catch (failure) {
      const { status } = parseApiError(failure);
      setError(status === 409
        ? 'This email already has an account. Log in with your original method, then open Profile and sign-in methods to connect Microsoft.'
        : status === 401 ? 'Open the latest email link in the browser you used for Microsoft. If the session expired, sign in with Microsoft again.'
          : 'We could not finish signing you in. Go back and try signing in again.');
    } finally {
      setBusy(false);
    }
  }

  if (parameters.get('invalid') === '1') {
    return <PublicAuthShell layout="grid" title="We couldn’t verify this link"
      description="Open the latest email link in the same browser and browser profile you used to sign in with Microsoft.">
      <p>If the link has expired or you already used it, start again and choose Microsoft.</p>
      <Button as={Link} to="/login">Back to login</Button>
    </PublicAuthShell>;
  }

  return <PublicAuthShell layout="grid" title={verified ? 'Finish Microsoft sign-in' : sent ? 'Check your email' : 'Verify your email address'}
    description={verified ? 'Confirm your Microsoft sign-in to continue to EnterpriseGlue.' : sent ? undefined
      : `Microsoft sign-in needs one more step. Enter an email address you can open in this browser and verify it within ${MICROSOFT_SIGN_IN_MINUTES} minutes.`}>
    <Stack gap={5}>
      {error && <InlineNotification kind="error" lowContrast hideCloseButton title="Could not continue" subtitle={error} />}
      {verified ? <Button disabled={busy} onClick={() => void continueSignIn()}>Continue</Button>
        : sent ? <CloudInbox email={email} microsoft onChange={() => setSent(false)} />
        : <form onSubmit={(event) => void sendLink(event)}>
          <Stack gap={5}>
            <TextInput id="microsoft-email" labelText="Email address" type="email" autoComplete="email" required
              disabled={busy} value={email} onChange={(event) => setEmail(event.target.value)} />
            <Button type="submit" disabled={busy}>{busy ? 'Sending…' : 'Email me a verification link'}</Button>
          </Stack>
        </form>}
      <Button as={Link} kind="ghost" to="/login">Other login methods</Button>
    </Stack>
  </PublicAuthShell>;
}
