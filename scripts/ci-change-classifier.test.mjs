import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { classifyChangedFiles, renderClassifierSummary } from './ci-change-classifier.mjs';

test('the release API inventory and generator must pass the backend OpenAPI parity test', () => {
  for (const file of ['scripts/release-api-inventory.json', 'scripts/release-api-inventory.mjs']) {
    const result = classifyChangedFiles([file]);
    assert.equal(result.run_tests, true);
    assert.equal(result.workflow_or_release, true);
  }
  assert.equal(classifyChangedFiles(['scripts/release-api-inventory.test.mjs']).run_tests, false);
});

test('release-note and ordinary documentation changes use the policy-only fast path', () => {
  const result = classifyChangedFiles([
    '.release-notes/example-fix.json',
    'docs/how-to/example.md',
    'README.md',
  ]);

  assert.equal(result.metadata_only, true);
  assert.equal(result.run_tests, false);
  assert.equal(result.run_postgres, false);
  assert.equal(result.run_ci_images, false);
  assert.equal(result.run_dev_startup, false);
  assert.equal(result.run_documentation_guard, true);
  assert.equal(result.run_boundary_guards, false);
  assert.equal(result.run_plugin_checks, false);
  assert.equal(result.run_release_readiness, false);
  assert.deepEqual(result.selected_classes, ['metadata_only']);
});

test('generated Release Please delta stays off unrelated heavyweight lanes', () => {
  const result = classifyChangedFiles([
    '.github/.release-please-manifest.json',
    'CHANGELOG.md',
    'docs/releases/v0.20.5.md',
    'infra/kubernetes/helm/enterpriseglue-host/Chart.yaml',
  ]);

  assert.equal(result.metadata_only, false);
  assert.equal(result.helm, true);
  assert.equal(result.unknown_high_risk, false);
  assert.equal(result.run_documentation_guard, true);
  assert.equal(result.run_boundary_guards, true);
  assert.equal(result.run_compose_render, true);
  assert.equal(result.run_dev_startup, false);
  assert.equal(result.run_release_readiness, true);
  for (const lane of [
    'run_tests',
    'run_postgres',
    'run_oracle',
    'run_ci_images',
    'run_plugin_checks',
    'run_plugin_images',
    'run_package_discipline',
    'run_native_tenancy',
    'run_adapter_backstop',
    'run_engine_browser',
    'run_database_matrix',
    'run_identity_rehearsal',
    'run_deployment_evidence',
  ]) {
    assert.equal(result[lane], false, `${lane} must stay off for the generated release delta`);
  }
});

test('release workflow changes run release readiness without unrelated application suites', () => {
  const result = classifyChangedFiles([
    '.github/workflows/release-candidate-stage.yml',
    '.release-notes/release-workflow-fix.json',
  ]);

  assert.equal(result.workflow_or_release, true);
  assert.equal(result.run_release_readiness, true);
  assert.equal(result.run_tests, false);
  assert.equal(result.run_postgres, false);
  assert.equal(result.run_ci_images, false);
  assert.equal(result.run_plugin_checks, false);
});

test('browser dependency boundary contracts select CI controls and preserve dependency-change acceptance', () => {
  const path = 'scripts/frontend-dependency-boundary.test.mjs';
  const focused = classifyChangedFiles([path]);
  assert.equal(focused.workflow_or_release, true);
  assert.equal(focused.run_release_readiness, true);
  assert.equal(focused.unknown_high_risk, false);
  for (const lane of ['run_tests', 'run_postgres', 'run_oracle', 'run_database_matrix',
    'run_ci_images', 'run_plugin_images', 'run_native_tenancy', 'run_identity_rehearsal', 'run_deployment_evidence']) {
    assert.equal(focused[lane], false, lane);
  }
  const dependencyChange = ['package.json', 'pnpm-lock.yaml', 'packages/shared/package.json', 'backend/Dockerfile.prod',
    'backend/__tests__/shared/db/spannerDependencySecurity.test.ts'];
  const before = classifyChangedFiles(dependencyChange);
  const after = classifyChangedFiles([...dependencyChange, path]);
  for (const lane of ['run_tests', 'run_postgres', 'run_oracle', 'run_oracle_nne', 'run_database_matrix',
    'run_ci_images', 'run_security_scan', 'run_smoke', 'run_smoke_exposed', 'run_engine_browser', 'run_package_discipline']) {
    assert.equal(before[lane], true, lane);
    assert.equal(after[lane], true, lane);
  }
  assert.equal(classifyChangedFiles(['scripts/unclassified-dependency-boundary-helper.mjs']).unknown_high_risk, true);
});

