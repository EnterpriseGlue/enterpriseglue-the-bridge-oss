import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('the CI workflow validates, previews, applies a reviewed immutable revision, and uploads receipts', () => {
  const workflow = read('.github/workflows/config-bundle.yml');

  assert.match(workflow, /git_ref:[\s\S]*?Immutable commit SHA/);
  assert.match(workflow, /git_ref to be a full immutable commit SHA/);
  assert.match(workflow, /confirm_apply=APPLY/);
  assert.match(workflow, /fail_on_warning:\s+description: [^\n]+\s+type: boolean\s+default: false/);
  assert.ok(workflow.includes('ENTERPRISEGLUE_CONFIG_FAIL_ON_WARNING: ${{ inputs.fail_on_warning }}'));
  assert.match(workflow, /ENTERPRISEGLUE_CONFIG_SOURCE_REPOSITORY: \$\{\{ github\.repository \}\}/);
  assert.match(workflow, /ENTERPRISEGLUE_CONFIG_SOURCE_REVISION: \$\{\{ inputs\.git_ref \}\}/);
  assert.match(workflow, /ENTERPRISEGLUE_CONFIG_SOURCE_WORKFLOW_RUN_ID: \$\{\{ github\.run_id \}\}/);
  assert.ok(workflow.includes('git cat-file -t "HEAD:$BUNDLE_PATH"'));
  assert.match(workflow, /set -euo pipefail\s+node scripts\/config-bundle\.mjs "\$OPERATION" "\$BUNDLE_PATH" --summary \| tee "\$RUNNER_TEMP\/config-bundle-\$OPERATION\.json"/);
  assert.match(workflow, /steps\.bundles\.outcome == 'failure'/);
  assert.ok(workflow.includes('path: ${{ runner.temp }}/config-bundle-${{ inputs.operation }}.json'));
});

test('the CLI re-previews exact input, sends its canonical hash and idempotency key, and sanitizes CI output', () => {
  const cli = read('scripts/config-bundle.mjs');
  const output = read('scripts/lib/config-bundle-output.mjs');

  assert.match(cli, /\/api\/authz\/config-bundles\/preview/);
  assert.match(cli, /expectedPreviewHash: previewRequest\.result\.canonicalHash/);
  assert.match(cli, /idempotencyKey/);
  assert.match(cli, /ENTERPRISEGLUE_CONFIG_SOURCE_REPOSITORY/);
  assert.match(cli, /ciProvenance/);
  assert.match(cli, /reconciliationWaitState/);
  assert.match(cli, /await open\(filePath, 'r'\)/);
  assert.match(cli, /metadata\.isFile\(\)/);
  assert.match(cli, /contents\.byteLength > maxBundleBytes/);
  assert.match(cli, /toSanitizedJson/);
  assert.match(cli, /v1beta1/);
  assert.match(cli, /v1alpha1 remains accepted/);
  assert.match(output, /\[REDACTED\]/);
});

test('rollback remains an explicit apply of a previous reviewed bundle and waits for readiness', () => {
  const guide = read('docs/how-to/deploy-authorization-config.md');

  assert.match(guide, /Rollback uses the previous known-good bundle through preview\/apply/);
  assert.match(guide, /Apply with a new idempotency key/);
  assert.match(guide, /Wait for reconciliation and readiness/);
});

