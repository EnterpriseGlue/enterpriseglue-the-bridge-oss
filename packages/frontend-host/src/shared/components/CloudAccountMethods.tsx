import { useId } from 'react';
import { Link } from 'react-router-dom';
import { Button, Stack } from '@carbon/react';
import { redirectTo } from '../../utils/redirect';
import LoginProviderButton from './LoginProviderButton';

type Provider = { id: string; displayName: string; protocol: 'oidc' | 'saml' };

export default function CloudAccountMethods({ providers, documentation = false, beforeContinue }: {
  providers: Provider[];
  documentation?: boolean;
  beforeContinue?: () => void;
}) {
  const hint = useId();
  const intent = documentation ? '?intent=documentation' : '';
  const destination = documentation ? '/documentation/access' : '/login';
  return <Stack gap={4}>
    <Link className="eg-login-provider-button eg-login-provider-button--email" aria-describedby={hint} to={'/signup/email' + intent} onClick={beforeContinue}>Continue with email</Link>
    <p id={hint} className="eg-login-supporting-copy">We’ll send you a one-time sign-in link. You can add a passkey after signing in.</p>
    {providers.map(provider => <LoginProviderButton key={provider.id}
      provider={{ ...provider, key: provider.id, organization: null, loginMethod: 'redirect', preferred: false, loginDomains: [] }}
      primary={false} disabled={false}
      onClick={() => {
        beforeContinue?.();
        redirectTo('/api/auth/cloud-signup/providers/' + encodeURIComponent(provider.id) + '/start?returnTo=' + encodeURIComponent(destination));
      }} />)}
    <Button as={Link} to={'/signup/email/signin' + intent} kind="ghost" onClick={beforeContinue}>Log in with a passkey</Button>
  </Stack>;
}
