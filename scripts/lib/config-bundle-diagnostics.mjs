import { readFileSync } from 'node:fs';
import { ConfigBundleExitCode } from './config-bundle-exit.mjs';
import { sanitizeConfigBundleOutput } from './config-bundle-output.mjs';

export const reference = 'docs/reference/configuration-bundle-diagnostics.md';
const versionPattern = /^(?:0|[1-9]\d{0,8})\.(?:0|[1-9]\d{0,8})\.(?:0|[1-9]\d{0,8})$/;
function supportedVersion(value) {
  if (typeof value !== 'string' || !versionPattern.test(value)) return false;
  const [major, minor, patch] = value.split('.').map(Number);
  return major > 0 || minor > 48 || (minor === 48 && patch >= 2);
}

// The CLI can be copied into an external pipeline without the release manifest.
// Older servers predate this reference. Never link to a tag that lacks it.
function cliVersion() {
  try {
    const version = JSON.parse(readFileSync(new URL('../../.github/.release-please-manifest.json', import.meta.url), 'utf8'))['.'];
    if (supportedVersion(version)) return version;
  } catch { /* standalone CLI */ }
  return '0.48.2';
}
const fallbackVersion = cliVersion();
export function documentationUrl(code, version) {
  const tag = supportedVersion(version) ? version : fallbackVersion;
  return `https://github.com/EnterpriseGlue/enterpriseglue-the-bridge-oss/blob/v${tag}/${reference}#${code.toLowerCase()}`;
}

const warning = (message, impact, remediation) => ({ severity: 'warning', message, impact, remediation });
const error = (message, impact, remediation) => ({ severity: 'error', message, impact, remediation });
const invalid = 'This bundle cannot be applied.';
export const diagnostics = {
  CONFIG_BUNDLE_V1ALPHA1_DEPRECATED: warning(
    'This bundle uses the deprecated enterpriseglue.ai/v1alpha1 format.',
    'This release still accepts it. Future versions may require v1beta1.',
    'Set bundle.apiVersion to enterpriseglue.ai/v1beta1, migrate any settings and compare both preview hashes before applying.'),
  CONFIG_BUNDLE_V1ALPHA1_GOVERNANCE_ALIASES_NORMALIZED: warning(
    'The compiler translated legacy governance fields.',
    'The source file still uses the old names.',
    'Rename only the supplied fields under bundle.governance and keep their values.'),
  CONFIG_BUNDLE_EMAIL_LINKING_DEFAULT: warning(
    'The saved provider keeps verified email linking disabled.',
    'A fresh single-tenant installation defaults to enabled when this field is omitted.',
    'To keep linking disabled on new installations, set "allowVerifiedEmailLinking": false on the provider, alongside its protocol block.'),
  CONFIG_BUNDLE_WARNING: warning(
    'The backend returned a warning this CLI does not recognize.',
    'This CLI cannot determine the compatibility impact.',
    'Review preview with the CLI from the target release before applying.'),
  CONFIG_BUNDLE_API_VERSION_UNSUPPORTED: error(
    'The configuration version is missing or unsupported.', invalid,
    'Use enterpriseglue.ai/v1beta1 and its governance names. Preview the converted bundle before applying.'),
  CONFIG_BUNDLE_IMPORT_MISSING: error(
    'A declared import is missing.', invalid,
    'Add the file to the files map under the exact imported path or remove the unused import.'),
  CONFIG_BUNDLE_IMPORT_UNDECLARED: error(
    'A file is present but is missing from bundle.imports.', invalid,
    'Declare its exact path in bundle.imports or remove the extra file.'),
  CONFIG_BUNDLE_REFERENCE_INVALID: error(
    'A referenced object could not be resolved.', invalid,
    'Check the referenced key and include the corresponding definition and import in this bundle.'),
  CONFIG_BUNDLE_PERMISSION_INVALID: error(
    'The permission is unknown or unavailable to this role.', invalid,
    'Check the permission ID in the target release. Use only tenant-safe permissions for tenant roles.'),
  CONFIG_BUNDLE_SCOPE_MISMATCH: error(
    'The role and its permission or template have different scopes.', invalid,
    'Choose a permission or template with the same scope as the target role.'),
  CONFIG_BUNDLE_DUPLICATE: error(
    'A value that must be unique occurs more than once.', invalid,
    'Remove repeated imports or assign distinct keys and update their references.'),
  CONFIG_BUNDLE_SECRET_REFERENCE: error(
    'A required secret reference is missing or invalid.', invalid,
    'Use a supported env:// or file:// reference and verify availability in the backend environment.'),
  CONFIG_BUNDLE_INVALID: error(
    'The bundle failed validation.', invalid,
    'Check the indicated field against the target schema and run preview again.'),
  CONFIG_BUNDLE_READ_FAILED: error(
    'The bundle could not be read.', invalid,
    'Check the path, read permissions, 1 MiB size limit and JSON or ZIP format.'),
  CONFIG_BUNDLE_DIRECTORY_EMPTY: error(
    'The bundle directory contains no JSON files.', 'No bundles were processed.',
    'Add a top-level JSON file or select the intended directory.'),
  CONFIG_BUNDLE_ACCESS_DENIED: error(
    'The backend denied this operation.', 'The requested operation could not complete.',
    'Check the CI token, target environment, tenant and minimum permissions for this operation.'),
  CONFIG_BUNDLE_CONFLICT: error(
    'The configuration conflicts with the current deployment.', 'The requested change was rejected.',
    'Review the persisted diff, ownership and idempotency key. Preview the reviewed revision again before retrying.'),
  CONFIG_BUNDLE_APPLY_FAILED: error(
    'The backend did not confirm the configuration change.', 'The deployment outcome needs verification.',
    'Inspect apply history and required acknowledgements for this revision before retrying.'),
  CONFIG_BUNDLE_RECONCILIATION_FAILED: error(
    'Reconciliation did not finish successfully.', 'Changes may already have been committed.',
    'Inspect the apply run and pending tasks. Resume or wait for reconciliation before retrying.'),
  CONFIG_BUNDLE_SERVICE_UNAVAILABLE: error(
    'The backend did not return a usable response.', 'The deployment outcome is unconfirmed.',
    'Check the API URL, connectivity and backend readiness. Inspect apply history before retrying.'),
  CONFIG_BUNDLE_USAGE: error(
    'The command is missing a required argument or setting.', 'No request was sent.',
    'Run the CLI with --help. Check the API URL, token and expected tenant scope for apply.'),
};

