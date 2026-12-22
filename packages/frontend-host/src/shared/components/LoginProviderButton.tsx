import { useId } from 'react';
import { Button } from '@carbon/react';
import { Login } from '@carbon/icons-react';
import type { PublicLoginProvider } from '@enterpriseglue/shared/schemas/platform-admin/authz.js';
import googleLogo from '../../assets/login/google.png';
import microsoftLogo from '../../assets/login/microsoft.svg';
import appleLogo from '../../assets/login/apple.svg';

type ProviderBrand = 'google' | 'microsoft' | 'apple';

// Exact public names only: configuration keys and domains are not brand proof.
// This affects artwork, never provider identity, routing, or authorization.
export function getLoginProviderBrand(provider: Pick<PublicLoginProvider, 'displayName' | 'loginMethod' | 'protocol'>): ProviderBrand | null {
  if (provider.loginMethod !== 'redirect' || provider.protocol === 'ldap') return null;
  switch (provider.displayName.trim().toLowerCase()) {
    case 'google':
    case 'google workspace': return 'google';
    case 'microsoft':
    case 'microsoft entra id':
    case 'microsoft entra': return 'microsoft';
    case 'apple':
    case 'sign in with apple': return 'apple';
    default: return null;
  }
}

export function LoginProviderLogo({ brand }: { brand: ProviderBrand }) {
  return <img src={brand === 'google' ? googleLogo : brand === 'apple' ? appleLogo : microsoftLogo} alt="" aria-hidden="true" className="eg-login-provider-logo" />;
}

export default function LoginProviderButton({ provider, primary, disabled, onClick, accountHints, actionLabel, badge }: {
  actionLabel?: string | undefined;
  badge?: string | undefined;
  accountHints?: Readonly<Record<string, string>> | undefined;
  provider: PublicLoginProvider;
  primary: boolean;
  disabled: boolean;
  onClick: () => void;
}) {
  const brand = getLoginProviderBrand(provider);
  const hintId = useId();
  const hint = brand && accountHints?.[brand];
  const label = actionLabel || (brand === 'microsoft' ? 'Sign in with Microsoft'
    : brand === 'google' ? 'Continue with Google'
      : brand === 'apple' ? 'Continue with Apple'
        : `Continue with ${provider.displayName}`);
  const organization = provider.organization?.trim();
  const supporting = organization && organization.toLowerCase() !== provider.displayName.trim().toLowerCase()
    && organization.toLowerCase() !== brand ? organization : null;
  const accessibleLabel = `${label}${supporting ? ` ${supporting}` : ''}`;

  return <div className="eg-login-provider-option">
    {brand ? <button
      type="button"
      className={`eg-login-provider-button eg-login-provider-button--${brand}`}
      aria-label={accessibleLabel}
      aria-describedby={hint ? hintId : undefined}
      disabled={disabled}
      onClick={onClick}
    >
      <LoginProviderLogo brand={brand} />
      <span className="eg-login-provider-button__action">{label}</span>
      {badge && <small style={{ marginInlineStart: 'auto', padding: '2px 8px', borderRadius: '1rem', color: '#0043ce', background: '#d0e2ff' }}>{badge}</small>}
    </button> : <Button
      type="button"
      kind={primary ? 'primary' : 'tertiary'}
      size="md"
      className="eg-login-provider-button"
      aria-label={accessibleLabel}
      renderIcon={Login}
      disabled={disabled}
      onClick={onClick}
    >
      <span className="eg-login-provider-button__action">{label}</span>
    </Button>}
    {hint && <p className="eg-cloud-email-hint" id={hintId}>{hint}</p>}
  </div>;
}
