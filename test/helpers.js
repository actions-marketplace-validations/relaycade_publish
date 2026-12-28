// What the tests share: build folders on disk, a ZIP reader, a fake site that closes itself, and a small picture.
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { crc32 } from '../src/zip.js';
import { fakeSite } from './fake-site.js';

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

// Runs `run` against a fake site, which is closed afterwards whatever happens.
export async function withSite(options, run) {
  const site = await fakeSite(options);
  try { return await run(site); } finally { await site.close(); }
}

// A 1 by 1 PNG, for a cover.
export const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
