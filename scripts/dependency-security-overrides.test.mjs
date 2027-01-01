import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import test from 'node:test'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const root = new URL('../', import.meta.url)

const parseVersion = (version) => {
  const match = String(version).match(/^(\d+)\.(\d+)\.(\d+)$/)
  assert.ok(match, `expected a stable semantic version, received ${version}`)
  return match.slice(1).map(Number)
}

const isAtLeast = (version, minimum) => {
  const actual = parseVersion(version)
  return actual.some((part, index) => (
    part > minimum[index] && actual.slice(0, index).every((value, prior) => value === minimum[prior])
  )) || actual.every((part, index) => part === minimum[index])
}

const isPatchedFastUri = (version) => {
  const [major, minor, patch] = parseVersion(version)
  const minimumByMajor = new Map([
    [2, [2, 4, 8]],
    [3, [3, 1, 9]],
    [4, [4, 2, 3]],
  ])
  const minimum = minimumByMajor.get(major)
  if (!minimum) return major > 4
  return isAtLeast(`${major}.${minor}.${patch}`, minimum)
}

test('the MySQL driver meets the CVE-2026-139877 fix floor in the lockfile and both runtime consumers', async () => {
  const lock = await readFile(new URL('pnpm-lock.yaml', root), 'utf8')
  const versions = [...lock.matchAll(/^ {2}mysql2@(\d+\.\d+\.\d+):$/gm)].map(match => match[1])
  assert.ok(versions.length > 0, 'expected a locked MySQL driver')
  for (const version of versions) assert.ok(isAtLeast(version, [3, 25, 0]), `mysql2 ${version} is below 3.25.0`)
  for (const name of ['backend', 'packages/backend-host']) {
    const load = createRequire(new URL(`${name}/package.json`, root))
    assert.ok(versions.includes(load('mysql2/package.json').version), `${name} must resolve the patched driver`)
  }
})

test('request logging stays patched and vulnerable archive reader cannot return', async () => {
  const lockText = await readFile(new URL('pnpm-lock.yaml', root), 'utf8')
  const versions = [...lockText.matchAll(/^ {2}morgan@(\d+\.\d+\.\d+):$/gm)].map(match => match[1])
  assert.ok(versions.length > 0, 'expected the request logger in the lockfile')
  for (const version of versions) assert.ok(isAtLeast(version, [1, 12, 1]), `morgan ${version} is below the security floor`)
  assert.doesNotMatch(lockText, /adm-zip/, 'vulnerable ZIP dependency must not return, including transitively')
  for (const name of ['backend', 'packages/shared', 'packages/backend-host']) {
    const manifest = JSON.parse(await readFile(new URL(`${name}/package.json`, root), 'utf8'))
    assert.equal(manifest.dependencies?.['adm-zip'], undefined)
  }
})

test('fast-uri security override and lockfile stay on a patched release line', async () => {
  const [packageText, workspaceText, lockText] = await Promise.all([
    readFile(new URL('package.json', root), 'utf8'),
    readFile(new URL('pnpm-workspace.yaml', root), 'utf8'),
    readFile(new URL('pnpm-lock.yaml', root), 'utf8'),
  ])
  const packageJson = JSON.parse(packageText)

  assert.equal(packageJson.overrides, undefined, 'pnpm-workspace.yaml owns effective security overrides')
  assert.match(workspaceText, /^overrides:\n(?: {2}.+\n)* {2}fast-uri: \^3\.1\.9$/m)
  assert.match(workspaceText, /^overrides:\n(?: {2}.+\n)* {2}qs: \^6\.16\.1$/m)

  const lockedVersions = [...lockText.matchAll(/^ {2}fast-uri@(\d+\.\d+\.\d+):$/gm)]
    .map((match) => match[1])

  assert.ok(lockedVersions.length > 0, 'expected fast-uri to be represented in the lockfile')
  for (const version of lockedVersions) {
    assert.ok(isPatchedFastUri(version), `fast-uri ${version} is below its patched release floor`)
  }

  const lockedQsVersions = [...lockText.matchAll(/^ {2}qs@(\d+\.\d+\.\d+):$/gm)]
    .map((match) => match[1])
  assert.ok(lockedQsVersions.length > 0, 'expected qs to be represented in the lockfile')
  for (const version of lockedQsVersions) {
    assert.ok(isAtLeast(version, [6, 16, 1]), `qs ${version} is below 6.16.1`)
  }
})

