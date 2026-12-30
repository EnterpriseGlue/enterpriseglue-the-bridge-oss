import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import './release-publication-policy.test.mjs'
import './release-batch-integration.test.mjs'
import './release-api-inventory.test.mjs'
import './package-version-plan.test.mjs'
import './published-package-version-discipline.test.mjs'

import {
  changedPaths,
  renderReleaseNotes,
  syncReleaseChangelog,
  recommendReleaseVersion,
  validateBaselineState,
  validateFragment,
  validatePathCoverage,
  validatePrClassification,
} from './release-notes.mjs'
import {
  nextHostChartPatchVersion,
  updateHostChartReleaseVersion,
} from './sync-host-chart-release-version.mjs'

const fragment = JSON.parse(
  readFileSync(new URL('../.release-notes/sso-engine-assignments.json', import.meta.url), 'utf8'),
)
fragment.customerDocumentation = {impact: 'none', owner: 'fixture-maintainer', pages: [], reason: 'Synthetic maintainer test does not change customer tasks.'}


test('the current feature release fragment satisfies the contract', () => {
  assert.equal(validateFragment(structuredClone(fragment)).id, 'sso-engine-assignments')
})

test('breaking API changes require breaking release classification', () => {
  const candidate = structuredClone(fragment)
  candidate.breaking = false
  assert.throws(() => validateFragment(candidate), /breaking API change/)
})

test('package impact must match its semantic version change', () => {
  const candidate = structuredClone(fragment)
  candidate.packages[0].impact = 'minor'
  assert.throws(() => validateFragment(candidate), /declares minor.*is patch/)
})

test('initial package publication is explicit and cannot masquerade as an upgrade', () => {
  const candidate = structuredClone(fragment)
  candidate.packages = [{
    name: '@enterpriseglue/plugin-sdk',
    previousVersion: null,
    newVersion: '0.2.0',
    impact: 'initial',
  }]
  assert.doesNotThrow(() => validateFragment(candidate))
  candidate.packages[0].impact = 'minor'
  assert.throws(() => validateFragment(candidate), /not previously published.*is initial/)
})

test('path-aware validation requires migration, API, security, config, UI, and package coverage', () => {
  const changedFiles = [
    'packages/shared/src/db/migrations/1700000000107-example.ts',
    'packages/enterprise-plugin-api/src/index.ts',
    'packages/backend-host/src/modules/auth/routes/login.ts',
    'packages/shared/src/services/platform-admin/ConfigBundleService.ts',
    'packages/frontend-host/src/features/platform-admin/Page.tsx',
  ]
  const result = validatePathCoverage(changedFiles, [fragment])
  assert.deepEqual(result.requirements, [
    'database migration notes and rollback',
    'API compatibility',
    'security impact',
    'configuration',
    'user impact',
    '@enterpriseglue/shared version',
    '@enterpriseglue/backend-host version',
    '@enterpriseglue/frontend-host version',
    '@enterpriseglue/enterprise-plugin-api version',
  ])
})

test('package-local image Dockerfiles do not require npm package version entries', () => {
  const result = validatePathCoverage([
    'packages/plugin-installer/Dockerfile',
    'packages/plugin-manager/Dockerfile.release',
  ], [fragment])
  assert.deepEqual(result.requirements, [])

  assert.throws(
    () => validatePathCoverage(['packages/plugin-installer/src/index.ts'], [fragment]),
    /Changes to packages\/plugin-installer\/ require a packages entry for @enterpriseglue\/plugin-installer/,
  )
})

test('high-risk changes cannot use the release-note exemption', () => {
  assert.throws(
    () => validatePathCoverage(['packages/backend-host/src/modules/auth/routes/login.ts'], [], {
      exempt: true,
      exemptionReason: 'Release-note exemption: this would otherwise be long enough.',
    }),
    /cannot exempt high-risk changes/,
  )
})

