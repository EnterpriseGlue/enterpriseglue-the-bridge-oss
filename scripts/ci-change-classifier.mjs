#!/usr/bin/env node

import assert from 'node:assert/strict';
import { appendFileSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  loadPackageVersionAuthority,
  publishedPackageForChangedPath,
} from './lib/package-version-authority.mjs';

const packageVersionAuthority = loadPackageVersionAuthority();
const pluginPackageManifests = new Set(
  packageVersionAuthority.packages
    .filter(({ publicationSet }) => publicationSet === 'plugin-platform-packages')
    .map(({ manifest }) => manifest),
);

const booleanOutputs = [
  'metadata_only',
  'frontend',
  'backend',
  'persistence',
  'engine_integration',
  'authorization',
  'plugin_contract',
  'plugin_packaging',
  'application_container',
  'toolchain_container',
  'helm',
  'workflow_or_release',
  'unknown_high_risk',
  'run_frontend_tests',
  'run_tests',
  'run_postgres',
  'run_oracle',
  'run_oracle_nne',
  'run_smoke',
  'run_documentation_guard',
  'run_boundary_guards',
  'run_plugin_checks',
  'run_plugin_package',
  'run_plugin_images',
  'run_package_discipline',
  'run_compose_render',
  'run_dev_startup',
  'run_ci_images',
  'run_security_scan',
  'run_smoke_exposed',
  'run_native_tenancy',
  'run_release_readiness',
  'run_adapter_backstop',
  'run_engine_browser',
  'run_database_matrix',
  'run_identity_rehearsal',
  'run_deployment_evidence',
];

const metadataPatterns = [
  /^\.release-notes\/(?!schema\.json$)[a-z0-9][a-z0-9-]*\.json$/,
  /^\.github\/\.release-please-manifest\.json$/,
  /^docs\//,
  /^(?:README|CHANGELOG|CODE_OF_CONDUCT|CONTRIBUTING|SECURITY|SUPPORT)\.md$/,
  /^(?:LICENSE|NOTICE)$/,
  /^(?:THIRD_PARTY_NOTICES\.md|third_party_licenses\.json)$/,
  /^\.github\/(?:ISSUE_TEMPLATE|PULL_REQUEST_TEMPLATE)\//,
  /^\.github\/PULL_REQUEST_TEMPLATE\.md$/,
  /^\.github\/(?:CODEOWNERS|dependabot\.yml)$/,
  /^(?:\.sync|\.windsurf|\.vscode|archive)\//,
];

const rootDependencyPattern = /^(?:package\.json|package-lock\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|patches\/[^/]+\.patch)$/;

const devStartupPatterns = [
  /^(?:dev|down)\.sh$/,
  /^scripts\/down-shell\.test\.mjs$/,
  /^scripts\/db-preflight\.sh$/,
  /^(?:backend\/Dockerfile|frontend\/Dockerfile\.prod)$/,
  /^infra\/docker\/compose\/docker-compose(?:\.backend-expose)?\.yml$/,
  /^infra\/docker\/env\/examples\/docker\.postgres\.env\.example$/,
  rootDependencyPattern,
  /^\.npmrc$/,
  /^(?:backend|frontend|packages\/(?:shared|backend-host|frontend-host|plugin-sdk|plugin-runtime|enterprise-plugin-api))\/package\.json$/,
  /^\.github\/workflows\/(?:ci|ci-detect-reusable)\.yml$/,
  /^scripts\/(?:ci-change-classifier|ci-change-detection|evaluate-ci-needs|check-ci-aggregate-contract)(?:\.test)?\.mjs$/,
];

const identityRehearsalPatterns = [
  /^scripts\/run-ci-playwright\.sh$/,
  /^\.github\/workflows\/(?:identity-protocol-rehearsal|entra-id-rehearsal)\.yml$/,
  /^(?:backend|frontend|packages\/(?:backend-host|frontend-host|shared))\/.*(?:identity|sso|oidc|saml|ldap|login)/i,
  /^scripts\/.*(?:identity|sso|oidc|saml|ldap|keycloak)/i,
  /^test\/e2e\/.*(?:identity|sso|oidc|saml|ldap|login)/i,
  /^infra\/docker\/(?:keycloak|.*identity|.*sso)/i,
];