test('candidate artifact helpers select release readiness without application or database fan-out', () => {
  for (const path of ['scripts/release-candidate-artifacts.sh', 'scripts/release-chart-preflight.sh', 'scripts/release-candidate-sign.sh', 'scripts/release-candidate-workflow.test.mjs']) {
    const result = classifyChangedFiles([path]);
    assert.equal(result.workflow_or_release, true);
    assert.equal(result.unknown_high_risk, false);
    assert.equal(result.run_release_readiness, true);
    assert.equal(result.run_tests, false);
    assert.equal(result.run_postgres, false);
    assert.equal(result.run_database_matrix, false);
    assert.equal(result.run_ci_images, false);
  }
  assert.equal(classifyChangedFiles(['scripts/unclassified-new-helper.sh']).unknown_high_risk, true);
  assert.equal(classifyChangedFiles(['.release-notes/candidate-chart-identity.json']).run_release_readiness, false);
});

test('observability reporting selects existing CI controls without application/database/image fan-out', () => {
  for (const path of ['scripts/ci-observability.mjs', 'scripts/ci-observability.test.mjs',
    '.github/workflows/ci-cost-report.yml', 'docs/development/ci-and-release-routing.md']) {
    const result = classifyChangedFiles([path]);
    assert.equal(result.workflow_or_release, true);
    assert.equal(result.unknown_high_risk, false);
    assert.equal(result.run_release_readiness, true);
    for (const lane of ['run_tests', 'run_postgres', 'run_oracle', 'run_database_matrix',
      'run_engine_browser', 'run_ci_images', 'run_plugin_images']) assert.equal(result[lane], false, `${path}: ${lane}`);
  }
  assert.equal(classifyChangedFiles(['scripts/unclassified-observability-helper.mjs']).unknown_high_risk, true);
});

test('release publication policy and legacy skill entrypoints select their maintained lanes', () => {
  for (const path of ['scripts/release-publication-approval.mjs', 'scripts/lib/release-publication-policy.mjs', 'scripts/release-publication-policy.test.mjs', 'scripts/release-batch-integration.test.mjs', 'scripts/release-publication-canary.mjs', 'scripts/release-publication-canary.test.mjs', 'scripts/lib/release-publication-canary-fixture.mjs',
    'scripts/lib/release-publication-record.mjs','scripts/lib/release-publication-observation.mjs','scripts/lib/release-publication-security.mjs',
    'scripts/lib/release-publication-oracle.mjs',
    'scripts/release-publication-observe.mjs','scripts/release-publication-record.mjs','scripts/release-publication-record-store.sh',
    'scripts/release-publication-security.sh','scripts/release-publication-labels.mjs','scripts/release-publication-ledger-canary.mjs',
    'scripts/release-publication-signature-recovery.mjs','scripts/release-publication-registry.mjs',
    'scripts/release-publication-toolchain-receipt.mjs',
    '.github/workflows/release-publication-reconcile.yml']) {
    const result = classifyChangedFiles([path]);
    assert.equal(result.workflow_or_release, true);
    assert.equal(result.unknown_high_risk, false);
    assert.equal(result.run_release_readiness, true);
    assert.equal(result.run_tests, false);
    assert.equal(result.run_postgres, false);
  }
  for (const command of ['new-change', 'ship', 'release']) {
    const result = classifyChangedFiles([`.windsurf/workflows/${command}.md`]);
    assert.ok(result.selected_classes.includes('developer_workflow'));
    assert.equal(result.unknown_high_risk, false);
    assert.equal(result.run_tests, false);
  }
  assert.equal(classifyChangedFiles(['scripts/lib/unclassified-publication-helper.mjs']).unknown_high_risk, true);
});

