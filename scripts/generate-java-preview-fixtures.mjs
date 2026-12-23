// Refresh the fixtures consumed by the ordinary Mission Control Vitest lane.
// Only the generator needs Java. The application never executes a JVM.
import { readFileSync, writeFileSync } from 'node:fs';
import { strict as assert } from 'node:assert';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const dir = fileURLToPath(new URL('../test/e2e/mock-camunda/fixtures/', import.meta.url));
const [input, ...options] = process.argv.slice(2);
assert(input && options.every(arg => arg === '--write'), 'Pass the directory of JDK outputs and optionally --write');
const corpus = {};
for (const version of ['17', '21', '25']) {
  const lines = readFileSync(join(input, `cases${version}.tsv`), 'utf8').trim().split(/\r?\n/);
  assert.equal(lines.shift(), `jdk=${version}`, 'Generate the streams with the specified JDK');
  const streams = {};
  for (const line of lines) {
    const [name, className, value, ...other] = line.split('\t');
    assert(/^[a-zA-Z]+$/.test(name) && className && !other.length && !Object.hasOwn(streams, name));
    assert(value.startsWith('rO0AB') && Buffer.from(value, 'base64').toString('base64') === value);
    streams[name] = value;
  }
  assert.equal(Object.keys(streams).length, 48);
  if (version === '17') {
    corpus[version] = streams;
  } else {
    assert.deepEqual(Object.keys(streams), Object.keys(corpus['17']));
    corpus[version] = Object.fromEntries(Object.entries(streams).filter(([name, value]) => value !== corpus['17'][name]));
  }
}
const target = join(dir, 'java-preview-cases.json');
if (options.includes('--write')) writeFileSync(target, JSON.stringify(corpus, null, 2) + '\n');
else assert.deepEqual(JSON.parse(readFileSync(target, 'utf8')), corpus);
console.log('Verified 48 Java serialization examples on each of JDK 17, 21 and 25.');
