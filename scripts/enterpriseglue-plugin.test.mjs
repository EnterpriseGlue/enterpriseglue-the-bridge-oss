import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'

import { classifyChangedFiles } from '../plugins/enterpriseglue-dev-workflows/skills/enterpriseglue-pr-readiness/scripts/collect-pr-readiness.mjs'
import { pngDimensions } from '../plugins/enterpriseglue-dev-workflows/skills/enterpriseglue-ui-evidence/scripts/audit-screenshots.mjs'
import { selectAuthzLanes } from '../plugins/enterpriseglue-dev-workflows/skills/enterpriseglue-access-governance-verify/scripts/select-authz-lanes.mjs'
import { analyzeParity } from '../plugins/enterpriseglue-dev-workflows/skills/enterpriseglue-contract-parity/scripts/check-contract-parity.mjs'
import { evaluateRepositoryLifecycle, loadRepositoryLifecycle } from '../plugins/enterpriseglue-dev-workflows/scripts/check-repository-lifecycle.mjs'
import { checkReleaseSecurity } from '../plugins/enterpriseglue-dev-workflows/skills/enterpriseglue-release/scripts/check-release-security.mjs'

const root = new URL('..', import.meta.url).pathname
const pluginRoot = join(root, 'plugins/enterpriseglue-dev-workflows')
const expectedSkills = [
  'enterpriseglue-access-governance-verify',
  'enterpriseglue-changelog',
  'enterpriseglue-ci-compare',
  'enterpriseglue-ci-debug',
  'enterpriseglue-cleanup',
  'enterpriseglue-contract-parity',
  'enterpriseglue-deps',
  'enterpriseglue-documentation-governance',
  'enterpriseglue-hotfix',
  'enterpriseglue-license',
  'enterpriseglue-local-deploy',
  'enterpriseglue-new-change',
  'enterpriseglue-oss-to-ee',
  'enterpriseglue-plugin-development',
  'enterpriseglue-post-ship-watch',
  'enterpriseglue-pr-readiness',
  'enterpriseglue-release',
  'enterpriseglue-release-publish-watch',
  'enterpriseglue-security-check',
  'enterpriseglue-ship',
  'enterpriseglue-staging-delivery',
  'enterpriseglue-status',
  'enterpriseglue-sync-ee',
  'enterpriseglue-test',
  'enterpriseglue-ui-evidence',
]

test('repository marketplace exposes the validated EnterpriseGlue plugin', () => {
  const manifest = JSON.parse(readFileSync(join(pluginRoot, '.codex-plugin/plugin.json'), 'utf8'))
  const marketplace = JSON.parse(readFileSync(join(root, '.agents/plugins/marketplace.json'), 'utf8'))
  assert.equal(manifest.name, 'enterpriseglue-dev-workflows')
  assert.match(manifest.version, /^\d+\.\d+\.\d+(?:\+[a-z0-9.-]+)?$/)
  assert.equal(manifest.skills, './skills/')
  assert.equal(manifest.license, 'Apache-2.0')
  const entry = marketplace.plugins.find((candidate) => candidate.name === manifest.name)
  assert.deepEqual(entry.source, { source: 'local', path: './plugins/enterpriseglue-dev-workflows' })
  assert.equal(entry.policy.installation, 'AVAILABLE')
  assert.equal(entry.policy.authentication, 'ON_INSTALL')
})

test('CI and contributor documentation keep the versioned plugin validated and installable', () => {
  const workflow = readFileSync(join(root, '.github/workflows/ci.yml'), 'utf8')
  const contributing = readFileSync(join(root, 'CONTRIBUTING.md'), 'utf8')
  const documentation = readFileSync(join(root, 'docs/development/codex-workflow-plugin.md'), 'utf8')
  assert.match(workflow, /pnpm run test:codex-plugin/)
  assert.match(workflow, /pnpm run guard:documentation-boundary/)
  assert.match(contributing, /codex-workflow-plugin\.md/)
  assert.match(documentation, /codex plugin marketplace add/)
  assert.match(documentation, /enterpriseglue-dev-workflows@enterpriseglue/)
  assert.match(documentation, /documentation-governance/)
})