test('release hardening helpers do not fan out into unrelated heavyweight matrices', () => {
  const result = classifyChangedFiles([
    '.github/workflows/engine-compatibility.yml',
    '.github/workflows/host-package-release.yml',
    'scripts/dedupe-release-changelog.mjs',
    'scripts/dedupe-release-changelog.test.mjs',
    'scripts/engine-compatibility-workflow.test.mjs',
    'scripts/package-tarball-contract.mjs',
    'scripts/published-package-workflow.test.mjs',
    'scripts/verify-host-package-tarballs.test.mjs',
  ]);

  assert.equal(result.workflow_or_release, true);
  assert.equal(result.unknown_high_risk, false);
  assert.equal(result.run_release_readiness, true);
  assert.equal(result.run_database_matrix, false);
  assert.equal(result.run_identity_rehearsal, false);
  assert.equal(result.run_deployment_evidence, false);
  assert.equal(result.run_native_tenancy, false);
  assert.equal(result.run_ci_images, false);
});

test('classifier contract tests stay on the workflow verification path', () => {
  const result = classifyChangedFiles([
    'scripts/ci-change-detection.test.mjs',
    'scripts/pr-release-label-workflows.test.mjs',
  ]);

  assert.equal(result.workflow_or_release, true);
  assert.equal(result.unknown_high_risk, false);
  assert.equal(result.run_release_readiness, true);
  assert.equal(result.run_ci_images, false);
  assert.equal(result.run_plugin_images, false);
});

test('developer workflow plugin source uses its contract-only fast path', () => {
  const result = classifyChangedFiles([
    'plugins/enterpriseglue-dev-workflows/.codex-plugin/plugin.json',
    'plugins/enterpriseglue-dev-workflows/skills/enterpriseglue-release/SKILL.md',
    'scripts/enterpriseglue-plugin.test.mjs',
  ]);

  assert.equal(result.workflow_or_release, false);
  assert.equal(result.unknown_high_risk, false);
  assert.equal(result.run_release_readiness, false);
  assert.deepEqual(result.selected_classes, ['developer_workflow']);
  assert.equal(result.run_tests, false);
  assert.equal(result.run_postgres, false);
  assert.equal(result.run_oracle, false);
  assert.equal(result.run_ci_images, false);
  assert.equal(result.run_plugin_images, false);
  assert.equal(result.run_native_tenancy, false);
  assert.equal(result.run_adapter_backstop, false);
  assert.equal(result.run_database_matrix, false);
  assert.equal(result.run_identity_rehearsal, false);
  assert.equal(result.run_deployment_evidence, false);
});

test('release fragments without documentation stay on the policy-only path', () => {
  const result = classifyChangedFiles(['.release-notes/example-fix.json']);

  assert.equal(result.metadata_only, true);
  assert.equal(result.run_documentation_guard, false);
  assert.equal(result.run_boundary_guards, false);
});

test('root package scripts do not select unrelated database, identity, or deployment matrices', () => {
  const result = classifyChangedFiles(['package.json']);

  assert.equal(result.run_dev_startup, true);
  assert.equal(result.run_database_matrix, false);
  assert.equal(result.run_identity_rehearsal, false);
  assert.equal(result.run_deployment_evidence, false);
});

test('developer startup changes select one cold-start lane without unrelated application matrices', () => {
  for (const path of [
    'dev.sh',
    'scripts/db-preflight.sh',
    'backend/Dockerfile',
    'frontend/Dockerfile.prod',
    'infra/docker/compose/docker-compose.yml',
    'infra/docker/compose/docker-compose.backend-expose.yml',
    'infra/docker/env/examples/docker.postgres.env.example',
    'package.json',
    'pnpm-lock.yaml',
    '.npmrc',
    'backend/package.json',
    'packages/shared/package.json',
    '.github/workflows/ci.yml',
    '.github/workflows/ci-detect-reusable.yml',
    'scripts/ci-change-classifier.mjs',
  ]) {
    assert.equal(classifyChangedFiles([path]).run_dev_startup, true, path);
  }

  const script = classifyChangedFiles(['dev.sh']);
  assert.equal(script.unknown_high_risk, false);
  assert.equal(script.run_tests, false);
  assert.equal(script.run_oracle, false);
  assert.equal(script.run_database_matrix, false);

  for (const path of ['docs/how-to/getting-started-docker.md', '.release-notes/other-fix.json', 'packages/frontend-host/src/App.tsx']) {
    assert.equal(classifyChangedFiles([path]).run_dev_startup, false, path);
  }
});

