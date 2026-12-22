import { test } from 'node:test';
import { EventEmitter } from 'node:events';
import { openIdentityLogin } from '../test/e2e/utils/identity-login.ts';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseEncryptionEvidence } from './verify-oracle-session-encryption.mjs';
import { oracleClientComponent, addOracleClientComponent } from './complete-oracle-image-sbom.mjs';

test('identity CI isolates Chromium and forwards only loopback through the pinned browser connection', () => {
  const runner = readFileSync('scripts/run-ci-playwright.sh', 'utf8');
  for (const workflow of ['oracle-native-encryption-reusable', 'identity-protocol-rehearsal']) {
    const yaml = readFileSync('.github/workflows/' + workflow + '.yml', 'utf8');
    assert.match(yaml, /EG_PLAYWRIGHT_ISOLATE_LOOPBACK: 'true'[\s\S]*bash scripts\/run-ci-playwright.sh pnpm run/);
  }
  assert.match(runner, /--network bridge --publish 127\.0\.0\.1::3000/);
  assert.match(runner, /export PW_TEST_CONNECT_EXPOSE_NETWORK='<loopback>'/);
  assert.match(runner, /exposeNetwork: process.env.PW_TEST_CONNECT_EXPOSE_NETWORK/);
});

function loginHarness(events, base = 'https://localhost:5443') {
  const page = new EventEmitter();
  const visits = [];
  const request = (name = 'app.js', code = 'net::ERR_NETWORK_CHANGED') => ({
    url: () => base + '/assets/' + name + '?private=redact',
    resourceType: () => 'script',
    isNavigationRequest: () => false,
    method: () => 'GET',
    failure: () => ({ errorText: code }),
  });
  page.url = () => base + '/admin-recovery';
  page.goto = async path => {
    visits.push(path);
    return { ok: () => true };
  };
  page.waitForLoadState = async () => {
    if (events.includes('busy')) throw new Error('network still changing');
    if (events.includes('burst')) {
      page.emit('requestfailed', request('second.js'));
      page.emit('pageerror', new Error('Failed to fetch dynamically imported module: app.js'));
    }
  };
  const ready = { waitFor: async () => {
    if (visits.length > 1 && !events.includes('repeat')) return;
    for (const event of events) {
      if (event === 'drop') page.emit('requestfailed', request());
      if (event === 'offline') page.emit('requestfailed', request('app.js', 'net::ERR_INTERNET_DISCONNECTED'));
      if (event === 'redirect') page.emit('request', { ...request(), isNavigationRequest: () => true });
      if (event === 'write') page.emit('request', { method: () => 'POST' });
      if (event === 'error') page.emit('pageerror', new Error('unrelated script exception'));
      if (event === '404') page.emit('response', { request, url: request().url, status: () => 404 });
    }
    if (events.length) return new Promise(() => {});
  } };
  const open = async () => {
    try {
      await openIdentityLogin(page, base, '/admin-recovery', ready);
    } finally {
      assert.deepEqual(page.eventNames(), []);
      assert.ok(visits.every(path => path === '/admin-recovery'));
    }
  };
  return { open, visits };
}

test('a burst of dropped assets permits exactly one local navigation before the form is filled', async () => {
  const healthy = loginHarness([]);
  await healthy.open();
  assert.equal(healthy.visits.length, 1);
  const recovered = loginHarness(['drop', 'burst']);
  await recovered.open();
  assert.equal(recovered.visits.length, 2);
  const persistent = loginHarness(['drop', 'repeat']);
  await assert.rejects(persistent.open, /\/assets\/app\.js net::ERR_NETWORK_CHANGED\)$/);
  assert.equal(persistent.visits.length, 2);
});

