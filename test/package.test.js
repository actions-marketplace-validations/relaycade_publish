import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const root = fileURLToPath(new URL('..', import.meta.url));

test('the package holds what it needs and nothing else', async () => {
  const {stdout} = await promisify(execFile)('npm', ['pack', '--dry-run', '--json'], {cwd:root, shell:process.platform === 'win32'});
  // npm 12 prints one object keyed by package name; earlier versions print a list.
  const packed = JSON.parse(stdout), entry = Array.isArray(packed) ? packed[0] : Object.values(packed)[0];
  assert.deepEqual(entry.files.map(file => file.path).sort(), ['LICENSE', 'README.md', 'action.yml', 'bin/relaycade.js', 'package.json',
    'src/action.js', 'src/api.js', 'src/cli.js', 'src/config.js', 'src/errors.js', 'src/main.js', 'src/publish.js', 'src/zip.js']);
});

test('the package has no dependencies', async () => {
  const manifest = JSON.parse(await readFile(root + 'package.json', 'utf8'));
  for (const key of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) assert.equal(manifest[key], undefined, key);
  assert.deepEqual([manifest.name, manifest.bin.relaycade, manifest.engines.node, manifest.license], ['relaycade', 'bin/relaycade.js', '>=20', 'MIT']);
  // In the form npm publishes it, so that publishing changes nothing and warns of nothing.
  assert.deepEqual(manifest.repository, {type:'git', url:'git+https://github.com/relaycade/publish.git'});
});

test('the README shows both fronts and makes no promise it cannot keep', async () => {
  const readme = await readFile(root + 'README.md', 'utf8');
  for (const words of ['npx relaycade publish', 'uses: relaycade/publish@v1', 'RELAYCADE_TOKEN', 'consent: true', 'workflow_dispatch', 'types: [published]',
    'https://relaycade.com/me/account', 'https://relaycade.com/terms', 'https://relaycade.com/contest/rules', 'https://relaycade.com/ai-policy', 'https://relaycade.com/agents',
    'Credit sales have not opened yet', '--replace-cover', 'relaycade.json', 'a day or two', 'package.json', 'UTF-8']) assert.ok(readme.includes(words), words);
  assert.doesNotMatch(readme, /tomorrow|up to a day/, 'an unfinished upload is held a day or two');
  assert.doesNotMatch(readme, /\$\s?\d/, 'no prize amounts');
  assert.doesNotMatch(readme, /\d\s?%/, 'no share');
  assert.doesNotMatch(readme, /on:\s*\[?\s*push/, 'the example does not publish on every push');
  assert.doesNotMatch(readme, /^\s*push:/m, 'the example does not publish on every push');
});

test('every flag the command takes is in its help and in the README', async () => {
  const cli = await readFile(root + 'src/cli.js', 'utf8'), readme = await readFile(root + 'README.md', 'utf8');
  const spec = cli.slice(cli.indexOf('const flags = {'), cli.indexOf('};', cli.indexOf('const flags = {')));
  const names = [...spec.matchAll(/(?:'([a-z-]+)'|\b([a-z]+)):\{type:/g)].map(match => match[1] ?? match[2]);
  assert.ok(names.length >= 18, names.join(' '));
  for (const name of names) {
    assert.ok(cli.slice(0, cli.indexOf('const flags = {')).includes('--' + name), '--' + name + ' is in the help');
    assert.ok(readme.includes('--' + name), '--' + name + ' is in the README');
  }
});