test('independent heavy workflows select only their owning change surfaces', () => {
  const database = classifyChangedFiles([
    'packages/shared/src/infrastructure/persistence/transformers/BigIntNumberTransformer.ts',
  ]);
  assert.equal(database.run_database_matrix, true);
  assert.equal(database.run_identity_rehearsal, false);

  const identity = classifyChangedFiles(['test/e2e/local-saml-rehearsal.spec.ts']);
  assert.equal(identity.run_identity_rehearsal, true);
  assert.equal(identity.run_database_matrix, false);

  const deployment = classifyChangedFiles(['scripts/run-deployment-evidence-matrix.mjs']);
  assert.equal(deployment.run_deployment_evidence, true);
  assert.equal(deployment.run_identity_rehearsal, false);
});

test('managed-shard bootstrap changes select the focused PostgreSQL tenancy and image lanes', () => {
  for (const path of [
    'infra/database/managed-shard-bootstrap-manifest.json',
    'infra/docker/managed-shard-bootstrap/Dockerfile',
    'scripts/managed-shard-bootstrap.mjs',
    'scripts/run-managed-shard-bootstrap-postgres.sh',
  ]) {
    const result = classifyChangedFiles([path]);
    assert.equal(result.run_native_tenancy, true, path);
    assert.deepEqual(result.test_databases, ['postgres'], path);
    assert.equal(result.run_oracle, false, path);
    if (path.includes('infra/docker/')) assert.equal(result.run_ci_images, true, path);
  }
});

test('tenant activation and lifecycle services select database qualification without broad service fan-out', () => {
  for (const name of ['TenantService', 'TenantReleaseWorkAssignmentService']) {
    const result = classifyChangedFiles([`packages/shared/src/services/platform-admin/${name}.ts`]);
    assert.equal(result.run_database_matrix, true);
    assert.equal(result.run_tests, true);
  }
  const unrelated = classifyChangedFiles(['packages/shared/src/services/platform-admin/EmailService.ts']);
  assert.equal(unrelated.run_database_matrix, false);
});

test('frontend source changes select application tests but not Oracle or image builds', () => {
  const result = classifyChangedFiles([
    'packages/frontend-host/src/features/mission-control/engines/EnginesPage.tsx',
  ]);

  assert.equal(result.frontend, true);
  assert.equal(result.engine_integration, true);
  assert.equal(result.run_tests, true);
  assert.equal(result.run_postgres, true);
  assert.equal(result.run_oracle, false);
  assert.equal(result.run_ci_images, false);
  assert.equal(result.run_frontend_tests, false);
  assert.equal(result.run_engine_browser, true);
  assert.equal(result.run_package_discipline, true);
});

test('frontend-only shell changes use the focused frontend lane without a database', () => {
  const result = classifyChangedFiles([
    '.release-notes/platform-admin-notification-context.json',
    'frontend/__tests__/src/components/EngineSelector.test.tsx',
    'frontend/__tests__/src/features/shared/components/LayoutWithProSidebar.notifications.test.tsx',
    'packages/frontend-host/package.json',
    'packages/frontend-host/src/components/EngineSelector.tsx',
    'packages/frontend-host/src/features/shared/components/LayoutWithProSidebar.tsx',
  ]);

  assert.equal(result.frontend, true);
  assert.equal(result.backend, false);
  assert.equal(result.persistence, false);
  assert.equal(result.engine_integration, false);
  assert.equal(result.authorization, false);
  assert.equal(result.run_frontend_tests, true);
  assert.equal(result.run_tests, false);
  assert.equal(result.run_postgres, false);
  assert.equal(result.run_oracle, false);
  assert.equal(result.run_engine_browser, false);
  assert.equal(result.run_package_discipline, true);
});

