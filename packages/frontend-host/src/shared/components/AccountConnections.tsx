import { useAuth } from '../hooks/useAuth';
import { methodPresentation } from '../../enterprise/accountPanels';
import { useEffect, useState } from 'react';
import { Button, InlineLoading, InlineNotification, Stack } from '@carbon/react';
import { AuthenticatedIdentityProviderLinksSchema, type AuthenticatedIdentityProviderLinks } from '@enterpriseglue/shared/schemas/auth/session.js';
import { apiClient } from '../api/client';
import { parseApiError } from '../api/apiErrorUtils';

type Provider = AuthenticatedIdentityProviderLinks['providers'][number];

// Account-level providers are deliberately independent of tenant federation.
// A confirmation never supplies the target user, tenant, email or return URL.
export function AccountConnections({disabled = false, preferred, onConnect}: {disabled?: boolean; preferred?: string; onConnect?: (() => void) | undefined}) {
  const { logout } = useAuth();
  const [expired, setExpired] = useState(false);
  const [providers, setProviders] = useState<Provider[]>();
  const [selected, setSelected] = useState<Provider>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let current = true;
    setError('');
    void apiClient.get('/api/auth/me/identity-providers').then(value => {
      const result = AuthenticatedIdentityProviderLinksSchema.parse(value);
      if (current) {
        setProviders(result.providers);
        if (preferred) setSelected(result.providers.find(item => item.id === preferred && !item.linked));
      }
    }).catch(() => { if (current) setError('We couldn’t load sign-in methods. Try again.'); });
    return () => { current = false; };
  },[attempt, preferred]);

  async function connect(provider: Provider) {
    if (busy || disabled) return;
    setBusy(true);
    setError('');
    try {
      const path = '/api/auth/me/identity-providers/' + encodeURIComponent(provider.id) + '/link';
      const result = await apiClient.post<{authorizationUrl: string}>(path, {confirm: true});
      const destination = new URL(result.authorizationUrl);
      if (destination.protocol !== 'https:' || destination.username || destination.password) throw Error();
      onConnect?.();
      window.location.assign(destination.href);
    } catch (failure) {
      setBusy(false);
      const status = parseApiError(failure).status;
      setExpired(status === 401 || status === 403);
      setError(status === 401 || status === 403
        ? 'Sign out and log in with your original method. Then return here within five minutes.'
        : 'We couldn’t start the connection. Please try again.');
    }
  }

  return <Stack gap={3}>
    {error && <InlineNotification kind="error" lowContrast hideCloseButton title={error}/>}
    {!providers && (error
      ? <Button type="button" kind="ghost" onClick={()=>setAttempt(value=>value+1)}>Retry sign-in methods</Button>
      : <InlineLoading description="Loading sign-in methods"/>)}
    {providers?.length === 0 && <p>No additional sign-in methods are available.</p>}
    {expired ? <Button type="button" disabled={busy} onClick={() => void logout()}>Sign out and sign in again</Button> : selected ? <>
      <p>Connect {selected.displayName} to this account? Choose the account with the same email address when you sign in again.</p>
      <Button type="button" disabled={disabled || busy} onClick={()=>void connect(selected)}>Confirm and continue</Button>
      <Button type="button" kind="ghost" disabled={busy} onClick={()=>{setSelected(undefined); setError('');}}>Cancel</Button>
    </> : providers?.map(provider => <Button key={provider.id} type="button" kind="tertiary" size="sm"
      disabled={disabled || provider.linked} onClick={()=>setSelected(provider)}>
      {provider.linked ? provider.displayName+' connected' : (methodPresentation()?.connectionLabel?.(provider.displayName) ?? 'Connect '+provider.displayName)}
    </Button>)}
  </Stack>;
}
