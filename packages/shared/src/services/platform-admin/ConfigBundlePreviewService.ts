import { normalizeEngineGatewaySettings } from './EngineGatewaySettingsService.js';
import { ConfigSsoConnectionFileSchema, ConfigSsoProxyCatalogueFileSchema } from '../../schemas/platform-admin/sso-connection.js';
import { z } from 'zod';
import {
  ConfigAssignmentsFileSchema, ConfigEnginesFileSchema, ConfigEngineBackstopMappingsFileSchema, ConfigEngineSetsFileSchema, ConfigEngineTenantMappingsFileSchema, ConfigGroupsFileSchema,
  ConfigAuthorizationPoliciesFileSchema, ConfigEmailConfigurationsFileSchema, ConfigEmailTemplatesFileSchema,
  ConfigEnvironmentTagsFileSchema, ConfigExternalEngineSystemsFileSchema, ConfigGitProvidersFileSchema,
  ConfigMachinePrincipalsFileSchema, ConfigPermissionsFileSchema, ConfigPlatformSettingsFileSchema,
  ConfigIdentityMappingsFileSchema, ConfigIdentityProvidersFileSchema, ConfigProjectEngineTargetsFileSchema,
  ConfigIdentityProvisioningDirectoriesFileSchema,
  ConfigRolesFileSchema, ConfigRuntimeResourceSetsFileSchema, EnterpriseGlueConfigBundleSchema,
  ENTERPRISEGLUE_CONFIG_API_VERSION_V1ALPHA1, ENTERPRISEGLUE_CONFIG_API_VERSION_V1BETA1,
  configBundleContractMetadataForApiVersion, hasLegacyGovernanceAliases,
  normalizeEnterpriseGlueConfigBundle,
} from '@enterpriseglue/shared/schemas/platform-admin/config-bundle.js';
import type { ConfigBundleContractMetadata } from '@enterpriseglue/shared/schemas/platform-admin/config-bundle.js';
import { PermissionCatalog, SystemRoleDefinitions, rolePermissionDependencyError } from './permissions.js';
import { hashCanonicalConfig } from './config-bundle-hash.js';
import { config } from '../../config/index.js';
import { isReleaseVersion } from '../../utils/release-version.js';
import { validateIdentityProviderCallbackUrl } from './IdentityProviderEndpointPolicy.js';
import { isEngineBackstopNativeAuthorizationEngineType } from '@enterpriseglue/shared/schemas/platform-admin/engine-backstop.js';
import type {
  EngineTenancyPrincipalType,
  EngineTenantReferenceResolver,
} from './EngineTenancyProvisioningService.js';

const FILE_SCHEMAS: Record<string, z.ZodType> = {
  './sso-connection.json': ConfigSsoConnectionFileSchema,
  './sso-proxy-catalogue.json': ConfigSsoProxyCatalogueFileSchema,
  './platform-settings.json': ConfigPlatformSettingsFileSchema,
  './environment-tags.json': ConfigEnvironmentTagsFileSchema,
  './git-providers.json': ConfigGitProvidersFileSchema,
  './email-configurations.json': ConfigEmailConfigurationsFileSchema,
  './email-templates.json': ConfigEmailTemplatesFileSchema,
  './permissions.json': ConfigPermissionsFileSchema,
  './authorization-policies.json': ConfigAuthorizationPoliciesFileSchema,
  './machine-principals.json': ConfigMachinePrincipalsFileSchema,
  './external-engine-systems.json': ConfigExternalEngineSystemsFileSchema,
  './engines.json': ConfigEnginesFileSchema,
  './engine-backstop-mappings.json': ConfigEngineBackstopMappingsFileSchema,
  './engine-tenant-mappings.json': ConfigEngineTenantMappingsFileSchema,
  './engine-sets.json': ConfigEngineSetsFileSchema,
  './runtime-resource-sets.json': ConfigRuntimeResourceSetsFileSchema,
  './roles.json': ConfigRolesFileSchema,
  './groups.json': ConfigGroupsFileSchema,
  './assignments.json': ConfigAssignmentsFileSchema,
  './identity-providers.json': ConfigIdentityProvidersFileSchema,
  './identity-provisioning-directories.json': ConfigIdentityProvisioningDirectoriesFileSchema,
  './identity-mappings.json': ConfigIdentityMappingsFileSchema,
  './project-engine-targets.json': ConfigProjectEngineTargetsFileSchema,
};