test('breaking fragments require matching title and release label', () => {
  assert.throws(
    () => validatePrClassification([fragment], {
      title: 'feat(authz): add authorization',
      labels: ['release:security'],
    }),
    /title with !/,
  )
  assert.throws(
    () => validatePrClassification([fragment], {
      title: 'feat(authz)!: add authorization',
      labels: ['release:security'],
    }),
    /release:breaking/,
  )
  assert.doesNotThrow(() => validatePrClassification([fragment], {
    title: 'feat(authz)!: add authorization',
    labels: ['release:breaking'],
  }))
  assert.throws(
    () => validatePrClassification([fragment], {
      title: 'chore(main): release 0.11.0',
      labels: ['release:breaking'],
    }),
    /title with !/,
  )
  assert.doesNotThrow(() => validatePrClassification([fragment], {
    title: 'chore(main): release 0.11.0',
    labels: ['release:breaking'],
    isReleasePlease: true,
  }))
})

test('non-breaking fragments and conventional titles require the same release impact', () => {
  const feature = structuredClone(fragment)
  feature.breaking = false
  feature.api.compatibility = 'additive'
  const deprecation = structuredClone(feature)
  deprecation.type = 'deprecation'
  const patchFragments = ['fix', 'security', 'performance', 'docs', 'internal'].map((type) => ({
    ...structuredClone(feature),
    type,
  }))

  assert.throws(
    () => validatePrClassification([patchFragments[1]], {
      title: 'feat(database): bootstrap fresh managed shards',
      labels: ['release:feature'],
    }),
    /feat PR titles require at least one feature or deprecation release-note fragment/,
  )
  assert.throws(
    () => validatePrClassification([feature], {
      title: 'fix(database): bootstrap fresh managed shards',
      labels: ['release:fix'],
    }),
    /feature or deprecation release-note fragments require a conventional feat PR title/,
  )
  assert.throws(
    () => validatePrClassification([deprecation], {
      title: 'refactor(api): deprecate legacy endpoint',
      labels: ['release:deprecation'],
    }),
    /feature or deprecation release-note fragments require a conventional feat PR title/,
  )

  for (const candidate of [feature, deprecation]) {
    assert.doesNotThrow(() => validatePrClassification([candidate], {
      title: 'feat(api): deprecate legacy endpoint',
      labels: [candidate.type === 'deprecation' ? 'release:deprecation' : 'release:feature'],
    }))
  }
  for (const candidate of patchFragments) {
    assert.doesNotThrow(() => validatePrClassification([candidate], {
      title: 'fix(database): harden managed shard bootstrap',
      labels: ['release:fix'],
    }))
  }
  assert.doesNotThrow(() => validatePrClassification([feature, deprecation], {
    title: 'chore(main): release 0.26.0',
    labels: ['release:internal'],
    isReleasePlease: true,
  }))
})

test('low-risk internal changes can be exempted only with a reason', () => {
  assert.throws(
    () => validatePathCoverage(['scripts/format-fixtures.mjs'], [], { exempt: true }),
    /requires "Release-note exemption/,
  )
  const result = validatePathCoverage(['scripts/format-fixtures.mjs'], [], {
    exempt: true,
    exemptionReason: 'Release-note exemption: formatting-only test fixture maintenance.',
  })
  assert.deepEqual(result.requirements, ['exempt'])
})

test('local release validation includes committed, staged, modified, and untracked paths', () => {
  const root = mkdtempSync(join(tmpdir(), 'enterpriseglue-release-paths-'))
  const git = (...args) => execFileSync('git', args, { cwd: root, stdio: 'ignore' })
  git('init')
  git('config', 'user.email', 'test@enterpriseglue.local')
  git('config', 'user.name', 'EnterpriseGlue Test')
  writeFileSync(join(root, 'tracked.txt'), 'initial\n')
  writeFileSync(join(root, 'staged.txt'), 'initial\n')
  git('add', '.')
  git('commit', '-m', 'initial')
  writeFileSync(join(root, 'tracked.txt'), 'modified\n')
  writeFileSync(join(root, 'staged.txt'), 'staged\n')
  git('add', 'staged.txt')
  writeFileSync(join(root, 'untracked.txt'), 'untracked\n')
  assert.deepEqual(changedPaths(root, 'HEAD').sort(), ['staged.txt', 'tracked.txt', 'untracked.txt'])
})