test('frontend bundle delivery changes retain focused acceptance and execute the real budgeted build', () => {
  const result = classifyChangedFiles([
    '.github/workflows/ci.yml',
    '.release-notes/signup-bundle-performance.json',
    'frontend/__tests__/build/frontend-performance.test.ts',
    'frontend/build/bundle-budget.mjs',
    'frontend/build/manual-chunks.mjs',
    'frontend/package.json',
    'frontend/vite.config.ts',
  ]);

  assert.equal(result.frontend, true);
  assert.equal(result.workflow_or_release, true);
  assert.equal(result.run_native_tenancy, true);
  assert.equal(result.unknown_high_risk, false);
  assert.equal(result.run_frontend_tests, true);
  assert.equal(result.run_release_readiness, true);
  for (const lane of [
    'run_tests',
    'run_postgres',
    'run_oracle',
    'run_ci_images',
    'run_database_matrix',
    'run_engine_browser',
  ]) {
    assert.equal(result[lane], false, `${lane} must stay off for frontend delivery performance`);
  }

  const workflow = readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8');
  assert.match(workflow, /- name: Build frontend and enforce public bundle budgets[\s\S]*?pnpm --filter frontend-host run build[\s\S]*?pnpm --filter webmodeler-frontend run build/);
});

test('frontend proxy configuration and contract checks select the application image lane', () => {
  for (const path of [
    'frontend/nginx.conf',
    'frontend/nginx-entrypoint.sh',
    'scripts/frontend-upstream-tls.test.mjs',
    'scripts/frontend-runtime-config-deployment.test.mjs',
  ]) {
    const result = classifyChangedFiles([path]);
    assert.equal(result.unknown_high_risk, false, path);
    assert.equal(result.run_ci_images, true, path);
    assert.equal(result.run_database_matrix, false, path);
  }
  const notes = classifyChangedFiles(['.release-notes/frontend-upstream-tls.json']);
  assert.equal(notes.run_ci_images, false);
});

test('diagram-readiness release fixes select focused UI, engine-browser, and image contracts', () => {
  const result = classifyChangedFiles([
    'packages/frontend-host/src/features/mission-control/process-instance-detail/ProcessInstanceDetailPage.tsx',
    'frontend/__tests__/src/features/mission-control/process-instance-detail/components/ExecutionTrailPanel.test.tsx',
    '.github/workflows/release-candidate-stage.yml',
    '.github/workflows/docker-images.yml',
    'scripts/release-candidate-workflow.test.mjs',
    'scripts/security-workflow-contract.test.mjs',
    '.release-notes/diagram-import-readiness.json',
  ]);

  assert.equal(result.frontend, true);
  assert.equal(result.engine_integration, true);
  assert.equal(result.application_container, true);
  assert.equal(result.workflow_or_release, true);
  assert.equal(result.run_tests, true);
  assert.equal(result.run_postgres, true);
  assert.equal(result.run_engine_browser, true);
  assert.equal(result.run_ci_images, true);
  assert.equal(result.run_release_readiness, true);
  assert.equal(result.run_oracle, false);
  assert.equal(result.run_database_matrix, false);
  assert.equal(result.unknown_high_risk, false);
});

test('published package source changes require same-PR package version discipline', () => {
  for (const path of [
    'packages/shared/src/db/bootstrap.ts',
    'packages/backend-host/src/modules/auth/service.ts',
    'packages/frontend-host/src/enterprise/extensionRouteAuthz.tsx',
    'packages/enterprise-plugin-api/src/index.ts',
    'packages/plugin-sdk/src/platform.ts',
    'packages/plugin-runtime/src/index.ts',
    'packages/plugin-installer/src/cli.ts',
    'packages/plugin-manager/src/index.ts',
  ]) {
    assert.equal(
      classifyChangedFiles([path]).run_package_discipline,
      true,
      `${path} must select package version discipline`
    );
  }
});

test('package version authority changes select packaging and release contracts without application fan-out', () => {
  for (const path of [
    'scripts/package-version-authority.json',
    'scripts/package-version-plan.mjs',
    'scripts/package-version-plan.test.mjs',
    'scripts/lib/package-version-authority.mjs',
  ]) {
    const result = classifyChangedFiles([path]);
    assert.equal(result.plugin_packaging, true, path);
    assert.equal(result.workflow_or_release, true, path);
    assert.equal(result.unknown_high_risk, false, path);
    assert.equal(result.run_package_discipline, true, path);
    assert.equal(result.run_plugin_package, true, path);
    assert.equal(result.run_release_readiness, true, path);
    assert.equal(result.run_tests, false, path);
    assert.equal(result.run_postgres, false, path);
    assert.equal(result.run_ci_images, false, path);
  }
});

