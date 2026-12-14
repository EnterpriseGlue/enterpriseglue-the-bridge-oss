import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

// One v1 wire value is still accepted by in-flight signed callbacks. New clients
// start at /login or /documentation/access. No screen or link uses this value.
const destination = 'packages/shared/src/schemas/auth/cloud-microsoft-email.ts';
const legacy = "z.enum(['/cloud/onboarding', '/login', '/documentation/access'])";
const privateMarkers = [
  /EnterpriseGlue\s+Cloud/i, /(?:app|docs)\.enterpriseglue\.ai/i,
  /io\.enterpriseglue\.cloud-system/i, /@enterpriseglue-cloud\//i,
  /\/cloud\/(?:organizations|onboarding)\b/i,
  /DOCUMENTATION_UPDATE_TOKEN|enterpriseglue-homepage|enterpriseglue-cloud\b/i,
];

export function verifyContents(file, content) {
  const canonical = file.replace('/dist/', '/src/').replace(/\.js$/, '.ts');
  let body = canonical === destination ? content.replace(legacy, '') : content;
  // TypeScript also emits the same literal in the schema and signed proof declarations.
  if (file === 'packages/shared/dist/schemas/auth/cloud-microsoft-email.d.ts' ||
      file === 'packages/backend-host/dist/modules/auth/routes/cloud-microsoft-email-proof.d.ts') {
    body = body.replaceAll('"/cloud/onboarding"', '""');
  }
  for (const pattern of privateMarkers) {
    assert.ok(!pattern.test(body), file + ' contains deployment-specific content matching ' + pattern);
  }
}

function checkDirectory(dir) {
  let checked = 0;
  for (const entry of readdirSync(dir, {recursive:true, withFileTypes:true})) {
    if (!entry.isFile() || !/\.(?:[mc]?[jt]sx?|json|html|css|scss)$/.test(entry.name)) continue;
    const file = relative('.', join(entry.parentPath, entry.name)).split(sep).join('/');
    if (/\/(?:__tests__|__mocks__)\//.test(file) || /\.(test|spec)\.[jt]sx?$/.test(file)) continue;
    verifyContents(file, readFileSync(file, 'utf8'));
    checked++;
  }
  assert.ok(checked, 'No runtime files found in ' + dir);
  return checked;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const dirs = ['backend/src','frontend/src'];
  for (const name of readdirSync('packages')) {
    if (existsSync('packages/' + name + '/src')) dirs.push('packages/' + name + '/src');
  }
  if (process.argv.includes('--built')) {
    for (const name of ['shared','frontend-host','backend-host']) dirs.push('packages/' + name + '/dist');
  }
  const sources = dirs.reduce((count, directory) => count + checkDirectory(directory), 0);
  for (const file of ['scripts/request-documentation-update.mjs','.github/workflows/documentation-release-handoff.yml']) {
    verifyContents(file, readFileSync(file, 'utf8'));
  }
  console.info('Verified deployment boundaries in', sources, 'runtime files and the public documentation handoff.');
}
