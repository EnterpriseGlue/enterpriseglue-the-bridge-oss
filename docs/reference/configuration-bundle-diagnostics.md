---
doc_class: technical
audience: [operator, developer, maintainer]
publication: github
lifecycle: reference
---

# Configuration bundle diagnostics

Use this reference when a deployment runs `validate`, `preview` or `apply`
through the EnterpriseGlue CLI. Run the check against the intended backend
and tenant with the reviewed files and the pipeline's existing credentials.

```bash
node scripts/config-bundle.mjs preview ./bundles --summary > preview.json
```

The CLI writes a JSON report to stdout and diagnostic messages to stderr.
Inspect `bundles[].diagnostics[]` for the stable code, severity, blocking
decision, field path, impact, remediation and versioned GitHub link.
The containing entry identifies the file. A line number is included when a
property in the JSON file can be located unambiguously. ZIP members use paths.
An empty directory has a top-level diagnostic. Keep stderr separate from the
JSON artifact. A pipeline using `tee` should enable `set -o pipefail`.

Warnings normally allow deployment. Use `--fail-on-warning`,
`ENTERPRISEGLUE_CONFIG_FAIL_ON_WARNING=true` or the Configuration Bundle
workflow's `fail_on_warning` input to block on a compatibility warning.
Strict mode implies `--summary` and checks the whole directory before the
first write. A blocked run exits with code 2. A validated file in a blocked
batch has not been applied. Once writes begin, each file commits separately.
Check every file's status before retrying a partially successful run.

The link uses the published backend version when available, otherwise the CLI
release. A standalone CLI without release metadata uses the first reference
version, v0.48.2. The CLI never chooses a target host from a bundle field.
See [deployment and rollback](../how-to/deploy-authorization-config.md)
for credentials, approved digests, reconciliation and recovery.

## CONFIG_BUNDLE_V1ALPHA1_DEPRECATED

**Impact** The server still accepts this manifest and reads it as v1beta1.
Deprecation alone does not change the stored configuration.