test('the complete package-authority change stays off unrelated application matrices', () => {
  const result = classifyChangedFiles([
    '.release-notes/package-version-authority.json',
    'docs/development/ci-and-release-routing.md',
    'docs/development/release-notes-process.md',
    'scripts/check-plugin-package-release-policy.mjs',
    'scripts/check-published-package-version-discipline.sh',
    'scripts/ci-change-classifier.mjs',
    'scripts/ci-change-classifier.test.mjs',
    'scripts/lib/package-version-authority.mjs',
    'scripts/package-version-authority.json',
    'scripts/package-version-plan.mjs',
    'scripts/package-version-plan.test.mjs',
    'scripts/publish-host-package-set.mjs',
    'scripts/publish-plugin-package-set.mjs',
    'scripts/published-package-version-discipline.test.mjs',
    'scripts/release-notes.mjs',
  ]);

  assert.equal(result.unknown_high_risk, false);
  assert.equal(result.plugin_packaging, true);
  assert.equal(result.workflow_or_release, true);
  assert.equal(result.run_package_discipline, true);
  assert.equal(result.run_plugin_package, true);
  assert.equal(result.run_release_readiness, true);
  assert.equal(result.run_documentation_guard, true);
  assert.equal(result.run_tests, false);
  assert.equal(result.run_postgres, false);
  assert.equal(result.run_oracle, false);
  assert.equal(result.run_ci_images, false);
  assert.equal(result.run_plugin_images, false);
  assert.equal(result.run_database_matrix, false);
});

test('TypeORM persistence changes select both database adapters and engine regressions', () => {
  const result = classifyChangedFiles([
    'packages/shared/src/infrastructure/persistence/transformers/BigIntNumberTransformer.ts',
  ]);

  assert.equal(result.persistence, true);
  assert.equal(result.run_tests, true);
  assert.equal(result.run_postgres, true);
  assert.equal(result.run_oracle, true);
  assert.equal(result.run_engine_browser, true);
  assert.deepEqual(result.test_databases, ['postgres', 'oracle']);
});

test('schema-epoch manifest surfaces select database qualification before release staging', () => {
  for (const path of [
    'packages/shared/src/schema-epoch-manifest.json',
    'infra/kubernetes/helm/enterpriseglue-host/files/schema-epoch-manifest.json',
    'scripts/schema-epoch-manifest.mjs',
    'scripts/schema-epoch-manifest.test.mjs',
  ]) {
    const result = classifyChangedFiles([path]);
    assert.equal(result.persistence, true, path);
    assert.equal(result.run_database_matrix, true, path);
  }
});

test('plugin contracts select compatibility, packaging, and plugin image lanes only', () => {
  const result = classifyChangedFiles([
    'packages/plugin-sdk/src/platform.ts',
    'packages/plugin-sdk/package.json',
  ]);

  assert.equal(result.plugin_contract, true);
  assert.equal(result.plugin_packaging, true);
  assert.equal(result.run_plugin_checks, true);
  assert.equal(result.run_plugin_package, true);
  assert.equal(result.run_plugin_images, true);
  assert.equal(result.run_package_discipline, true);
  assert.equal(result.run_ci_images, false);
});

test('application Dockerfiles select cached image, smoke, security, and release lanes', () => {
  const result = classifyChangedFiles(['backend/Dockerfile.prod']);

  assert.equal(result.application_container, true);
  assert.equal(result.backend, false);
  assert.equal(result.run_tests, false);
  assert.equal(result.run_ci_images, true);
  assert.equal(result.run_smoke, true);
  assert.equal(result.run_security_scan, true);
  assert.equal(result.run_release_readiness, true);
});

test('dependency patches require runtime qualification and cannot masquerade as documentation', () => {
  const result = classifyChangedFiles(['patches/tedious@20.0.0.patch']);
  assert.equal(result.metadata_only, false);
  assert.equal(result.run_tests, true);
  assert.equal(result.run_ci_images, true);
  assert.equal(result.run_security_scan, true);
  assert.equal(result.run_release_readiness, true);
  assert.equal(result.run_database_matrix, true);
  assert.equal(classifyChangedFiles(['patches/unclassified-new-helper.mjs']).unknown_high_risk, true);
});

