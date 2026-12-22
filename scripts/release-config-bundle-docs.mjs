import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, posix, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { diagnostics, documentationUrl, reference } from './lib/config-bundle-diagnostics.mjs';

// Check the tree that will be tagged. Its GitHub URLs cannot resolve before
// publication, and a successful HTTP request would not verify the fragment.
const sources = [
  'scripts/config-bundle.mjs',
  'scripts/lib/config-bundle-diagnostics.mjs',
  'packages/shared/src/schemas/platform-admin/config-bundle.ts',
  'packages/shared/src/services/platform-admin/ConfigBundlePreviewService.ts',
  'packages/shared/src/services/platform-admin/ConfigBundleDiffService.ts',
];

function visibleText(markdown) {
  // Inspect whole Markdown lines. Never join fragments across comments to
  // manufacture a heading or an actionable section that readers cannot see.
  let comment = false;
  let fence;
  return markdown.split(/\r?\n/).filter(line => {
    if (fence) {
      const marker = line.trim();
      if (marker.startsWith(fence) && [...marker].every(char => char === fence[0])) fence = undefined;
      return false;
    }
    if (!comment) {
      fence = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
      if (fence) return false;
    }
    if (!comment && !line.includes('<!--')) return true;
    for (const [marker] of line.matchAll(/<!--|--!?>/g)) comment = marker === '<!--';
    return false;
  }).join('\n');
}

// Keep links within the release tree. This reference uses plain text headings
// and relative Markdown links so the same checks work offline and on GitHub.
export function checkRelatedLinks(markdown, read) {
  for (const [, target] of visibleText(markdown).matchAll(/\]\(([^)]+)\)/g)) {
    const [file, fragment] = target.split('#');
    const path = posix.join(dirname(reference), file);
    assert.ok(path.startsWith('docs/') && path.endsWith('.md'), `Expected a relative documentation link: ${target}`);
    const content = read(path);
    if (fragment) {
      const headings = [...visibleText(content).matchAll(/^#{1,6} (.+)$/gm)];
      assert.ok(headings.some(([, heading]) => heading.trim().toLowerCase().replaceAll(' ', '-') === fragment),
        `Missing documentation anchor: ${target}`);
    }
  }
}

export function checkReference(markdown, source, tag) {
  assert.match(tag, /^v\d+\.\d+\.\d+$/);
  for (const [code] of source.matchAll(/\bCONFIG_BUNDLE_[A-Z0-9_]+\b/g)) {
    assert.ok(Object.hasOwn(diagnostics, code), `Unregistered diagnostic ${code}`);
  }
  const visible = visibleText(markdown);
  const sections = visible.split(/^## /m).slice(1);
  const codes = Object.keys(diagnostics);
  for (const code of codes) {
    const matches = sections.filter(section => section.split('\n')[0].trim() === code);
    assert.equal(matches.length, 1, `Expected exactly one documentation heading for ${code}`);
    assert.match(matches[0], /^\*\*Impact\*\* \S.+$/m, `Missing impact for ${code}`);
    assert.match(matches[0], /^\*\*Action\*\* \S.+$/m, `Missing action for ${code}`);
    assert.equal(documentationUrl(code, tag.slice(1)),
      `https://github.com/EnterpriseGlue/enterpriseglue-the-bridge-oss/blob/${tag}/docs/reference/configuration-bundle-diagnostics.md#${code.toLowerCase()}`,
      `Incorrect version or documentation anchor for ${code}`);
  }
  assert.equal(sections.length, codes.length, 'Unexpected diagnostic heading');
  return codes.length;
}

export function checkDiagnosticDocs(tag, root = process.cwd()) {
  const read = file => readFileSync(resolve(root, file), 'utf8');
  // Publication runs trusted tooling even during a frozen-source recovery.
  // Never execute code from the separate release-data checkout.
  assert.equal(read(sources[1]), readFileSync(new URL('./lib/config-bundle-diagnostics.mjs', import.meta.url), 'utf8'),
    'Frozen diagnostic catalog differs from the verified release controls');
  const markdown = read(reference);
  checkRelatedLinks(markdown, read);
  return checkReference(markdown, sources.map(read).join('\n'), tag);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , tag, root] = process.argv;
  if (root) assert.equal('v' + JSON.parse(readFileSync(resolve(root, '.github/.release-please-manifest.json'), 'utf8'))['.'], tag);
  const count = checkDiagnosticDocs(tag, root);
  console.log(`Verified ${count} configuration diagnostic links for ${tag}`);
}