const aliases = {
  engineAccessAuthority: 'engineMembershipAuthority',
  projectAccessAuthority: 'projectMembershipAuthority',
  engineOnboardingMode: 'engineRegistrationPolicy',
  projectEngineTargetMode: 'projectEngineTargetPolicy',
  engineRuntimeAuthorizationMode: 'runtimeAuthorizationAuthority',
  ownershipMode: 'governanceSettingsOwnership',
};

export function failureCode(phase, exitCode) {
  if (exitCode === ConfigBundleExitCode.AUTHORIZATION) return 'CONFIG_BUNDLE_ACCESS_DENIED';
  if (exitCode === ConfigBundleExitCode.CONFLICT) return 'CONFIG_BUNDLE_CONFLICT';
  if (exitCode === ConfigBundleExitCode.RECONCILIATION) return 'CONFIG_BUNDLE_RECONCILIATION_FAILED';
  if (exitCode === ConfigBundleExitCode.TRANSPORT) return 'CONFIG_BUNDLE_SERVICE_UNAVAILABLE';
  if (phase === 'bundle_read_failed') return 'CONFIG_BUNDLE_READ_FAILED';
  return phase === 'apply_failed' ? 'CONFIG_BUNDLE_APPLY_FAILED' : 'CONFIG_BUNDLE_INVALID';
}

// Report a source line only for an unambiguous JSON property. Never guess a
// line for ZIP members, duplicate property names or omitted fields.
export function propertyLines(source) {
  const lines = new Map();
  for (const [index, line] of source.split('\n').entries()) {
    for (const match of line.matchAll(/"([A-Za-z][A-Za-z0-9_]*)"\s*:/g)) {
      const key = match[1];
      lines.set(key, lines.has(key) ? undefined : index + 1);
    }
  }
  return lines;
}