const deploymentEvidencePatterns = [
  /^\.github\/workflows\/access-governance-deployment-evidence\.yml$/,
  /^scripts\/(?:run-deployment-evidence-matrix|record-deployment-external-evidence|deployment-evidence-matrix)/,
  /^test\/authz\/deployment-evidence-matrix(?:\.schema)?\.json$/,
  /^(?:backend|frontend|packages\/(?:backend-host|frontend-host|shared))\/.*(?:authz|authorization|permission|identity|tenant|deployment)/i,
  /^infra\/(?:docker|kubernetes)\/.*(?:auth|identity|tenant|deploy)/i,
];

const oracleNativePatterns = [
  /^(?:package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|backend\/package\.json|packages\/(?:shared|backend-host)\/package\.json)$/,
  /^patches\/typeorm@[^/]+\.patch$/,
  /^packages\/shared\/src\/(?:config\/(?:database|index)\.ts|db\/(?:db-pool|data-source|run-migrations|oracle[^/]*|adapters\/index)\.ts|infrastructure\/persistence\/adapters\/(?:OracleAdapter|DatabaseAdapter|QueryHelpers|index)\.ts)$/,
  /^packages\/shared\/src\/(?:db|infrastructure\/persistence)\/migrations\//,
  /^packages\/shared\/src\/infrastructure\/persistence\/entities\//,
  /^backend\/(?:Dockerfile(?:\.prod|\.oracle-dev)?|install-oracle-instant-client\.sh|oracle-runtime-notices\.txt|__tests__\/shared\/db\/oracle-)/,
  /^infra\/docker\/(?:oracle\/|compose\/docker-compose\.oracle-nne)/,
  /^infra\/kubernetes\/(?:helm\/enterpriseglue-host\/|openshift\/kustomize\/components\/oracle-nne\/)/,
  /^scripts\/deploy-openshift\.sh$/,
  /^scripts\/(?:test-)?oracle-image-upload\.py$/,
  /^scripts\/(?:run-ci-identity-protocol-rehearsals|verify-oracle-session-encryption|oracle-native-encryption-contract|run-oracle-native-encryption|scan-oracle-image|complete-oracle-image-sbom)/,
  /^scripts\/(?:run-ci-playwright|check-rehearsal-chromium)\.sh$/,
  /^scripts\/run-local-(?:oidc|saml|ldap)-rehearsal-test\.sh$/,
  /^test\/e2e\/playwright\.config\.ts$/,
  /^test\/e2e\/utils\/identity-login\.ts$/,
  /^test\/e2e\/local-(?:ldap|oidc|saml)-rehearsal\.spec\.ts$/,
  /^test\/e2e\/local-oidc-(?:config|mapping)-authorization\.spec\.ts$/,
  /^\.github\/workflows\/oracle-(?:native-encryption-reusable|image-release)\.yml$/,
];