test('renderer produces audience, compatibility, package, rollback, and evidence sections', () => {
  const output = renderReleaseNotes([fragment], { version: '0.11.0', baseRef: 'v0.10.5' })
  assert.match(output, /^---\ndoc_class: technical\naudience: \[operator, developer, maintainer\]\npublication: github\nlifecycle: release\n---\n/)
  assert.match(output, /# EnterpriseGlue v0\.11\.0 Release Notes/)
  assert.match(output, /\[!IMPORTANT\]/)
  assert.match(output, /## User and administrator impact/)
  assert.match(output, /## API and integration compatibility/)
  assert.match(output, /## Published packages/)
  assert.match(output, /@enterpriseglue\/enterprise-plugin-api/)
  assert.match(output, /## Documentation/)
  assert.match(output, /docs\/how-to\/auth-sso\.md/)
  assert.match(output, /## Rollback/)
  assert.match(output, /## Validation evidence/)
  assert.match(output, /Audiences: users, administrators, operators, developers, security/)
})

test('empty generated release documents retain repository publication metadata', () => {
  const output = renderReleaseNotes([], { version: '0.11.0', baseRef: 'v0.10.5' })
  assert.match(output, /^---\ndoc_class: technical\n/)
  assert.match(output, /publication: github/)
  assert.match(output, /lifecycle: release/)
  assert.match(output, /No release-note fragments changed since `v0\.10\.5`\./)
})

test('renderer reports one conservative database rollback verdict across fragments', () => {
  const rollbackSafe = structuredClone(fragment)
  rollbackSafe.id = 'image-only-fix'
  rollbackSafe.breaking = false
  rollbackSafe.type = 'security'
  rollbackSafe.api.compatibility = 'none'
  rollbackSafe.api.changes = []
  rollbackSafe.database.rollbackSupported = true
  rollbackSafe.packages = []

  const output = renderReleaseNotes([rollbackSafe, fragment], { version: '0.11.0', baseRef: 'v0.10.7' })
  assert.equal((output.match(/Database rollback supported for the combined release:/g) || []).length, 1)
  assert.match(output, /Database rollback supported for the combined release: no\./)
  assert.doesNotMatch(output, /Database rollback supported: yes\./)
})

test('baseline detects a stale manifest and accepts a prepared release PR', () => {
  const changelog = '# Changelog\n\n## [0.11.0]\n\n## [0.10.5]\n'
  assert.throws(
    () => validateBaselineState({ manifestVersion: '0.10.4', latestTag: 'v0.10.5', changelog }),
    /behind latest tag/,
  )
  assert.deepEqual(
    validateBaselineState({
      manifestVersion: '0.11.0',
      latestTag: 'v0.10.5',
      changelog,
      allowPending: true,
    }),
    { manifestVersion: '0.11.0', latestTag: 'v0.10.5', pending: true },
  )
})

test('version recommendation follows pre-1.0 Release Please semantics', () => {
  assert.equal(recommendReleaseVersion([fragment], '0.10.5'), '0.11.0')
  const fix = structuredClone(fragment)
  fix.breaking = false
  fix.type = 'fix'
  fix.api.compatibility = 'additive'
  assert.equal(recommendReleaseVersion([fix], '0.10.5'), '0.10.6')
  assert.equal(recommendReleaseVersion([fragment], '1.4.2'), '2.0.0')
})

test('the reusable preflight fetches fresh PR metadata and validates release notes', () => {
  const workflow = readFileSync(
    new URL('../.github/workflows/release-notes-preflight-reusable.yml', import.meta.url),
    'utf8',
  )
  assert.match(workflow, /^  workflow_call:$/m)
  assert.match(workflow, /github\.rest\.pulls\.get/)
  assert.match(workflow, /inputs\.pull_number > 0 \|\|\n\s+github\.event_name == 'merge_group' \|\|/)
  assert.match(workflow, /github\.event_name == 'workflow_dispatch'/)
  assert.match(workflow, /github\.rest\.pulls\.list/)
  assert.match(workflow, /headRef\.match\(\/\(\?:\^\|\\\/\)pr-\(\\d\+\)-\//)
  assert.match(workflow, /core\.setOutput\('head_ref', pullRequest\.head\?\.ref/)
  assert.match(workflow, /RELEASE_NOTE_EXEMPT: \$\{\{ steps\.pull_request\.outputs\.exempt/)
  assert.match(workflow, /RELEASE_PR_LABELS: \$\{\{ steps\.pull_request\.outputs\.labels/)
  assert.match(workflow, /RELEASE_PR_TITLE: \$\{\{ steps\.pull_request\.outputs\.title/)
  assert.match(workflow, /RELEASE_PR_HEAD_REF: \$\{\{ steps\.pull_request\.outputs\.head_ref/)
  assert.match(workflow, /- name: Run release-note preflight/)
  assert.match(workflow, /node scripts\/run-release-notes-preflight\.mjs/)
  assert.match(workflow, /--base-ref "\$\{\{ steps\.release_base\.outputs\.base_ref \}\}"/)
  assert.match(workflow, /preflight_args\+\=\(--allow-pending\)/)
  assert.match(workflow, /base_manifest_version=/)
  assert.match(workflow, /- name: Upload release-note preview\n        if: always\(\)/)
  assert.match(workflow, /release-notes-preview-\$\{\{ github\.run_id \}\}/)
})

test('CI blocks change detection and its aggregate gate on release-note preflight', () => {
  const workflow = readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8')
  assert.match(workflow, /^  release-notes-preflight:$/m)
  assert.match(workflow, /uses: \.\/\.github\/workflows\/release-notes-preflight-reusable\.yml/)
  assert.match(workflow, /^  detect:\n    needs: release-notes-preflight$/m)
  assert.match(workflow, /^  ci-complete:\n    needs:\n(?:      - [a-z0-9-]+\n)+/m)
  assert.match(workflow, /      - release-notes-preflight/)
  assert.match(workflow, /      - plugin-platform/)
  assert.match(workflow, /      - release-readiness/)
  assert.match(workflow, /node scripts\/check-ci-aggregate-contract\.mjs/)
  assert.match(workflow, /CI_NEEDS_JSON: \$\{\{ toJSON\(needs\) \}\}/)
  assert.match(workflow, /node scripts\/evaluate-ci-needs\.mjs/)
})

test('expensive pull-request workflows cannot start before release-note preflight', () => {
  const dependencyRoots = new Map([
    ['authz-pr.yml', ['detect']],
    ['identity-protocol-rehearsal.yml', ['protocol-rehearsal']],
    ['engine-tenancy-database.yml', ['database-matrix']],
    ['access-governance-deployment-evidence.yml', ['contract']],
    ['codeql.yml', ['analyze']],
    ['third-party-notices.yml', ['verify-third-party-notices']],
  ])

  for (const [filename, roots] of dependencyRoots) {
    const workflow = readFileSync(new URL(`../.github/workflows/${filename}`, import.meta.url), 'utf8')
    assert.match(workflow, /^  release-notes-preflight:$/m, `${filename} must call the preflight`)
    assert.match(
      workflow,
      /uses: \.\/\.github\/workflows\/release-notes-preflight-reusable\.yml/,
      `${filename} must use the shared implementation`,
    )
    for (const root of roots) {
      const start = workflow.indexOf(`  ${root}:\n`)
      assert.notEqual(start, -1, `${filename} is missing ${root}`)
      const next = workflow.slice(start + root.length + 3).search(/^  [a-z0-9-]+:\n/m)
      const block = next === -1 ? workflow.slice(start) : workflow.slice(start, start + root.length + 3 + next)
      assert.match(
        block,
        /^    needs: (?:release-notes-preflight|\[[^\]\n]*release-notes-preflight[^\]\n]*\])$/m,
        `${filename}:${root} must wait for preflight`,
      )
    }
  }
})

test('normal and hotfix release workflows generate detailed notes through the same script', () => {
  const release = readFileSync(new URL('../.github/workflows/release-please.yml', import.meta.url), 'utf8')
  const hotfix = readFileSync(new URL('../.github/workflows/release-hotfix.yml', import.meta.url), 'utf8')
  const prepare = readFileSync(new URL('./prepare-release-notes-pr.sh', import.meta.url), 'utf8')
  for (const workflow of [release, hotfix]) {
    assert.match(workflow, /node scripts\/release-notes\.mjs baseline/)
    assert.match(workflow, /bash scripts\/prepare-release-notes-pr\.sh/)
    assert.match(
      workflow,
      /uses: actions\/checkout@[^\n]+\n\s+with:\n\s+fetch-depth: 0\n\s+token: \$\{\{ secrets\.RELEASE_PLEASE_TOKEN != '' && secrets\.RELEASE_PLEASE_TOKEN \|\| github\.token \}\}/,
      'release workflows must persist the trusted release token for release-note branch pushes',
    )
  }
  assert.match(
    prepare,
    /"\+refs\/heads\/\$\{RELEASE_PR_HEAD_REF\}:refs\/remotes\/origin\/\$\{RELEASE_PR_HEAD_REF\}"/,
    'release-note preparation must refresh the validated moving Release Please ref',
  )
  assert.match(prepare, /enterpriseglue-detailed-release-notes/)
  assert.match(prepare, /issues\/\$\{RELEASE_PR_NUMBER\}\/comments/)
  assert.match(prepare, /RELEASE_PR_BASE_REF/)
  assert.match(prepare, /git show "origin\/\$\{RELEASE_PR_BASE_REF\}:\$\{chart_file\}"/)
  assert.doesNotMatch(prepare, /git show "\$\{base_tag\}:\$\{chart_file\}"/)
  assert.match(prepare, /node scripts\/sync-host-chart-release-version\.mjs/)
  assert.match(prepare, /dedupe-release-changelog\.mjs --file CHANGELOG\.md/)
  assert.match(prepare, /git add "\$release_file" "\$chart_file" CHANGELOG\.md/)
  assert.doesNotMatch(
    prepare,
    /repos\/\$\{GITHUB_REPOSITORY\}\/pulls\/\$\{RELEASE_PR_NUMBER\}/,
    'detailed notes must not replace Release Please machine-readable PR metadata',
  )
  assert.match(release, /gh release edit "\$RELEASE_TAG" --notes-file/)
  assert.match(release, /baseline --allow-pending/)
  assert.match(release, /node scripts\/release-publication-approval\.mjs/)
  assert.doesNotMatch(hotfix, /enable-pull-request-automerge/)
  assert.equal((hotfix.match(/skip-github-release: true/g) || []).length, 2)
})

test('Release Please mutates release state only when fragments demand a release', () => {
  const release = readFileSync(new URL('../.github/workflows/release-please.yml', import.meta.url), 'utf8')
  const demand = release.indexOf('      - name: Detect fragment-derived release demand\n')
  const action = release.indexOf('      - name: Run Release Please\n')
  const context = release.indexOf('      - name: Resolve detailed release-note context\n')
  assert.ok(demand > 0)
  assert.ok(action > demand)
  assert.ok(context > action)
  assert.match(release, /git diff --name-only --diff-filter=ACMR "\$base_tag"\.\.\.HEAD -- \.release-notes/)
  assert.match(release, /grep -Fv '\.release-notes\/schema\.json'/)
  assert.match(release, /No release-note fragment changed since \$base_tag; skipping Release Please mutation/)
  assert.match(release, /Run Release Please[\s\S]*?if: steps\.publication\.outputs\.is_release == 'true' \|\| \(steps\.publication\.outputs\.should_prepare == 'true' && steps\.demand\.outputs\.should_run == 'true'\)/)
  assert.match(release, /Resolve detailed release-note context[\s\S]*?if: steps\.publication\.outputs\.is_release == 'true' \|\| \(steps\.publication\.outputs\.should_prepare == 'true' && steps\.demand\.outputs\.should_run == 'true'\)/)
})

test('release preparation advances the host chart once and binds it to the OSS release', () => {
  assert.equal(nextHostChartPatchVersion('0.1.0'), '0.1.1')
  assert.equal(nextHostChartPatchVersion('4.19.9'), '4.19.10')
  assert.throws(() => nextHostChartPatchVersion('0.1'), /major\.minor\.patch/)

  const source = [
    'apiVersion: v2',
    'name: enterpriseglue-host',
    'version: 0.1.0',
    'appVersion: "0.19.0"',
    '',
  ].join('\n')
  const updated = updateHostChartReleaseVersion(source, {
    chartVersion: '0.1.1',
    appVersion: '0.19.2',
  })
  assert.match(updated, /^version: 0\.1\.1$/m)
  assert.match(updated, /^appVersion: "0\.19\.2"$/m)
  assert.equal(
    updateHostChartReleaseVersion(updated, {
      chartVersion: '0.1.1',
      appVersion: '0.19.2',
    }),
    updated,
  )
  assert.throws(
    () => updateHostChartReleaseVersion(`${source}version: 2.0.0\n`, {
      chartVersion: '0.1.1',
      appVersion: '0.19.2',
    }),
    /exactly one top-level version/,
  )
})

test('release workflows bind chart preparation to the protected PR base', () => {
  for (const workflowPath of ['release-please.yml', 'release-hotfix.yml']) {
    const workflow = readFileSync(new URL(`../.github/workflows/${workflowPath}`, import.meta.url), 'utf8')
    assert.match(workflow, /const baseRef = String\(pull\.base\?\.ref \|\| ''\)/)
    assert.match(workflow, /baseRef !== 'main'/)
    assert.match(workflow, /core\.setOutput\('base_ref', baseRef\)/)
    assert.match(workflow, /RELEASE_PR_BASE_REF: \$\{\{ steps\.(?:notes|resolve)\.outputs\.base_ref \}\}/)
  }
})

test('pull request template requests the release fragment and an explicit exemption reason', () => {
  const template = readFileSync(new URL('../.github/PULL_REQUEST_TEMPLATE.md', import.meta.url), 'utf8')
  assert.match(template, /\.release-notes\/<change-id>\.json/)
  assert.match(template, /Release-note exemption: <reason>/)
})

test('concise changelog covers the complete fragment batch and preserves historical bytes', () => {
  const historical = '## [0.29.3]\n\n* immutable history\n';
  const input = '# Changelog\n\n## [0.30.0](https://example.test/compare) (2026-10-09)\n\n* incomplete commit selection\n\n' + historical;
  const breaking = { ...fragment, id: 'dependency', breaking: true, scope: 'dependencies', summary: 'Provide optional server peers explicitly.' };
  const fixed = { ...fragment, id: 'browser', breaking: false, type: 'fix', scope: 'browser', summary: 'Capture verified fonts within a bounded interval.' };
  const output = syncReleaseChangelog(input, [breaking, fixed], '0.30.0');
  assert.match(output, /### Breaking changes\n\n- \*\*dependencies:/);
  assert.match(output, /### Changes\n\n- \*\*browser:/);
  assert.match(output, /docs\/releases\/v0.30.0\.md/);
  assert.doesNotMatch(output, /incomplete commit selection/);
  assert.ok(output.endsWith(historical));
  assert.equal(syncReleaseChangelog(output, [breaking, fixed], '0.30.0'), output);
});

test('changelog generation rejects empty batches and mismatched release identities', () => {
  assert.throws(() => syncReleaseChangelog('## [0.30.0]\n', [], '0.30.0'), /without fragments/);
  assert.throws(() => syncReleaseChangelog('## [0.29.4]\n', [fragment], '0.30.0'), /heading must match/);
});

test('a replacement changelog discards unpublished duplicate sections and preserves released history bytes', () => {
  const history='# Changelog\n\n## [0.29.3]\n\nHistorical release bytes.\n\n'
  const pending='# Changelog\n\n## [0.30.0](https://github.com/EnterpriseGlue/enterpriseglue-the-bridge-oss/compare/v0.30.0...v0.30.0)\n\nNew pending section.\n\n## [0.30.0]\n\nOld unpublished reservation.\n\n## [0.29.3]\n\nStale generated history.\n'
  const result=syncReleaseChangelog(pending,[fragment],'0.30.0',history)
  assert.equal((result.match(/^## \[0\.30\.0\]/gm)||[]).length,1)
  assert.ok(result.endsWith(history.slice(history.indexOf('## [0.29.3]'))))
  assert.ok(result.includes('/compare/v0.29.3...v0.30.0'))
  assert.ok(!result.includes('Old unpublished reservation'))
  assert.throws(()=>syncReleaseChangelog(pending,[fragment],'0.30.0','# Changelog\n\n## [0.30.0]\n'),/already published/)
});


test('process-instance migration wiring does not invent a database schema migration', () => {
  const notes=structuredClone(fragment)
  notes.database.migrations=[]
  const coverage=validatePathCoverage(['packages/backend-host/src/modules/mission-control/migration/service.ts'],[notes])
  assert.ok(!coverage.requirements.includes('database migration notes and rollback'))
  assert.throws(()=>validatePathCoverage(['packages/shared/src/infrastructure/persistence/migrations/1700000000131-example.ts'],[notes]),/database.migrations/)
  assert.throws(()=>validatePathCoverage(['other/migration/change.ts'],[notes]),/database.migrations/)
})