test('a write, redirect, remote target, unrelated failure or unsettled network prevents recovery', async () => {
  for (const events of [['404'], ['offline'], ['error'], ['drop', '404'], ['drop', 'error'],
    ['write', 'drop'], ['redirect', 'drop'], ['drop', 'busy'], ['drop']]) {
    const remote = events.length === 1 && events[0] === 'drop';
    const { open, visits } = loginHarness(events, remote ? 'https://example.test' : undefined);
    await assert.rejects(open, error => {
      assert.match(error.message, /Identity test could not load/);
      assert.doesNotMatch(error.message, /private|redact/);
      return true;
    });
    assert.equal(visits.length, 1, events.join(','));
  }
});

test('identity browser preflight accepts the pinned server or an executable local Chromium', (t) => {
  for (const protocol of ['oidc', 'saml', 'ldap']) {
    const source = readFileSync(`scripts/run-local-${protocol}-rehearsal-test.sh`, 'utf8');
    assert.match(source, /bash "[^"]+\/scripts\/check-rehearsal-chromium\.sh"/);
  }

  const directory = mkdtempSync(path.join(tmpdir(), 'eg-headless-preflight-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  writeFileSync(path.join(directory, 'pnpm'), '#!/usr/bin/env bash\nprintf "Chrome Headless Shell\\n  Install location: %s\\n" "$HEADLESS_SHELL_TEST_DIR"\n', { mode: 0o755 });
  const execute = (endpoint = '') => execFileSync('bash', ['scripts/check-rehearsal-chromium.sh'], {
    env: {
      ...process.env,
      PATH: `${directory}:${process.env.PATH}`,
      HEADLESS_SHELL_TEST_DIR: directory,
      PW_TEST_CONNECT_WS_ENDPOINT: endpoint,
    },
    stdio: 'pipe',
  });

  assert.throws(() => execute());
  execute('ws://127.0.0.1:12345/test');
  for (const name of ['headless_shell', 'chrome-headless-shell', 'chrome-headless-shell.exe']) {
    const file = path.join(directory, name);
    writeFileSync(file, 'fixture', { mode: 0o600 });
    assert.throws(() => execute());
    chmodSync(file, 0o755);
    execute();
    rmSync(file);
  }
});

test('Oracle SBOM includes the correct architecture distribution and licence without losing scanner inventory', () => {
  const installer = readFileSync('backend/install-oracle-instant-client.sh', 'utf8');
  const notices = readFileSync('backend/oracle-runtime-notices.txt', 'utf8');
  for (const architecture of ['amd64', 'arm64']) {
    const component = oracleClientComponent(architecture, notices, installer);
    assert.equal(component.version, '23.26.3');
    assert.match(component.externalReferences[0].url, /\/2326300\/instantclient-basic-linux\./);
    assert.match(component.externalReferences[0].hashes[0].content, /^[a-f0-9]{64}$/);
    const sbom = { components: [{ 'bom-ref': 'oracledb' }], metadata: { component: { 'bom-ref': 'image' } } };
    addOracleClientComponent(sbom, component); addOracleClientComponent(sbom, component);
    assert.equal(sbom.components.length, 2);
    assert.deepEqual(sbom.dependencies[0].dependsOn, [component['bom-ref']]);
  }
  assert.throws(() => oracleClientComponent('ppc64le', notices, installer), /architecture/);
  assert.throws(() => oracleClientComponent('arm64', notices.replace('23.26.3', '23.26.4'), installer), /versions differ/);
});

test('Oracle evidence cannot pass with no application sessions or an unencrypted session', () => {
  assert.deepEqual(parseEncryptionEvidence('EG_NNE_COUNTS|3|0'), { status: 'passed', algorithm: 'AES256', sessions: 3, unencrypted: 0 });
  assert.throws(() => parseEncryptionEvidence('EG_NNE_COUNTS|0|0'), /No application sessions/);
  assert.throws(() => parseEncryptionEvidence('EG_NNE_COUNTS|3|1'), /without negotiated AES256/);
  assert.throws(() => parseEncryptionEvidence('Encryption service adapter'), /did not return/);
});

test('default and Oracle production image flavors share the compiled application', () => {
  const source = readFileSync('backend/Dockerfile.prod', 'utf8');
  assert.match(source, /FROM application AS oracle/);
  assert.match(source, /FROM application AS standard\s*$/);
  assert.match(source, /COPY --from=oracle-client-download \/opt\/oracle \/opt\/oracle/);
});


test('Oracle uploader verifies archive identity and tolerates only confirmed missing blobs', () => {
  execFileSync('python3', ['-B', 'scripts/test-oracle-image-upload.py'], { stdio: 'pipe' });
});

test('Oracle publication requires a released SHA and retained security-qualified bytes', () => {
  const publish = readFileSync('.github/workflows/oracle-image-release.yml', 'utf8');
  assert.match(publish, /workflow_dispatch:/);
  assert.match(publish, /run-name: 'Oracle image \/ \$\{\{ inputs.release_tag \}\} \/ \$\{\{ inputs.source_ref \}\}'/);
  assert.doesNotMatch(publish.slice(publish.indexOf('  validate:'), publish.indexOf('  qualify:')), /actions\/checkout@/);
  assert.match(publish, /ref: \$\{\{ needs.validate.outputs.source_ref \}\}/);
  assert.doesNotMatch(publish, /ref: \$\{\{ inputs.source_ref \}\}/);
  assert.match(publish, /gzip -dc "\$directory\/qualified-backend-image.tar.gz" \| docker load/);
  assert.match(publish, /ref: \$\{\{ github.sha \}\}\s+path: publisher-control/);
  assert.match(publish, /scripts\/scan-oracle-image.sh[\s\S]*python3 publisher-control\/scripts\/oracle-image-upload.py/);
  assert.doesNotMatch(publish, /docker push/);
  assert.match(publish, /test "\$ref" = "\$image@\$\(oras resolve "\$target"\)"\s+refs\+=\("\$ref"\)/);
  assert.match(publish, /docker buildx imagetools create --dry-run "\$\{refs\[@\]\}"[\s\S]+require_absent_tag\s+oras manifest push --descriptor/);
  assert.match(publish, /publisher-control\/scripts\/release-publication-registry\.mjs confirm "\$image:\$RELEASE_TAG" "\$index"/);
  const canary = readFileSync('.github/workflows/release-canary.yml', 'utf8');
  assert.match(canary, /for arch in amd64 arm64; do[\s\S]+python3 scripts\/oracle-image-upload.py[\s\S]+docker pull --platform "linux\/\$arch" "\$ref"/);
  assert.match(publish, /--type cyclonedx/);
  assert.match(publish, /actions\/attest-build-provenance@/);
  const receipt = publish.slice(publish.indexOf('      - name: Sign and verify the publication receipt'), publish.indexOf('      - uses: actions/upload-artifact@'));
  assert.match(receipt, /cosign attest .*--predicate oracle-image-publication\.json "\$subject"/);
  assert.match(receipt, /cosign verify-attestation[\s\S]*--certificate-github-workflow-sha[\s\S]*\.predicate\) == \$receipt\[0\]/);
  assert.doesNotMatch(receipt, /continue-on-error/);
  assert.match(publish, /id: archive\n        if: always\(\)\n        continue-on-error: true/);
  assert.match(publish, /steps\.archive\.outcome == 'failure'/);
  assert.match(publish, /COSIGN_EXPERIMENTAL: '1'/);
  assert.match(publish, /run-id: \$\{\{ needs.validate.outputs.qualification_run_id \|\| github.run_id \}\}/);
  assert.match(publish, /needs.qualify.result == 'skipped' && needs.validate.outputs.qualification_run_id != ''/);
  const qualification = readFileSync('.github/workflows/oracle-native-encryption-reusable.yml', 'utf8');
  assert.match(qualification, /bash scripts\/run-ci-playwright\.sh pnpm run test:oracle:nne:sso/);
  const harness = readFileSync('scripts/run-ci-identity-protocol-rehearsals.sh', 'utf8');
  assert.ok(harness.indexOf('scripts/scan-oracle-image.sh') < harness.indexOf('run_compose up --no-build'));
  const scan = readFileSync('scripts/scan-oracle-image.sh', 'utf8');
  assert.match(scan, /--severity "CRITICAL,HIGH,MEDIUM,LOW,UNKNOWN"/);
  assert.doesNotMatch(scan, /--ignore-unfixed/);
  assert.match(scan, /--format cyclonedx "\$image" > "\$output_dir\/sbom.cdx.json"/);
  assert.doesNotMatch(scan, /"\$output_dir:\/evidence"|--output \/evidence/);
});

test('Oracle qualification runs the declared browser setup for the exact source', (t) => {
  const qualification = readFileSync('.github/workflows/oracle-native-encryption-reusable.yml', 'utf8');
  const step = qualification.split('      - name: Qualify compiled Oracle image and SSO\n')[1].split('\n      - name:')[0];
  const script = step.split('        run: |\n')[1].split('\n').map(line => line.slice(10)).join('\n');
  const directory = mkdtempSync(path.join(tmpdir(), 'eg-qualification-browser-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  mkdirSync(path.join(directory, 'scripts'));
  writeFileSync(path.join(directory, 'git'), [
    '#!/usr/bin/env bash',
    'case "$*" in',
    '  "rev-parse HEAD") printf "%s\\n" "$FIXTURE_HEAD" ;;',
    '  "show HEAD:.github/workflows/oracle-native-encryption-reusable.yml") printf "%s\\n" "$FIXTURE_RECIPE" ;;',
    '  *) exit 1 ;;',
    'esac',
    '',
  ].join('\n'), { mode: 0o755 });
  writeFileSync(path.join(directory, 'pnpm'), '#!/usr/bin/env bash\nprintf "%s\\n" "$*"\n', { mode: 0o755 });
  const source = 'a'.repeat(40);
  const legacyRecipe = '      - run: pnpm exec playwright install --with-deps chromium';
  const run = (sourceRef = source, recipe = legacyRecipe) => execFileSync('bash', ['-c', script], {
    cwd: directory,
    env: { ...process.env, PATH: `${directory}:${process.env.PATH}`, FROZEN_SOURCE_REF: sourceRef,
      FIXTURE_HEAD: source, FIXTURE_RECIPE: recipe },
    stdio: 'pipe',
    encoding: 'utf8',
  });
  assert.equal(run(), 'exec playwright install --with-deps chromium\nrun test:oracle:nne:sso\n');
  for (const args of [[''], ['b'.repeat(40)], [source, '']]) {
    assert.throws(() => run(...args), /does not declare a supported Chromium setup/);
  }
  writeFileSync(path.join(directory, 'scripts/run-ci-playwright.sh'), 'printf "pinned browser: %s\\n" "$*"\n');
  assert.equal(run(''), 'pinned browser: pnpm run test:oracle:nne:sso\n');
});

const workflow = readFileSync('.github/workflows/oracle-image-release.yml', 'utf8');
const validation = workflow.slice(workflow.indexOf('          script: |\n') + '          script: |\n'.length, workflow.indexOf('\n  qualify:'))
  .split('\n').map(line => line.slice(12)).join('\n');
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;

function releaseFixture() {
  const source = 'a'.repeat(40), current = 'b'.repeat(40);
  return {
    context: { eventName: 'workflow_dispatch', ref: 'refs/heads/main', sha: current,
      repo: { owner: 'EnterpriseGlue', repo: 'enterpriseglue-the-bridge-oss' } },
    environment: { SOURCE_REF: source, RELEASE_TAG: 'v0.31.0' },
    branch: { protected: true, commit: { sha: current } },
    release: { draft: false, prerelease: false, tag_name: 'v0.31.0' },
    commit: { sha: source }, comparison: { status: 'ahead' },
    run: { path: '.github/workflows/oracle-image-release.yml', event: 'workflow_dispatch',
      display_title: 'Publish Qualified Oracle Backend Image',
      head_branch: 'main', head_sha: source, status: 'completed', conclusion: 'failure',
      repository: { full_name: 'EnterpriseGlue/enterpriseglue-the-bridge-oss' },
      head_repository: { full_name: 'EnterpriseGlue/enterpriseglue-the-bridge-oss' } },
    jobs: ['amd64', 'arm64'].map(arch => ({ name: `qualify / Required AES256 and real Oracle SSO (${arch})`, status: 'completed', conclusion: 'success' })),
    artifacts: ['amd64', 'arm64'].map(arch => ({ name: `oracle-nne-acceptance-${arch}-123`, expired: false, size_in_bytes: 100 })),
  };
}

async function verifyRelease(fixture) {
  const outputs = {}, calls = [];
  const methods = { getBranch: 'branch', getReleaseByTag: 'release', getCommit: 'commit', compareCommitsWithBasehead: 'comparison' };
  const repos = Object.fromEntries(Object.entries(methods).map(([method, result]) => [method, async argument => {
    calls.push({ method, argument }); return { data: fixture[result] };
  }]));
  const actions = {
    getWorkflowRun: async argument => { calls.push({ method: 'getWorkflowRun', argument }); return { data: fixture.run }; },
    listJobsForWorkflowRun: 'jobs', listWorkflowRunArtifacts: 'artifacts',
  };
  await new AsyncFunction('context', 'process', 'github', 'core', validation)(
    fixture.context, { env: fixture.environment }, { rest: { repos, actions },
      paginate: async (method, argument) => { calls.push({ method, argument }); return fixture[method]; } },
    { setOutput: (key, value) => { outputs[key] = value; } },
  );
  return { outputs, calls };
}

test('Oracle publisher verifies the API-resolved stable source before passing it to qualification', async () => {
  for (const status of ['ahead', 'identical']) {
    const fixture = releaseFixture(); fixture.comparison.status = status;
    const result = await verifyRelease(fixture);
    assert.deepEqual(result.outputs, { source_ref: fixture.commit.sha, release_tag: fixture.release.tag_name, qualification_run_id: '' });
    assert.deepEqual(result.calls.map(call => call.method), ['getBranch', 'getReleaseByTag', 'getCommit', 'compareCommitsWithBasehead']);
    assert.equal(result.calls[2].argument.ref, 'v0.31.0');
  }
});

for (const [name, change] of [
  ['automatic event', fixture => { fixture.context.eventName = 'push'; }],
  ['branch dispatch', fixture => { fixture.context.ref = 'refs/heads/feature'; }],
  ['foreign owner', fixture => { fixture.context.repo.owner = 'fork'; }],
  ['foreign repository', fixture => { fixture.context.repo.repo = 'other'; }],
  ['mutable source', fixture => { fixture.environment.SOURCE_REF = 'main'; }],
  ['unstable tag', fixture => { fixture.environment.RELEASE_TAG = 'v0.31.0-rc.1'; }],
  ['unprotected main', fixture => { fixture.branch.protected = false; }],
  ['stale workflow', fixture => { fixture.branch.commit.sha = 'c'.repeat(40); }],
  ['draft release', fixture => { fixture.release.draft = true; }],
  ['prerelease', fixture => { fixture.release.prerelease = true; }],
  ['wrong release tag', fixture => { fixture.release.tag_name = 'v0.30.1'; }],
  ['different released source', fixture => { fixture.commit.sha = 'c'.repeat(40); }],
  ['divergent history', fixture => { fixture.comparison.status = 'diverged'; }],
  ['source ahead of main', fixture => { fixture.comparison.status = 'behind'; }],
]) {
  test(`Oracle publisher rejects ${name} without emitting qualification authority`, async () => {
    const fixture = releaseFixture(); change(fixture);
    await assert.rejects(verifyRelease(fixture), /Oracle publication|released|protected main/);
  });
}

test('Oracle recovery reuses completed native qualification from the exact first-party released source', async () => {
  const fixture = releaseFixture(); fixture.environment.QUALIFICATION_RUN_ID = '123';
  const result = await verifyRelease(fixture);
  assert.deepEqual(result.outputs, { source_ref: fixture.commit.sha, release_tag: fixture.release.tag_name, qualification_run_id: '123' });
  assert.equal(result.calls.find(call => call.method === 'jobs').argument.filter, 'latest');
});

test('Oracle recovery reuses an exact release qualified from a later protected workflow revision', async () => {
  const fixture = releaseFixture();
  fixture.environment.QUALIFICATION_RUN_ID = '123';
  fixture.run.head_sha = 'b'.repeat(40);
  fixture.run.display_title = `Oracle image / ${fixture.release.tag_name} / ${fixture.commit.sha}`;
  assert.equal((await verifyRelease(fixture)).outputs.qualification_run_id, '123');
  for (const title of [`Oracle image / v0.32.0 / ${fixture.commit.sha}`,
    `Oracle image / ${fixture.release.tag_name} / ${fixture.run.head_sha}`]) {
    fixture.run.display_title = title;
    await assert.rejects(verifyRelease(fixture), /Oracle recovery requires/);
  }
});

for (const [name, change] of [
  ['invalid run ID', f => { f.environment.QUALIFICATION_RUN_ID = 'main'; }],
  ['unsafe integer', f => { f.environment.QUALIFICATION_RUN_ID = '9007199254740992'; }],
  ['another workflow', f => { f.run.path = '.github/workflows/ci.yml'; }],
  ['automatic run', f => { f.run.event = 'push'; }],
  ['another branch', f => { f.run.head_branch = 'feature'; }],
  ['another source', f => { f.run.head_sha = 'c'.repeat(40); }],
  ['foreign head repository', f => { f.run.head_repository.full_name = 'fork/host'; }],
  ['foreign repository', f => { f.run.repository.full_name = 'fork/host'; }],
  ['unfinished run', f => { f.run.status = 'in_progress'; }],
  ['failed architecture', f => { f.jobs[0].conclusion = 'failure'; }],
  ['skipped architecture', f => { f.jobs[0].conclusion = 'skipped'; }],
  ['missing architecture', f => { f.jobs.pop(); }],
  ['duplicate qualifier', f => { f.jobs.push({ ...f.jobs[0] }); }],
  ['missing artifact', f => { f.artifacts.pop(); }],
  ['expired artifact', f => { f.artifacts[0].expired = true; }],
  ['unknown expiry', f => { delete f.artifacts[0].expired; }],
  ['empty artifact', f => { f.artifacts[0].size_in_bytes = 0; }],
  ['wrong artifact run', f => { f.artifacts[0].name = 'oracle-nne-acceptance-amd64-456'; }],
]) {
  test(`Oracle recovery rejects ${name}`, async () => {
    const fixture = releaseFixture(); fixture.environment.QUALIFICATION_RUN_ID = '123'; change(fixture);
    await assert.rejects(verifyRelease(fixture), /Oracle recovery requires/);
  });
}

test('Oracle stable-tag preflight rejects existing tags and unknown registry state before image writes', () => {
  const step = workflow.slice(workflow.indexOf('      - name: Scan and publish'), workflow.indexOf('      - uses: actions/attest'));
  const shell = step.slice(step.indexOf('        run: |\n') + '        run: |\n'.length)
    .split('\n').map(line => line.slice(10)).join('\n');
  const preflight = shell.slice(shell.indexOf('require_absent_tag()'), shell.indexOf('refs=()'));
  const fixture = `set -euo pipefail\nimage=ghcr.io/enterpriseglue/enterpriseglue-the-bridge-oss-backend-oracle\ntrap 'rm -f "$registry_error"' EXIT\noras() { if [[ "$REGISTRY_CASE" == existing ]]; then echo sha256:fixture; return 0; fi; if [[ "$REGISTRY_CASE" == missing ]]; then echo 'Error response from registry: failed to resolve digest: ghcr.io/enterpriseglue/enterpriseglue-the-bridge-oss-backend-oracle:v0.31.0: not found' >&2; else echo 'registry authentication or transport failed' >&2; fi; return 1; }\n${preflight}`;
  for (const registryCase of ['existing', 'unknown', 'missing']) {
    const execute = () => execFileSync('bash', ['-c', fixture], { env: { ...process.env, GITHUB_REPOSITORY_OWNER: 'EnterpriseGlue', RELEASE_TAG: 'v0.31.0', REGISTRY_CASE: registryCase }, stdio: 'pipe' });
    if (registryCase === 'missing') execute(); else assert.throws(execute);
  }
});

const publisherCosignCommands = workflow.split('\n').flatMap((line, index, lines) => {
  if (!/^cosign (?:sign|attest)\b/.test(line.trim())) return [];
  let command = line.trim();
  while (command.endsWith('\\')) command = command.slice(0, -1) + lines[++index].trim();
  return [command];
});

if (process.env.ORACLE_COSIGN_MODE_CANARY === 'true') {
  test('pinned Cosign accepts the publisher OCI mode only with its declared experimental environment', () => {
    const version = execFileSync('cosign', ['version', '--json'], { encoding: 'utf8' });
    assert.equal(JSON.parse(version).gitVersion, 'v3.1.5');
    const env = { ...process.env, COSIGN_EXPERIMENTAL: '' };
    const args = ['sign', '--registry-referrers-mode=oci-1-1', '--help'];
    assert.throws(() => execFileSync('cosign', args, { env, stdio: 'pipe' }), /COSIGN_EXPERIMENTAL/);
    execFileSync('cosign', args, { env: { ...env, COSIGN_EXPERIMENTAL: '1' }, stdio: 'pipe' });
  });

  test('the exact pinned CLI accepts every Cosign invocation from the Oracle publisher', () => {
    assert.equal(publisherCosignCommands.length, 4);
    for (const command of publisherCosignCommands) {
      execFileSync('bash', ['-c', `set -euo pipefail\n${command} --help`], {
        env: { ...process.env, COSIGN_EXPERIMENTAL: '1', arch: 'amd64',
          image: 'ghcr.io/enterpriseglue/enterpriseglue-release-canary-backend',
          ref: 'ghcr.io/enterpriseglue/enterpriseglue-release-canary-backend@sha256:' + 'a'.repeat(64), digest: 'sha256:' + 'a'.repeat(64),
          subject: 'ghcr.io/enterpriseglue/enterpriseglue-release-canary-backend@sha256:' + 'a'.repeat(64),
          predicate_type: 'https://enterpriseglue.ai/attestations/oracle-image-publication/v1' },
        stdio: 'pipe',
      });
    }
  });
}

if (process.env.ORACLE_COSIGN_SCRATCH_SUBJECT) {
  test('the publisher CycloneDX command signs and verifies an attestation on the scratch digest', () => {
    const subject = process.env.ORACLE_COSIGN_SCRATCH_SUBJECT;
    const identity = process.env.ORACLE_COSIGN_CERTIFICATE_IDENTITY;
    assert.match(subject, /^ghcr\.io\/enterpriseglue\/enterpriseglue-release-canary-backend@sha256:[0-9a-f]{64}$/);
    assert.match(identity, /^https:\/\/github\.com\/EnterpriseGlue\/enterpriseglue-the-bridge-oss\/\.github\/workflows\/release-canary\.yml@refs\/heads\/[A-Za-z0-9._/-]+$/);
    const directory = mkdtempSync(path.join(tmpdir(), 'eg-oracle-attest-canary-'));
    const predicate = path.join(directory, 'sbom.cdx.json');
    writeFileSync(predicate, JSON.stringify({ bomFormat: 'CycloneDX', specVersion: '1.6', version: 1, components: [] }));
    const command = publisherCosignCommands.find(value => value.startsWith('cosign attest '));
    assert.ok(command);
    try {
      execFileSync('bash', ['-c', `set -euo pipefail\n${command.replace('"oracle-${arch}-security/sbom.cdx.json"', '"$CANARY_PREDICATE"')}`], {
        env: { ...process.env, COSIGN_EXPERIMENTAL: '1', CANARY_PREDICATE: predicate,
          image: subject.split('@')[0], digest: subject.split('@')[1], ref: subject, arch: 'amd64' },
        stdio: 'pipe', timeout: 180000,
      });
      const verified = execFileSync('cosign', ['verify-attestation', '--type', 'cyclonedx',
        '--certificate-identity', identity, '--certificate-oidc-issuer', 'https://token.actions.githubusercontent.com', subject], {
        env: { ...process.env, COSIGN_EXPERIMENTAL: '1' }, encoding: 'utf8', stdio: 'pipe', timeout: 180000,
      });
      assert.ok(verified.trim(), 'The signed CycloneDX attestation must be verified.');
    } finally { rmSync(directory, { recursive: true, force: true }); }
  });

  test('the Oracle receipt is retrievable from the signed scratch digest without an Actions archive', () => {
    const subject = process.env.ORACLE_COSIGN_SCRATCH_SUBJECT;
    const identity = process.env.ORACLE_COSIGN_CERTIFICATE_IDENTITY;
    assert.match(subject, /^ghcr\.io\/enterpriseglue\/enterpriseglue-release-canary-backend@sha256:[0-9a-f]{64}$/);
    assert.match(identity, /^https:\/\/github\.com\/EnterpriseGlue\/enterpriseglue-the-bridge-oss\/\.github\/workflows\/release-canary\.yml@refs\/heads\/[A-Za-z0-9._/-]+$/);
    const predicateType = 'https://enterpriseglue.ai/attestations/oracle-image-publication/v1';
    const [image, digest] = subject.split('@');
    const receipt = { schemaVersion: 'enterpriseglue-oracle-image-publication/v1', image, digest };
    const directory = mkdtempSync(path.join(tmpdir(), 'eg-oracle-receipt-canary-'));
    const command = publisherCosignCommands.find(value => value.includes('--predicate oracle-image-publication.json'));
    assert.ok(command);
    try {
      writeFileSync(path.join(directory, 'oracle-image-publication.json'), JSON.stringify(receipt));
      const env = { ...process.env, COSIGN_EXPERIMENTAL: '1', subject, predicate_type: predicateType };
      execFileSync('bash', ['-c', `set -euo pipefail\n${command}`], { cwd: directory, env, stdio: 'pipe', timeout: 180000 });
      const verified = execFileSync('cosign', ['verify-attestation', '--type', predicateType,
        '--certificate-identity', identity, '--certificate-oidc-issuer', 'https://token.actions.githubusercontent.com', subject], {
        env, encoding: 'utf8', stdio: 'pipe', timeout: 180000,
      });
      const statements = verified.trim().split('\n').map(line => JSON.parse(Buffer.from(JSON.parse(line).payload, 'base64')));
      const statement = statements.find(item => item.subject.some(entry => entry.digest.sha256 === digest.slice(7)));
      assert.ok(statement, 'The receipt must match the signed scratch subject.');
      assert.deepEqual(statement.predicate, receipt);
    } finally { rmSync(directory, { recursive: true, force: true }); }
  });
}