test('patched qs handles hostile comma-format array values without throwing', () => {
  const requireBackend = createRequire(new URL('backend/package.json', root))
  const requireExpress = createRequire(requireBackend.resolve('express/package.json'))
  const qs = requireExpress('qs')
  assert.ok(isAtLeast(requireExpress('qs/package.json').version, [6, 16, 1]))
  const values = [
    qs.parse('a[0][toString]=x', { allowPrototypes: true }),
    JSON.parse('{"a":[{"toString":"x"}]}'),
    { a: [Object.create(null)] },
    { a: [[{ toString: 'x' }]] },
  ]
  for (const value of values) {
    for (const encodeValuesOnly of [false, true]) {
      assert.doesNotThrow(() => qs.stringify(value, { arrayFormat: 'comma', encodeValuesOnly }))
    }
  }
  assert.equal(qs.stringify({ a: ['b', 'c'] }, { arrayFormat: 'comma' }), 'a=b%2Cc')
  assert.deepEqual(qs.parse('a[b]=c'), { a: { b: 'c' } })
})

test('approved mail/Git upgrades and compatible runtime dependencies cannot regress below reviewed security floors', async () => {
  const lockText = await readFile(new URL('pnpm-lock.yaml', root), 'utf8')
  const floors = {
    '@grpc/grpc-js': [1, 14, 6],
    '@azure/msal-node': [7, 1, 0],
    'body-parser': [2, 4, 0],
    dompurify: [3, 5, 0],
    'cross-spawn': [7, 1, 1],
    'react-router': [7, 18, 5],
    'react-router-dom': [7, 18, 5],
    vite: [7, 3, 8],
    vitest: [4, 1, 12],
    '@vitest/mocker': [4, 1, 12],
    zod: [4, 6, 6],
    '@simple-git/argv-parser': [2, 0, 1],
    glob: [15, 0, 14],
    'ip-address': [10, 7, 4],
    minimatch: [11, 0, 31],
    nodemailer: [10, 1, 4],
    'proxy-addr': [2, 0, 8],
    'simple-git': [4, 0, 2],
    'source-map-js': [1, 2, 2],
    undici: [7, 30, 1],
  }
  for (const [name, minimum] of Object.entries(floors)) {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const versions = [...lockText.matchAll(new RegExp("^ {2}'?" + escaped + '@(\\d+\\.\\d+\\.\\d+)', 'gm'))].map(match => match[1])
    assert.ok(versions.length > 0, 'missing locked ' + name)
    for (const version of versions) assert.ok(isAtLeast(version, minimum), name + ' ' + version + ' regressed')
  }
  for (const version of [...lockText.matchAll(/^ {2}brace-expansion@(\d+\.\d+\.\d+):$/gm)].map(match => match[1])) {
    const [major] = parseVersion(version)
    assert.ok(isAtLeast(version, major === 2 ? [2, 1, 7] : [5, 0, 12]), 'brace-expansion ' + version + ' regressed')
  }
})

test('TypeORM and Archiver resolve patched glob and its required minimatch in the backend', () => {
  const backend = createRequire(new URL('backend/package.json', root))
  const archiver = createRequire(backend.resolve('archiver'))
  for (const consumer of [backend.resolve('typeorm'), archiver.resolve('archiver-utils')]) {
    const load = createRequire(consumer)
    assert.ok(isAtLeast(load('glob/package.json').version, [15, 0, 14]), consumer)
    const glob = createRequire(load.resolve('glob'))
    assert.ok(isAtLeast(glob('minimatch/package.json').version, [11, 0, 31]), consumer)
  }
})