export function hasExplicitEngineRegistrationPolicy(bundle: unknown): boolean {
  if (!bundle || typeof bundle !== 'object') return false;
  const { apiVersion, governance, settings } = bundle as Record<string, unknown>;
  const beta = apiVersion === 'enterpriseglue.ai/v1beta1';
  return Object.prototype.hasOwnProperty.call((beta ? governance : settings) ?? {},
    beta ? 'engineRegistrationPolicy' : 'engineOnboardingMode');
}

export interface ConfigBundlePreviewInput { bundle: unknown; files: Record<string, unknown>; }
/**
 * An internal-only reference to an already registered engine.  It is used by
 * narrowly scoped migration workflows that add authorization objects to an
 * engine without importing, changing, or taking ownership of that engine's
 * connection configuration.
 */
export interface ConfigBundleExternalEngineReference {
  key: string;
  /** Required by persisted-state diff/apply; preview-only callers need only the key. */
  engineId?: string;
}
export interface ConfigBundlePolicyContext {
  credentiallessCustomerSidecarsEnabled: boolean;
  tenantReferenceResolver?: EngineTenantReferenceResolver | null;
  tenantReferencePrincipalType?: EngineTenancyPrincipalType;
  tenantReferencePrincipalId?: string | null;
  /** Not accepted from public configuration payloads. See ConfigBundleExternalEngineReference. */
  externalEngineReferences?: ConfigBundleExternalEngineReference[];
}
export interface ConfigBundleValidationIssue {
  code?: string;
  path: string;
  message: string;
  severity: 'error';
  remediation: string;
  objectKey?: string;
}
export interface ConfigBundlePreview {
  valid: boolean;
  releaseVersion?: string;
  canonicalHash?: string;
  contract?: ConfigBundleContractMetadata;
  errors: ConfigBundleValidationIssue[];
  counts: Record<string, number>;
  /** Explicit effective permissions for copied config roles; never a runtime authorization source. */
  expandedRolePermissions?: Record<string, string[]>;
  /** Immutable system-role baseline used by each copied custom role. */
  roleTemplateBaselines?: Record<string, { copyFromRoleKey: string; fingerprint: string; permissions: string[] }>;
}

export interface ConfigBundleCompilation {
  preview: ConfigBundlePreview;
  manifest?: Record<string, unknown>;
  files?: Record<string, unknown>;
}

type RawValidationIssue = Pick<ConfigBundleValidationIssue, 'path' | 'message'>;

function issues(prefix: string, error: z.ZodError): RawValidationIssue[] {
  return error.issues.map((issue) => ({ path: [prefix, ...issue.path].join('.'), message: issue.message }));
}

function remediationFor(message: string): Pick<ConfigBundleValidationIssue, 'code' | 'remediation'> {
  if (message === 'Imported file is missing') {
    return { code: 'CONFIG_BUNDLE_IMPORT_MISSING', remediation: 'Add the declared file to the bundle files map, or remove it from bundle.imports.' };
  }
  if (message === 'File is not declared in bundle imports') {
    return { code: 'CONFIG_BUNDLE_IMPORT_UNDECLARED', remediation: 'Add the file path to bundle.imports, or remove the undeclared file from the bundle.' };
  }
  if (message.startsWith('Unknown permission')) {
    return { code: 'CONFIG_BUNDLE_PERMISSION_INVALID', remediation: 'Use a permission id from the EnterpriseGlue permission catalog that matches the role scope.' };
  }
  if (message.endsWith('not tenant-safe')) {
    return { code: 'CONFIG_BUNDLE_PERMISSION_INVALID', remediation: 'Use only permissions marked tenant-safe in the EnterpriseGlue permission catalog.' };
  }
  if (/^Unknown .+ key:/.test(message)) {
    return { code: 'CONFIG_BUNDLE_REFERENCE_INVALID', remediation: 'Define the referenced object in this bundle or use an existing stable key.' };
  }
  if (message.includes(' scope and cannot')) {
    return { code: 'CONFIG_BUNDLE_SCOPE_MISMATCH', remediation: 'Use values that share the required authorization scope.' };
  }
  if (message.startsWith('Duplicate')) {
    return { code: 'CONFIG_BUNDLE_DUPLICATE', remediation: 'Use one unique stable key or import path for each configuration object.' };
  }
  if (/plaintext|secret reference|secrets must use/i.test(message)) {
    return { code: 'CONFIG_BUNDLE_SECRET_REFERENCE', remediation: 'Use a supported secret reference such as env:// or file:// instead of a credential value.' };
  }
  return { remediation: 'Correct the value at this path and run preview again before applying the bundle.' };
}

