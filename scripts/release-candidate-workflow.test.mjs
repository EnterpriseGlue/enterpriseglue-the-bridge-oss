import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import test from 'node:test'
import { classifyChangedFiles } from './ci-change-classifier.mjs'
import { checkDiagnosticDocs, checkReference, checkRelatedLinks } from './release-config-bundle-docs.mjs'
import { diagnostics, reference } from './lib/config-bundle-diagnostics.mjs'
import './config-bundle-ci-contract.test.mjs'
import { mkdtemp, mkdir, writeFile, rm, utimes } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'

const read = (relative) => readFile(new URL(relative, import.meta.url), 'utf8')
const artifactHelper = await read('./release-candidate-artifacts.sh')

const [
  stage,
  docker,
  dockerReusable,
  hostChart,
  toolchain,
  packages,
  fetchCandidate,
  detect,
  releasePlease,
  autoMerge,
  releaseAutopilot,
] = await Promise.all([
  read('../.github/workflows/release-candidate-stage.yml'),
  read('../.github/workflows/docker-images.yml'),
  read('../.github/workflows/docker-images-reusable.yml'),
  read('../.github/workflows/host-chart-release.yml'),
  read('../.github/workflows/plugin-toolchain-release.yml'),
  read('../.github/workflows/plugin-package-release.yml'),
  read('./fetch-release-candidate.sh'),
  read('../.github/workflows/ci-detect-reusable.yml'),
  read('../.github/workflows/release-please.yml'),
  read('../.github/workflows/auto-merge-label.yml'),
  read('../.github/workflows/release-autopilot-reusable.yml'),
])

test('candidate staging is downstream of successful exact merge-queue CI', () => {
  assert.match(stage, /workflow_run:\n\s+workflows: \[CI\]/)
  assert.match(stage, /run\.event !== 'merge_group'/)
  assert.match(stage, /run\.conclusion !== 'success'/)
  assert.match(stage, /release-please--branches--/)
  assert.match(stage, /context: 'Release candidate staged'/)
  assert.match(stage, /candidate-\$\{releaseTag\}-\$\{sourceRef\.slice\(0, 12\)\}/)
  assert.match(stage, /Privileged candidate staging accepts only the exact generated Release Please delta/)
  assert.match(stage, /pull\.base\?\.sha/)
  assert.match(stage, /baseRef !== context\.sha/)
  assert.match(stage, /commit\.parents\?\.\[0\]\?\.sha !== baseRef/)
})