test('live apply waits for reconciliation, continues after failure, and emits one ordered JSON report', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'enterpriseglue-live-bundles-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const fixtures = [
    ['20-engine-b.json', 'engine.b'],
    ['10-engine-a.json', 'engine.a'],
    ['01-platform.json', 'platform.base'],
  ];
  for (const [filename, key] of fixtures) {
    await writeFile(join(directory, filename), JSON.stringify({ bundle: { metadata: { key } }, files: {} }));
  }
  await mkdir(join(directory, 'nested'));
  await writeFile(join(directory, 'nested', '99-ignored.json'), '{}');
  await writeFile(join(directory, 'README.txt'), 'ignored');

  const events = [];
  const applies = [];
  let runtimePolls = 0;
  const server = createServer(async (req, res) => {
    function reply(status, body) {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    }
    if (req.method === 'GET') {
      const queue = req.url.split('/').at(-1);
      events.push(queue);
      const status = queue === 'runtime-reconciliation-tasks' && ++runtimePolls === 1 ? 'queued' : 'completed';
      return reply(200, [{ status }]);
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const payload = JSON.parse(Buffer.concat(chunks).toString());
    const key = payload.bundle.metadata.key;
    if (req.url.endsWith('/preview')) {
      events.push('preview ' + key);
      return reply(200, { valid: true, canonicalHash: 'hash-' + key });
    }
    events.push('apply ' + key);
    applies.push(payload);
    if (key === 'engine.a') return reply(409, { message: 'private upstream details' });
    if (key === 'platform.base') {
      return reply(202, { applyRunId: 'platform-run', reconciliation: {
        identitySnapshot: { status: 'truncated' },
        runtimeReconciliation: { status: 'queued' },
      } });
    }
    return reply(200, { applyRunId: 'engine-b-run' });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));

  const run = promisify(execFile)(process.execPath, [
    fileURLToPath(new URL('./config-bundle.mjs', import.meta.url)), 'apply', directory,
  ], { env: {
    ...process.env,
    ENTERPRISEGLUE_API_URL: 'http://127.0.0.1:' + server.address().port,
    ENTERPRISEGLUE_API_TOKEN: 'fixture-token',
    ENTERPRISEGLUE_CONFIG_EXPECTED_TENANT_SCOPE: 'tenant-default',
    ENTERPRISEGLUE_CONFIG_IDEMPOTENCY_KEY: 'fixture-run',
    ENTERPRISEGLUE_CONFIG_RECONCILIATION_POLL_MS: '5',
  }, timeout: 10_000 });
  await assert.rejects(run, (error) => {
    assert.equal(error.code, 4);
    assert.equal(error.stderr, '');
    assert.deepEqual(JSON.parse(error.stdout), {
      status: 'failed',
      bundles: [
        { filename: '01-platform.json', bundleKey: 'platform.base', status: 'applied', issueCode: null, applyRunId: 'platform-run' },
        { filename: '10-engine-a.json', bundleKey: 'engine.a', status: 'failed', issueCode: 'apply_failed' },
        { filename: '20-engine-b.json', bundleKey: 'engine.b', status: 'applied', issueCode: null, applyRunId: 'engine-b-run' },
      ],
    });
    return true;
  });
  assert.deepEqual(events, [
    'preview platform.base', 'apply platform.base',
    'identity-replay-tasks', 'runtime-reconciliation-tasks', 'runtime-reconciliation-tasks',
    'preview engine.a', 'apply engine.a', 'preview engine.b', 'apply engine.b',
  ]);
  assert.equal(new Set(applies.map(input => input.idempotencyKey)).size, 3);
  assert.ok(applies.every(input => input.expectedPreviewHash === 'hash-' + input.bundle.metadata.key));
});