test('application image workflow contracts avoid unrelated broad verification', () => {
  const result = classifyChangedFiles([
    '.github/workflows/docker-images-reusable.yml',
    '.release-notes/release-image-build-cache.json',
    'scripts/release-candidate-workflow.test.mjs',
    'scripts/security-workflow-contract.test.mjs',
  ]);

  assert.equal(result.application_container, true);
  assert.equal(result.workflow_or_release, true);
  assert.equal(result.unknown_high_risk, false);
  assert.equal(result.run_ci_images, true);
  assert.equal(result.run_security_scan, true);
  assert.equal(result.run_release_readiness, true);
  assert.equal(result.run_tests, false);
  assert.equal(result.run_postgres, false);
  assert.equal(result.run_oracle, false);
  assert.equal(result.run_plugin_checks, false);
  assert.equal(result.run_native_tenancy, false);
  assert.equal(result.run_database_matrix, false);
  assert.equal(result.run_identity_rehearsal, false);
  assert.equal(result.run_deployment_evidence, false);
});

test('authorization and Operaton changes select their focused browser matrices', () => {
  const authorization = classifyChangedFiles([
    'packages/shared/src/authz/tenant-role-policy.ts',
  ]);
  assert.equal(authorization.authorization, true);
  assert.equal(authorization.run_adapter_backstop, false);

  const operaton = classifyChangedFiles([
    'test/e2e/operaton-container/native-authorization.test.mjs',
  ]);
  assert.equal(operaton.engine_integration, true);
  assert.equal(operaton.run_adapter_backstop, true);
  assert.equal(operaton.run_engine_browser, true);
});

test('unknown paths fail closed into the broad verification path', () => {
  const result = classifyChangedFiles(['new-product-area/unknown.bin']);

  assert.equal(result.unknown_high_risk, true);
  for (const lane of [
    'run_tests',
    'run_postgres',
    'run_oracle',
    'run_ci_images',
    'run_plugin_checks',
    'run_security_scan',
    'run_release_readiness',
  ]) {
    assert.equal(result[lane], true, `${lane} must fail closed`);
  }
});

test('manual full runs select every lane while respecting package publication input', () => {
  const result = classifyChangedFiles([], { forceFull: true, enablePluginPackage: false });

  assert.equal(result.metadata_only, false);
  assert.equal(result.run_frontend_tests, false);
  assert.equal(result.run_tests, true);
  assert.equal(result.run_dev_startup, true);
  assert.equal(result.run_plugin_package, false);
  assert.deepEqual(result.test_databases, ['postgres', 'oracle']);
  assert.equal(result.changed_files_count, 'all');
});

test('summaries explain classification and selected work', () => {
  const summary = renderClassifierSummary(classifyChangedFiles(['backend/Dockerfile.prod']));
  assert.match(summary, /CI change classification/);
  assert.match(summary, /application_container/);
  assert.match(summary, /run_ci_images/);
});

test('changed paths must stay repository-relative', () => {
  assert.throws(() => classifyChangedFiles(['/tmp/file']), /invalid changed path/);
  assert.throws(() => classifyChangedFiles(['../file']), /invalid changed path/);
});


test('owned screenshot evidence selects browser acceptance while ordinary docs do not', () => {
  for (const path of ['test/e2e/utils/evidence-screenshot.ts', 'scripts/browser-evidence-screenshot.test.mjs']) {
    const result = classifyChangedFiles([path]);
    assert.equal(result.authorization, true);
    assert.equal(result.unknown_high_risk, false);
  }
  assert.equal(classifyChangedFiles(['docs/reference/observability-logs.md']).authorization, false);
});

test('identity login changes select both browser rehearsals without the general database matrix', () => {
  for (const path of ['test/e2e/utils/identity-login.ts', 'scripts/run-ci-playwright.sh',
    'test/e2e/local-ldap-rehearsal.spec.ts', 'test/e2e/local-oidc-rehearsal.spec.ts',
    'test/e2e/local-saml-rehearsal.spec.ts', 'test/e2e/local-oidc-mapping-authorization.spec.ts']) {
    const selection = classifyChangedFiles([path]);
    assert.equal(selection.run_identity_rehearsal, true, path);
    assert.equal(selection.run_oracle_nne, true, path);
    assert.equal(selection.unknown_high_risk, false, path);
    assert.equal(selection.run_database_matrix, false, path);
  }
  const docs = classifyChangedFiles(['docs/how-to/deploy-localhost.md']);
  assert.equal(docs.run_identity_rehearsal, false);
  assert.equal(docs.run_oracle_nne, false);
});

