import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { setTimeout as wait } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

const bundle = fileURLToPath(new URL('./release-upgrade-bundle.json', import.meta.url))
export const bundleSha256 = createHash('sha256').update(readFileSync(bundle)).digest('hex')
export const postgres = 'postgres:16-alpine@sha256:e7642ac3e515e24afb33f63eb6a21f3326e4c0ae6110129f5ef206ee48502c93'

// The bootstrap status may be refreshed on replay. The completed application
// and the provider it wrote must retain their original identities and values.
const snapshot = `
  SELECT json_build_object(
    'runs', (SELECT count(*) FROM main.config_bundle_apply_runs),
    'providers', (SELECT count(*) FROM main.identity_providers WHERE key = 'upgrade-saml'),
    'receipt', (SELECT json_build_array(id, canonical_hash, completed_at)
      FROM main.config_bundle_apply_runs
      WHERE tenant_scope_key = 'platform' AND tenant_id IS NULL
        AND actor_id = 'system:config-bootstrap' AND bundle_key = 'upgrade.authz'
        AND idempotency_key = 'bootstrap:${bundleSha256}' AND status = 'succeeded'
        AND completed_at IS NOT NULL AND canonical_hash ~ '^[0-9a-f]{64}$'
        AND result_json::jsonb->'bootstrap'->>'status' = 'applied'
        AND result_json::jsonb->'bootstrap'->>'hash' = '${bundleSha256}'),
    'provider', (SELECT json_build_array(id, configuration_json::jsonb, updated_at)
      FROM main.identity_providers WHERE key = 'upgrade-saml'
        AND configuration_json::jsonb->'requireSignedResponse' = 'false'::jsonb)
  )`

export function verifyState(state, original) {
  assert.equal(state.runs, 1, 'Expected one bundle application')
  assert.equal(state.providers, 1, 'Expected one fixture provider')
  assert.ok(state.receipt && state.provider, 'Invalid completed receipt or SAML settings')
  if (original) {
    assert.deepEqual(state.receipt, original.receipt, 'Original bundle receipt changed')
    assert.deepEqual(state.provider, original.provider, 'Original provider changed')
  }
}

async function untilReady(phase, probe, running) {
  const deadline = Date.now() + 150_000
  while (Date.now() < deadline) {
    if (probe()) return
    if (running() !== 'true') throw new Error(`${phase} exited before readiness`)
    await wait(1500)
  }
  throw new Error(`${phase} did not become ready`)
}

function bootstrapIssue(api) {
  // Only surface the structured issue code. Startup logs can contain credentials.
  const { stdout, stderr } = spawnSync('docker', ['logs', '--tail', '100', api], { encoding: 'utf8', timeout: 5000 })
  for (const line of `${stdout}\n${stderr}`.split('\n')) {
    if (!line.includes('config_bundle_apply')) continue
    const code = line.match(/"code"\s*:\s*"([a-z_]{1,64})"/)?.[1]
    if (code) return code
  }
  return 'no bootstrap issue code reported'
}

export async function rehearseUpgrade(previous, candidate, execute = execFileSync) {
  const secrets = Object.fromEntries(['POSTGRES_PASSWORD', 'JWT_SECRET', 'ENCRYPTION_KEY', 'ADMIN_PASSWORD']
    .map(name => [name, randomBytes(32).toString('hex')]))
  const docker = (...args) => execute('docker', args, {
    encoding: 'utf8', env: { ...process.env, ...secrets }, timeout: 30_000, stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()
  const running = id => docker('inspect', '--format', '{{.State.Running}}', id)
  const db = docker('run', '--pull=never', '-d', '--network', 'none', '--tmpfs', '/var/lib/postgresql/data',
    '-e', 'POSTGRES_PASSWORD', '-e', 'POSTGRES_DB=eg', postgres)
  try {
    await untilReady('PostgreSQL', () => {
      try { return docker('exec', db, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres', '-d', 'eg').includes('accepting connections') }
      catch { return false }
    }, () => running(db))

    let original
    for (const [phase, image] of [['previous', previous], ['upgrade', candidate], ['restart', candidate]]) {
      console.error(`[release-upgrade] Starting ${phase}`)
      const api = docker('run', '--pull=never', '-d', '--network', `container:${db}`,
        ...Object.keys(secrets).flatMap(name => ['-e', name]),
        '-e', 'NODE_ENV=production', '-e', 'DATABASE_TYPE=postgres', '-e', 'POSTGRES_HOST=127.0.0.1',
        '-e', 'POSTGRES_PORT=5432', '-e', 'POSTGRES_USER=postgres', '-e', 'POSTGRES_DATABASE=eg',
        '-e', 'POSTGRES_SCHEMA=main', '-e', 'ADMIN_EMAIL=fixture@example.test', '-e', 'API_PORT=8787',
        '-e', 'FRONTEND_URL=https://app.example.test', '-e', 'EG_IDENTITY_PROVIDER_ALLOWED_HOSTS=idp.example.test',
        '-e', 'EG_SYNTHETIC_CERT=fixture',
        '-e', 'EG_CONFIG_BUNDLE_PATH=/etc/enterpriseglue/config/bundle.json', '-e', 'EG_CONFIG_BOOTSTRAP_MODE=apply',
        '-e', 'EG_CONFIG_EXPECTED_TENANT_SCOPE=platform', '-e', 'EG_CONFIG_FAIL_CLOSED=true',
        '-e', 'EG_CONFIG_REQUIRE_SECRET_PREFLIGHT=true', '-e', `EG_CONFIG_EXPECTED_SHA256=${bundleSha256}`,
        '--mount', `type=bind,source=${bundle},target=/etc/enterpriseglue/config/bundle.json,readonly`, image)
      try {
        await untilReady(phase, () => {
          let response
          try {
            response = docker('exec', api, '/usr/bin/node', '-e',
              `fetch('http://127.0.0.1:8787/ready', {signal: AbortSignal.timeout(3000)})
                .then(async r => { if (r.status === 200) console.log(JSON.stringify((await r.json()).configBootstrap)) })`)
          } catch { return false }
          if (!response) return false
          const status = JSON.parse(response)
          assert.ok(status.mode === 'apply' && status.status === 'applied' && status.hash === bundleSha256 &&
            status.secretPreflight === 'passed' && status.reconciliation === 'completed' && status.issueCode === null,
            `${phase} reported incomplete bootstrap`)
          return true
        }, () => running(api)).catch(error => {
          throw new Error(`${error.message} (${bootstrapIssue(api)})`, { cause: error })
        })
        const state = JSON.parse(docker('exec', db, 'psql', '-XAt', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', 'eg', '-c', snapshot))
        verifyState(state, original)
        original ??= state
        docker('stop', '-t', '15', api)
        console.error(`[release-upgrade] ${phase} passed`)
      } finally {
        docker('rm', '-fv', api)
      }
    }
  } finally {
    docker('rm', '-fv', db)
  }
}