function objectKeyForPath(path: string, input: ConfigBundlePreviewInput): string | undefined {
  const candidates: Array<{ prefix: string; value: unknown }> = [
    { prefix: 'bundle', value: input.bundle },
    ...Object.entries(input.files).map(([prefix, value]) => ({ prefix, value })),
  ].sort((left, right) => right.prefix.length - left.prefix.length);
  const candidate = candidates.find(({ prefix }) => path === prefix || path.startsWith(`${prefix}.`));
  if (!candidate) return undefined;

  const segments = path.slice(candidate.prefix.length).replace(/^\./, '').split('.').filter(Boolean);
  let current: unknown = candidate.value;
  let objectKey: string | undefined;
  for (const segment of segments) {
    if (!current || typeof current !== 'object') break;
    const next = (current as Record<string, unknown>)[segment];
    // Config-object keys live on entries of a top-level collection. Do not
    // mistake nested reference fields such as principal.key for object keys.
    if (Array.isArray(current) && next && typeof next === 'object' && typeof (next as { key?: unknown }).key === 'string') {
      objectKey = (next as { key: string }).key;
    }
    current = next;
  }
  return objectKey;
}

function enrichIssues(errors: RawValidationIssue[], input: ConfigBundlePreviewInput): ConfigBundleValidationIssue[] {
  return errors.map((issue) => {
    const objectKey = objectKeyForPath(issue.path, input);
    return {
      ...issue,
      severity: 'error',
      ...remediationFor(issue.message),
      ...(objectKey ? { objectKey } : {}),
    };
  });
}

function fileEntries(normalizedFiles: Record<string, unknown>, path: string, property: string): any[] {
  const file = normalizedFiles[path] as Record<string, unknown> | undefined;
  const entries = file?.[property];
  return Array.isArray(entries) ? entries : [];
}

function validateIdentityProviderCallbacks(normalizedFiles: Record<string, unknown>): RawValidationIssue[] {
  if (!config.publicApiOrigin) return [];
  const path = './identity-providers.json';
  const file = normalizedFiles[path] as z.infer<typeof ConfigIdentityProvidersFileSchema> | undefined;
  const errors: RawValidationIssue[] = [];
  file?.identityProviders.forEach((provider, index) => {
    if (provider.type === 'ldap') return;
    const callbackUrl = provider.type === 'oidc' ? provider.oidc.callbackUrl : provider.saml.callbackUrl;
    try {
      validateIdentityProviderCallbackUrl(callbackUrl, provider.type);
    } catch (error) {
      errors.push({
        path: `${path}.identityProviders.${index}.${provider.type}.callbackUrl`,
        message: error instanceof Error ? error.message : 'Invalid identity provider callback URL',
      });
    }
  });
  return errors;
}

function validateEndpointAuthenticationPolicy(
  normalizedFiles: Record<string, unknown>,
  policy: ConfigBundlePolicyContext,
): RawValidationIssue[] {
  return fileEntries(normalizedFiles, './engines.json', 'engines').flatMap((engine, index) => {
    if (engine.auth?.type !== 'none' || policy.credentiallessCustomerSidecarsEnabled) return [];
    return [{
      path: `./engines.json.engines.${index}.auth.type`,
      message: 'Credentialless customer-sidecar endpoints are disabled by platform policy',
    }];
  });
}

