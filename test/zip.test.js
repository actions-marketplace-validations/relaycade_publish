import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, symlink, utimes, truncate } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { crc32, listBuild, zipFolder, limits } from '../src/zip.js';
import { Refusal } from '../src/errors.js';

// A build folder made of {path: contents}.
export async function folder(files) {
  const dir = await mkdtemp(join(tmpdir(), 'relaycade-zip-'));
  for (const [path, data] of Object.entries(files)) {
    await mkdir(dirname(join(dir, path)), {recursive:true});
    await writeFile(join(dir, path), data);
  }
  return dir;
}

// Reads a ZIP back the way the site does: the list at the end, then each file, with its checksum checked.
export function unzip(zip) {
  let end = zip.length - 22;
  while (end >= 0 && zip.readUInt32LE(end) !== 0x06054b50) end--;
  assert.ok(end >= 0, 'the ZIP has its closing record');
  const count = zip.readUInt16LE(end + 10), files = new Map();
  let at = zip.readUInt32LE(end + 16);
  for (let n = 0; n < count; n++) {
    assert.equal(zip.readUInt32LE(at), 0x02014b50);
    const flag = zip.readUInt16LE(at + 8), method = zip.readUInt16LE(at + 10), crc = zip.readUInt32LE(at + 16);
    const packed = zip.readUInt32LE(at + 20), size = zip.readUInt32LE(at + 24), nameSize = zip.readUInt16LE(at + 28);
    const start = zip.readUInt32LE(at + 42), path = zip.subarray(at + 46, at + 46 + nameSize).toString('utf8');
    assert.equal(zip.readUInt32LE(start), 0x04034b50);
    const from = start + 30 + zip.readUInt16LE(start + 26) + zip.readUInt16LE(start + 28);
    const raw = zip.subarray(from, from + packed), data = method === 8 ? inflateRawSync(raw) : Buffer.from(raw);
    assert.equal(data.length, size, path + ' has the size its header says');
    assert.equal(crc32(data), crc, path + ' matches its checksum');
    files.set(path, {method, flag, data});
    at += 46 + nameSize + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
  }
  return files;
}

const page = '<!doctype html><title>Lantern Run</title><script src="assets/ünïcode.js"></script>';
const refused = pattern => error => error instanceof Refusal && pattern.test(error.message);

test('crc32 matches the standard check value', () => {
  assert.equal(crc32(Buffer.from('123456789')), 0xCBF43926);
});

test('a folder becomes a ZIP with index.html at its top', async () => {
  const dir = await folder({'index.html':page, 'assets/sprite.png':Buffer.from([137, 80, 78, 71, 1, 2, 3]), 'assets/ünïcode.js':'let speed = 3;\n'.repeat(40)});
  const files = unzip(await zipFolder(dir));
  assert.deepEqual([...files.keys()], ['assets/sprite.png', 'assets/ünïcode.js', 'index.html']);
  assert.equal(files.get('index.html').data.toString(), page);
  assert.deepEqual([...files.get('assets/sprite.png').data], [137, 80, 78, 71, 1, 2, 3]);
  for (const [path, file] of files) assert.equal(file.flag & 0x800, 0x800, path + ' is marked as a UTF-8 name');
});

test('the same folder gives the same bytes', async () => {
  const dir = await folder({'index.html':page, 'game.js':'play();'});
  const first = await zipFolder(dir);
  await utimes(join(dir, 'game.js'), new Date(2001, 1, 1), new Date(2001, 1, 1));
  assert.ok(first.equals(await zipFolder(dir)));
});

test('dot paths, node_modules, relaycade.json and symlinks are left out', {skip:process.platform === 'win32'}, async () => {
  const dir = await folder({'index.html':page, 'game.js':'play();', '.env':'SECRET=1', '.git/config':'[core]', 'node_modules/x/index.js':'x',
    'relaycade.json':'{}', 'sub/.hidden/a.js':'a', 'sub/kept.js':'k'});
  await symlink('/etc/hostname', join(dir, 'link'));
  await symlink('/etc', join(dir, 'linked-folder'));
  assert.deepEqual((await listBuild(dir)).map(f => f.path), ['game.js', 'index.html', 'sub/kept.js']);
  assert.deepEqual([...unzip(await zipFolder(dir)).keys()], ['game.js', 'index.html', 'sub/kept.js']);
});

test('big media is stored and big code is deflated', async () => {
  const big = Buffer.alloc(limits.storeFrom);
  const dir = await folder({'index.html':page, 'music.ogg':big, 'bundle.js':big, 'small.txt':'la '.repeat(200)});
  const files = unzip(await zipFolder(dir));
  assert.equal(files.get('music.ogg').method, 0);
  assert.equal(files.get('bundle.js').method, 8);
  assert.equal(files.get('small.txt').method, 8);
});

test('a file that deflating would not shrink is stored, an empty one included', async () => {
  const files = unzip(await zipFolder(await folder({'index.html':page, 'empty.txt':'', 'tiny.bin':Buffer.from([1, 2, 3])})));
  assert.equal(files.get('empty.txt').method, 0);
  assert.equal(files.get('empty.txt').data.length, 0);
  assert.equal(files.get('tiny.bin').method, 0);
});

test('a folder without index.html is refused', async () => {
  const dir = await folder({'game/index.html':page});
  await assert.rejects(zipFolder(dir), refused(/index\.html/));
  await assert.rejects(zipFolder(dir), error => error.message.includes(dir));
});

test('a folder that is not there is refused', async () => {
  await assert.rejects(zipFolder(join(tmpdir(), 'relaycade-no-such-folder')), refused(/relaycade-no-such-folder/));
});

test('more than 1,000 files is refused', async () => {
  const files = {'index.html':page};
  for (let n = 0; n < 1000; n++) files['tiles/' + n + '.txt'] = '';
  await assert.rejects(zipFolder(await folder(files)), refused(/1,000 files/));
});

test('a path over 240 characters is refused', async () => {
  const dir = await folder({'index.html':page, ['a'.repeat(100) + '/' + 'b'.repeat(100) + '/' + 'c'.repeat(60) + '.txt']:'deep'});
  await assert.rejects(zipFolder(dir), refused(/240 characters/));
});

test('a build over 500 MB unpacked is refused before it is read', async () => {
  const dir = await folder({'index.html':page, 'world.pak':''});
  await truncate(join(dir, 'world.pak'), limits.unpacked + 1);
  await assert.rejects(zipFolder(dir), refused(/500 MB/));
});

test('a ZIP over 200 MB is refused', async () => {
  const dir = await folder({'index.html':page, 'world.pak':''});
  await truncate(join(dir, 'world.pak'), limits.zip + 1);
  await assert.rejects(zipFolder(dir), refused(/200 MB/));
});