test('Oracle native encryption selects its required acceptance without broad unknown routing', () => {
  for (const path of ['packages/shared/src/db/oracle-network-encryption.ts',
    'backend/Dockerfile.oracle-dev', 'infra/docker/oracle/client/sqlnet.ora',
    'scripts/run-oracle-native-encryption.mjs', 'scripts/scan-oracle-image.sh',
    'scripts/run-ci-playwright.sh', 'scripts/check-rehearsal-chromium.sh',
    'scripts/run-local-oidc-rehearsal-test.sh', 'scripts/run-local-saml-rehearsal-test.sh',
    'scripts/run-local-ldap-rehearsal-test.sh',
    'scripts/oracle-image-upload.py', 'scripts/test-oracle-image-upload.py',
    'test/e2e/playwright.config.ts', '.github/workflows/oracle-image-release.yml']) {
    const result = classifyChangedFiles([path]);
    assert.equal(result.run_oracle_nne, true, path);
    assert.equal(result.unknown_high_risk, false, path);
  }
  for (const path of ['packages/shared/src/db/migrations/oracle/1700000000134-expand-oracle-assignment-keys.ts',
    'packages/shared/src/db/data-source.ts', 'packages/shared/src/db/run-migrations.ts',
    'packages/shared/src/db/adapters/index.ts',
    'packages/shared/src/infrastructure/persistence/adapters/index.ts',
    'packages/shared/src/infrastructure/persistence/adapters/QueryHelpers.ts',
    'packages/shared/src/db/migrations/1700000000133-add-cloud-email-passkeys.ts',
    'packages/shared/src/infrastructure/persistence/entities/IdentityProvider.ts',
    'package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', 'backend/package.json',
    'packages/shared/package.json', 'packages/backend-host/package.json',
    'infra/kubernetes/helm/enterpriseglue-host/templates/database-jobs.yaml',
    'infra/kubernetes/openshift/kustomize/components/oracle-nne/backend-oracle-nne.yaml',
    'scripts/deploy-openshift.sh', 'backend/oracle-runtime-notices.txt']) {
    assert.equal(classifyChangedFiles([path]).run_oracle_nne, true, path);
  }
  assert.equal(classifyChangedFiles(['docs/reference/oracle-network-security.md']).run_oracle_nne, false);
  assert.equal(classifyChangedFiles(['.release-notes/optional-oracle-native-encryption.json']).run_oracle_nne, false);
  assert.equal(classifyChangedFiles(['frontend/src/styles/theme.scss']).run_oracle_nne, false);
  assert.equal(classifyChangedFiles(['new-unknown-path/file.ts']).run_oracle_nne, true);
});

test('documentation handoff selects release controls without application or database suites', () => {
  for(const file of ['scripts/documentation-release-policy.test.mjs','scripts/lib/documentation-release-policy.mjs','scripts/request-documentation-update.mjs']) {
    const result=classifyChangedFiles([file]);assert.equal(result.workflow_or_release,true);assert.equal(result.unknown_high_risk,false);assert.equal(result.run_tests,false);assert.equal(result.run_postgres,false);assert.equal(result.run_release_readiness,true);
  }
  assert.equal(classifyChangedFiles(['scripts/unrecognized-control.mjs']).unknown_high_risk,true);
});

test('the Operaton Compose kit selects deployment checks without unrelated suites', () => {
  for (const path of [
    'infra/docker/selfhost-operaton/setup.mjs',
    'scripts/build-selfhost-operaton-kit.py',
    'scripts/test-selfhost-operaton-kit.py',
  ]) {
    const result = classifyChangedFiles([path]);
    assert.equal(result.unknown_high_risk, false, path);
    assert.equal(result.run_compose_render, true, path);
    assert.equal(result.run_release_readiness, true, path);
    assert.equal(result.run_database_matrix, false, path);
    assert.equal(result.run_plugin_images, false, path);
  }
});