**Action** In a copy of the bundle, set `bundle.apiVersion` to
`enterpriseglue.ai/v1beta1`. Omit `governance` if `settings` was absent or
empty. Otherwise use the [field mapping and compatibility policy](access-governance-and-headless-api.md#contract-versions-and-compatibility).
Preview both files on the same backend. Investigate different canonical
hashes before applying. Even equivalent manifests have different file bytes,
so review the new file digest if the deployment pins one.

## CONFIG_BUNDLE_V1ALPHA1_GOVERNANCE_ALIASES_NORMALIZED

**Impact** The compiler translated an explicitly supplied legacy governance
field for this run. The file in source control still contains the legacy key.

**Action** Move only the supplied fields into `bundle.governance` when switching
versions. For example, move `settings.engineOnboardingMode` to
`governance.engineRegistrationPolicy` with the same value. Remove `settings`
from the migrated file. Compare the preview hashes and review ownership.

## CONFIG_BUNDLE_EMAIL_LINKING_DEFAULT

**Impact** The tenant-scoped diff found a provider owned by this bundle with
verified email linking disabled. Omitting the flag preserves that choice on
update. A newly created single-tenant provider defaults to enabled.

**Action** To keep linking disabled on a fresh install, set
`"allowVerifiedEmailLinking": false` on the provider alongside `type`.
Review [existing-account linking](../concepts/authentication-and-authoritative-provisioning.md#existing-account-linking)
before changing policy. The SAML response signature setting is independent.

## CONFIG_BUNDLE_WARNING

**Impact** The server returned a compatibility warning that this CLI cannot interpret.

**Action** Use the CLI from the target release and review the preview before applying.

## CONFIG_BUNDLE_API_VERSION_UNSUPPORTED

**Impact** The server cannot validate the declared manifest format.

**Action** Check `bundle.apiVersion` for spelling and version support. Use
`enterpriseglue.ai/v1beta1` with matching governance fields. For a newer
source format, verify that every feature is supported before converting it.

## CONFIG_BUNDLE_IMPORT_MISSING

**Impact** A path in `bundle.imports` has no corresponding file.

**Action** Restore the missing member or correct its name, including case and
the leading `./` in a JSON envelope. Remove an import only after reviewing
the effect on objects owned by the bundle.

## CONFIG_BUNDLE_IMPORT_UNDECLARED

**Impact** The files map includes a member outside the declared imports.

**Action** Add its exact path to `bundle.imports` if it belongs in this deployment.
Otherwise exclude the extra file when building the artifact.

## CONFIG_BUNDLE_REFERENCE_INVALID

**Impact** A reference does not resolve to a known object, so the backend
cannot determine which object to use.

**Action** Check the key at the indicated path against the referenced
definition. Use the stable key instead of a display name. Check that the
file containing the definition is declared in this bundle.

## CONFIG_BUNDLE_PERMISSION_INVALID

**Impact** The requested permission is unknown or unavailable for this role.

**Action** Verify the permission ID in the target release's catalog. For a
tenant role choose a tenant-safe permission. Review the intended access
before changing any grants.

## CONFIG_BUNDLE_SCOPE_MISMATCH

**Impact** The role cannot use the selected permission or template because
it applies to a different scope.

**Action** Compare the role scope with the referenced template or permission.
Choose one that applies to the intended scope and review the resulting grants.

## CONFIG_BUNDLE_DUPLICATE

**Impact** The bundle repeats an import or a value that must be unique.

**Action** Remove duplicate imports. If separate objects share a key, give
them distinct keys and review every reference to the original key.

## CONFIG_BUNDLE_SECRET_REFERENCE

**Impact** A required credential reference is missing or uses an unsupported format.

**Action** Supply a reference supported by this field, such as `env://` or
`file://`. Headless external secrets also accept `docker://`. Verify that
the backend can resolve it. Keep credential values out of the bundle and CI logs.

## CONFIG_BUNDLE_INVALID

**Impact** The backend rejected a field, object reference or policy check.

**Action** Inspect the indicated path in the reviewed artifact. Check field
types, permitted values, unique keys, role scopes and referenced objects.
Preview again on the same backend and tenant before applying.

## CONFIG_BUNDLE_READ_FAILED

**Impact** The CLI could not load a usable bundle.

**Action** Verify the checkout path, file permissions, JSON syntax or ZIP
format and the 1 MiB file limit. Directory entries must resolve inside
the selected directory.

## CONFIG_BUNDLE_DIRECTORY_EMPTY

**Impact** The selected directory has no top-level JSON entries to process.

**Action** Verify the checkout and artifact paths. Select the directory
containing the JSON files directly or specify one bundle file.

## CONFIG_BUNDLE_ACCESS_DENIED

**Impact** The backend rejected authentication or authorization for the request.

**Action** Check the target URL, tenant and token lifetime in the CI secret
store. Verify that the client has the permission required for this operation.
Preview and diff use preview access. Apply needs separate write access.

## CONFIG_BUNDLE_CONFLICT

**Impact** The preview no longer matches the intended state or an ownership
or retry conflict prevents the change.

**Action** Compare the current diff, tenant, ownership and previous apply
receipt with the reviewed commit. Reusing an idempotency key requires the
same intended operation. Resolve any conflict before retrying.

## CONFIG_BUNDLE_APPLY_FAILED

**Impact** The pipeline could not confirm a successful apply.

**Action** Check the apply history for this revision and tenant before retrying.
Review the diff, required acknowledgements, file digest and secret availability.

## CONFIG_BUNDLE_RECONCILIATION_FAILED

**Impact** The bundle may have committed while background work is incomplete.

**Action** Look up the apply run ID and inspect its identity and runtime tasks.
Resolve failures or wait for queued work before deciding whether to reapply.

## CONFIG_BUNDLE_SERVICE_UNAVAILABLE

**Impact** The pipeline could not confirm the backend response.

**Action** Verify the API URL, TLS configuration, connectivity and backend
readiness. After a timeout during apply, inspect the existing receipt first.

## CONFIG_BUNDLE_USAGE

**Impact** The CLI stopped before contacting the backend.

**Action** Run `node scripts/config-bundle.mjs --help`. Verify the operation,
file path, options and required environment variables. Apply also needs
`ENTERPRISEGLUE_CONFIG_EXPECTED_TENANT_SCOPE`. Never print tokens in CI logs.
