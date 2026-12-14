import { useCallback, useEffect, useState } from 'react';
import { isDocumentationIntent, getDocumentationRequest } from '../utils/documentationAccess';
import { Link, Navigate, useLocation } from 'react-router-dom';
import { Button, InlineLoading, InlineNotification } from '@carbon/react';
import { Login } from '@carbon/icons-react';
import { ExtensionSlot } from '../enterprise/ExtensionSlot';
import { isMultiTenantEnabled } from '../enterprise/extensionRegistry';
import PublicAuthShell from '../shared/components/PublicAuthShell';
import { getTenancyCapabilities } from '../services/tenancy';
import { accountEntry } from '../enterprise/accountEntry';
import CloudAccountMethods from '../shared/components/CloudAccountMethods';
import { apiClient, ApiError } from '../shared/api/client';

type CloudSignupProvider = { id: string; displayName: string; protocol: 'oidc' | 'saml' };

/** Managed Cloud accounts remain separate from organization onboarding.
 * Self-hosted OSS registration is disabled; an owning plugin may provide its
 * signup-form extension when global account entry is unavailable.
 */
export default function Signup() {
  const documentation = isDocumentationIntent(useLocation().search);
  const [providers, setProviders] = useState<CloudSignupProvider[] | null>(null);
  const [cloudSignupAvailable, setCloudSignupAvailable] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    if (!accountEntry()) { setCloudSignupAvailable(false); return; }
    setError(null);
    try {
      const result = await apiClient.get<CloudSignupProvider[]>('/api/auth/cloud-signup/providers');
      setProviders(result);
      setCloudSignupAvailable(true);
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 404) {
        setCloudSignupAvailable(false);
        return;
      }
      setCloudSignupAvailable(true);
      setError('Account registration is temporarily unavailable.');
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  if (cloudSignupAvailable === null) {
    return <PublicAuthShell layout="grid" title="Continue to EnterpriseGlue"><InlineLoading description="Loading account options…" /></PublicAuthShell>;
  }
  if (cloudSignupAvailable) {
    if (documentation) return <Navigate replace to={getDocumentationRequest('') ? '/documentation/access' : '/documentation/access?view=account'} />;
    if (getTenancyCapabilities().mode === 'pooled') return <Navigate replace to="/login" />;
    return <PublicAuthShell layout="grid" title="Continue to EnterpriseGlue" description={accountEntry()?.intro}>
      {error && <InlineNotification kind="error" lowContrast hideCloseButton title="Could not load account options" subtitle={error} />}
      <CloudAccountMethods providers={providers ?? []} />
      {error && <Button kind="secondary" onClick={() => void load()}>Retry</Button>}
    </PublicAuthShell>;
  }

  // Preserve the legacy multi-tenant extension slot during the plugin-architecture migration.
  const multiTenantEnabled = isMultiTenantEnabled();
  if (multiTenantEnabled) {
    return <ExtensionSlot name="signup-form" fallback={<OSSSignupMessage />} />;
  }
  return <OSSSignupMessage />;
}

/**
 * OSS Signup Message - Displayed when self-service signup is disabled
 */
function OSSSignupMessage() {
  return (
    <PublicAuthShell
      title="Account registration"
      description="Self-service signup is not available on this EnterpriseGlue instance."
    >
      <InlineNotification
        kind="info"
        lowContrast
        hideCloseButton
        title="Administrator-created accounts"
        subtitle="This OSS installation uses single-tenant account administration. Contact a platform administrator to request access."
      />
      <div className="eg-public-auth-actions">
        <Button as={Link} to="/login" renderIcon={Login}>Go to login</Button>
      </div>
    </PublicAuthShell>
  );
}