export function diagnostic(code, path, { version, lines, strict } = {}) {
  const entry = diagnostics[code];
  const location = typeof path === 'string' && /^(?:bundle|\.\/[a-z0-9-]+\.json)(?:\.[\w-]+){0,24}$/.test(path)
    && path.length <= 280 ? path : 'bundle';
  const line = code === 'CONFIG_BUNDLE_EMAIL_LINKING_DEFAULT' ? undefined : lines?.get(location.split('.').at(-1));
  return { code, ...entry, path: location, ...(line ? { line } : {}),
    blocking: entry.severity === 'error' || Boolean(strict), documentationUrl: documentationUrl(code, version) };
}

export function previewDiagnostics(payload, preview, options) {
  const result = [];
  for (const item of preview.contract?.warnings ?? []) {
    if (item.code === 'CONFIG_BUNDLE_V1ALPHA1_GOVERNANCE_ALIASES_NORMALIZED') {
      // Older backends reported this even for an empty or omitted settings block.
      for (const [oldName, newName] of Object.entries(aliases)) {
        if (!Object.hasOwn(payload?.bundle?.settings ?? {}, oldName)) continue;
        const entry = diagnostic(item.code, 'bundle.settings.' + oldName, options);
        entry.remediation = `In v1beta1 move this value to bundle.governance.${newName}. Keep the value unchanged.`;
        result.push(entry);
      }
    } else {
      const code = item.code === 'CONFIG_BUNDLE_V1ALPHA1_DEPRECATED' ? item.code : 'CONFIG_BUNDLE_WARNING';
      result.push(diagnostic(code, 'bundle.apiVersion', options));
    }
  }
  for (const issue of preview.errors ?? []) {
    const code = Object.hasOwn(diagnostics, issue.code) && diagnostics[issue.code].severity === 'error'
      ? issue.code : 'CONFIG_BUNDLE_INVALID';
    const entry = diagnostic(code, issue.path, options);
    if (code === 'CONFIG_BUNDLE_API_VERSION_UNSUPPORTED') {
      const current = payload?.bundle?.apiVersion;
      if (typeof current === 'string' && /^enterpriseglue\.ai\/v\d{1,5}(?:(?:alpha|beta)\d{1,5})?$/.test(current)) {
        entry.message = `The backend does not support ${current}.`;
      }
    }
    result.push(entry);
  }
  return result;
}

// Never echo failed requests, server exception text or submitted field values
// into the pipeline artifact. Preserve the existing preview envelope.
export function summaryPreview(preview, entries) {
  const result = { valid: preview.valid, counts: preview.counts ?? {} };
  if (supportedVersion(preview.releaseVersion)) result.releaseVersion = preview.releaseVersion;
  if (preview.valid) {
    for (const field of ['canonicalHash', 'expandedRolePermissions', 'roleTemplateBaselines']) {
      if (preview[field] !== undefined) result[field] = preview[field];
    }
  }
  if (preview.contract) {
    const warnings = new Map(entries.filter(item => item.severity === 'warning').map(item => [item.code, item.message]));
    result.contract = {
      inputApiVersion: preview.contract.inputApiVersion,
      normalizedApiVersion: preview.contract.normalizedApiVersion,
      warnings: Array.from(warnings, ([code, message]) => ({ code, message })),
    };
  }
  result.errors = entries.filter(item => item.severity === 'error')
    .map(({ code, path, message, severity, remediation }) => ({ code, path, message, severity, remediation }));
  return result;
}

export function logDiagnostics(report, knownSecrets) {
  const { filename, diagnostics: entries } = sanitizeConfigBundleOutput({
    filename: report.filename, diagnostics: report.diagnostics,
  }, knownSecrets);
  for (const entry of entries ?? []) {
    const location = filename.replace(/[^\w.-]/g, '_') + (entry.line ? ':' + entry.line : '');
    const outcome = entry.blocking ? 'blocking' : 'non-blocking';
    const text = `[${entry.severity.toUpperCase()}] ${entry.code} (${outcome})  ${location}  ${entry.path}\n` +
      `  ${entry.message} ${entry.impact}\n  ${entry.remediation}\n  ${entry.documentationUrl}`;
    if (process.env.GITHUB_ACTIONS === 'true') {
      const annotation = text.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A');
      console.error(`::${entry.blocking ? 'error' : 'warning'}::${annotation}`);
    } else console.error(text);
  }
}