/**
 * Ensures a bundle is internally coherent before a future compiler resolves
 * its references against persisted records. This phase deliberately does not
 * touch the database or attempt connectivity/secret resolution.
 */
function externalEngineKeys(policy: ConfigBundlePolicyContext): Set<string> {
  return new Set((policy.externalEngineReferences || [])
    .map((reference) => reference.key?.trim())
    .filter((key): key is string => Boolean(key)));
}

function validateCrossFileReferences(
  normalizedFiles: Record<string, unknown>,
  policy: ConfigBundlePolicyContext,
): RawValidationIssue[] {
  const errors: RawValidationIssue[] = [];
  const roles = fileEntries(normalizedFiles, './roles.json', 'roles');
  const groups = fileEntries(normalizedFiles, './groups.json', 'groups');
  const engines = fileEntries(normalizedFiles, './engines.json', 'engines');
  const engineBackstopMappings = fileEntries(normalizedFiles, './engine-backstop-mappings.json', 'engineBackstopMappings');
  const engineTenantMappings = fileEntries(normalizedFiles, './engine-tenant-mappings.json', 'engineTenantMappings');
  const engineSets = fileEntries(normalizedFiles, './engine-sets.json', 'engineSets');
  const runtimeResourceSets = fileEntries(normalizedFiles, './runtime-resource-sets.json', 'runtimeResourceSets');
  const identityProviders = fileEntries(normalizedFiles, './identity-providers.json', 'identityProviders');
  const identityProvisioningDirectories = fileEntries(normalizedFiles, './identity-provisioning-directories.json', 'identityProvisioningDirectories');
  const identityMappings = fileEntries(normalizedFiles, './identity-mappings.json', 'identityMappings');
  const assignments = fileEntries(normalizedFiles, './assignments.json', 'assignments');
  const targets = fileEntries(normalizedFiles, './project-engine-targets.json', 'projectEngineTargets');
  const environmentTags = fileEntries(normalizedFiles, './environment-tags.json', 'environmentTags');
  const configuredPermissions = fileEntries(normalizedFiles, './permissions.json', 'permissions');
  const authorizationPolicies = fileEntries(normalizedFiles, './authorization-policies.json', 'authorizationPolicies');
  const machinePrincipals = fileEntries(normalizedFiles, './machine-principals.json', 'machinePrincipals');
  const platformSettingsFile = normalizedFiles['./platform-settings.json'] as { platformSettings?: { general?: { defaultEnvironmentTagKey?: string | null } } } | undefined;

  const roleKeys = new Set([...SystemRoleDefinitions.map((role) => role.key), ...roles.map((role) => role.key)]);
  const groupKeys = new Set(groups.map((group) => group.key));
  const engineKeys = new Set(engines.map((engine) => engine.key));
  const externallyReferencedEngineKeys = externalEngineKeys(policy);
  const engineSetKeys = new Set(engineSets.map((engineSet) => engineSet.key));
  const runtimeResourceSetKeys = new Set(runtimeResourceSets.map((set) => set.key));
  const environmentTagKeys = new Set(environmentTags.map((tag) => tag.key));
  const apiClientKeys = new Set(machinePrincipals.filter((principal) => principal.kind === 'api_client').map((principal) => principal.key));
  const serviceAccountKeys = new Set(machinePrincipals.filter((principal) => principal.kind === 'service_account').map((principal) => principal.key));
  const permissionsByKey = new Map<string, { key: string; scope: string; tenantSafe?: boolean }>(
    PermissionCatalog.map((permission) => [permission.key, permission]),
  );
  for (const permission of configuredPermissions) {
    permissionsByKey.set(permission.key, {
      key: permission.key,
      scope: permission.scope,
      tenantSafe: false,
    });
  }

  roles.forEach((role, index) => {
    const path = `./roles.json.roles.${index}`;
    if ('copyFromRoleKey' in role && !roleKeys.has(role.copyFromRoleKey)) {
      errors.push({ path: `${path}.copyFromRoleKey`, message: `Unknown role key: ${role.copyFromRoleKey}` });
    }
    const permissionIds = 'permissions' in role
      ? role.permissions
      : [...(role.addPermissions || []), ...(role.removePermissions || [])];
    for (const permissionId of permissionIds) {
      const permission = permissionsByKey.get(permissionId);
      if (!permission) {
        errors.push({ path: `${path}.permissions`, message: `Unknown permission: ${permissionId}` });
      } else if (role.scope === 'tenant' && !permission.tenantSafe) {
        errors.push({ path: `${path}.permissions`, message: `Permission ${permissionId} is not tenant-safe` });
      } else if (role.scope !== 'tenant' && permission.scope !== role.scope) {
        errors.push({ path: `${path}.permissions`, message: `Permission ${permissionId} has ${permission.scope} scope and cannot be used by a ${role.scope} role` });
      }
    }
  });

  engineSets.forEach((engineSet, index) => {
    if (engineSet.selector.mode !== 'engine_ids') return;
    engineSet.selector.engineKeys.forEach((engineKey: string, engineIndex: number) => {
      if (!engineKeys.has(engineKey)) {
        errors.push({ path: `./engine-sets.json.engineSets.${index}.selector.engineKeys.${engineIndex}`, message: `Unknown engine key: ${engineKey}` });
      }
    });
  });

  engineBackstopMappings.forEach((mapping, index) => {
    const path = `./engine-backstop-mappings.json.engineBackstopMappings.${index}`;
    const engine = engines.find((candidate) => candidate.key === mapping.engineRef.engineKey);
    if (!engine) {
      errors.push({ path: `${path}.engineRef.engineKey`, message: `Unknown engine key: ${mapping.engineRef.engineKey}` });
    } else if (!isEngineBackstopNativeAuthorizationEngineType(engine.type)) {
      errors.push({ path: `${path}.engineRef.engineKey`, message: 'Mirrored backstop mappings require a Camunda 7 or Operaton engine' });
    }
    if (!groupKeys.has(mapping.groupRef.groupKey)) {
      errors.push({ path: `${path}.groupRef.groupKey`, message: `Unknown group key: ${mapping.groupRef.groupKey}` });
    }
  });

  runtimeResourceSets.forEach((set, index) => {
    // Existing-engine references are intentionally accepted only here. This
    // permits a migration to scope authorization to a pre-existing engine,
    // but never lets a bundle silently change its tenancy, deployment target,
    // Engine Set membership, or connection settings.
    if (!engineKeys.has(set.engineRef.engineKey) && !externallyReferencedEngineKeys.has(set.engineRef.engineKey)) {
      errors.push({ path: `./runtime-resource-sets.json.runtimeResourceSets.${index}.engineRef.engineKey`, message: `Unknown engine key: ${set.engineRef.engineKey}` });
    }
  });

  engineTenantMappings.forEach((mapping, index) => {
    const engine = engines.find((candidate) => candidate.key === mapping.engineRef.engineKey);
    const path = `./engine-tenant-mappings.json.engineTenantMappings.${index}`;
    if (!engine) {
      errors.push({ path: `${path}.engineRef.engineKey`, message: `Unknown engine key: ${mapping.engineRef.engineKey}` });
      return;
    }
    if (engine.tenancy.mode !== 'shared') {
      errors.push({ path: `${path}.engineRef.engineKey`, message: `Engine tenant mapping ${mapping.key} requires a shared engine` });
    } else if (engine.tenancy.mappingStrategy !== mapping.strategy) {
      errors.push({
        path: `${path}.strategy`,
        message: `Engine tenant mapping strategy ${mapping.strategy} does not match engine strategy ${engine.tenancy.mappingStrategy}`,
      });
    }
  });

  identityMappings.forEach((mapping, index) => {
    // Providers may be intentionally pre-existing and managed outside this
    // bundle. The persisted diff/apply resolver validates that reference.
    if (!groupKeys.has(mapping.targetGroupKey)) {
      errors.push({ path: `./identity-mappings.json.identityMappings.${index}.targetGroupKey`, message: `Unknown group key: ${mapping.targetGroupKey}` });
    }
  });

  identityProvisioningDirectories.forEach((directory, index) => {
    // Persisted diff/apply may resolve an associated sign-in provider managed
    // outside this bundle, just like identity mappings do.
    if (directory.enabled && directory.credentialSecretRef == null) {
      errors.push({
        path: `./identity-provisioning-directories.json.identityProvisioningDirectories.${index}.credentialSecretRef`,
        message: 'An enabled provisioning directory requires a credential secret reference',
      });
    }
  });

  assignments.forEach((assignment, index) => {
    const path = `./assignments.json.assignments.${index}`;
    if (assignment.principal.type === 'group' && !groupKeys.has(assignment.principal.key)) {
      errors.push({ path: `${path}.principal.key`, message: `Unknown group key: ${assignment.principal.key}` });
    }
    if (assignment.principal.type === 'api_client' && assignment.principal.key && !apiClientKeys.has(assignment.principal.key)) {
      errors.push({ path: `${path}.principal.key`, message: `Unknown API client key: ${assignment.principal.key}` });
    }
    if (assignment.principal.type === 'service_account' && assignment.principal.key && !serviceAccountKeys.has(assignment.principal.key)) {
      errors.push({ path: `${path}.principal.key`, message: `Unknown service account key: ${assignment.principal.key}` });
    }
    if (!roleKeys.has(assignment.roleKey)) {
      errors.push({ path: `${path}.roleKey`, message: `Unknown role key: ${assignment.roleKey}` });
    }
    if (assignment.scope.type === 'engine' && !engineKeys.has(assignment.scope.engineKey)) {
      errors.push({ path: `${path}.scope.engineKey`, message: `Unknown engine key: ${assignment.scope.engineKey}` });
    }
    if (assignment.scope.type === 'engine_set' && !engineSetKeys.has(assignment.scope.engineSetKey)) {
      errors.push({ path: `${path}.scope.engineSetKey`, message: `Unknown Engine Set key: ${assignment.scope.engineSetKey}` });
    }
    if (assignment.scope.type === 'engine_runtime_resource' && !engineKeys.has(assignment.scope.engineKey)) {
      errors.push({ path: `${path}.scope.engineKey`, message: `Unknown engine key: ${assignment.scope.engineKey}` });
    }
    if (assignment.scope.type === 'engine_runtime_resource_set' && !runtimeResourceSetKeys.has(assignment.scope.runtimeResourceSetKey)) {
      errors.push({ path: `${path}.scope.runtimeResourceSetKey`, message: `Unknown runtime resource set key: ${assignment.scope.runtimeResourceSetKey}` });
    }
  });

  targets.forEach((target, index) => {
    if (!engineKeys.has(target.engineRef.engineKey)) {
      errors.push({ path: `./project-engine-targets.json.projectEngineTargets.${index}.engineRef.engineKey`, message: `Unknown engine key: ${target.engineRef.engineKey}` });
    }
  });

  authorizationPolicies.forEach((policy, index) => {
    if (policy.action && !permissionsByKey.has(policy.action)) {
      errors.push({
        path: `./authorization-policies.json.authorizationPolicies.${index}.action`,
        message: `Unknown permission: ${policy.action}`,
      });
    }
  });

  const defaultEnvironmentTagKey = platformSettingsFile?.platformSettings?.general?.defaultEnvironmentTagKey;
  if (defaultEnvironmentTagKey && !environmentTagKeys.has(defaultEnvironmentTagKey)) {
    errors.push({
      path: './platform-settings.json.platformSettings.general.defaultEnvironmentTagKey',
      message: `Unknown environment tag key: ${defaultEnvironmentTagKey}`,
    });
  }

  return errors;
}