test('TypeORM discovers only matching entity and migration files through its installed glob dependency', async () => {
  const requireBackend = createRequire(new URL('backend/package.json', root))
  const { importClassesFromDirectories } = requireBackend('typeorm/util/DirectoryExportedClassesLoader.js')
  const directory = await mkdtemp(join(tmpdir(), 'eg-typeorm-discovery-'))
  try {
    await mkdir(join(directory, 'nested'))
    await mkdir(join(directory, 'nested', 'audit[2026]'))
    await writeFile(join(directory, 'nested', 'audit[2026]', 'third.entity.cjs'), 'module.exports = class ThirdEntity {}')
    await writeFile(join(directory, 'first.entity.cjs'), 'module.exports = class FirstEntity {}')
    await writeFile(join(directory, 'nested/second.migration.cjs'), 'module.exports = class SecondMigration {}')
    await writeFile(join(directory, 'unmatched.cjs'), 'throw Error("unmatched module must not load")')
    const classes = await importClassesFromDirectories({ log() {} }, [
      join(directory, '**/*.entity.cjs'), join(directory, '**/*.migration.cjs'),
    ])
    assert.deepEqual(classes.map(value => value.name).sort(), ['FirstEntity', 'SecondMigration', 'ThirdEntity'])
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('Archiver exports nested matching files with exclusion and Unicode names through installed readdir-glob', async () => {
  const requireBackend = createRequire(new URL('backend/package.json', root))
  const archiver = requireBackend('archiver')
  const { unzipSync, strFromU8 } = requireBackend('fflate')
  const directory = await mkdtemp(join(tmpdir(), 'eg-archive-matching-'))
  try {
    await mkdir(join(directory, 'nested'))
    await mkdir(join(directory, 'excluded'))
    await writeFile(join(directory, 'root.bpmn'), '<definitions id="root"/>')
    await writeFile(join(directory, 'nested/工程.bpmn'), '<definitions id="nested"/>')
    await writeFile(join(directory, 'excluded/private.bpmn'), 'must not be exported')
    await writeFile(join(directory, 'nested/other.txt'), 'not a model')
    const archive = archiver('zip', { zlib: { level: 9 } })
    const chunks = []
    const ended = new Promise((resolve, reject) => {
      archive.on('data', chunk => chunks.push(chunk))
      archive.once('end', resolve)
      archive.once('error', reject)
      archive.once('warning', reject)
    })
    archive.glob('**/*.bpmn', { cwd: directory, ignore: ['excluded/**'] }, { prefix: 'models' })
    await archive.finalize()
    await ended
    const files = unzipSync(Buffer.concat(chunks))
    assert.deepEqual(Object.keys(files).sort(), ['models/nested/工程.bpmn', 'models/root.bpmn'])
    assert.equal(strFromU8(files['models/root.bpmn']), '<definitions id="root"/>')
    assert.equal(strFromU8(files['models/nested/工程.bpmn']), '<definitions id="nested"/>')
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('Nodemailer uses the real major-version transport and envelope API without network delivery', async () => {
  const requireShared = createRequire(new URL('packages/shared/package.json', root))
  const nodemailer = requireShared('nodemailer')
  const transport = nodemailer.createTransport({streamTransport: true, buffer: true, newline: 'unix'})
  try {
    const result = await transport.sendMail({
      from: 'EnterpriseGlue <sender@example.invalid>', to: 'recipient@example.invalid',
      subject: 'Upgrade compatibility', text: 'Local transport only',
    })
    assert.equal(typeof result.messageId, 'string')
    assert.deepEqual(result.envelope.to, ['recipient@example.invalid'])
    assert.ok(Buffer.isBuffer(result.message))
    assert.match(result.message.toString('utf8'), /Subject: Upgrade compatibility/)
    assert.match(result.message.toString('utf8'), /Local transport only/)
  } finally {
    transport.close()
  }
})

test('simple-git exposes the supported named factory and real read-only version command', async () => {
  const requireRoot = createRequire(new URL('package.json', root))
  const { simpleGit } = requireRoot('simple-git')
  assert.equal(typeof simpleGit, 'function')
  const result = await simpleGit().version()
  assert.ok(Number.isInteger(result.major) && result.major >= 2)
})

test('production dependency assembly excludes build dependencies without altering the build stage', async () => {
  const dockerfile = await readFile(new URL('backend/Dockerfile.prod', root), 'utf8')
  const build = dockerfile.slice(0, dockerfile.indexOf(' AS deps'))
  const deps = dockerfile.slice(dockerfile.indexOf(' AS deps'), dockerfile.indexOf(' AS runtime-root'))
  assert.match(build, /pnpm install --frozen-lockfile --filter webmodeler-backend\.\.\./)
  assert.doesNotMatch(build, /pnpm install --prod/)
  assert.match(deps, /pnpm install --prod --frozen-lockfile --filter webmodeler-backend\.\.\./)
  assert.match(dockerfile, /COPY --from=deps \/repo\/packages\/shared\/node_modules/)
})

const backendRequire = createRequire(new URL('backend/package.json', root))
const mssqlRequire = createRequire(backendRequire.resolve('mssql'))
const tediousRequire = createRequire(mssqlRequire.resolve('tedious'))

// Exercise the actual Azure Identity dependency loaded by Tedious. Only the
// HTTP boundary is synthetic: no provider, ambient credential or network call.
const identityRequire = createRequire(tediousRequire.resolve('@azure/identity'))
const { ClientSecretCredential, AuthenticationRequiredError } = tediousRequire('@azure/identity')
const { createHttpHeaders } = identityRequire('@azure/core-rest-pipeline')
const credentialTenantA = '11111111-1111-4111-8111-111111111111'
const credentialTenantB = '22222222-2222-4222-8222-222222222222'
const credentialClient = '33333333-3333-4333-8333-333333333333'
const credentialScope = 'https://database.windows.net/.default'
function azureCredentialWire(rejectToken = false) {
  const calls = []
  return {
    calls,
    async sendRequest(request) {
      const url = new URL(request.url)
      assert.equal(url.origin, 'https://login.microsoftonline.com')
      const tenant = url.pathname.split('/')[1]
      assert.ok([credentialTenantA, credentialTenantB].includes(tenant))
      calls.push({ method: request.method, path: url.pathname })
      let body
      let status = 200
      if (request.method === 'GET' && url.pathname.endsWith('/.well-known/openid-configuration')) {
        body = {
          authorization_endpoint: `${url.origin}/${tenant}/oauth2/v2.0/authorize`,
          token_endpoint: `${url.origin}/${tenant}/oauth2/v2.0/token`,
          issuer: `${url.origin}/${tenant}/v2.0`,
          jwks_uri: `${url.origin}/${tenant}/discovery/v2.0/keys`,
        }
      } else {
        assert.equal(request.method, 'POST')
        assert.equal(url.pathname, `/${tenant}/oauth2/v2.0/token`)
        const form = new URLSearchParams(request.body)
        assert.equal(form.get('client_id'), credentialClient)
        assert.equal(form.get('grant_type'), 'client_credentials')
        assert.equal(form.get('scope'), credentialScope)
        assert.equal(form.get('client_secret'), `synthetic-${tenant}`)
        if (rejectToken) {
          status = 400
          body = { error: 'invalid_client', error_description: 'Synthetic credential rejection' }
        } else {
          body = { access_token: `synthetic-token-${tenant}`, token_type: 'Bearer', expires_in: 3600,
            ext_expires_in: 3600, scope: credentialScope }
        }
      }
      return { request, status, headers: createHttpHeaders({ 'content-type': 'application/json' }), bodyAsText: JSON.stringify(body) }
    },
  }
}
const sqlCredential = (tenant, httpClient) => new ClientSecretCredential(tenant, credentialClient, `synthetic-${tenant}`, {
  authorityHost: 'https://login.microsoftonline.com', disableInstanceDiscovery: true, httpClient,
  retryOptions: { maxRetries: 0 },
})

test('Tedious Azure Identity acquires and caches a SQL token through the patched MSAL release', async () => {
  assert.ok(isAtLeast(identityRequire('@azure/msal-node').version, [7, 1, 0]))
  const wire = azureCredentialWire()
  const credential = sqlCredential(credentialTenantA, wire)
  const first = await credential.getToken(credentialScope)
  const repeated = await credential.getToken(credentialScope)
  assert.equal(first.token, `synthetic-token-${credentialTenantA}`)
  assert.equal(repeated.token, first.token)
  assert.ok(first.expiresOnTimestamp > Date.now())
  assert.equal(wire.calls.filter(call => call.method === 'POST').length, 1)
})

test('Tedious Azure Identity retains separate tenant token caches with the upgraded MSAL dependency', async () => {
  const wire = azureCredentialWire()
  const a = await sqlCredential(credentialTenantA, wire).getToken(credentialScope)
  const b = await sqlCredential(credentialTenantB, wire).getToken(credentialScope)
  assert.notEqual(a.token, b.token)
  assert.equal(a.token, `synthetic-token-${credentialTenantA}`)
  assert.equal(b.token, `synthetic-token-${credentialTenantB}`)
  assert.equal(wire.calls.filter(call => call.method === 'POST').length, 2)
})

test('Tedious Azure Identity propagates credential refusal without a fallback or accepted token', async () => {
  const wire = azureCredentialWire(true)
  await assert.rejects(sqlCredential(credentialTenantA, wire).getToken(credentialScope), error =>
    error instanceof AuthenticationRequiredError && error.message.includes('invalid_client'))
  assert.equal(wire.calls.filter(call => call.method === 'POST').length, 1)
})

test('the SQL Server driver retains its real package identity and no longer loads sprintf-js', async () => {
  const lock = await readFile(new URL('pnpm-lock.yaml', root), 'utf8')
  assert.doesNotMatch(lock, /^ {2}sprintf-js@/m)
  assert.equal(tediousRequire('../package.json').version, '20.4.1')
  assert.equal(tediousRequire('../package.json').dependencies['sprintf-js'], undefined)
  for (const name of ['value-parser', 'packet', 'login7-payload', 'metadata-parser', 'prelogin-payload']) {
    const source = await readFile(tediousRequire.resolve('./' + name + '.js'), 'utf8')
    assert.doesNotMatch(source, /require\(["'](?:sprintf-js|\.\/bounded-format)["']\)/)
  }
  assert.throws(() => tediousRequire('sprintf-js'), { code: 'MODULE_NOT_FOUND' })
})

test('native SQL Server diagnostics retain unsigned, padded hexadecimal output', () => {
  const { formatHex } = tediousRequire('./format-hex.js')
  assert.equal(formatHex(1946157060, 8), '74000004')
  assert.equal(formatHex(-1, 8), 'FFFFFFFF')
  assert.equal(formatHex(65536, 4), '10000')
  assert.equal(formatHex(255, 2), 'FF')
  assert.equal(formatHex(1, 8), '00000001')
})

test('all driver hex diagnostics use small literal widths, never input-controlled padding', async () => {
  let count = 0
  for (const name of ['packet', 'login7-payload', 'metadata-parser', 'prelogin-payload', 'value-parser']) {
    const source = await readFile(tediousRequire.resolve('./' + name + '.js'), 'utf8')
    const calls = source.split('formatHex.formatHex)(').slice(1)
    for (const call of calls) assert.match(call, /^[^,\n]+, (?:2|4|8)\)/)
    count += calls.length
  }
  assert.equal(count, 23, 'all native hexadecimal diagnostic calls must remain covered')
})

test('every Docker workspace install receives the source patch before dependency resolution', async () => {
  for (const file of [
    'backend/Dockerfile', 'backend/Dockerfile.prod', 'frontend/Dockerfile', 'frontend/Dockerfile.prod',
    'packages/plugin-installer/Dockerfile', 'packages/plugin-manager/Dockerfile',
    'packages/plugin-reference/Dockerfile', 'infra/docker/managed-shard-bootstrap/Dockerfile',
  ]) {
    const source = await readFile(new URL(file, root), 'utf8')
    for (const stage of source.split(/^FROM /m).slice(1)) {
      const instructions = stage.split('\n').filter(line => !line.trimStart().startsWith('#')).join('\n')
      const install = instructions.indexOf('pnpm install')
      if (install < 0) continue
      const copy = instructions.search(/^COPY (?:--chown=[^ ]+ )?patches patches$/m)
      assert.ok(copy >= 0 && copy < install, `${file}: patch must precede each workspace install`)
    }
  }
})


test('runtime OS floors invalidate stale zlib and glibc layers and application Node stays on the declared major', async () => {
  for (const relative of ['backend/Dockerfile.prod', 'frontend/Dockerfile.prod', 'infra/docker/managed-shard-bootstrap/Dockerfile']) {
    const source = await readFile(new URL(relative, root), 'utf8');
    assert.match(source, /zlib>=1\.3\.2\.1_rc20260921-r0/);
    const installs = source.replace(/\\\r?\n/g, ' ').match(/\bapk\b[^;&\n]*?\badd --no-cache [^;&\n]*/g) ?? [];
    for (const name of ['glibc-2.44', 'glibc-2.44-locale-posix', 'ld-linux-2.44', 'libcrypt1-2.44']) {
      assert.ok(
        installs.some(command => command.includes(`'${name}>=2.44-r34'`)),
        `${relative} must upgrade ${name} to the patched Wolfi revision`,
      );
    }
    assert.match(source, /ca-certificates-bundle>=20260909-r3/);
    assert.match(source, /libcurl-openssl4>=8\.23\.0-r0/);
    assert.ok(source.includes("'libexpat1=2.11.0-r0'"), `${relative} must invalidate the affected Expat layer`);
    assert.ok(source.includes("apk --no-network info --installed 'libexpat1=2.11.0-r0'"), `${relative} must verify the fixed installed Expat package`);
    for (const name of ['libbrotlicommon1', 'libbrotlidec1', 'libbrotlienc1']) {
      assert.ok(source.includes(`${name}>=1.2.0-r7`), `${relative} must invalidate cached vulnerable Brotli packages`);
    }
  }
  // The Nginx base ships iconv separately. Updating glibc alone can leave the old subpackage installed.
  const nginx = await readFile(new URL('frontend/Dockerfile.prod', root), 'utf8');
  assert.match(nginx, /apk add --no-cache --upgrade [^&]*'glibc-2\.44-iconv-common>=2\.44-r34'/);
  assert.ok(nginx.includes("apk --no-network info --installed 'glibc-2.44-iconv-common>=2.44-r34'"));
  const backend = await readFile(new URL('backend/Dockerfile.prod', root), 'utf8');
  assert.match(backend, /glibc-2\.44-dev>=2\.44-r34/);
  assert.ok(backend.includes("apk --no-network info --installed 'nodejs-24=24.24.0-r1'"));
  assert.ok(backend.includes('apk --keys-dir "$keys" --repository /tmp/eg-node24 add'));
  assert.ok(backend.includes('test "$(node --version)" = v24.24.0'));
  assert.ok(backend.includes('c-ares>=1.34.9-r0'));
  const bootstrap = await readFile(new URL('infra/docker/managed-shard-bootstrap/Dockerfile', root), 'utf8');
  assert.ok(bootstrap.includes('nodejs-26=26.15.1-r0'));
  assert.ok(bootstrap.includes('c-ares>=1.34.9-r0'));
  assert.match(backend, /nodejs\|npm\|node-gyp\|corepack/);
});

test('both acquisition toolchains require the patched certificate verification standard library in the emitted binaries', async () => {
  for (const relative of ['packages/plugin-installer/Dockerfile', 'packages/plugin-manager/Dockerfile']) {
    const source = await readFile(new URL(relative, root), 'utf8');
    assert.match(source, /golang:1\.27\.5-alpine3\.24@sha256:73ccbb50bd7aee45389a12248d61e76f144a841429551fd6208201b535b09868/);
    assert.ok(source.includes('brotli-libs>=1.2.1-r0'), `${relative} must retain Alpine's Brotli security floor`);
    assert.match(source, /FROM alpine:3\.24@sha256:be2656061b536c1883c4034790e21d0a09c5aaaf51968b89368a3c0371ea2c9a/);
    assert.ok(source.includes("'nodejs>=24.24.0-r0'"), `${relative} must invalidate cached vulnerable Node packages`);
    assert.ok(source.includes('source=scripts/plugin-toolchain-sqlite.sh,target=/tmp/sqlite.sh'));
    assert.ok(source.includes('&& sh /tmp/sqlite.sh'));
    assert.ok(source.includes("'sqlite-libs>=3.54.1-r1'"), `${relative} must install the patched SQLite runtime`);
    assert.ok(source.includes("process.versions.node.split('.')[0] !== '24'"), `${relative} must retain the supported Node major`);
    assert.ok(source.includes('^/out/oras: go1\\.27\\.5$'));
    assert.ok(source.includes('^/out/cosign: go1\\.27\\.5$'));
  }
});

test('both Cosign builds enforce patched modules and exclude deprecated OpenPGP', async () => {
  for (const relative of ['packages/plugin-installer/Dockerfile', 'packages/plugin-manager/Dockerfile']) {
    const source = await readFile(new URL(relative, root), 'utf8');
    assert.ok(source.includes('github.com/go-chi/chi/v5@v5.5.0'));
    assert.ok(source.includes('github.com/go-chi/chi/v5[[:space:]]+v5\\.5\\.0([[:space:]]|$)'));
    assert.ok(source.includes('go.opentelemetry.io/otel/trace@v1.48.0'));
    assert.ok(source.includes('go.opentelemetry.io/otel/trace[[:space:]]+v1\\.48\\.0([[:space:]]|$)'));
    assert.ok(source.includes('go version -m /out/cosign > /tmp/cosign.modules'));
    assert.ok(source.includes("! grep -F 'golang.org/x/crypto/openpgp' /tmp/cosign.modules"));
    assert.ok(source.includes('github.com/go-jose/go-jose/v4@v4.1.9'));
    assert.ok(source.includes('github.com/go-jose/go-jose/v4[[:space:]]+v4\\.1\\.9([[:space:]]|$)'));
    assert.ok(source.includes('github.com/go-openapi/swag/yamlutils@v0.29.2'));
    assert.ok(source.includes('github.com/go-openapi/swag/yamlutils[[:space:]]+v0\\.29\\.2([[:space:]]|$)'));
    assert.ok(source.includes('github.com/klauspost/compress@v1.20.3'));
    assert.ok(source.includes('github.com/klauspost/compress[[:space:]]+v1\\.20\\.3([[:space:]]|$)'));
    assert.ok(source.includes('v3.1.7-enterpriseglue.1'));
    assert.ok(!source.includes('MaxRSAModulusBits'), 'the upstream RSA size bound must not be raised');
  }
});

test('both semver dependency lines meet the CVE-2026-137201 fix floors', async () => {
  const lock = await readFile(new URL('pnpm-lock.yaml', root), 'utf8')
  const versions = [...lock.matchAll(/^  semver@(\d+\.\d+\.\d+):$/gm)].map(match => match[1])
  for (const minimum of [[6, 3, 2], [7, 8, 6]]) {
    const line = versions.filter(version => parseVersion(version)[0] === minimum[0])
    assert.ok(line.length > 0)
    for (const version of line) assert.ok(isAtLeast(version, minimum), version)
  }
})

test('SQLite fallback is scoped to ARM64 and verified before installation', async () => {
  const script = await readFile(new URL('scripts/plugin-toolchain-sqlite.sh', root), 'utf8');
  assert.match(script, /apk --print-arch.*aarch64.*--simulate/);
  assert.match(script, /sqlite-libs-3\.55\.0-r0\.apk/);
  assert.match(script, /digest=[a-f0-9]{64}\n/);
  assert.match(script, /sha256sum -c -[\s\S]*apk verify[\s\S]*apk add --no-cache "\$dir\/\$file"/);
  assert.doesNotMatch(script, /--allow-untrusted|--repository|apk\/repositories/);
});

test('both plugin images enforce patched BusyBox packages and verify the ARM64 fallback', async () => {
  const script = await readFile(new URL('scripts/plugin-toolchain-busybox.sh', root), 'utf8');
  assert.match(script, /apk --print-arch.*aarch64.*exit 0/);
  assert.match(script, /sha256sum -c -[\s\S]*apk verify [.]\/[*].apk\napk add --no-cache [.]\/[*].apk/);
  assert.doesNotMatch(script, /--allow-untrusted|--repository|apk\/repositories/);
  for (const role of ['installer', 'manager']) {
    const source = await readFile(new URL(`packages/plugin-${role}/Dockerfile`, root), 'utf8');
    assert.ok(source.includes('source=scripts/plugin-toolchain-busybox.sh,target=/tmp/busybox.sh'));
    assert.ok(source.includes('&& sh /tmp/busybox.sh'));
    for (const name of ['busybox', 'busybox-binsh', 'ssl_client']) {
      const floor = `'${name}>=1.37.0-r33'`;
      assert.ok(source.includes(floor) && script.includes(floor));
      assert.ok(script.split('\n').some(line => /^[a-f0-9]{64}  /.test(line) && line.slice(66) === `${name}-1.38.0-r9.apk`));
    }
  }
});

test('the Carbon runtime and DOM test harness resolve patched utility and parser releases', async () => {
  const lock = await readFile(new URL('pnpm-lock.yaml', root), 'utf8')
  for (const [name, floor] of [['es-toolkit', [1, 53, 1]], ['parse5', [8, 1, 1]]]) {
    const versions = [...lock.matchAll(new RegExp('^  ' + name + '@([0-9]+[.][0-9]+[.][0-9]+):', 'gm'))]
    assert.ok(versions.length > 0, 'missing ' + name)
    for (const [, version] of versions) assert.ok(isAtLeast(version, floor), 'unpatched ' + name)
  }
})