const classifiers = {
  frontend: [
    /^scripts\/browser-evidence-screenshot\.test\.mjs$/,
    /^frontend\/(?!Dockerfile)/,
    /^packages\/frontend-host\//,
    /^packages\/(?:shared|enterprise-plugin-api|plugin-manager)\//,
    /^test\/e2e\//,
    rootDependencyPattern,
    /^(?:eslint|tsconfig|vitest|vite)[^/]*\.(?:js|mjs|cjs|json|ts)$/,
  ],
  backend: [
    /^scripts\/release-api-inventory\.(?:json|mjs)$/,
    /^backend\/(?!Dockerfile)/,
    /^packages\/(?:backend-host|shared|enterprise-plugin-api|plugin-manager)\//,
    /^test\/(?:database|integration)\//,
    rootDependencyPattern,
    /^(?:eslint|tsconfig|vitest)[^/]*\.(?:js|mjs|cjs|json|ts)$/,
  ],
  persistence: [
    /^patches\/tedious@[^/]+\.patch$/,
    /^packages\/shared\/src\/(?:db|config|infrastructure\/persistence)\//,
    /^packages\/shared\/src\/schema-epoch-manifest\.json$/,
    /^infra\/kubernetes\/helm\/enterpriseglue-host\/files\/schema-epoch-manifest\.json$/,
    /^packages\/shared\/src\/services\/platform-admin\/(?:TenantService|TenantReleaseWorkAssignmentService)\.ts$/,
    /^backend\/src\/shared\/(?:db|config)\//,
    /^backend\/(?:__tests__\/shared\/db|test\/integration\/engine-tenancy-database)/,
    /^backend\/src\/modules\/.*(?:db|migration)/,
    /^backend\/.*migration/,
    /^test\/database\//,
    /^scripts\/test-compiled-migration-upgrades\.mjs$/,
    /^scripts\/(?:run-engine-tenancy-database-matrix|engine-tenancy-database-matrix|check-migration-identifiers|schema-epoch-manifest)/,
    /^\.github\/workflows\/engine-tenancy-database\.yml$/,
  ],
  engine_integration: [
    /^packages\/shared\/src\/(?:services\/bpmn-engine-client|schemas\/mission-control)\//,
    /^packages\/backend-host\/src\/modules\/mission-control\//,
    /^packages\/frontend-host\/src\/features\/mission-control\//,
    /^backend\/(?:__tests__|test)\/.*mission-control/,
    /^frontend\/__tests__\/.*mission-control/,
    /^test\/e2e\/(?:operaton|camunda7-container|mock-camunda|mission-control|smoke\/mission-control)/,
    /^scripts\/(?:run-operaton|write-operaton|run-camunda-native|write-camunda-native)/,
  ],
  authorization: [
    /^test\/e2e\/utils\/evidence-screenshot\.ts$/,
    /^scripts\/browser-evidence-screenshot\.test\.mjs$/,
    /^packages\/(?:backend-host|frontend-host|shared)\/src\/.*(?:auth|permission|tenan|identity|sso|group|role)/i,
    /^backend\/(?:__tests__|test)\/.*(?:auth|permission|tenan|identity|sso|group|role)/i,
    /^frontend\/__tests__\/.*(?:auth|permission|tenan|identity|sso|group|role)/i,
    /^test\/(?:authz|e2e\/.*(?:auth|permission|tenan|identity|sso|group|role))/i,
    /^scripts\/.*(?:authz|authorization|tenan|identity|sso|oidc|saml|ldap)/i,
    /^\.github\/workflows\/(?:authz-pr|identity-protocol-rehearsal|entra-id-rehearsal|engine-tenancy-database)\.yml$/,
  ],
  plugin_contract: [
    /^packages\/(?:enterprise-plugin-api|plugin-sdk|plugin-runtime|plugin-installer|plugin-manager|plugin-reference)\//,
    /^packages\/(?:backend-host|frontend-host)\/src\/(?:plugins|enterprise)\//,
    /^packages\/(?:backend-host|frontend-host)\/(?:examples|test)\//,
    /^scripts\/.*plugin-(?:api|boot|compose|consumer|installer|manager|platform|reference|runtime)/,
    /^test\/e2e\/plugin-platform/,
  ],
  plugin_packaging: [
    (path) => pluginPackageManifests.has(path),
    /^scripts\/(?:lib\/)?package-version-(?:authority|plan)(?:\.|$)/,
    /^scripts\/published-package-version-discipline\.test\.mjs$/,
    /^scripts\/(?:publish-(?:plugin|host)-package-set|verify-(?:plugin|host)-package-tarballs|package-tarball-contract|check-published-package-version-discipline|check-workspace-dependency-version-drift|enterpriseglue-distribution-lock)/,
    /^\.github\/workflows\/(?:plugin-package-release|publish-(?:backend-host|frontend-host|plugin-api|shared))\.yml$/,
    rootDependencyPattern,
  ],
  application_container: [
    /^patches\/[^/]+\.patch$/,
    /^(?:backend|frontend)\/Dockerfile(?:\.prod|\.oracle-dev)?$/,
    /^frontend\/nginx(?:\.conf|-entrypoint\.sh)$/,
    /^infra\/docker\//,
    /^scripts\/(?:build|test)-selfhost-operaton-kit\.py$/,
    /^scripts\/frontend-(?:runtime-config-deployment|upstream-tls)\.test\.mjs$/,
    /^scripts\/(?:smoke-images-local|e2e-smoke-postgres-images|run-trivy-image-scan|check-release-dockerfile-pins)/,
    /^\.github\/workflows\/(?:docker-images|docker-images-reusable|security-nightly|security-nightly-reusable)\.yml$/,
  ],
  toolchain_container: [
    /^packages\/(?:plugin-installer|plugin-manager)\/Dockerfile/,
    /^scripts\/.*(?:plugin-toolchain|plugin-platform-production-images|plugin-reference-image|paid-plugin-image-boundary)/,
    /^\.github\/workflows\/plugin-(?:toolchain-release|platform-(?:mysql|mssql|oracle|spanner))\.yml$/,
  ],
  helm: [
    /^infra\/kubernetes\/helm\//,
    /^scripts\/(?:helm-chart-archive|check-enterpriseglue-host-chart|check-plugin-platform-chart|check-host-chart-release-policy|plan-plugin-toolchain-charts|sync-host-chart-release-version)/,
    /^\.github\/workflows\/(?:host-chart-release|plugin-toolchain-release)\.yml$/,
  ],
  developer_workflow: [
    /^\.windsurf\/workflows\/(?:new-change|ship|release)\.md$/,
    /^plugins\/enterpriseglue-dev-workflows\//,
    /^scripts\/enterpriseglue-plugin/,
    /^docs\/development\/codex-workflow-plugin\.md$/,
  ],
  workflow_or_release: [
    /^scripts\/fixtures\/config-bundle-legacy-governance\.json$/,
    /^scripts\/(?:lib\/)?config-bundle(?:-diagnostics|-ci-contract)?(?:\.test)?\.mjs$/,
    /^docs\/reference\/configuration-bundle-diagnostics\.md$/,
    /^scripts\/(?:lib\/)?documentation-release-/,
    /^scripts\/request-documentation-update\.mjs$/,
    /^scripts\/frontend-dependency-boundary\.test\.mjs$/,
    /^scripts\/(?:lib\/)?release-publication-/,
    /^\.github\/(?:workflows|actions)\//,
    /^\.release-notes\/schema\.json$/,
    /^scripts\/(?:lib\/)?package-version-(?:authority|plan)(?:\.|$)/,
    /^scripts\/published-package-version-discipline\.test\.mjs$/,
    /^scripts\/(?:check-ci-aggregate-contract|ci-(?:change-classifier|change-detection|observability)|dedupe-release-changelog|engine-compatibility-workflow|published-package-workflow|security-workflow-contract|evaluate-ci-needs|(?:pr-)?release-|run-release-|prepare-release-|fetch-release-candidate|publish-(?:plugin|host)-package-set|verify-(?:plugin|host)-package-tarballs|package-tarball-contract|check-(?:release|plugin-package-release|plugin-toolchain-release|host-chart-release|published-package-version-discipline|workspace-dependency-version-drift)|plan-plugin-toolchain-charts|helm-chart-archive)/,
    /^docs\/runbooks\/release-artifact-promotion\.md$/,
    /^docs\/development\/(?:ci-and-release-routing|release-notes-process)\.md$/,
  ],
  native_tenancy: [
    /^packages\/backend-host\/src\/plugins\/pluginRuntime\.(?:ts|test\.ts)$/,
    /^packages\/frontend-host\/proxy-routes\.json$/,
    /^frontend\/vite\.config\.ts$/,
    /^infra\/cdn\/plugin-routing\//,
    /^packages\/frontend-host\/src\/(?:contexts\/AuthContext\.tsx|plugins\/nativePluginRuntime\.(?:tsx|test\.tsx)|utils\/(?:invitationRoute|httpInterceptor)\.ts)$/,
    /^frontend\/__tests__\/src\/utils\/httpInterceptor\.test\.ts$/,
    /^frontend\/__tests__\/src\/contexts\/AuthContext\.test\.tsx$/,
    /^infra\/docker\/compose\/docker-compose\.keycloak-tls\.yml$/,
    /^frontend\/nginx\.conf$/,
    /^infra\/docker\/keycloak\/local-tls-frontend\.nginx\.conf$/,
    /^packages\/shared\/src\/(?:services\/(?:AuthSessionService|invitations|platform-admin\/(?:IdentityProviderProvisioningService|ProjectMemberService|EngineService|project-member-role-assignments|legacy-project-role-assignments|permissions))|middleware\/auth|utils\/jwt|infrastructure\/persistence\/entities\/(?:RefreshToken|User|IdentityProvider|Invitation))\.ts$/,
    /^packages\/backend-host\/src\/modules\/(?:auth\/routes\/(?:refresh|logout|identity-oidc|onboarding|sso-state)|tenancy\/routes\/tenants|invitations\/routes\/invitations)\.ts$/,
    /^packages\/shared\/src\/schemas\/platform-admin\/invitation\.ts$/,
    /^(?:packages\/frontend-host\/src\/pages|frontend\/__tests__\/src\/pages)\/AcceptInvite\.(?:tsx|test\.tsx)$/,
    /^backend\/(?:__tests__|test)\/.*(?:authSessionLineage|sessionRevocationRace|pooledIdentityLinking|pooledInvitationEnrollment)\.test\.ts$/,
    /^packages\/(?:backend-host|frontend-host|shared)\/src\/.*(?:native-tenan|tenant-(?:database|discovery|login)|pooled-tenan)/i,
    /^backend\/(?:__tests__|test)\/.*(?:nativeTenan|pooled-tenan|tenant-database)/i,
    /^frontend\/__tests__\/.*(?:NativeTenant|pooled-tenan|tenant.*Login)/i,
    /^test\/e2e\/pooled-tenancy/,
    /^infra\/(?:database\/managed-shard-bootstrap-manifest\.json|docker\/managed-shard-bootstrap\/)/,
    /^scripts\/(?:run-native-tenancy|native-tenancy-postgres-runner|run-pooled-tenancy|pooled-tenancy-evidence|saas-upgrade-restore-rollback|managed-shard-bootstrap|run-managed-shard-bootstrap)/,
    /^scripts\/run-ci-playwright\.sh$/,
  ],
  adapter_backstop: [
    /^test\/e2e\/(?:operaton|camunda7-container)/,
    /^scripts\/(?:run-operaton|run-camunda-native|write-camunda-native)/,
    /^packages\/shared\/src\/(?:services\/bpmn-engine-client|schemas\/platform-admin\/(?:engine-backstop|camunda-native-grants))/,
    /^packages\/(?:backend-host|frontend-host)\/src\/.*(?:engineBackstop|EngineBackstop|camunda-native)/,
    /^backend\/(?:__tests__|test)\/.*(?:engineBackstop|EngineBackstop|bpmn-engine-client|camunda-native)/,
  ],
};