function expandRoleTemplates(normalizedFiles: Record<string, unknown>): {
  errors: RawValidationIssue[];
  expandedRolePermissions: Record<string, string[]>;
  roleTemplateBaselines: Record<string, { copyFromRoleKey: string; fingerprint: string; permissions: string[] }>;
} {
  const roles = fileEntries(normalizedFiles, './roles.json', 'roles');
  const systemRoles = new Map(SystemRoleDefinitions.map((role) => [role.key, {
    scope: role.scope,
    permissions: role.permissions,
  }]));
  const customRoles = new Map(roles.map((role, index) => [role.key, { role, index }]));
  const resolved = new Map<string, string[]>();
  const roleTemplateBaselines: Record<string, { copyFromRoleKey: string; fingerprint: string; permissions: string[] }> = {};
  const resolving = new Set<string>();
  const errors: RawValidationIssue[] = [];

  const resolve = (key: string): string[] | null => {
    const cached = resolved.get(key);
    if (cached) return cached;
    const systemRole = systemRoles.get(key);
    if (systemRole) return [...systemRole.permissions].sort();
    const entry = customRoles.get(key);
    if (!entry) return null;
    if (resolving.has(key)) {
      errors.push({ path: `./roles.json.roles.${entry.index}.copyFromRoleKey`, message: `Role template cycle detected at ${key}` });
      return null;
    }
    resolving.add(key);
    const { role, index } = entry;
    let permissions: string[];
    if ('permissions' in role) {
      permissions = [...role.permissions];
    } else {
      const parentPermissions = resolve(role.copyFromRoleKey);
      const parent = systemRoles.get(role.copyFromRoleKey) || customRoles.get(role.copyFromRoleKey)?.role;
      if (!parentPermissions || !parent) {
        permissions = [];
      } else {
        if (parent.scope !== role.scope) {
          errors.push({
            path: `./roles.json.roles.${index}.copyFromRoleKey`,
            message: `Role template ${role.copyFromRoleKey} has ${parent.scope} scope and cannot be copied into a ${role.scope} role`,
          });
        }
        const removed = new Set(role.removePermissions || []);
        permissions = [...new Set([...parentPermissions, ...(role.addPermissions || [])])]
          .filter((permission) => !removed.has(permission));
      }
    }
    resolving.delete(key);
    const normalized = [...new Set(permissions)].sort();
    resolved.set(key, normalized);
    return normalized;
  };

  for (const role of roles) {
    const permissions = resolve(role.key);
    if ('copyFromRoleKey' in role && systemRoles.has(role.copyFromRoleKey) && permissions) {
      const baselinePermissions = resolve(role.copyFromRoleKey) || [];
      roleTemplateBaselines[role.key] = {
        copyFromRoleKey: role.copyFromRoleKey,
        fingerprint: hashCanonicalConfig({ roleKey: role.copyFromRoleKey, scope: role.scope, permissions: baselinePermissions }),
        permissions: baselinePermissions,
      };
    }
  }
  return { errors, expandedRolePermissions: Object.fromEntries(resolved.entries()), roleTemplateBaselines };
}

