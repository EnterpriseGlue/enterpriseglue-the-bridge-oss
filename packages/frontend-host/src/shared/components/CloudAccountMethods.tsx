import { accountPanels, methodPresentation } from '../../enterprise/accountPanels';
import { lazy, Suspense } from 'react';
import { accountEntry } from '../../enterprise/accountEntry';
import { useId } from 'react';
import { Link } from 'react-router-dom';
import { Button, Stack } from '@carbon/react';
import { Email } from '@carbon/icons-react';
import { redirectTo } from '../../utils/redirect';
import LoginProviderButton from './LoginProviderButton';

const EmailView = lazy(() => import('../../pages/CloudEmailAuth'));
type Provider = { id: string; displayName: string; protocol: 'oidc' | 'saml' };

export default function CloudAccountMethods({ providers, documentation = false, recovery = false, exclude, email = true, passkey = true, beforeContinue }: {
  providers: Provider[];
  documentation?: boolean;
  recovery?: boolean;
  exclude?: string | undefined;
  email?: boolean;
  passkey?: boolean;
  beforeContinue?: () => void;
}) {
  const hint = useId();
  const intent = documentation ? '?intent=documentation' : '';
  const destination = documentation ? '/documentation/access' : '/login';
  const presentation = methodPresentation();
  const available = providers.filter(provider => provider.id !== exclude);
  const render = (select?: (method: string) => void, last?: string, forget?: () => void) => <Stack gap={4}>
    {email && !presentation && <>
    <Link className="eg-login-provider-button eg-login-provider-button--email" aria-describedby={hint} to={'/signup/email' + intent} onClick={() => { select?.('email'); beforeContinue?.(); }}>
      <Email size={20} aria-hidden="true" />Continue with email
    </Link>
    <p id={hint} className="cds--visually-hidden">We’ll email you a one-time sign-in link.</p>
    </>}
    {available.map(provider => <LoginProviderButton key={provider.id}
      actionLabel={presentation?.providerLabel(provider.displayName)}
      badge={last === provider.id ? 'Last used' : undefined}
      provider={{ ...provider, key: provider.id, organization: null, loginMethod: 'redirect', preferred: false, loginDomains: [] }}
      primary={false} disabled={false} accountHints={accountEntry()?.providerHints}
      onClick={() => {
        select?.(provider.id);
        beforeContinue?.();
        redirectTo('/api/auth/cloud-signup/providers/' + encodeURIComponent(provider.id) + '/start?returnTo=' + encodeURIComponent(destination));
      }} />)}
    {email && presentation && <>
      {!!available.length && <div className="eg-login-grid-copy" style={{ textAlign: 'center' }}>or</div>}
      {last === 'email' && <small>Email · Last used</small>}
      <Suspense fallback={<p role="status">Loading email…</p>}>
        <EmailView embedded={{ documentation, label: presentation.emailLabel, beforeSend: () => { select?.('email'); beforeContinue?.(); } }} />
      </Suspense>
    </>}
    {passkey && <Button as={Link} to={'/signup/email/signin' + intent} kind="ghost" onClick={() => { select?.('passkey'); beforeContinue?.(); }}>{presentation?.passkeyLabel ?? 'Log in with a passkey'}{last === 'passkey' && ' · Last used'}</Button>}
    {last && forget && <Button kind="ghost" size="sm" onClick={forget}>Forget last used method</Button>}
  </Stack>;
  const panels = accountPanels();
  const Hint = panels?.methodHint;
  if (presentation && Hint) return <Hint providers={providers} recovery={recovery}
    renderMethods={(last?: string, forget?: () => void) => render(panels?.onSelection, last, forget)} />;
  return <>{Hint && <Hint providers={providers} recovery={recovery} />}{render(panels?.onSelection)}</>;
}