function normalizePath(value) {
  const path = String(value || '').trim().replaceAll('\\', '/').replace(/^\.\//, '');
  assert.ok(path && !path.startsWith('/') && !path.split('/').includes('..'), `invalid changed path: ${value}`);
  return path;
}

function matches(path, patterns) {
  return patterns.some((pattern) => (
    typeof pattern === 'function' ? pattern(path) : pattern.test(path)
  ));
}

function fullClassification({ enablePluginPackage }) {
  const result = Object.fromEntries(
    booleanOutputs.map((key) => [key, key === 'metadata_only' ? false : true]),
  );
  return {
    ...result,
    // The focused frontend lane is an alternative to the aggregate application
    // suite. A forced full run already includes those tests through run_tests.
    run_frontend_tests: false,
    run_plugin_package: enablePluginPackage,
    test_databases: ['postgres', 'oracle'],
    changed_files_count: 'all',
    selected_classes: ['full'],
  };
}

export function classifyChangedFiles(rawPaths, {
  enablePluginPackage = true,
  securityScanOnSmokeOnly = true,
  forceFull = false,
} = {}) {
  assert.ok(Array.isArray(rawPaths), 'changed files must be an array');
  if (forceFull) return fullClassification({ enablePluginPackage });

  const paths = [...new Set(rawPaths.filter((value) => String(value || '').trim()).map(normalizePath))].sort();
  const raw = {};
  for (const [name, patterns] of Object.entries(classifiers)) {
    raw[name] = paths.some((path) => matches(path, patterns));
  }

  const metadataOnly = paths.length > 0 && paths.every((path) => matches(path, metadataPatterns));
  const known = (path) => matches(path, metadataPatterns)
    || Object.values(classifiers).some((patterns) => matches(path, patterns))
    || matches(path, devStartupPatterns)
    || matches(path, identityRehearsalPatterns)
    || matches(path, deploymentEvidencePatterns)
    || matches(path, oracleNativePatterns);
  const unknownHighRisk = paths.some((path) => !known(path));
  const runTests = raw.backend || raw.frontend || raw.persistence || raw.engine_integration
    || raw.authorization || unknownHighRisk;
  const runFrontendTests = raw.frontend && !(
    raw.backend || raw.persistence || raw.engine_integration || raw.authorization || unknownHighRisk
  );
  const runPostgres = runTests && !runFrontendTests;
  const runOracle = raw.persistence || unknownHighRisk;
  const runCiImages = raw.application_container || unknownHighRisk;
  const runSmoke = runCiImages;
  const runDocumentationGuard = paths.some((path) => path.startsWith('docs/') || /\.md$/i.test(path));
  const runPluginChecks = raw.plugin_contract || unknownHighRisk;
  const runPluginPackage = enablePluginPackage && (raw.plugin_packaging || raw.plugin_contract || unknownHighRisk);
  const runPluginImages = raw.toolchain_container || raw.plugin_contract || unknownHighRisk;
  const runPackageDiscipline = raw.plugin_packaging || unknownHighRisk
    || paths.some((path) => publishedPackageForChangedPath(packageVersionAuthority, path));
  const runComposeRender = raw.application_container || raw.helm || unknownHighRisk;
  const runDevStartup = paths.some((path) => matches(path, devStartupPatterns)) || unknownHighRisk;
  const runSecurityScan = securityScanOnSmokeOnly ? runCiImages : (runCiImages || raw.toolchain_container);
  const runReleaseReadiness = raw.workflow_or_release || raw.plugin_packaging || raw.toolchain_container
    || raw.helm || raw.application_container || unknownHighRisk;
  const runDatabaseMatrix = raw.persistence || unknownHighRisk;
  const runIdentityRehearsal = paths.some((path) => matches(path, identityRehearsalPatterns)) || unknownHighRisk;
  const runDeploymentEvidence = paths.some((path) => matches(path, deploymentEvidencePatterns)) || unknownHighRisk;

  const result = {
    metadata_only: metadataOnly,
    frontend: raw.frontend,
    backend: raw.backend,
    persistence: raw.persistence,
    engine_integration: raw.engine_integration,
    authorization: raw.authorization,
    plugin_contract: raw.plugin_contract,
    plugin_packaging: raw.plugin_packaging,
    application_container: raw.application_container,
    toolchain_container: raw.toolchain_container,
    helm: raw.helm,
    workflow_or_release: raw.workflow_or_release,
    unknown_high_risk: unknownHighRisk,
    run_frontend_tests: runFrontendTests,
    run_tests: runTests && !runFrontendTests,
    run_postgres: runPostgres,
    run_oracle: runOracle,
    run_oracle_nne: paths.some((path) => matches(path, oracleNativePatterns)) || unknownHighRisk,
    run_smoke: runSmoke,
    run_documentation_guard: runDocumentationGuard,
    run_boundary_guards: paths.length > 0 && !metadataOnly,
    run_plugin_checks: runPluginChecks,
    run_plugin_package: runPluginPackage,
    run_plugin_images: runPluginImages,
    run_package_discipline: runPackageDiscipline,
    run_compose_render: runComposeRender,
    run_dev_startup: runDevStartup,
    run_ci_images: runCiImages,
    run_security_scan: runSecurityScan,
    run_smoke_exposed: runCiImages,
    run_native_tenancy: raw.native_tenancy || unknownHighRisk,
    run_release_readiness: runReleaseReadiness,
    run_adapter_backstop: raw.adapter_backstop || unknownHighRisk,
    run_engine_browser: raw.engine_integration || raw.persistence || unknownHighRisk,
    run_database_matrix: runDatabaseMatrix,
    run_identity_rehearsal: runIdentityRehearsal,
    run_deployment_evidence: runDeploymentEvidence,
    test_databases: runOracle ? ['postgres', 'oracle'] : ['postgres'],
    changed_files_count: String(paths.length),
    selected_classes: [
      metadataOnly ? 'metadata_only' : null,
      ...Object.keys(classifiers).filter((name) => raw[name]),
      unknownHighRisk ? 'unknown_high_risk' : null,
    ].filter(Boolean),
  };

  for (const key of booleanOutputs) assert.equal(typeof result[key], 'boolean', `missing boolean output: ${key}`);
  return result;
}

export function renderClassifierSummary(result) {
  const enabledLanes = booleanOutputs.filter((key) => key.startsWith('run_') && result[key]);
  return [
    '## CI change classification',
    '',
    `- Changed files: ${result.changed_files_count}`,
    `- Classes: ${result.selected_classes.join(', ') || 'none'}`,
    `- Selected lanes: ${enabledLanes.join(', ') || 'policy/preflight only'}`,
    `- Database matrix: ${result.test_databases.join(', ')}`,
    '',
  ].join('\n');
}

function parseArguments(argv) {
  const options = { enablePluginPackage: true, securityScanOnSmokeOnly: true, forceFull: false };
  let changedFilesPath = '';
  let githubOutput = '';
  let summaryPath = '';
  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index];
    if (value === '--changed-files') changedFilesPath = argv[++index] || '';
    else if (value === '--github-output') githubOutput = argv[++index] || '';
    else if (value === '--summary') summaryPath = argv[++index] || '';
    else if (value === '--full') options.forceFull = true;
    else if (value === '--disable-plugin-package') options.enablePluginPackage = false;
    else if (value === '--security-on-container-or-toolchain') options.securityScanOnSmokeOnly = false;
    else throw new Error(`unknown argument: ${value}`);
  }
  return { changedFilesPath, githubOutput, summaryPath, options };
}

function main() {
  const { changedFilesPath, githubOutput, summaryPath, options } = parseArguments(process.argv.slice(2));
  assert.ok(options.forceFull || changedFilesPath, '--changed-files or --full is required');
  const paths = changedFilesPath
    ? readFileSync(changedFilesPath, 'utf8').split(/\r?\n/).filter(Boolean)
    : [];
  const result = classifyChangedFiles(paths, options);
  if (githubOutput) {
    const lines = [
      ...booleanOutputs.map((key) => `${key}=${result[key]}`),
      `test_databases=${JSON.stringify(result.test_databases)}`,
      `changed_files_count=${result.changed_files_count}`,
      `selection_summary=${JSON.stringify(result.selected_classes)}`,
    ];
    appendFileSync(githubOutput, `${lines.join('\n')}\n`);
  }
  if (summaryPath) appendFileSync(summaryPath, renderClassifierSummary(result));
  process.stdout.write(`${JSON.stringify(result)}\n`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