function validateExpandedRolePermissionDependencies(
  normalizedFiles: Record<string, unknown>,
  expandedRolePermissions: Record<string, string[]>,
): RawValidationIssue[] {
  return fileEntries(normalizedFiles, './roles.json', 'roles').flatMap((role, index) => {
    const error = rolePermissionDependencyError(expandedRolePermissions[role.key] || []);
    return error ? [{ path: `./roles.json.roles.${index}.permissions`, message: error }] : [];
  });
}

class ConfigBundlePreviewService {
  compile(input: ConfigBundlePreviewInput, policy: ConfigBundlePolicyContext = { credentiallessCustomerSidecarsEnabled: false }): ConfigBundleCompilation {
    const inputApiVersion = input.bundle && typeof input.bundle === 'object' && !Array.isArray(input.bundle)
      ? (input.bundle as Record<string, unknown>).apiVersion
      : undefined;
    if (
      inputApiVersion !== ENTERPRISEGLUE_CONFIG_API_VERSION_V1ALPHA1
      && inputApiVersion !== ENTERPRISEGLUE_CONFIG_API_VERSION_V1BETA1
    ) {
      return {
        preview: {
          valid: false,
          errors: [{
            code: 'CONFIG_BUNDLE_API_VERSION_UNSUPPORTED',
            path: 'bundle.apiVersion',
            message: `Unsupported configuration apiVersion: ${typeof inputApiVersion === 'string' ? inputApiVersion : 'missing'}.`,
            severity: 'error',
            remediation: `Use ${ENTERPRISEGLUE_CONFIG_API_VERSION_V1BETA1}; ${ENTERPRISEGLUE_CONFIG_API_VERSION_V1ALPHA1} is accepted only for compatibility.`,
          }],
          counts: {},
        },
      };
    }
    const parsedBundle = EnterpriseGlueConfigBundleSchema.safeParse(input.bundle);
    if (!parsedBundle.success) {
      const governanceAliasesPresent = hasLegacyGovernanceAliases(input.bundle);
      return {
        preview: {
          valid: false,
          contract: configBundleContractMetadataForApiVersion(inputApiVersion, governanceAliasesPresent),
          errors: enrichIssues(issues('bundle', parsedBundle.error), input),
          counts: {},
        },
      };
    }
    const normalized = normalizeEnterpriseGlueConfigBundle(parsedBundle.data, input.bundle);
    const errors: RawValidationIssue[] = [];
    const counts: Record<string, number> = {};
    const normalizedFiles: Record<string, unknown> = {};
    for (const path of normalized.bundle.imports) {
      if (!(path in input.files)) { errors.push({ path, message: 'Imported file is missing' }); continue; }
      const parsed = FILE_SCHEMAS[path].safeParse(input.files[path]);
      if (!parsed.success) { errors.push(...issues(path, parsed.error)); continue; }
      if (path === './platform-settings.json') {
        const deployment = (parsed.data as { platformSettings?: { deployment?: Parameters<typeof normalizeEngineGatewaySettings>[0] } })
          .platformSettings?.deployment;
        if (deployment) {
          try {
            Object.assign(deployment, normalizeEngineGatewaySettings(deployment));
          } catch (error) {
            errors.push({
              path: `${path}.platformSettings.deployment`,
              message: error instanceof Error ? error.message : 'Invalid customer gateway settings',
            });
            continue;
          }
        }
      }
      normalizedFiles[path] = parsed.data;
      const firstArray = Object.values(parsed.data as Record<string, unknown>).find(Array.isArray);
      counts[path] = Array.isArray(firstArray) ? firstArray.length : 0;
    }
    for (const path of Object.keys(input.files)) if (!normalized.bundle.imports.includes(path as never)) errors.push({ path, message: 'File is not declared in bundle imports' });
    let expandedRolePermissions: Record<string, string[]> | undefined;
    let roleTemplateBaselines: ConfigBundlePreview['roleTemplateBaselines'];
    if (errors.length === 0) {
      errors.push(...validateCrossFileReferences(normalizedFiles, policy));
      errors.push(...validateEndpointAuthenticationPolicy(normalizedFiles, policy));
      errors.push(...validateIdentityProviderCallbacks(normalizedFiles));
      if (errors.length === 0) {
        const expanded = expandRoleTemplates(normalizedFiles);
        errors.push(...expanded.errors);
        errors.push(...validateExpandedRolePermissionDependencies(normalizedFiles, expanded.expandedRolePermissions));
        expandedRolePermissions = expanded.expandedRolePermissions;
        roleTemplateBaselines = expanded.roleTemplateBaselines;
      }
    }
    if (errors.length > 0) return { preview: { valid: false, contract: normalized.contract, errors: enrichIssues(errors, input), counts } };
    return {
      preview: {
        valid: true,
        canonicalHash: hashCanonicalConfig({
          bundle: normalized.bundle, files: normalizedFiles, expandedRolePermissions, roleTemplateBaselines,
          // Normalization supplies manual_allowed for omitted fields. Bind a
          // deliberate policy change to its own preview before allowing apply.
          ...(hasExplicitEngineRegistrationPolicy(input.bundle) ? { explicitEngineRegistrationPolicy: true } : {}),
        }),
        contract: normalized.contract,
        errors: [],
        counts,
        expandedRolePermissions,
        roleTemplateBaselines,
      },
      manifest: normalized.bundle,
      files: normalizedFiles,
    };
  }

  preview(input: ConfigBundlePreviewInput, policy?: ConfigBundlePolicyContext): ConfigBundlePreview {
    const preview = this.compile(input, policy).preview;
    const releaseVersion = process.env.ENTERPRISEGLUE_RELEASE_VERSION;
    return isReleaseVersion(releaseVersion) ? { ...preview, releaseVersion } : preview;
  }
}

export const configBundlePreviewService = new ConfigBundlePreviewService();