async function pipeline(t, respond) {
  const directory = await mkdtemp(join(tmpdir(), 'eg-diagnostic-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const events = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const input = JSON.parse(Buffer.concat(chunks).toString());
    const phase = req.url.split('/').at(-1);
    events.push(phase + ' ' + input.bundle.metadata.key);
    const [status, response] = respond(phase, input);
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(response));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  return {
    events,
    directory,
    async write(key, fields = {}, files = {}) {
      const bundle = { metadata: { key }, apiVersion: 'enterpriseglue.ai/v1alpha1', ...fields };
      await writeFile(join(directory, key + '.json'), JSON.stringify({ bundle, files }, null, 2));
    },
    async run(operation, flags = ['--summary'], env = {}, target = directory) {
      const result = await promisify(execFile)(process.execPath, [
        fileURLToPath(new URL('./config-bundle.mjs', import.meta.url)), operation, target, ...flags,
      ], { env: {
        ...process.env, GITHUB_ACTIONS: 'false',
        ENTERPRISEGLUE_API_URL: 'http://127.0.0.1:' + server.address().port,
        ENTERPRISEGLUE_API_TOKEN: 'fixture-token',
        ENTERPRISEGLUE_CONFIG_EXPECTED_TENANT_SCOPE: 'tenant-default',
        ENTERPRISEGLUE_CONFIG_FAIL_ON_WARNING: 'false', ...env,
      }, timeout: 10_000 }).catch(error => error);
      return { code: result.code ?? 0, json: JSON.parse(result.stdout), stderr: result.stderr };
    },
  };
}

const alphaWarning = 'CONFIG_BUNDLE_V1ALPHA1_DEPRECATED';
const aliasesWarning = 'CONFIG_BUNDLE_V1ALPHA1_GOVERNANCE_ALIASES_NORMALIZED';
const success = { valid: true, canonicalHash: 'checked', errors: [], releaseVersion: '0.49.1' };
const legacy = { ...success, contract: {
  inputApiVersion: 'enterpriseglue.ai/v1alpha1', normalizedApiVersion: 'enterpriseglue.ai/v1beta1',
  warnings: [{ code: alphaWarning }, { code: aliasesWarning }],
} };

test('summary exposes actionable warnings, ignores compiler defaults and keeps stdout parseable', async t => {
  const ci = await pipeline(t, () => [200, legacy]);
  await ci.write('empty', { settings: {} });
  await ci.write('missing');
  await ci.write('renamed', { settings: { engineOnboardingMode: 'external_only' } });
  const result = await ci.run('preview');
  assert.equal(result.code, 0);
  assert.match(result.stderr, /WARNING.*non-blocking/);
  const [empty, missing, renamed] = result.json.bundles;
  for (const entry of [empty, missing]) {
    assert.deepEqual(entry.preview.contract.warnings.map(w => w.code), [alphaWarning]);
    assert.deepEqual(entry.diagnostics.map(w => w.code), [alphaWarning]);
  }
  const alias = renamed.diagnostics[1];
  assert.equal(alias.path, 'bundle.settings.engineOnboardingMode');
  assert.equal(alias.line, 8);
  assert.match(alias.remediation, /bundle.governance.engineRegistrationPolicy/);
  assert.ok(alias.impact);
  assert.equal(alias.blocking, false);
  assert.equal(alias.documentationUrl, 'https://github.com/EnterpriseGlue/enterpriseglue-the-bridge-oss/blob/v0.49.1/docs/reference/configuration-bundle-diagnostics.md#config_bundle_v1alpha1_governance_aliases_normalized');
});

test('one file emits GitHub annotations and refuses an unsafe or unreadable apply', async t => {
  const ci = await pipeline(t, () => [200, { ...legacy, details: 'private upstream details' }]);
  const target = fileURLToPath(new URL('./fixtures/config-bundle-legacy-governance.json', import.meta.url));
  const result = await ci.run('preview', ['--summary'], { GITHUB_ACTIONS: 'true' }, target);
  assert.equal(result.code, 0);
  assert.equal(result.json.bundles[0].diagnostics[1].line, 9);
  assert.equal(result.stderr.match(/^::warning::/gm).length, 2);
  assert.doesNotMatch(JSON.stringify(result), /private upstream/);
  const strict = await ci.run('apply', ['--fail-on-warning'], { GITHUB_ACTIONS: 'true' }, target);
  assert.equal(strict.code, 2);
  assert.match(strict.stderr, /^::error::/);
  const malformed = join(ci.directory, 'broken.json');
  await writeFile(malformed, '{"key":"private text"');
  const invalid = await ci.run('apply', ['--summary'], {}, malformed);
  assert.equal(invalid.code, 2);
  assert.equal(invalid.json.bundles[0].diagnostics[0].code, 'CONFIG_BUNDLE_READ_FAILED');
  assert.doesNotMatch(JSON.stringify(invalid), /private text/);
  assert.deepEqual(ci.events, ['preview preview.governance', 'preview preview.governance']);
});

test('strict mode checks the last file before any apply and ordinary apply retains preview warnings', async t => {
  const ci = await pipeline(t, (phase, payload) => phase === 'apply'
    ? [200, { applyRunId: 'receipt' }]
    : [200, payload.bundle.metadata.key === 'second' ? legacy : success]);
  await ci.write('first', { apiVersion: 'enterpriseglue.ai/v1beta1' });
  await ci.write('second');
  const strict = await ci.run('apply', ['--fail-on-warning', '--summary']);
  assert.equal(strict.code, 2);
  assert.equal(strict.json.bundles[1].issueCode, 'warning_blocked');
  assert.equal(strict.json.bundles[1].diagnostics[0].blocking, true);
  assert.deepEqual(ci.events, ['preview first', 'preview second']);
  const normal = await ci.run('apply');
  assert.equal(normal.code, 0);
  assert.equal(normal.json.bundles[1].status, 'applied');
  assert.equal(normal.json.bundles[1].diagnostics[0].code, alphaWarning);
  assert.deepEqual(ci.events.slice(2), ['preview first', 'apply first', 'preview second', 'apply second']);
});

test('strict directory success applies only the previewed payloads with the reviewed hashes', async t => {
  const applied = [];
  const ci = await pipeline(t, (phase, payload) => {
    if (phase === 'preview') return [200, { ...success, canonicalHash: payload.bundle.metadata.key }];
    applied.push(payload);
    return [200, { applyRunId: 'receipt' }];
  });
  await ci.write('first');
  await ci.write('second');
  const result = await ci.run('apply', ['--summary'], { ENTERPRISEGLUE_CONFIG_FAIL_ON_WARNING: 'true' });
  assert.equal(result.code, 0);
  assert.deepEqual(ci.events, ['preview first', 'preview second', 'apply first', 'apply second']);
  assert.deepEqual(applied.map(p => p.expectedPreviewHash), ['first', 'second']);
  assert.ok(applied.every(p => p.expectedTenantScope === 'tenant-default'));
});

test('linking diagnostics require a matching persisted diff and never reflect provider data', async t => {
  let hash = 'checked';
  const ci = await pipeline(t, phase => phase === 'preview' ? [200, success] : [200, {
    valid: true, canonicalHash: hash, warnings: [{ id: 'CONFIG_BUNDLE_EMAIL_LINKING_DEFAULT:0', message: 'private upstream' }],
  }]);
  await ci.write('identity', {}, { './identity-providers.json': { identityProviders: [{ key: 'private-name' }] } });
  const result = await ci.run('apply', ['--fail-on-warning']);
  assert.equal(result.code, 2);
  const [entry] = result.json.bundles[0].diagnostics;
  assert.equal(entry.path, './identity-providers.json.identityProviders.0.allowVerifiedEmailLinking');
  assert.match(entry.remediation, /"allowVerifiedEmailLinking": false/);
  assert.doesNotMatch(JSON.stringify(result), /private/);
  hash = 'different';
  assert.equal((await ci.run('apply')).code, 4);
  assert.deepEqual(ci.events, ['preview identity', 'diff identity', 'preview identity', 'diff identity']);
});

test('validation and transport failures retain exit codes and omit raw errors and unsafe URLs', async t => {
  let status = 422;
  const ci = await pipeline(t, () => [status, { valid: false, releaseVersion: '../main',
    errors: [{ code: 'CONFIG_BUNDLE_API_VERSION_UNSUPPORTED', path: 'bundle.apiVersion',
      message: 'private failure\n::error::not trusted', remediation: 'untrusted' }] }]);
  await ci.write('unsupported', { apiVersion: 'enterpriseglue.ai/v2' });
  for (const [http, exit, expected] of [[422, 2, 'CONFIG_BUNDLE_API_VERSION_UNSUPPORTED'], [403, 3, 'CONFIG_BUNDLE_ACCESS_DENIED'], [503, 6, 'CONFIG_BUNDLE_SERVICE_UNAVAILABLE']]) {
    status = http;
    const result = await ci.run('validate', ['--summary'], { GITHUB_ACTIONS: 'true' });
    assert.equal(result.code, exit);
    assert.equal(result.json.bundles[0].diagnostics[0].code, expected);
    assert.match(result.stderr, /^::error::/);
    const { documentationUrl } = result.json.bundles[0].diagnostics[0];
    const url = new URL(documentationUrl);
    assert.equal(url.origin, 'https://github.com');
    assert.match(url.pathname, /^\/EnterpriseGlue\/enterpriseglue-the-bridge-oss\/blob\/v\d+\.\d+\.\d+\/docs\/reference\/configuration-bundle-diagnostics\.md$/);
    assert.equal(url.hash, '#' + expected.toLowerCase());
    assert.ok(result.stderr.endsWith(documentationUrl + '\n'));
    assert.doesNotMatch(JSON.stringify(result), /private failure|\.\.\/main|not trusted|fixture-token|untrusted/);
  }
});