test('all versioned skills have portable instructions and UI metadata', () => {
  for (const skill of expectedSkills) {
    const skillRoot = join(pluginRoot, 'skills', skill)
    const instructions = readFileSync(join(skillRoot, 'SKILL.md'), 'utf8')
    const metadata = readFileSync(join(skillRoot, 'agents/openai.yaml'), 'utf8')
    assert.match(instructions, new RegExp(`^name: ${skill}$`, 'm'), `${skill} name`)
    assert.match(instructions, /^description: .{30,}$/m, `${skill} description`)
    assert.doesNotMatch(instructions, /\[TODO:|\/Users\/|\/home\//, `${skill} portability`)
    assert.match(metadata, /^interface:$/m, `${skill} metadata`)
    assert.match(metadata, new RegExp(`\\$${skill}\\b`), `${skill} default prompt`)
  }
})

test('delivery skills pair local-first feedback with frozen acceptance and applicable evidence reuse', () => {
  for (const skill of ['enterpriseglue-new-change', 'enterpriseglue-test', 'enterpriseglue-ship']) {
    const instructions = readFileSync(join(pluginRoot, 'skills', skill, 'SKILL.md'), 'utf8')
    assert.match(instructions, /one coherent[\s\S]*capability/, `${skill} reviewable capability`)
    assert.match(instructions, /targeted tests and affected checks/, `${skill} development feedback`)
    assert.match(instructions, /full relevant local gate/, `${skill} acceptance milestone`)
    assert.match(instructions, /frozen/, `${skill} frozen revision`)
    assert.match(instructions, /Reuse passing evidence while source, dependencies, configuration and environment/, `${skill} evidence applicability`)
    assert.match(instructions, /Later edits|After edits/, `${skill} changed-revision checks`)
    assert.match(instructions, /known failures/, `${skill} no CI debugging shortcut`)
    assert.match(instructions, /protected CI/, `${skill} independent acceptance`)
  }
  const testing = readFileSync(join(pluginRoot, 'skills/enterpriseglue-test/SKILL.md'), 'utf8')
  assert.match(testing, /PostgreSQL-only feedback does not establish portability/)
  assert.match(testing, /cross-database,[\s\S]*browser, image, security and aggregate acceptance/)
  const shipping = readFileSync(join(pluginRoot, 'skills/enterpriseglue-ship/SKILL.md'), 'utf8')
  assert.match(shipping, /publication, deployment, production or destructive-action authority/)
})

test('OSS delivery has no write path to the retired EE repository', () => {
  const workflowRoot = join(root, '.github/workflows')
  const workflowText = readdirSync(workflowRoot)
    .filter((name) => name.endsWith('.yml') || name.endsWith('.yaml'))
    .map((name) => readFileSync(join(workflowRoot, name), 'utf8'))
    .join('\n')

  assert.equal(existsSync(join(workflowRoot, 'notify-ee-oss-release.yml')), false)
  assert.doesNotMatch(workflowText, /EnterpriseGlue\/enterpriseglue-the-bridge-ee/)
  assert.doesNotMatch(workflowText, /EE_DISPATCH_TOKEN|OSS_EE_SYNC_TOKEN/)

  const bootGuard = readFileSync(join(root, 'scripts/check-plugin-boot-mode.sh'), 'utf8')
  assert.doesNotMatch(bootGuard, /MODE.*ee|EE plugin boot path/)

  for (const skill of ['enterpriseglue-oss-to-ee', 'enterpriseglue-sync-ee']) {
    const instructions = readFileSync(join(pluginRoot, 'skills', skill, 'SKILL.md'), 'utf8')
    assert.match(instructions, /Do not create or modify EE worktrees/)
    assert.match(instructions, /owning plugin repository/)
  }
})

test('repository lifecycle blocks retired EE except for explicit historical reads', () => {
  const registry = loadRepositoryLifecycle()
  const ee = registry.repositories.find(
    (repository) => repository.fullName === 'EnterpriseGlue/enterpriseglue-the-bridge-ee',
  )

  assert.equal(ee.status, 'retired')
  assert.equal(ee.archived, true)
  for (const operation of ['read', 'write', 'status', 'ci', 'dependencies', 'release', 'deploy']) {
    assert.equal(
      evaluateRepositoryLifecycle(ee.fullName, { operation, registry }).allowed,
      false,
      `${operation} must be blocked for retired EE`,
    )
  }
  assert.equal(
    evaluateRepositoryLifecycle(ee.fullName, {
      operation: 'historical-read',
      allowHistorical: true,
      registry,
    }).allowed,
    true,
  )
  assert.equal(
    evaluateRepositoryLifecycle('EnterpriseGlue/enterpriseglue-the-bridge-oss', {
      operation: 'release',
      registry,
    }).allowed,
    true,
  )
})

test('lifecycle-sensitive skills consult the shared repository registry', () => {
  const lifecycleSensitiveSkills = [
    'enterpriseglue-changelog',
    'enterpriseglue-ci-compare',
    'enterpriseglue-ci-debug',
    'enterpriseglue-deps',
    'enterpriseglue-hotfix',
    'enterpriseglue-local-deploy',
    'enterpriseglue-new-change',
    'enterpriseglue-oss-to-ee',
    'enterpriseglue-plugin-development',
    'enterpriseglue-post-ship-watch',
    'enterpriseglue-release',
    'enterpriseglue-release-publish-watch',
    'enterpriseglue-security-check',
    'enterpriseglue-ship',
    'enterpriseglue-staging-delivery',
    'enterpriseglue-status',
    'enterpriseglue-sync-ee',
    'enterpriseglue-test',
  ]

  for (const skill of lifecycleSensitiveSkills) {
    const instructions = readFileSync(join(pluginRoot, 'skills', skill, 'SKILL.md'), 'utf8')
    assert.match(instructions, /repository-lifecycle\.json/, `${skill} lifecycle registry`)
  }
})

function securityFixture({ alerts = [], issues = [], findings = [], version = 'v1.0.0', missing, conclusion = 'success' } = {}) {
  return (...args) => {
    if (args[0] === 'api') {
      assert.deepEqual(args.slice(1, 3), ['--paginate', '--slurp'])
      assert.match(args[3], /state=open/)
      return JSON.stringify([[], args[3].includes('dependabot/alerts') ? alerts : issues])
    }
    if (args[0] === 'release') return JSON.stringify({ tagName: 'v1.0.0' })
    if (args[1] === 'list') return JSON.stringify([{ databaseId: 99, conclusion }])
    assert.deepEqual(args.slice(0, 3), ['run', 'download', '99'])
    assert.equal(args.at(-1), 'security-nightly-99')
    for (const image of ['backend', 'frontend']) {
      if (missing === image) continue
      const name = 'ghcr.io/enterpriseglue/enterpriseglue-the-bridge-oss-' + image
      writeFileSync(join(args[args.indexOf('--dir') + 1], image + '-trivy.json'), JSON.stringify({
        ArtifactName: name + ':latest', CreatedAt: '2026-01-01T02:00:00Z',
        Metadata: {
          RepoDigests: [name + '@sha256:' + 'a'.repeat(64)],
          ImageConfig: { config: { Labels: { 'org.opencontainers.image.version': version } } },
        },
        Results: [{ Target: 'Node.js', Vulnerabilities: image === 'backend' ? findings : undefined }],
      }))
    }
  }
}

test('release skill checks published Trivy reports even on a green nightly and reads every Dependabot page', () => {
  const skill = readFileSync(join(pluginRoot, 'skills/enterpriseglue-release/SKILL.md'), 'utf8')
  assert.match(skill, /Before preparing or merging a release PR[\s\S]*check-release-security\.mjs/)
  assert.equal(checkReleaseSecurity(securityFixture()).review, false)
  const nightly = checkReleaseSecurity(securityFixture({ findings: [
    { VulnerabilityID: 'CVE-example', PkgName: 'example', Severity: 'LOW', FixedVersion: '1.2.3' },
  ] }))
  assert.equal(nightly.review, true)
  assert.equal(nightly.trivy[0].findings[0].fixed, '1.2.3')
  const alerts = checkReleaseSecurity(securityFixture({ alerts: [{
    number: 7, security_advisory: { ghsa_id: 'GHSA-example' }, dependency: { package: { name: 'example' } },
    security_vulnerability: { severity: 'high', first_patched_version: null },
  }] }))
  assert.equal(alerts.review, true)
  assert.equal(alerts.dependabot[0].number, 7)
  assert.equal(checkReleaseSecurity(securityFixture({ issues: [{ title: 'Nightly Security Drift', number: 9 }] })).review, true)
})

test('release security cannot report clean on inaccessible, missing or mismatched evidence', () => {
  assert.throws(() => checkReleaseSecurity(() => { throw new Error('HTTP 403') }), /403/)
  assert.throws(() => checkReleaseSecurity(() => '[]'), /Incomplete GitHub/)
  assert.throws(() => checkReleaseSecurity(securityFixture({ missing: 'frontend' })), /frontend-trivy/)
  assert.throws(() => checkReleaseSecurity(securityFixture({ version: 'v0.9.9' })), /mismatched/)
  assert.throws(() => checkReleaseSecurity(securityFixture({ conclusion: 'failure' })), /failed Security Nightly/)
})

test('delivery skills distinguish package publication from staging and production state', () => {
  const status = readFileSync(join(pluginRoot, 'skills/enterpriseglue-status/SKILL.md'), 'utf8')
  const watch = readFileSync(join(pluginRoot, 'skills/enterpriseglue-post-ship-watch/SKILL.md'), 'utf8')
  const staging = readFileSync(join(pluginRoot, 'skills/enterpriseglue-staging-delivery/SKILL.md'), 'utf8')
  for (const boundary of ['published OSS version', 'installed staging candidate', 'staging default', 'production promotion']) {
    assert.match(`${status}\n${staging}`, new RegExp(boundary, 'i'))
  }
  assert.match(watch, /“Published,” “built,” “installed,” and “default” are not synonyms/)
  assert.match(staging, /STAGING_FAST_DELIVERY_READY/)
  assert.match(staging, /STAGING_SINGLE_RELEASE_MODE/)
  assert.match(staging, /exactly one route remains/)
  assert.match(staging, /F01 as application acceptance evidence and a production gate/)
  assert.match(staging, /Do not enqueue work that depends on\s+an unresolved blocker/)
  assert.match(staging, /A durable active record, timeout or old lock is not terminal-effect proof/)
  assert.match(staging, /sealed-drain authorization/)
  assert.match(staging, /never shortens production's fallback window/)
})

test('PR readiness classifies contract, persistence, UI, and release surfaces', () => {
  const result = classifyChangedFiles([
    '.release-notes/change.json',
    'packages/shared/src/schemas/platform-admin/config.ts',
    'packages/shared/src/infrastructure/persistence/migrations/Example.ts',
    'packages/frontend-host/src/Page.tsx',
    'docs/development/example.md',
  ])
  assert.equal(result.releaseFragments.length, 1)
  assert.equal(result.api, true)
  assert.equal(result.database, true)
  assert.equal(result.ui, true)
  assert.equal(result.docs, true)
})

test('PR readiness selects API coverage review for backend-only HTTP changes', () => {
  for (const file of [
    'packages/backend-host/src/plugins/pluginRuntime.ts',
    'packages/backend-host/src/modules/auth/routes/login.ts',
    'packages/backend-host/src/app.ts',
    'backend/src/routes/index.ts',
  ]) {
    const result = classifyChangedFiles([file])
    assert.equal(result.api, true, file)
    assert.equal(result.routes, true, file)
  }
  for (const file of ['scripts/format.mjs', 'packages/backend-host/src/plugins/pluginRuntime.test.ts']) {
    assert.equal(classifyChangedFiles([file]).api, false, file)
  }
})

test('UI evidence helper reads canonical PNG dimensions', () => {
  const buffer = Buffer.alloc(24)
  Buffer.from('89504e470d0a1a0a', 'hex').copy(buffer)
  buffer.writeUInt32BE(1440, 16)
  buffer.writeUInt32BE(900, 20)
  assert.deepEqual(pngDimensions(buffer), { width: 1440, height: 900 })
})

test('authorization selector includes identity, browser, Operaton, and database lanes', () => {
  const lanes = selectAuthzLanes([
    'packages/shared/src/services/platform-admin/identityProviderService.ts',
    'packages/frontend-host/src/features/platform-admin/access/Page.tsx',
    'packages/shared/src/infrastructure/persistence/migrations/Backstop.ts',
    'test/e2e/operaton-container/customer-sidecar-backstop.test.mjs',
  ])
  for (const lane of ['structure', 'identity', 'protocols', 'browser', 'accessibility', 'operatonBackstop', 'databasePortability']) {
    assert.ok(lanes.includes(lane), `missing ${lane}`)
  }
})

test('contract parity reports missing tests for an undocumented public schema change', () => {
  const result = analyzeParity(['packages/shared/src/schemas/platform-admin/example.ts'])
  assert.equal(result.surfaces.api, true)
  assert.ok(result.findings.some((finding) => finding.code === 'missing-tests' && finding.severity === 'error'))
  assert.ok(result.findings.some((finding) => finding.code === 'missing-docs'))
})

test('contract parity routes a bootstrap-only implementation change to API documentation review', () => {
  const result = analyzeParity(['packages/backend-host/src/plugins/pluginRuntime.ts'])
  assert.equal(result.surfaces.api, true)
  assert.ok(result.findings.some(({ code }) => code === 'verify-route-openapi'))
  assert.ok(result.findings.some(({ code, severity }) => code === 'missing-tests' && severity === 'error'))
  assert.ok(result.findings.some(({ code }) => code === 'missing-docs'))
  const unrelated = analyzeParity(['scripts/format.mjs'])
  assert.equal(unrelated.surfaces.api, false)
  assert.equal(unrelated.findings.length, 0)
  assert.equal(analyzeParity(['packages/backend-host/src/plugins/pluginRuntime.test.ts']).surfaces.routes, false)
  assert.equal(analyzeParity(['packages/backend-host/src/app.ts']).surfaces.routes, true)
})
