import { config } from '../../config/index.js';
import type { ConfigIdentityProvider } from '../../schemas/platform-admin/config-bundle.js';
import { IdentityProviderMembershipPolicySchema } from '../../schemas/platform-admin/identity.js';
import type { IdentityProvider } from '../../infrastructure/persistence/entities/IdentityProvider.js';
import { canonicalizeConfigJson } from './config-bundle-hash.js';

type StoredProvider = Pick<IdentityProvider, 'configurationJson'>;

/** Apply defaults on creation only. An edit or bundle replay must never silently
 * opt a previously configured provider into email linking or additional grants. */
export function resolveProviderConfiguration(input: Record<string, unknown>, existing?: StoredProvider | null) {
  const saved = existing ? IdentityProviderMembershipPolicySchema.parse(JSON.parse(existing.configurationJson)) : null;
  const policy = IdentityProviderMembershipPolicySchema.parse(input);
  const linking = policy.allowVerifiedEmailLinking ?? saved?.allowVerifiedEmailLinking;
  const mode = policy.roleMappingMode ?? saved?.roleMappingMode;
  return {
    ...input,
    ...(!existing || linking !== undefined ? { allowVerifiedEmailLinking: config.tenancyMode === 'single' && (linking ?? true) } : {}),
    ...(!existing || mode !== undefined ? { roleMappingMode: mode ?? 'combine' } : {}),
  };
}

export function providerCombinesRoles(provider: StoredProvider): boolean {
  const policy = IdentityProviderMembershipPolicySchema.parse(JSON.parse(provider.configurationJson ?? '{}'));
  return policy.roleMappingMode !== 'existing_only';
}

/** Re-saving an old provider with explicit defaults or a different JSON key
 * order must not revoke sessions or remove its mapped memberships. */
export function providerConfigurationChanged(previous: string, next: string): boolean {
  const comparable = (json: string) => canonicalizeConfigJson({
    allowVerifiedEmailLinking: false, roleMappingMode: 'combine', ...JSON.parse(json),
  });
  return comparable(previous) !== comparable(next);
}

/** Bundles put common policy beside the protocol section. The admin API and
 * persistence store it inside configuration. Use the same projection in diff and apply. */
export function bundleProviderConfiguration(provider: ConfigIdentityProvider): Record<string, unknown> {
  const protocol = provider.type === 'oidc' ? provider.oidc : provider.type === 'saml' ? provider.saml : provider.ldap;
  return {
    ...protocol,
    ...IdentityProviderMembershipPolicySchema.parse(provider),
    ...(provider.authorizationAttributeKeys?.length ? { authorizationAttributeKeys: provider.authorizationAttributeKeys } : {}),
  };
}
