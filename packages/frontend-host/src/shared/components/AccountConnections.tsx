import { ArrowRight, CheckmarkFilled, Login } from '@carbon/icons-react';
import { getLoginProviderBrand, LoginProviderLogo } from './LoginProviderButton';
import { useAuth } from '../hooks/useAuth';
import { methodPresentation } from '../../enterprise/accountPanels';
import { useEffect, useId, useRef, useState } from 'react';
import { Button, InlineLoading, InlineNotification, Stack } from '@carbon/react';
import { AuthenticatedIdentityProviderLinksSchema, type AuthenticatedIdentityProviderLinks } from '@enterpriseglue/shared/schemas/auth/session.js';
import { apiClient } from '../api/client';
import { parseApiError } from '../api/apiErrorUtils';

type Provider = AuthenticatedIdentityProviderLinks['providers'][number];

// Account-level providers are deliberately independent of tenant federation.
// A confirmation never supplies the target user, tenant, email or return URL.
export function AccountConnections({ disabled = false, preferred, onConnect, settings = false }: {
  settings?: boolean;
  disabled?: boolean;
  preferred?: string;
  onConnect?: (() => void) | undefined;
}) {
  const { logout } = useAuth();
  const confirmationId = useId();
  const returnFocus = useRef<string | undefined>(undefined);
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

  const confirmationActions = selected && <>
    <Button type="button" autoFocus={settings} aria-describedby={confirmationId} disabled={disabled || busy}
      onClick={() => void connect(selected)}>Confirm and continue</Button>
    <Button type="button" kind="ghost" disabled={busy} onClick={() => {
      if (settings) returnFocus.current = selected.id;
      setSelected(undefined);
      setError('');
    }}>Cancel</Button>
  </>;

  return <Stack gap={settings && !selected && !error ? '0px' : 3}>
    {error && <InlineNotification kind="error" lowContrast hideCloseButton title={error}/>}
    {!providers && (error
      ? <Button type="button" kind="ghost" onClick={()=>setAttempt(value=>value+1)}>Retry sign-in methods</Button>
      : <InlineLoading description="Loading sign-in methods"/>)}
    {providers?.length === 0 && <p>No additional sign-in methods are available.</p>}
    {expired ? <Button type="button" disabled={busy} onClick={() => void logout()}>Sign out and sign in again</Button> : selected ? <>
      <p id={confirmationId} className={settings ? 'eg-settings-confirmation' : undefined}>
        Connect {selected.displayName} to this account?{' '}
        {settings ? 'You’ll continue to the provider to confirm.' : 'Choose the account with the same email address when you sign in again.'}
      </p>
      {settings ? <div className="eg-settings-actions">{confirmationActions}</div> : confirmationActions}
    </> : providers?.map(provider => {
      const label = provider.linked ? provider.displayName + ' connected'
        : methodPresentation()?.connectionLabel?.(provider.displayName) ?? 'Connect ' + provider.displayName;
      if (!settings) return <Button key={provider.id} type="button" kind="tertiary" size="sm"
        disabled={disabled || provider.linked} onClick={() => setSelected(provider)}>{label}</Button>;

      const brand = getLoginProviderBrand({ ...provider, loginMethod: 'redirect' });
      const icon = brand ? <LoginProviderLogo brand={brand} /> : <Login size={20} />;
      return provider.linked
        ? <p key={provider.id} className="eg-settings-connected">{icon}{label}<CheckmarkFilled /></p>
        : <Button key={provider.id} type="button" className="eg-settings-method" kind="ghost" renderIcon={ArrowRight}
            ref={button => {
              if (button && returnFocus.current === provider.id) {
                returnFocus.current = undefined;
                button.focus();
              }
            }}
            disabled={disabled} onClick={() => setSelected(provider)}>{icon}{label}</Button>;
    })}
  </Stack>;
}
