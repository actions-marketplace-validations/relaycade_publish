import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { readConfig, tokenFile, findToken, saveToken, forgetToken, tokenShape } from '../src/config.js';
import { Refusal } from '../src/errors.js';

const temp = () => mkdtemp(join(tmpdir(), 'relaycade-config-'));
const token = 'rca_' + 'a'.repeat(64), other = 'rca_' + 'c'.repeat(64);
const refusal = (exit, check = () => {}) => error => { assert.ok(error instanceof Refusal, 'a Refusal, not ' + error); assert.equal(error.exit, exit); check(error); return true; };

test('readConfig gives {} when there is no relaycade.json', async () => {
  assert.deepEqual(await readConfig(await temp()), {});
});

test('readConfig reads relaycade.json from the folder, or the file that was named', async () => {
  const dir = await temp();
  await writeFile(join(dir, 'relaycade.json'), '{"title":"Lantern Run","promo_links":["https://example.com"]}');
  await writeFile(join(dir, 'other.json'), '{"title":"Ember Circuit"}');
  assert.deepEqual(await readConfig(dir), {title:'Lantern Run', promo_links:['https://example.com']});
  assert.deepEqual(await readConfig(dir, 'other.json'), {title:'Ember Circuit'});
});

test('readConfig refuses a named file that is missing, and JSON that does not parse', async () => {
  const dir = await temp();
  await assert.rejects(readConfig(dir, 'missing.json'), refusal(2, e => assert.match(e.message, /missing\.json/)));
  await writeFile(join(dir, 'relaycade.json'), '{"title":');
  await assert.rejects(readConfig(dir), refusal(2, e => assert.match(e.message, /relaycade\.json/)));
  await writeFile(join(dir, 'relaycade.json'), '["Lantern Run"]');
  await assert.rejects(readConfig(dir), refusal(2, e => assert.match(e.message, /relaycade\.json/)));
});

test('tokenFile follows XDG_CONFIG_HOME on every system, then APPDATA on Windows and ~/.config elsewhere', () => {
  // Whoever sets XDG_CONFIG_HOME means it, on Windows too. Without it, Windows keeps settings under APPDATA.
  assert.equal(tokenFile({XDG_CONFIG_HOME:'/x', APPDATA:'C:\\A', HOME:'/h'}, 'win32'), join('/x', 'relaycade', 'token'));
  assert.equal(tokenFile({HOME:'/h'}, 'win32'), join('/h', 'AppData', 'Roaming', 'relaycade', 'token'));
  assert.equal(tokenFile({XDG_CONFIG_HOME:'/x', HOME:'/h'}, 'linux'), join('/x', 'relaycade', 'token'));
  assert.equal(tokenFile({HOME:'/h'}, 'linux'), join('/h', '.config', 'relaycade', 'token'));
  assert.equal(tokenFile({HOME:'/h'}, 'darwin'), join('/h', '.config', 'relaycade', 'token'));
  assert.match(tokenFile({APPDATA:'C:\\A', HOME:'/h'}, 'win32'), /^C:\\A[\\/]relaycade[\\/]token$/);
});

test('findToken is null when there is none', async () => {
  assert.equal(await findToken({XDG_CONFIG_HOME:await temp()}), null);
});

test('RELAYCADE_TOKEN wins over the saved token, and both are trimmed', async () => {
  const env = {XDG_CONFIG_HOME:await temp()};
  await mkdir(dirname(tokenFile(env)), {recursive:true});
  await writeFile(tokenFile(env), other + '\n');
  assert.equal(await findToken(env), other);
  assert.equal(await findToken({...env, RELAYCADE_TOKEN:'  ' + token + '\r\n'}), token);
  assert.match(token, tokenShape);
});

test('a token of the wrong shape is refused with exit 3 and not echoed', async () => {
  const env = {XDG_CONFIG_HOME:await temp()};
  await assert.rejects(findToken({...env, RELAYCADE_TOKEN:'hunter2-not-a-token'}), refusal(3, e => {
    assert.ok(!e.message.includes('hunter2'));
    assert.match(e.message, /\/me\/account/);
  }));
  await assert.rejects(saveToken('rco_' + 'a'.repeat(64), env), refusal(3));
});

test('saveToken writes a file only its owner can read', {skip:process.platform === 'win32'}, async () => {
  const env = {XDG_CONFIG_HOME:await temp()};
  const file = await saveToken(' ' + token + '\n', env);
  assert.equal(file, tokenFile(env));
  assert.equal(await readFile(file, 'utf8'), token + '\n');
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  assert.equal((await stat(dirname(file))).mode & 0o777, 0o700);
  await saveToken(other, env);
  assert.equal(await findToken(env), other);
});

test('forgetToken removes it and says whether there was one', async () => {
  const env = {XDG_CONFIG_HOME:await temp()};
  assert.equal(await forgetToken(env), false);
  await saveToken(token, env);
  assert.equal(await forgetToken(env), true);
  assert.equal(await findToken(env), null);
});