test('all four chart transfers precede toolchain image builds and retain signing before handoff', () => {
  const job = stage.slice(stage.indexOf('\n  stage-toolchain:\n'), stage.indexOf('\n  publish-receipt:\n'))
  const build = job.indexOf('installer_ref="$(stage_image')
  const sign = job.indexOf('for subject in "$host_chart_ref" "$runtime_chart_ref" "$rbac_chart_ref" "$manager_chart_ref"')
  assert.ok(build > 0 && sign > build)
  assert.equal(job.slice(0, build).match(/="\$\(stage_chart /g)?.length, 4)
  assert.match(job.slice(sign), /release-candidate-sign\.sh "\$subject" "\$CERTIFICATE_IDENTITY"[^]*?GITHUB_OUTPUT/)
})

test('the candidate receipt only signs a confirmed upload or the identical existing manifest', () => {
  const receipt = stage.slice(stage.indexOf('\n  publish-receipt:\n'), stage.indexOf('\n  finalize:\n'))
  assert.match(receipt, /registry=scripts\/release-publication-registry\.mjs\n\s+existing="\$\(node "\$registry" lookup "\$repository:\$tag"\)"/)
  assert.doesNotMatch(receipt, /oras resolve .*\|\| true/)
  assert.match(receipt, /oras push --export-manifest "\$manifest"[^]*?digest="\$\(node "\$registry" confirm "\$repository:\$tag" "\$manifest"\)"\n\s+else/)
  assert.match(receipt, /oras pull "\$repository@\$existing"[^]*?diff -qr "\$payload" "\$comparison"[^]*?\[\[ "\$digest" == "\$existing" \]\][^]*?subject="\$repository@\$digest"\n\s+bash scripts\/release-candidate-sign\.sh "\$subject"/)
})

test('the Operaton download is built from approved release source and immutable on retry', () => {
  const publication = releasePlease.slice(
    releasePlease.indexOf('      - name: Publish the versioned Operaton Compose download'),
    releasePlease.indexOf('      - name: Observe actual publication progress'),
  )
  assert.match(publication, /steps\.publication\.outputs\.is_release == 'true'/)
  assert.match(publication, /\.artifacts\/release-source\/scripts\/build-selfhost-operaton-kit\.py/)
  assert.match(publication, /gh release download[\s\S]*cmp[\s\S]*gh release upload/)
  assert.doesNotMatch(publication, /--clobber/)
})

test('candidate staging validates the release-only delta before exact artifact checkout', () => {
  const validator = stage.slice(
    stage.indexOf('  validate-source:\n'),
    stage.indexOf('  qualify-database-adapters:\n'),
  )
  assert.match(validator, /permissions:\n\s+contents: read/)
  assert.match(validator, /compareCommitsWithBasehead/)
  assert.match(validator, /github\.rest\.repos\.getContent/)
  assert.doesNotMatch(validator, /actions\/checkout/)
  assert.doesNotMatch(stage, /^\s+ref: \$\{\{ needs\.resolve\.outputs\.source_ref \}\}$/gm)
  assert.doesNotMatch(stage, /release-candidate-overlay/)
  assert.match(stage, /candidateChart !== expectedChart/)
  assert.match(stage, /Derive the validated host-chart release metadata/)
  assert.match(stage, /sync-host-chart-release-version\.mjs/)
  assert.match(stage, /derive_release_metadata == 'true'/)
  assert.doesNotMatch(dockerReusable, /checkout_ref:/)
  assert.match(stage, /stage-application-images:[\s\S]*needs: \[resolve, validate-source\]/)
  assert.match(dockerReusable, /ref: \$\{\{ inputs\.source_ref \|\| github\.sha \}\}/)
  assert.equal(dockerReusable.match(/persist-credentials: false/g)?.length, 3)
})

test('the public repository policy only allows four metadata workflows on pull_request_target', async () => {
  const workflowDirectory = new URL('../.github/workflows/', import.meta.url)
  const policy = JSON.parse(await read('./pr-release-automation-policy.json'))
  const targets = [
    'auto-merge-label.yml',
    'pr-ai-assistant.yml',
    'pr-release-labeler.yml',
    'release-autopilot.yml',
  ]
  assert.equal(policy.enforcement, 'active')
  assert.deepEqual(policy.conditions, {
    workflow_path: { include: targets.map(name => `.github/workflows/${name}`), exclude: [] },
  })
  assert.deepEqual(policy.rules, [
    { type: 'restrict_action_events', parameters: { allowed_events: ['pull_request_target'] } },
  ])

  const actual = []
  for (const name of (await readdir(workflowDirectory)).filter(file => /\.ya?ml$/.test(file)).sort()) {
    const source = await read(`../.github/workflows/${name}`)
    if (/^  pull_request_target:/m.test(source)) actual.push(name)
    if (!targets.includes(name) && name !== 'release-autopilot-reusable.yml') continue

    // Inspect the called workflow too. No shell, checkout, artifacts or PR expressions in scripts.
    assert.doesNotMatch(source, /^\s*(?:-\s*)?(?:run|container|services)\s*:/m, name)
    assert.doesNotMatch(source, /\bsecrets\s*:\s*['"]?inherit\b/, name)
    const actions = [...source.matchAll(/^\s*(?:-\s*)?uses:\s*(\S+)/gm)].map(match => match[1])
    assert.ok(actions.length, name)
    for (const action of actions) {
      if (name === 'release-autopilot.yml') {
        assert.equal(action, './.github/workflows/release-autopilot-reusable.yml')
      } else {
        assert.match(action, /^(?:actions\/github-script|peter-evans\/enable-pull-request-automerge)@[a-f0-9]{40}$/, name)
      }
    }
    const scripts = [...source.matchAll(/^          script: \|\n((?: {12}.*\n|\n)*)/gm)]
    assert.equal(scripts.length, actions.filter(action => action.startsWith('actions/github-script@')).length)
    for (const script of scripts) {
      assert.doesNotMatch(script[1], /\$\{\{|\b(?:eval|exec|require)\s*\(/, name)
    }
    if (name === 'pr-ai-assistant.yml' || name === 'pr-release-labeler.yml') {
      assert.doesNotMatch(source, /^  contents:/m)
      assert.match(source, /github\.event\.pull_request\.head\.repo\.id == github\.event\.repository\.id && secrets\./)
    }
  }
  assert.deepEqual(actual, targets)
})

test('auto-merge preserves the qualified merge-group commit identity', () => {
  assert.match(autoMerge, /merge-method: merge/)
  assert.doesNotMatch(autoMerge, /merge-method: squash/)
  assert.match(releaseAutopilot, /merge-method: merge/)
  assert.doesNotMatch(releaseAutopilot, /merge-method: squash/)
})

test('candidate staging qualifies every public artifact before recording success', () => {
  for (const job of [
    'validate-source',
    'qualify-database-adapters',
    'qualify-database-matrix',
    'qualify-operaton-browser',
    'stage-application-images',
    'stage-managed-shard-bootstrap',
    'qualify-application-images',
    'stage-toolchain',
    'publish-receipt',
  ]) {
    assert.match(stage, new RegExp(`\\b${job}\\b`))
  }
  assert.match(stage, /database: \[postgres, mysql, mssql, oracle, spanner\]/)
  assert.match(stage, /run-engine-tenancy-database-matrix\.mjs --database=\$\{\{ matrix\.database \}\}/)
  assert.match(stage, /Verify five-adapter schema equivalence/)
  assert.match(stage, /\[\.\[\]\.schemaFingerprint\] \| unique \| length/)
  assert.match(stage, /DATABASE_MATRIX_RESULT/)
  assert.match(stage, /operaton\/operaton@sha256:0843bc2b4cedf1d01fdc965203f8c213c3d63a810d49c43fc141608a6f9bb813/)
  assert.match(stage, /OPERATON_BROWSER_RESULT/)
  assert.match(stage, /operaton-backstop-browser\.spec\.ts/)
  assert.match(stage, /smoke-images-local\.sh/)
  assert.match(stage, /--force-oracle/)
  assert.match(stage, /Run Mission Control browser journey on exact candidate images/)
  assert.match(stage, /Qualify the Operaton Compose download on exact candidate images[\s\S]*?test-selfhost-operaton-kit\.py --live --tag/)
  assert.match(stage, /test:e2e:smoke:postgres:images/)
  assert.match(stage, /release-candidate-image-browser-/)
  assert.match(stage, /--severity CRITICAL,HIGH,MEDIUM,LOW,UNKNOWN/)
  assert.match(stage, /--volume "\$GITHUB_WORKSPACE\/\.trivyignore:\/workspace\/\.trivyignore:ro"/)
  assert.match(stage, /--ignorefile \/workspace\/\.trivyignore/)
  assert.match(stage, /plugin-installer:\$installer_version-\$SOURCE_REF/)
  assert.match(stage, /source scripts\/release-candidate-artifacts\.sh/)
  assert.match(artifactHelper, /release-candidates\/charts\/\$SOURCE_REF\/\$chart/)
  assert.match(artifactHelper, /helm-chart-archive\.mjs compare "\$archive" "\$pulled" >&2 \|\| return 1/)
  assert.match(stage, /release-candidate-receipt\.mjs create/)
  assert.match(stage, /infra\/docker\/managed-shard-bootstrap\/Dockerfile/)
  assert.match(stage, /run-managed-shard-bootstrap-postgres\.sh/)
  assert.match(stage, /verify-oci-image-metadata\.mjs managedShardBootstrap/)
  assert.match(stage, /release-candidate-sign\.sh "\$BOOTSTRAP_IMAGE@\$BOOTSTRAP_DIGEST" "\$CERTIFICATE_IDENTITY"/)
  assert.match(stage, /release-candidate-sign\.sh "\$subject" \\\n\s+"\$GITHUB_SERVER_URL\/\$GITHUB_REPOSITORY\/\.github\/workflows\/release-candidate-stage\.yml@refs\/heads\/main"/)
  for (const component of ['BACKEND', 'FRONTEND']) {
    assert.ok(dockerReusable.includes('release-candidate-sign.sh "$' + component + '_IMAGE@$' + component + '_DIGEST" "$CERTIFICATE_IDENTITY"'))
  }
  assert.match(stage, /results\.every\(\(result\) => result === 'success'\)/)
})

test('candidate signing requires verified proof and bounds recovery from an equivalent log entry', async t => {
  const subject = 'ghcr.io/enterpriseglue/candidate@sha256:' + 'a'.repeat(64)
  const identity = 'https://github.com/EnterpriseGlue/enterpriseglue-the-bridge-oss/.github/workflows/release-candidate-stage.yml@refs/heads/main'
  const cases = [
    ['success', 'ok', 'ok', 'sign verify', 0],
    ['signature already published', 'conflict', 'ok', 'sign verify', 0],
    ['fresh signing required', 'conflict ok', 'missing ok', 'sign verify sign verify', 0],
    ['second conflict', 'conflict conflict', 'missing', 'sign verify sign', 1],
    ['identity mismatch during recovery', 'conflict', 'invalid', 'sign verify', 1],
    ['registry denied during recovery', 'conflict', 'denied', 'sign verify', 1],
    ['other signing failure', 'denied', 'ok', 'sign', 1],
    ['brief registry read delay', 'ok', 'missing ok', 'sign verify verify', 0],
    ['signature stays absent', 'ok', 'missing missing', 'sign verify verify', 1],
    ['invalid signature after signing', 'ok', 'invalid', 'sign verify', 1],
    ['tag in place of digest', 'ok', 'ok', '', 1],
  ]
  for (const [name, sign, verify, calls, status] of cases) {
    await t.test(name, async () => {
      const directory = await mkdtemp(path.join(tmpdir(), 'eg-candidate-sign-'))
      try {
        await writeFile(path.join(directory, 'cosign'), `#!/usr/bin/env node
const assert = require('node:assert/strict')
const fs = require('node:fs')
const [mode, ...args] = process.argv.slice(2)
const { EXPECTED_SUBJECT: subject, EXPECTED_IDENTITY: identity } = process.env
if (mode === 'sign') {
  assert.deepEqual(args, ['--yes', '--registry-referrers-mode=oci-1-1', subject])
  assert.equal(process.env.COSIGN_EXPERIMENTAL, '1')
} else {
  assert.equal(mode, 'verify')
  assert.deepEqual(args, ['--certificate-identity', identity, '--certificate-oidc-issuer', 'https://token.actions.githubusercontent.com', subject])
}
fs.appendFileSync('calls', mode + '\\n')
const [outcome, ...outcomes] = fs.readFileSync(mode, 'utf8').trim().split(' ')
fs.writeFileSync(mode, outcomes.join(' '))
if (outcome === 'ok') process.exit(0)
const messages = {
  conflict: 'Error: signing [' + subject + ']: signing digest: signing bundle: error signing bundle: [POST /api/v1/log/entries][409] createLogEntryConflict {"code":409,"message":"an equivalent entry already exists in the transparency log"}',
  missing: 'Error: no signatures found\\nerror during command execution: no signatures found',
  invalid: 'Error: certificate identity mismatch',
  denied: 'Error: registry response HTTP 403'
}
assert.ok(messages[outcome])
console.error(messages[outcome])
process.exit(1)
`, { mode: 0o700 })
        await writeFile(path.join(directory, 'sleep'), '#!/usr/bin/env bash\nexit 0\n', { mode: 0o700 })
        await writeFile(path.join(directory, 'sign'), sign)
        await writeFile(path.join(directory, 'verify'), verify)
        await writeFile(path.join(directory, 'calls'), '')
        const result = spawnSync('bash', [
          new URL('./release-candidate-sign.sh', import.meta.url).pathname,
          name === 'tag in place of digest' ? subject.split('@')[0] + ':latest' : subject,
          identity,
        ], {
          cwd: directory,
          env: { ...process.env, PATH: directory + path.delimiter + process.env.PATH, EXPECTED_SUBJECT: subject, EXPECTED_IDENTITY: identity },
          encoding: 'utf8',
        })
        assert.equal(result.status, status, result.stderr)
        assert.equal((await readFile(path.join(directory, 'calls'), 'utf8')).trim().replaceAll('\n', ' '), calls)
      } finally {
        await rm(directory, { recursive: true, force: true })
      }
    })
  }
})

test('real variable transport runs in the required existing pinned-engine qualification', async () => {
  const job = stage.slice(stage.indexOf('  qualify-operaton-browser:\n'), stage.indexOf('  stage-application-images:\n'))
  const command = 'pnpm run test:operaton-variable-values'
  assert.match(job, /OPERATON_VARIABLE_FIXTURE_URL: http:\/\/127\.0\.0\.1:18080\/engine-rest/)
  assert(job.indexOf('Start pinned Operaton 2.1.0') < job.indexOf(command))
  assert(job.indexOf(command) < job.indexOf('Run real Operaton process overview'))
  const step = job.slice(job.indexOf('      - name: Qualify native JSON'), job.indexOf('      - name: Run real Operaton process overview'))
  assert.doesNotMatch(step, /continue-on-error|if:|\|\| true/)
  const manifest = JSON.parse(await read('../package.json'))
  assert.match(manifest.scripts['test:operaton-variable-values'], /test\/qualification\/operaton-variable-values\.test\.ts/)
})

test('candidate signatures bind the schema-epoch manifest in the image, chart, payload and receipt', async () => {
  const receiptContract = await read('./release-candidate-receipt.mjs')
  assert.match(stage, /node scripts\/schema-epoch-manifest\.mjs verify/)
  assert.match(stage, /cp packages\/shared\/src\/schema-epoch-manifest\.json "\$metadata_output\/schema-epoch-manifest\.json"/)
  assert.match(stage, /find charts packages metadata -type f/)
  assert.match(receiptContract, /schemaEpoch/)
  assert.match(stage, /managed-shard-bootstrap-manifest\.mjs --check/)
  assert.match(stage, /cp infra\/database\/managed-shard-bootstrap-manifest\.json "\$metadata_output\/managed-shard-bootstrap-manifest\.json"/)
  assert.match(stage, /--managedShardBootstrap "\$MANAGED_SHARD_BOOTSTRAP_REF"/)
  assert.match(receiptContract, /managedShardBootstrap/)
  assert.match(dockerReusable, /dist\/packages\/shared\/src\/schema-epoch-manifest\.json/)
  assert.match(dockerReusable, /dist\/packages\/shared\/dist\/schema-epoch-manifest\.json/)
  assert.match(dockerReusable, /backend schema-epoch manifest differs from protected source/)
  assert.match(dockerReusable, /import\('\.\/dist\/packages\/shared\/dist\/db\/run-migrations\.js'\)/)
  assert.match(dockerReusable, /import\('\.\/dist\/packages\/shared\/dist\/services\/platform-admin\/open-release-effect-cohort\.js'\)/)
  assert.match(dockerReusable, /backend schema-epoch entrypoints are not executable from the production package layout/)
})

test('candidate package planning authenticates to GitHub Packages', () => {
  const toolchainStage = stage.slice(
    stage.indexOf('  stage-toolchain:\n'),
    stage.indexOf('\n  publish-receipt:\n'),
  )
  assert.match(
    toolchainStage,
    /name: Set up Node\.js and GitHub Packages[\s\S]*registry-url: https:\/\/npm\.pkg\.github\.com[\s\S]*scope: "@enterpriseglue"/,
  )
  assert.match(
    toolchainStage,
    /name: Stage immutable toolchain artifacts[\s\S]*NODE_AUTH_TOKEN: \$\{\{ secrets\.GITHUB_TOKEN \}\}[\s\S]*publish-plugin-package-set\.mjs plan/,
  )
  assert.match(toolchainStage, /packages\/enterprise-plugin-api pack --pack-destination "\$plugin_package_output"/)
})

test('application release publication promotes candidate digests and delays aliases', () => {
  const applicationBuild = dockerReusable.slice(
    dockerReusable.indexOf('  build:\n'),
    dockerReusable.indexOf('\n  publish:\n'),
  )
  assert.match(dockerReusable, /source_ref:/)
  assert.match(dockerReusable, /ref: \$\{\{ inputs\.source_ref \|\| github\.sha \}\}/)
  assert.match(dockerReusable, /ref: \$\{\{ needs\.prepare\.outputs\.source_revision \}\}/)
  assert.match(dockerReusable, /Verify exact image source checkout/)
  assert.match(dockerReusable, /Verify exact manifest source checkout/)
  assert.match(dockerReusable, /image_version:/)
  assert.match(dockerReusable, /platform: linux\/amd64/)
  assert.match(dockerReusable, /platform: linux\/arm64/)
  assert.equal(dockerReusable.match(/runner: ubuntu-24\.04-arm/g)?.length, 2)
  assert.equal(dockerReusable.match(/runner: ubuntu-24\.04\n/g)?.length, 2)
  assert.match(applicationBuild, /runs-on: \$\{\{ matrix\.runner \}\}/)
  assert.doesNotMatch(applicationBuild, /runs-on: ubuntu-latest/)
  assert.doesNotMatch(
    applicationBuild,
    /setup-qemu-action/,
  )
  assert.equal(dockerReusable.match(/component: backend/g)?.length, 2)
  assert.equal(dockerReusable.match(/component: frontend/g)?.length, 2)
  assert.match(dockerReusable, /org\.opencontainers\.image\.revision=\$\{\{ needs\.prepare\.outputs\.source_revision \}\}/)
  assert.match(dockerReusable, /cache-from: type=registry,ref=\$\{\{ steps\.component\.outputs\.cache_ref \}\}/)
  assert.match(dockerReusable, /cache-to: type=registry,ref=\$\{\{ steps\.component\.outputs\.cache_ref \}\},mode=max/)
  assert.match(dockerReusable, /needs: \[prepare, build\]/)
  assert.match(dockerReusable, /Assemble and expose exact multi-platform build digests/)
  assert.match(dockerReusable, /docker buildx imagetools create -t "\$image:\$IMAGE_TAG" "\$\{sources\[@\]\}"/)
  assert.match(docker, /mode="promote"/)
  assert.match(docker, /fetch-release-candidate\.sh/)
  assert.match(docker, /Promote without rebuilding/)
  assert.match(docker, /\.subjects\.managedShardBootstrap\.subject/)
  assert.match(docker, /promote_or_verify "\$managed_shard_bootstrap_subject"/)
  assert.match(docker, /Immutable release tag \$target already points at/)
  const aliases = docker.slice(docker.indexOf('  promote-public-aliases:\n'))
  const jobSection = (job) => {
    const marker = `\n  ${job}:\n`
    const start = docker.indexOf(marker)
    assert.ok(start >= 0, `missing ${job} job`)
    const tail = docker.slice(start + marker.length)
    const nextJob = tail.search(/\n  [a-z0-9][a-z0-9-]*:\n/)
    return nextJob >= 0 ? tail.slice(0, nextJob) : tail
  }
  for (const gate of [
    'smoke-postgres-image-deploy',
    'smoke-postgres-image-deploy-exposed',
    'smoke-oracle-image-deploy',
    'security-published-scan',
  ]) {
    const section = jobSection(gate)
    assert.match(section, /needs: \[resolve, publish\]/)
    assert.match(section, /if:[\s\S]{0,160}always\(\)[\s\S]{0,160}needs\.publish\.result == 'success'/)
    assert.match(section, /needs\.publish\.outputs\.candidate_qualified != 'true'/)
    assert.match(aliases, new RegExp(`needs\\.${gate}\\.result == 'success'`))
  }
  const qualifiedPromotion = jobSection('verify-qualified-promotion')
  assert.match(qualifiedPromotion, /needs: \[resolve, publish\]/)
  assert.match(qualifiedPromotion, /needs\.publish\.outputs\.candidate_qualified == 'true'/)
  assert.match(qualifiedPromotion, /Verify public release tags retain candidate digest identity/)
  assert.match(qualifiedPromotion, /oras resolve "\$BACKEND_REF"/)
  assert.match(aliases, /needs\.verify-qualified-promotion\.result == 'success'/)
  assert.match(docker, /candidate_qualified=true/)
  assert.match(docker, /candidate_qualified=false/)
  assert.match(aliases, /if: >-\n\s+always\(\) &&/)
  assert.match(aliases, /dockerhub_backend:\$RELEASE_TAG/)
  assert.match(aliases, /\$BACKEND_IMAGE:latest/)
})

test('Release Please fails closed before creating a tag without a signed candidate', () => {
  const approval = releasePlease.indexOf('      - name: Resolve release preparation or explicitly approved publication\n')
  const verify = releasePlease.indexOf('      - name: Verify signed candidate before tag creation\n')
  const release = releasePlease.indexOf('      - name: Run Release Please\n')
  assert.ok(approval > 0 && verify > approval)
  assert.ok(release > verify)
  assert.match(releasePlease, /bash scripts\/fetch-release-candidate\.sh "\$SOURCE_REF" "\$RELEASE_TAG"/)
  assert.match(releasePlease, /SOURCE_REF: \$\{\{ steps\.publication\.outputs\.source_ref \}\}/)
  assert.match(releasePlease, /packages: write\n\s+id-token: write/)
  assert.ok(releasePlease.indexOf('Refresh security evidence for the exact frozen images') > verify)
  assert.ok(releasePlease.indexOf('Persist the signed publication identity before creating any tag') < release)
  assert.match(releasePlease, /release-publication-record-store\.sh save .* pre-tag/)
  assert.match(releasePlease, /node scripts\/release-publication-approval\.mjs/)
  assert.match(releasePlease, /skip-github-release: \$\{\{ steps\.publication\.outputs\.is_release != 'true' \}\}/)
  assert.match(releasePlease, /skip-github-pull-request: \$\{\{ steps\.publication\.outputs\.is_release == 'true' \}\}/)
  assert.match(releasePlease, /object\.sha !== sourceRef/)
})

test('charts and packages consume the signed candidate with a legacy recovery boundary', () => {
  assert.match(fetchCandidate, /cosign verify/)
  assert.match(fetchCandidate, /release-candidate-receipt\.mjs" verify/)
  assert.match(hostChart, /fetch-release-candidate\.sh/)
  assert.match(hostChart, /copy_chart_by_digest "\$candidate_subject" "\$CHART_REPOSITORY" "\$CHART_VERSION" \\\s+"\$CANDIDATE_PAYLOAD\/charts\/\$\(basename "\$CHART_ARCHIVE"\)"/)
  assert.match(hostChart, /LEGACY_RELEASE_WITHOUT_CANDIDATE=true/)
  assert.match(toolchain, /fetch-release-candidate\.sh/)
  assert.match(toolchain, /Bind toolchain images to the qualified candidate/)
  assert.match(toolchain, /copy_chart_by_digest "\$candidate_subject" "\$repository" "\$version" \\\s+"\$CANDIDATE_PAYLOAD\/charts\/\$\(basename "\$archive"\)" \|\| return 1/)
  assert.match(packages, /cp "\$CANDIDATE_PAYLOAD"\/packages\/plugin\/\*\.tgz/)
  assert.match(packages, /New package publications require the signed candidate release_tag/)
})

test('the previous published upgrade gates signing and is rechecked before publication', () => {
  const job = stage.slice(stage.indexOf('\n  qualify-application-images:\n'), stage.indexOf('\n  stage-toolchain:\n'))
  const check = job.match(/      - name: Upgrade from the previous published release[^]*?run: node scripts\/release-upgrade\.mjs qualify/)[0]
  assert.match(check, /id: upgrade/)
  assert.doesNotMatch(check, /if:|continue-on-error:/)
  assert.ok(check.includes('BACKEND_REF: ${{ needs.stage-application-images.outputs.backend_image }}@${{ needs.stage-application-images.outputs.backend_digest }}'))
  assert.ok(job.includes('upgrade: ${{ steps.upgrade.outputs.upgrade }}'))
  const signing = stage.slice(stage.indexOf('\n  publish-receipt:\n'), stage.indexOf('\n  finalize:\n'))
  assert.match(signing, /needs: \[.*qualify-application-images/)
  assert.ok(signing.includes('UPGRADE: ${{ needs.qualify-application-images.outputs.upgrade }}'))
  assert.match(signing, /release-candidate-receipt\.mjs create[^]*?--upgrade "\$UPGRADE"[^]*?release-candidate-sign\.sh/)
  const recheck = releasePlease.indexOf('node scripts/release-upgrade.mjs recheck "$candidate/release-candidate.json" .artifacts/release-publication/authorization.json')
  assert.ok(recheck > releasePlease.indexOf('bash scripts/fetch-release-candidate.sh'))
  assert.ok(recheck < releasePlease.indexOf('node scripts/release-publication-record.mjs create'))
})

test('diagnostic links and actionable sections gate candidate qualification and frozen publication', async () => {
  const tag = 'v0.48.2'
  assert.equal(checkDiagnosticDocs(tag), Object.keys(diagnostics).length)
  const markdown = await read('../' + reference)
  const heading = '## CONFIG_BUNDLE_API_VERSION_UNSUPPORTED'
  for (const end of ['-->', '--!>']) {
    const annotated = markdown.replace(heading, '<!-- release note\n' + heading + '\n' + end + '\n' + heading)
    assert.equal(checkReference(annotated, '', tag), Object.keys(diagnostics).length)
  }
  for (const broken of [
    markdown.replace(heading, '## Misspelled'),
    markdown + '\n' + heading,
    markdown.replace('**Action**', 'Missing remedy'),
    markdown.replace('**Impact**', 'Missing consequence'),
    markdown.replace(heading, '```\n' + heading + '\n```'),
    markdown.replace(heading, '~~~markdown\n' + heading + '\n~~~'),
    markdown.replace(heading, '<!--\n' + heading + '\n-->'),
    markdown.replace(heading, heading.replace('BUNDLE', 'BUN<!-- hidden -->DLE')),
    markdown.replace('**Action**', '**Act<!-- hidden -->ion**'),
  ]) assert.throws(() => checkReference(broken, '', tag))
  assert.throws(() => checkReference(markdown, 'CONFIG_BUNDLE_NOT_DOCUMENTED', tag), /Unregistered/)
  assert.throws(() => checkReference(markdown, '', 'main'))
  assert.throws(() => checkRelatedLinks('[guide](guide.md#missing)', () => '## Other heading'), /Missing documentation anchor/)
  assert.throws(() => checkRelatedLinks('[guide](../../private.md)', () => ''), /relative documentation link/)
  const stageJob = stage.slice(stage.indexOf('\n  qualify-application-images:\n'), stage.indexOf('\n  stage-toolchain:\n'))
  assert.ok(stageJob.includes('run: node scripts/release-config-bundle-docs.mjs "$RELEASE_TAG"'))
  const frozen = releasePlease.indexOf('node scripts/release-config-bundle-docs.mjs "$RELEASE_TAG" .artifacts/release-source')
  assert.ok(frozen > releasePlease.indexOf('bash scripts/fetch-release-candidate.sh'))
  assert.ok(frozen < releasePlease.indexOf('node scripts/release-publication-record.mjs create'))
})

test('candidate pipeline changes always re-run release readiness', () => {
  assert.match(detect, /node scripts\/ci-change-classifier\.mjs/)
  for (const changedPath of [
    '.github/workflows/release-candidate-stage.yml',
    'scripts/release-candidate-receipt.mjs',
    'scripts/release-upgrade.mjs',
    'scripts/release-upgrade-postgres.mjs',
    'scripts/release-upgrade-bundle.json',
    'scripts/release-config-bundle-docs.mjs',
    'scripts/lib/config-bundle-diagnostics.mjs',
    'scripts/config-bundle.mjs',
    'scripts/fixtures/config-bundle-legacy-governance.json',
    'docs/reference/configuration-bundle-diagnostics.md',
    'scripts/release-candidate-artifacts.sh',
    'scripts/fetch-release-candidate.sh',
  ]) {
    const classification = classifyChangedFiles([changedPath])
    assert.equal(classification.workflow_or_release, true, changedPath)
    assert.equal(classification.run_release_readiness, true, changedPath)
  }
})

test('the diagnostics guide only adds release readiness and unknown fixtures still get broad CI', () => {
  const docs = classifyChangedFiles([reference])
  assert.equal(docs.run_release_readiness, true)
  assert.equal(docs.run_documentation_guard, true)
  for (const lane of ['run_postgres', 'run_oracle', 'run_engine_browser', 'run_ci_images']) {
    assert.equal(docs[lane], false, lane)
  }
  assert.equal(classifyChangedFiles(['docs/reference/ordinary-guide.md']).run_release_readiness, false)
  const unknown = classifyChangedFiles(['scripts/fixtures/unknown-file.json'])
  assert.equal(unknown.unknown_high_risk, true)
  assert.equal(unknown.run_database_matrix, true)
})

test('chart consumers enforce source-bound subjects before either copying or reusing public tags', () => {
  for (const [workflow, marker] of [[hostChart, '      - name: Publish or verify immutable chart'], [toolchain, '      - name: Package and publish the fixed Helm charts']]) {
    const step = workflow.slice(workflow.indexOf(marker))
    assert.match(step, /source scripts\/release-candidate-artifacts\.sh/)
    assert.ok(step.indexOf('candidate_chart_subject') < step.indexOf('candidate_resolve_optional'))
    assert.ok(step.indexOf('candidate_compare_chart') < step.indexOf('copy_chart_by_digest'))
    assert.ok(step.indexOf('candidate_resolve_optional') < step.indexOf('copy_chart_by_digest'))
    assert.doesNotMatch(step, /oras cp -r "\$candidate_subject"/)
  }
})

// Execute the actual sourced functions through Bash command substitutions, with
// only registry/build transports replaced. A real canonical archive comparison
// ensures the regression does not merely assert a changed workflow string.
const chartSource = 'a'.repeat(40)
const chartDigest = `sha256:${'b'.repeat(64)}`
const publicChartDigest = `sha256:${'c'.repeat(64)}`
const chartName = 'enterpriseglue-host'
const candidateChartRepository = `ghcr.io/enterpriseglue/release-candidates/charts/${chartSource}/${chartName}`

async function artifactHarness(t, { mode = 'candidate', failure = '', action = 'chart', source = chartSource, name = chartName } = {}) {
  const directory = await mkdtemp(path.join(tmpdir(), 'eg-candidate-chart-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const chart = path.join(directory, name)
  await mkdir(chart)
  await writeFile(path.join(chart, 'Chart.yaml'), 'name: ' + name + '\nversion: 0.1.20\n')
  await writeFile(path.join(chart, 'values.yaml'), 'runtimeRole: eg_shard_runtime\n')
  const archive = path.join(directory, 'candidate.tgz')
  execFileSync('tar', ['-czf', archive, '-C', directory, name])
  await writeFile(path.join(chart, 'values.yaml'), failure === 'compare' ? 'oldPayload: true\n' : 'runtimeRole: eg_shard_runtime\n')
  // Semantically equivalent, byte-distinct archive metadata models a retry.
  await utimes(path.join(chart, 'values.yaml'), new Date('2020-01-01'), new Date('2020-01-01'))
  const stored = path.join(directory, 'stored.tgz')
  execFileSync('tar', ['-czf', stored, '-C', directory, name])
  const archiveDigest = 'sha256:' + createHash('sha256').update(await readFile(archive)).digest('hex')
  const storedDigest = 'sha256:' + createHash('sha256').update(await readFile(stored)).digest('hex')
  const log = path.join(directory, 'calls')
  await writeFile(log, '')
  const shell = `
set -euo pipefail
source "$HELPER"
sleep() { printf 'sleep %s\\n' "$1" >> "$CALLS"; }
missing() { echo "Error response from registry: failed to resolve digest: $1: not found" >&2; return 1; }
oras() {
  printf 'oras %s\\n' "$*" >> "$CALLS"
  case "$1" in
    resolve)
      if [[ "$2" == *:sha256-* ]]; then missing "$2"; return 1; fi
      if [[ "$MODE" == public && "$2" == *release-candidates* && -f "$STATE.copy" ]]; then
        if [[ "$2" == *@* ]]; then
          if [[ "$FAILURE" == invisible ]]; then missing "$2"; return 1; fi
          if [[ "$FAILURE" == wrong-resolve ]]; then printf '%s' "$OTHER"; return 0; fi
          if [[ "$2" == *@"$DIGEST" ]]; then printf '%s' "$DIGEST"; else printf '%s' "$PUBLIC_DIGEST"; fi
        elif [[ "$FAILURE" == conflicting-tag || ( "$FAILURE" == changed-tag && -f "$STATE" ) ]]; then printf '%s' "$OTHER"
        elif [[ "$FAILURE" == lookup-after-copy ]]; then echo '403 Forbidden' >&2; return 1
        elif [[ "$FAILURE" == already-tagged ]]; then printf '%s' "$PUBLIC_DIGEST"
        elif [[ ! -f "$STATE" ]]; then missing "$2"; return 1
        elif [[ "$FAILURE" == final-resolve ]]; then return 1
        else printf '%s' "$PUBLIC_DIGEST"; fi
        return 0
      fi
      if [[ -f "$STATE.uploaded" ]]; then
        if [[ "$2" == *@"$DIGEST" ]]; then
          if [[ "$FAILURE" == unauthorized ]]; then echo "403 Forbidden" >&2; return 1; fi
          if [[ "$FAILURE" == absent ]]; then missing "$2"; return 1; fi
          if [[ "$FAILURE" == delayed && ! -f "$STATE.visible" ]]; then touch "$STATE.visible"; missing "$2"; return 1; fi
          if [[ "$FAILURE" == wrong-digest ]]; then printf '%s' "$PUBLIC_DIGEST"; else printf '%s' "$DIGEST"; fi
        elif [[ "$FAILURE" == conflict || ( -f "$STATE" && "$FAILURE" == changed ) ]]; then printf '%s' "$PUBLIC_DIGEST"
        elif [[ "$FAILURE" == uncertain ]]; then echo 'connection reset' >&2; return 1
        elif [[ "$FAILURE" == visible ]]; then printf '%s' "$DIGEST"
        elif [[ ! -f "$STATE" || "$FAILURE" == unreadable ]]; then missing "$2"; return 1
        else printf '%s' "$DIGEST"; fi
        return 0
      fi
      if [[ "$FAILURE" == lookup ]]; then echo 'unauthorized: access denied' >&2; return 1; fi
      if [[ "$FAILURE" == forbidden ]]; then echo 'Error response from registry: 403 Forbidden' >&2; return 1; fi
      if [[ "$FAILURE" == network ]]; then echo 'read: connection reset by peer' >&2; return 1; fi
      if [[ "$FAILURE" == credential ]]; then echo 'credential helper file not found' >&2; return 1; fi
      if [[ "$FAILURE" == mixed ]]; then printf 'network error\\nError response from registry: failed to resolve digest: %s: not found\\n' "$2" >&2; return 1; fi
      if [[ "$FAILURE" == wrong-reference ]]; then echo 'Error response from registry: failed to resolve digest: another: not found' >&2; return 1; fi
      if [[ -f "$STATE" ]]; then
        [[ "$FAILURE" != final-resolve ]] || return 1
        if [[ "$FAILURE" == invalid-digest ]]; then printf invalid; elif [[ "$MODE" == public ]]; then printf '%s' "$PUBLIC_DIGEST"; else printf '%s' "$DIGEST"; fi
      elif [[ "$MODE" == candidate && "$2" == *release-candidates* ]]; then
        if [[ "$FAILURE" == invalid-digest ]]; then printf invalid; else printf '%s' "$DIGEST"; fi
      elif [[ "$MODE" == public && "$2" != *release-candidates* ]]; then printf '%s' "$PUBLIC_DIGEST"
      else echo "Error response from registry: failed to resolve digest: $2: not found" >&2; return 1; fi ;;
    manifest)
      [[ "$FAILURE" != manifest ]] || return 1
      if [[ "$MODE" == recovery || "$MODE" == public ]]; then
        version=0.1.20
        if [[ "$MODE" == public ]]; then LAYER="$STORED_DIGEST"; fi
        if [[ "$FAILURE" == wrong-version ]]; then version=0.1.21; fi
        if [[ "$FAILURE" == wrong-layer ]]; then LAYER="$PUBLIC_DIGEST"; fi
        printf '{"annotations":{"org.opencontainers.image.title":"%s","org.opencontainers.image.version":"%s"},"config":{"mediaType":"application/vnd.cncf.helm.config.v1+json"},"layers":[{"mediaType":"application/vnd.cncf.helm.chart.content.v1.tar+gzip","digest":"%s"}]}' "$CHART_NAME" "$version" "$LAYER"
        return 0
      fi
      if [[ "$FAILURE" == malformed-manifest ]]; then printf '{}'; else printf '{"layers":[{"mediaType":"application/vnd.cncf.helm.chart.content.v1.tar+gzip","digest":"%s"}]}' "$DIGEST"; fi ;;
    blob) [[ "$FAILURE" != blob ]] || return 1
      if [[ "$MODE" == recovery && "$FAILURE" != compare ]]; then cp "$ARCHIVE" "$4"; else cp "$STORED" "$4"; fi ;;
    tag) [[ "$FAILURE" != tag ]] || return 1; touch "$STATE" ;;
    discover)
      [[ "$FAILURE" != discover ]] || return 1
      if [[ "$FAILURE" == malformed-graph ]]; then echo '{}'; return 0; fi
      if [[ "$4" == *release-candidates* && "$FAILURE" == incomplete ]]; then
        printf '{"digest":"%s","referrers":[]}' "$PUBLIC_DIGEST"
      else
        printf '{"digest":"%s","referrers":[{"digest":"%s","referrers":[]}]}' "$PUBLIC_DIGEST" "$DIGEST"
      fi ;;
    cp)
      [[ "$FAILURE" != copy ]] || return 1
      printf 'Copying manifest\\n'
      if [[ ! -f "$STATE.copy" || "$FAILURE" == repeated ]]; then
        touch "$STATE.copy"
        case "$FAILURE" in
          ambiguous-copy) echo '403 Forbidden' >&2; failed="$PUBLIC_DIGEST" ;;
          unrelated) failed="$OTHER" ;;
          delayed-referrer) failed="$DIGEST" ;;
          delayed-root|repeated|invisible|wrong-resolve) failed="$PUBLIC_DIGEST" ;;
          *) return 0 ;;
        esac
        echo "Error response from registry: $failed: not found" >&2
        return 1
      fi ;;
    *) return 1 ;;
  esac
}
helm() {
  printf 'helm %s\\n' "$*" >> "$CALLS"
  [[ "$FAILURE" != push ]] || return 1
  if [[ "$MODE" == recovery ]]; then
    touch "$STATE.uploaded"
    if [[ "$FAILURE" == ambiguous ]]; then echo 'authentication failed' >&2; fi
    echo 'Error: failed to perform "Tag" on destination:' "$DIGEST: not found" >&2
    return 1
  fi
  touch "$STATE"
}
docker() { printf 'docker %s\\n' "$*" >> "$CALLS"; [[ "$FAILURE" != build ]] || return 1; touch "$STATE"; printf 'build diagnostic'; }
node() { shift; "$REAL_NODE" "$COMPARATOR" "$@"; }
if [[ "$ACTION" == image ]]; then
  subject="$(stage_image "ghcr.io/enterpriseglue/plugin-installer:0.2.9-$SOURCE_REF" Dockerfile 0.2.9)"
else
  subject="$(stage_chart "$ARCHIVE" "$CHART_NAME" 0.1.20)"
fi
printf '%s' "$subject"
printf 'sign\\n' >> "$CALLS"
`
  const result = spawnSync('bash', ['-c', shell], {
    encoding: 'utf8',
    env: { ...process.env, HELPER: new URL('./release-candidate-artifacts.sh', import.meta.url).pathname,
      COMPARATOR: new URL('./helm-chart-archive.mjs', import.meta.url).pathname, REAL_NODE: process.execPath,
      RUNNER_TEMP: directory, SOURCE_REF: source, MODE: mode, FAILURE: failure, ACTION: action, CHART_NAME: name, LAYER: archiveDigest,
      DIGEST: chartDigest, PUBLIC_DIGEST: publicChartDigest, STORED_DIGEST: storedDigest, OTHER: 'sha256:' + 'f'.repeat(64),
      CALLS: log, STATE: path.join(directory, 'written'),
      ARCHIVE: archive, STORED: stored, GITHUB_SERVER_URL: 'https://github.com', GITHUB_REPOSITORY: 'EnterpriseGlue/enterpriseglue-the-bridge-oss' },
  })
  return { ...result, calls: await readFile(log, 'utf8'), archive: await readFile(archive), stored: await readFile(stored) }
}

// Simulate a tag-based registry with five Sigstore attachments. Direct reads
// still work when discovery exposes only four, as in the staging failure.
async function indexHarness(t, failure = '') {
  const directory = await mkdtemp(path.join(tmpdir(), 'eg-referrers-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const hash = data => 'sha256:' + createHash('sha256').update(data).digest('hex')
  const mediaType = 'application/vnd.oci.image.manifest.v1+json'
  const manifests = []
  for (let i = 0; i < 5; i++) {
    const subject = failure === 'wrong-subject' && i === 4 ? chartDigest : publicChartDigest
    const bytes = JSON.stringify({ schemaVersion: 2, mediaType, subject: {digest: subject}, annotations: {i} })
    const digest = hash(bytes)
    await writeFile(path.join(directory, digest.slice(7)), bytes)
    manifests.push({digest, mediaType, size: Buffer.byteLength(bytes)})
  }
  const graph = {digest: publicChartDigest, referrers: manifests.map(({digest}) => ({digest, referrers: []}))}
  const index = JSON.stringify({schemaVersion: 2, mediaType: 'application/vnd.oci.image.index.v1+json',
    manifests: failure === 'partial-source' ? manifests.slice(1) : manifests})
  await writeFile(path.join(directory, 'index'), index)
  await writeFile(path.join(directory, 'all'), JSON.stringify(graph))
  await writeFile(path.join(directory, 'partial'), JSON.stringify({...graph, referrers: graph.referrers.slice(1)}))
  const script = `
set -euo pipefail
source "$HELPER"
cd "$RUNNER_TEMP"
sleep() { :; }
candidate_verify_and_tag_chart() { touch tagged; }
oras() {
  printf '%s\\n' "$*" >> calls
  case "$1 $2" in
    "discover "*)
      if [[ "$4" == dest/* && ( ! -f indexed || "$FAILURE" == incomplete ) ]]; then cat partial; else cat all; fi ;;
    "resolve source/"*)
      if [[ "$FAILURE" == drift && -f copied ]]; then echo "$OTHER"; else echo "$INDEX"; fi ;;
    "resolve dest/chart:sha256-"*)
      if [[ "$FAILURE" == conflict ]]; then echo "$OTHER"
      elif [[ -f indexed ]]; then echo "$INDEX"
      else echo "Error response from registry: failed to resolve digest: $2: not found" >&2; return 1; fi ;;
    "resolve dest/chart:0.1.20") [[ -f tagged ]] || return 1; echo "$ROOT" ;;
    "resolve dest/chart@"*) echo "\${2##*@}" ;;
    "manifest fetch")
      if [[ "$3" == source/* ]]; then cat index
      elif [[ "$FAILURE" == corrupt ]]; then echo '{}'
      elif [[ "$FAILURE" == unavailable ]]; then return 1
      else cat "\${3##*:}"; fi ;;
    "manifest push")
      [[ "$3" == --descriptor && "$4" == dest/chart:sha256-* ]] || return 1
      cmp index "$5" || return 1
      touch indexed
      [[ "$FAILURE" != uncertain ]] || return 1
      printf '{"digest":"%s"}' "$INDEX" ;;
    "cp -r")
      [[ "$3" == --to-distribution-spec && "$4" == v1.1-referrers-api ]] || return 1
      touch copied ;;
    *) return 1 ;;
  esac
}
copy_chart_by_digest "source/chart@$ROOT" dest/chart 0.1.20 archive
test -f tagged
`
  const result = spawnSync('bash', ['-c', script], {encoding: 'utf8', env: {...process.env,
    RUNNER_TEMP: directory, ROOT: publicChartDigest, OTHER: chartDigest, INDEX: hash(index), FAILURE: failure,
    HELPER: new URL('./release-candidate-artifacts.sh', import.meta.url).pathname}})
  return {...result, calls: await readFile(path.join(directory, 'calls'), 'utf8'),
    tagged: (await readdir(directory)).includes('tagged')}
}

test('copy all five attachments, verify each immutable manifest and install one complete index before tagging', async t => {
  const result = await indexHarness(t)
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.calls.match(/manifest fetch dest/g)?.length, 5)
  assert.equal(result.calls.match(/manifest push /g)?.length, 1)
  assert.equal(result.tagged, true)
})

for (const failure of ['wrong-subject', 'unavailable', 'partial-source', 'corrupt', 'conflict', 'drift', 'uncertain', 'incomplete']) {
  test('chart index transfer stops before version tagging on ' + failure, async t => {
    const result = await indexHarness(t, failure)
    assert.equal(result.status, 1, result.stderr)
    assert.equal(result.tagged, false)
    assert.equal(result.calls.match(/manifest push /g)?.length ?? 0, ['uncertain', 'incomplete'].includes(failure) ? 1 : 0)
  })
}


for (const mode of ['candidate', 'public', 'new']) {
  test(`actual chart staging safely handles ${mode} identity without public writes`, async (t) => {
    const result = await artifactHarness(t, { mode })
    assert.equal(result.status, 0, result.stderr)
    assert.equal(result.stdout, `${candidateChartRepository}@${mode === 'public' ? publicChartDigest : chartDigest}`)
    assert.deepEqual(result.archive, result.stored, 'retained bundle chart must match exact OCI layer bytes')
    assert.match(result.calls, /sign\n$/)
    if (mode === 'candidate') assert.doesNotMatch(result.calls, /helm |oras cp/)
    if (mode === 'public') assert.ok(result.calls.includes('oras cp -r ghcr.io/enterpriseglue/charts/' + chartName + '@' + publicChartDigest + ' ' + candidateChartRepository + '\n'))
    if (mode === 'new') assert.match(result.calls, new RegExp(`helm push .* oci://ghcr.io/enterpriseglue/release-candidates/charts/${chartSource}`))
  })
}

for (const name of [chartName, 'enterpriseglue-plugin-runtime', 'enterpriseglue-plugin-installer-rbac', 'enterpriseglue-plugin-manager']) {
  test('restore only the verified missing candidate tag for ' + name, async t => {
    const result = await artifactHarness(t, { mode: 'recovery', failure: 'delayed', name })
    const repository = 'ghcr.io/enterpriseglue/release-candidates/charts/' + chartSource + '/' + name
    assert.equal(result.status, 0, result.stderr)
    assert.equal(result.stdout, repository + '@' + chartDigest)
    assert.equal(result.calls.match(/helm push/g)?.length, 1)
    assert.match(result.calls, /sleep 1\noras resolve .*@sha256:/)
    assert.deepEqual(result.calls.split('\n').filter(line => line.startsWith('oras tag ')),
      ['oras tag ' + repository + '@' + chartDigest + ' 0.1.20'])
    assert.match(result.calls, /oras blob fetch .*\noras resolve .*\noras tag .*\noras resolve .*\noras manifest fetch .*\noras blob fetch .*\nsign\n$/)
  })
}

test('reuse a matching tag that appeared during upload verification without writing again', async t => {
  const result = await artifactHarness(t, { mode: 'recovery', failure: 'visible' })
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.stdout, candidateChartRepository + '@' + chartDigest)
  assert.doesNotMatch(result.calls, /oras tag /)
})

for (const failure of ['delayed-root', 'delayed-referrer', 'already-tagged']) {
  test('recursive chart copy verifies the full transfer before tagging on ' + failure, async t => {
    const result = await artifactHarness(t, { mode: 'public', failure })
    assert.equal(result.status, 0, result.stderr)
    assert.equal(result.stdout, candidateChartRepository + '@' + publicChartDigest)
    assert.deepEqual(result.archive, result.stored)
    const copies = result.calls.split('\n').filter(line => line.startsWith('oras cp '))
    const tags = result.calls.split('\n').filter(line => line.startsWith('oras tag '))
    assert.equal(copies.length, failure === 'already-tagged' ? 1 : 2)
    assert.ok(copies.every(line => line === 'oras cp -r ghcr.io/enterpriseglue/charts/' + chartName + '@' + publicChartDigest + ' ' + candidateChartRepository))
    assert.deepEqual(tags, failure === 'already-tagged' ? [] : ['oras tag ' + candidateChartRepository + '@' + publicChartDigest + ' 0.1.20'])
    if (tags.length) {
      assert.match(result.calls, /oras cp .*\nsleep 1\noras resolve .*\noras cp .*\noras discover .*\noras resolve .*\noras manifest fetch .*\noras blob fetch .*\noras resolve .*\noras tag /)
    }
  })
}

for (const failure of ['discover', 'malformed-graph', 'repeated', 'invisible', 'wrong-resolve', 'unrelated',
  'ambiguous-copy', 'incomplete', 'conflicting-tag', 'lookup-after-copy', 'wrong-layer', 'tag', 'changed-tag']) {
  test('no signing after incomplete or ambiguous chart copy on ' + failure, async t => {
    const result = await artifactHarness(t, { mode: 'public', failure })
    assert.notEqual(result.status, 0, result.stderr)
    assert.equal(result.stdout, '')
    assert.doesNotMatch(result.calls, /sign|helm push/)
    assert.equal(result.calls.match(/oras tag /g)?.length ?? 0, ['tag', 'changed-tag'].includes(failure) ? 1 : 0)
    const count = ['discover', 'malformed-graph'].includes(failure) ? 0 : failure === 'repeated' ? 2 : 1
    assert.equal(result.calls.match(/oras cp /g)?.length ?? 0, count)
  })
}

for (const failure of ['ambiguous', 'unauthorized', 'absent', 'wrong-digest', 'manifest', 'wrong-version', 'wrong-layer',
  'blob', 'compare', 'conflict', 'uncertain', 'tag', 'changed', 'unreadable']) {
  test('interrupted Helm upload fails closed before signing on ' + failure, async t => {
    const result = await artifactHarness(t, { mode: 'recovery', failure })
    assert.notEqual(result.status, 0)
    assert.equal(result.stdout, '')
    assert.doesNotMatch(result.calls, /sign|oras cp/)
    assert.equal(result.calls.match(/helm push/g)?.length, 1)
    assert.equal(result.calls.match(/oras tag /g)?.length ?? 0, ['tag', 'changed', 'unreadable'].includes(failure) ? 1 : 0)
    assert.deepEqual(result.calls.match(/sleep \d/g) ?? [], ['absent', 'unreadable'].includes(failure) ? ['sleep 1', 'sleep 2', 'sleep 4'] : [])
  })
}

for (const [mode, failures] of [
  ['candidate', ['compare', 'manifest', 'malformed-manifest', 'blob', 'invalid-digest', 'lookup', 'forbidden', 'network', 'credential', 'mixed', 'wrong-reference']],
  ['public', ['compare', 'copy', 'final-resolve']],
  ['new', ['push', 'final-resolve', 'invalid-digest']],
]) {
  for (const failure of failures) test(`actual chart staging rejects ${mode}/${failure} before signing`, async (t) => {
    const result = await artifactHarness(t, { mode, failure })
    assert.notEqual(result.status, 0)
    assert.equal(result.stdout, '')
    assert.doesNotMatch(result.calls, /sign/)
    if (['compare', 'manifest', 'malformed-manifest', 'blob', 'lookup', 'forbidden', 'network', 'credential', 'mixed', 'wrong-reference'].includes(failure)) {
      assert.doesNotMatch(result.calls, /helm |oras cp/)
    }
  })
}

test('new candidate source uses a different namespace for the same semantic chart version', async (t) => {
  const source = 'd'.repeat(40)
  const result = await artifactHarness(t, { source, mode: 'new' })
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.stdout, `ghcr.io/enterpriseglue/release-candidates/charts/${source}/${chartName}@${chartDigest}`)
  assert.doesNotMatch(result.calls, new RegExp(chartSource))
})

for (const failure of ['build', 'final-resolve', 'invalid-digest', 'lookup', 'credential']) {
  test(`actual image command substitution rejects ${failure} before signing`, async (t) => {
    const result = await artifactHarness(t, { action: 'image', mode: 'new', failure })
    assert.notEqual(result.status, 0)
    assert.equal(result.stdout, '')
    assert.doesNotMatch(result.calls, /sign/)
  })
}

test('actual image command substitution emits only the immutable digest after a build', async (t) => {
  const result = await artifactHarness(t, { action: 'image', mode: 'new' })
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.stdout, `ghcr.io/enterpriseglue/plugin-installer@${chartDigest}`)
})

test('actual consumer subject validation rejects wrong source, chart, registry and legacy namespace', async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), 'eg-candidate-subject-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const receipt = path.join(directory, 'receipt.json')
  const charts = { hostChart: 'enterpriseglue-host', runtimeChart: 'enterpriseglue-plugin-runtime', installerRbacChart: 'enterpriseglue-plugin-installer-rbac', managerChart: 'enterpriseglue-plugin-manager' }
  for (const [key, chart] of Object.entries(charts)) {
    const valid = `ghcr.io/enterpriseglue/release-candidates/charts/${chartSource}/${chart}@${chartDigest}`
    for (const subject of [valid, valid.replace(chartSource, 'd'.repeat(40)), valid.replace(chart, 'unexpected-chart'), valid.replace('ghcr.io', 'attacker.invalid'), valid.replace(`${chartSource}/`, ''), valid.replace(chartDigest, 'not-a-digest')]) {
      await writeFile(receipt, JSON.stringify({ sourceRevision: chartSource, subjects: { [key]: { subject } } }))
      const result = spawnSync('bash', ['-c', 'set -euo pipefail; source "$1"; subject="$(candidate_chart_subject "$2" "$3")"; printf "%s" "$subject"', 'test', new URL('./release-candidate-artifacts.sh', import.meta.url).pathname, receipt, key], { encoding: 'utf8' })
      assert.equal(result.status === 0, subject === valid, subject)
      assert.equal(result.stdout, subject === valid ? valid : '')
    }
  }
})

test('actual plugin promotion function propagates identity, comparison and lookup failures through substitution', async (t) => {
  const body = toolchain.match(/          publish_or_verify_chart\(\) \{([\s\S]*?)\n          \}/)
  assert.ok(body, 'protected workflow must contain the promotion function under test')
  const directory = await mkdtemp(path.join(tmpdir(), 'eg-chart-promotion-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const calls = path.join(directory, 'calls')
  const subject = candidateChartRepository.replace(chartName, 'enterpriseglue-plugin-runtime') + '@' + chartDigest
  for (const failure of ['subject', 'compare', 'lookup', 'copy']) {
    await writeFile(calls, '')
    const result = spawnSync('bash', ['-c', `
set -euo pipefail
candidate_chart_subject() { [[ "$FAILURE" != subject ]] || return 1; printf '%s' "$SUBJECT"; }
candidate_compare_chart() { [[ "$FAILURE" != compare ]] || return 1; }
candidate_resolve_optional() { [[ "$FAILURE" != lookup ]] || return 1; }
copy_chart_by_digest() { printf '%s\\n' "$*" >> "$CALLS"; return 1; }
publish_or_verify_chart() {${body[1]}
}
result="$(publish_or_verify_chart candidate.tgz ghcr.io/enterpriseglue/charts/enterpriseglue-plugin-runtime 0.2.9 runtimeChart)"
printf 'unsafe-success'
`], { encoding: 'utf8', env: { ...process.env, FAILURE: failure, CALLS: calls, CANDIDATE_RECEIPT: 'receipt.json', CANDIDATE_PAYLOAD: 'payload', SUBJECT: subject } })
    assert.notEqual(result.status, 0, failure)
    assert.equal(result.stdout, '', failure)
    const actualCalls = await readFile(calls, 'utf8')
    if (failure !== 'copy') assert.equal(actualCalls, '', failure)
    else assert.equal(actualCalls, subject + ' ghcr.io/enterpriseglue/charts/enterpriseglue-plugin-runtime 0.2.9 payload/charts/candidate.tgz\n')
  }
})

test('candidate toolchain rehearsal is mandatory, bounded, retained and before receipt publication', async () => {
  const job = stage.slice(stage.indexOf('  stage-toolchain:\n'), stage.indexOf('\n  publish-receipt:\n'))
  const rehearsal = job.indexOf('      - name: Rehearse candidate package publication and disconnected toolchain import\n')
  assert.ok(rehearsal > job.indexOf('      - name: Stage immutable toolchain artifacts\n'))
  assert.ok(rehearsal < job.indexOf('      - name: Retain exact candidate packages and charts\n'))
  const step = job.slice(rehearsal, job.indexOf('      - name: Retain candidate-bound toolchain rehearsal diagnostics\n'))
  assert.match(step, /timeout-minutes: 30/)
  assert.doesNotMatch(step, /continue-on-error:|\n\s+if:/)
  assert.match(step, /check-release-candidate-toolchain\.sh "\$SOURCE_REF" "\$TRUSTED_REF" "\$RELEASE_TAG"/)
  assert.match(job, /Retain candidate-bound toolchain rehearsal diagnostics\n\s+if: always\(\)/)
  assert.match(job, /name: release-candidate-toolchain-rehearsal-\$\{\{ needs\.resolve\.outputs\.source_ref \}\}/)
  assert.match(job, /path: \.artifacts\/release-candidate-toolchain\n\s+if-no-files-found: error\n\s+retention-days: 90/)
  const script = await read('./check-release-candidate-toolchain.sh')
  assert.doesNotMatch(script, /check-release-candidate-readiness\.sh|test:release-readiness/)
  assert.match(script, /publish-plugin-package-set\.mjs dry-run/)
  assert.match(script, /publish-host-package-set\.mjs dry-run/)
  assert.match(script, /test:plugin-toolchain-release:local/)
  const classification = classifyChangedFiles(['scripts/check-release-candidate-toolchain.sh'])
  assert.equal(classification.run_release_readiness, true)
  assert.equal(classification.unknown_high_risk, false)
  assert.equal(classification.run_ci_images, false)
  assert.equal(classification.run_database_matrix, false)
})

async function rehearsalFixture(operation) {
  const root = await mkdtemp(path.join(tmpdir(), 'eg-candidate-rehearsal-'))
  try {
    await mkdir(path.join(root, 'scripts'))
    await mkdir(path.join(root, 'bin'))
    for (const type of ['plugin', 'host']) await mkdir(path.join(root, '.artifacts/release-candidate-payload/packages', type), { recursive: true })
    for (const [type, count] of [['plugin', 5], ['host', 3]]) for (let index = 0; index < count; index++) await writeFile(path.join(root, `.artifacts/release-candidate-payload/packages/${type}/package-${index}.tgz`), `synthetic-${type}-${index}`)
    await writeFile(path.join(root, 'scripts/check-release-candidate-toolchain.sh'), await read('./check-release-candidate-toolchain.sh'))
    execFileSync('git', ['init', '--quiet', root])
    execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--quiet', '--allow-empty', '-m', 'fixture'], { cwd: root })
    const trusted = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim()
    for (const command of ['node', 'pnpm']) {
      await writeFile(path.join(root, 'bin', command), `#!${process.execPath}\nimport { appendFileSync } from 'node:fs';
const step = ${JSON.stringify(command)} === 'pnpm' ? 'rehearsal' : process.argv[2].includes('plugin-package') ? 'plugin' : 'host';
if (step !== 'rehearsal' && (process.argv[3] !== 'dry-run' || !process.argv[4].endsWith('/.artifacts/release-candidate-payload/packages/'+step))) process.exit(19);
if (step === 'rehearsal' && process.argv.slice(2).join(' ') !== 'run test:plugin-toolchain-release:local') process.exit(19);
appendFileSync(process.env.TEST_CALLS, step+'\\n');
if (process.env.TEST_MUTATE === step) appendFileSync(process.argv[4]+'/package-0.tgz', 'changed');
if (process.env.TEST_FAIL === step) { process.stderr.write('synthetic diagnostic '+step); process.exit(17); }
if (process.env.TEST_HANG === step) setInterval(()=>{},1000);
else process.stdout.write(JSON.stringify({step,mode:'dry-run'})+'\\n');
`, { mode: 0o755 })
    }
    const args = ['scripts/check-release-candidate-toolchain.sh', '1'.repeat(40), trusted, 'v0.20.9']
    const env = { ...process.env, PATH: `${path.join(root, 'bin')}:${process.env.PATH}`, TEST_CALLS: path.join(root, 'calls'), GITHUB_RUN_ID: '42', GITHUB_RUN_ATTEMPT: '2' }
    await operation({ root, args, env, trusted })
  } finally { await rm(root, { recursive: true, force: true }) }
}

test('rehearsal binds both sources and runs all three commands before writing passed', async () => {
  await rehearsalFixture(async ({ root, args, env, trusted }) => {
    execFileSync('bash', args, { cwd: root, env })
    assert.equal(await readFile(path.join(root, 'calls'), 'utf8'), 'plugin\nhost\nrehearsal\n')
    const receipt = JSON.parse(await readFile(path.join(root, '.artifacts/release-candidate-toolchain/rehearsal.json'), 'utf8'))
    assert.equal(receipt.sourceRevision, '1'.repeat(40))
    assert.equal(receipt.trustedSourceRevision, trusted)
    assert.equal(receipt.releaseTag, 'v0.20.9')
    assert.equal(receipt.runId, '42'); assert.equal(receipt.runAttempt, '2')
    assert.equal(receipt.status, 'passed'); assert.equal(receipt.publicationPerformed, false)
    assert.ok(Object.values(receipt.checks).every((value) => value === true))
    const { runId, runAttempt, ...proof } = receipt
    assert.equal(proof.artifacts.length, 8)
    for (const artifact of proof.artifacts) assert.equal(artifact.sha256, createHash('sha256').update(await readFile(path.join(root, '.artifacts/release-candidate-payload', artifact.path))).digest('hex'))
    assert.deepEqual(JSON.parse(await readFile(path.join(root, '.artifacts/release-candidate-payload/packages/toolchain-rehearsal.json'), 'utf8')), proof)
  })
})

for (const failed of ['plugin', 'host', 'rehearsal']) test(`failed ${failed} cannot issue passing evidence`, async () => {
  await rehearsalFixture(async ({ root, args, env }) => {
    assert.throws(() => execFileSync('bash', args, { cwd: root, env: { ...env, TEST_FAIL: failed } }))
    const output = path.join(root, '.artifacts/release-candidate-toolchain')
    await assert.rejects(readFile(path.join(output, 'rehearsal.json')), { code: 'ENOENT' })
    await assert.rejects(readFile(path.join(root, '.artifacts/release-candidate-payload/packages/toolchain-rehearsal.json')), { code: 'ENOENT' })
    assert.equal(JSON.parse(await readFile(path.join(output, 'execution.json'), 'utf8')).status, 'started')
    assert.equal((await readFile(path.join(root, 'calls'), 'utf8')).trim().split('\n').at(-1), failed)
    const log = failed === 'rehearsal' ? 'toolchain-local.log' : `${failed}-package-dry-run.stderr.log`
    assert.match(await readFile(path.join(output, log), 'utf8'), /synthetic diagnostic/)
  })
})

test('wrong checkout authority is rejected before any rehearsal command', async () => {
  await rehearsalFixture(async ({ root, args, env }) => {
    args[2] = '2'.repeat(40)
    assert.throws(() => execFileSync('bash', args, { cwd: root, env }))
    await assert.rejects(readFile(path.join(root, 'calls')), { code: 'ENOENT' })
  })
})

test('a changed tarball cannot be certified as the original candidate payload', async () => {
  await rehearsalFixture(async ({ root, args, env }) => {
    assert.throws(() => execFileSync('bash', args, { cwd: root, env: { ...env, TEST_MUTATE: 'plugin' } }))
    await assert.rejects(readFile(path.join(root, '.artifacts/release-candidate-payload/packages/toolchain-rehearsal.json')), { code: 'ENOENT' })
  })
})

test('new run identities do not change immutable signed proof for unchanged candidate bytes', async () => {
  await rehearsalFixture(async ({ root, args, env }) => {
    execFileSync('bash', args, { cwd: root, env })
    const proofPath = path.join(root, '.artifacts/release-candidate-payload/packages/toolchain-rehearsal.json')
    const original = await readFile(proofPath, 'utf8')
    // Only this test-owned diagnostic directory is discarded to model a new runner.
    await rm(path.join(root, '.artifacts/release-candidate-toolchain'), { recursive: true })
    execFileSync('bash', args, { cwd: root, env: { ...env, GITHUB_RUN_ID: '43', GITHUB_RUN_ATTEMPT: '3' } })
    assert.equal(await readFile(proofPath, 'utf8'), original)
    assert.equal(JSON.parse(await readFile(path.join(root, '.artifacts/release-candidate-toolchain/execution.json'), 'utf8')).runId, '43')
  })
})

test('cancelled rehearsal retains partial diagnostics without a passing receipt', async () => {
  await rehearsalFixture(async ({ root, args, env }) => {
    const child = spawn('bash', args, { cwd: root, env: { ...env, TEST_HANG: 'rehearsal' }, detached: true, stdio: 'ignore' })
    const closed = new Promise((resolve, reject) => { child.once('error', reject); child.once('close', resolve) })
    try {
      let entered = false
      for (let attempt = 0; attempt < 500; attempt++) {
        const calls = await readFile(path.join(root, 'calls'), 'utf8').catch(() => '')
        if (calls.endsWith('rehearsal\n')) { entered = true; break }
        await new Promise((resolve) => setTimeout(resolve, 10))
      }
      assert.equal(entered, true)
    } finally { process.kill(-child.pid, 'SIGTERM'); await closed }
    await assert.rejects(readFile(path.join(root, '.artifacts/release-candidate-toolchain/rehearsal.json')), { code: 'ENOENT' })
    assert.equal(JSON.parse(await readFile(path.join(root, '.artifacts/release-candidate-toolchain/execution.json'), 'utf8')).status, 'started')
  })
})
