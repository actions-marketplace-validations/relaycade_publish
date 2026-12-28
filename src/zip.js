// A web build folder as one standard ZIP, made the way Relaycade's own Submit page makes it.
import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { Refusal } from './errors.js';

const MB = 2 ** 20;
// The site's limits for a hosted game, checked here so a build that could not be listed is refused before it is sent.
// storeFrom: files this big are stored as they are, so the site can serve parts of them (see zipFolder).
export const limits = Object.freeze({zip:200 * MB, files:1000, path:240, unpacked:500 * MB, html:15 * MB, cover:5 * MB, storeFrom:4 * MB});

let table;
export function crc32(bytes) {
  table ??= Uint32Array.from({length:256}, (_, n) => {
    for (let k = 0; k < 8; k++) n = n & 1 ? 0xEDB88320 ^ (n >>> 1) : n >>> 1;
    return n >>> 0;
  });
  let crc = 0xFFFFFFFF;
  for (let i = 0; i < bytes.length; i++) crc = table[(crc ^ bytes[i]) & 0xFF] ^ (crc >>> 8);
  return (crc ^ 0xFFFFFFFF) >>> 0;
}

// The files of a build folder, in name order. Left out: anything under a name that starts with a dot (.git, .env),
// node_modules, the top relaycade.json, and symbolic links, which could point outside the folder.
export async function listBuild(dir) {
  const files = [];
  async function walk(folder, prefix) {
    for (const entry of await readdir(folder, {withFileTypes:true})) {
      if (entry.name.startsWith('.') || entry.isSymbolicLink()) continue;
      const path = prefix + entry.name, file = join(folder, entry.name);
      if (entry.isDirectory()) { if (entry.name !== 'node_modules') await walk(file, path + '/'); }
      else if (entry.isFile() && path !== 'relaycade.json') files.push({path, file, size:(await stat(file)).size});
    }
  }
  try { await readdir(dir); } catch { throw new Refusal('There is no folder at ' + dir + '.'); }
  await walk(dir, '');
  return files.sort((a, b) => a.path < b.path ? -1 : 1);
}

// Pages, code and files a game compressed itself are always loaded whole, so they are deflated whatever their size.
const loadedWhole = /\.(html?|m?js|css|json|wasm|br|gz)$/i;
const tooBig = () => new Refusal('This build makes a ZIP over 200 MB. Keep the ZIP to 200 MB or smaller.', {field:'game'});

// Numbers as ZIP headers store them. Each is [bytes, value].
function pack(...numbers) {
  const buffer = Buffer.alloc(numbers.reduce((sum, [bytes]) => sum + bytes, 0));
  let at = 0;
  for (const [bytes, value] of numbers) {
    if (bytes === 2) buffer.writeUInt16LE(value, at); else buffer.writeUInt32LE(value, at);
    at += bytes;
  }
  return buffer;
}

// The folder's files as a ZIP with index.html at its top. Every entry carries the same date (January 1, 1980), so the
// same folder always gives the same bytes. Games such as Unreal's read small parts of huge files, and a deflated file
// can only be read from its start, so big files that are not pages or code are stored as they are.
export async function zipFolder(dir) {
  const files = await listBuild(dir);
  if (!files.some(file => file.path === 'index.html'))
    throw new Refusal('No index.html at the top of ' + dir + '. Point at the folder your web build writes, such as dist or build. index.html is the page players open.', {field:'game'});
  if (files.length > limits.files) throw new Refusal('Keep the build to 1,000 files or fewer. This one has ' + files.length.toLocaleString('en-US') + '.', {field:'game'});
  const long = files.find(file => file.path.length > limits.path);
  if (long) throw new Refusal('Keep each file’s folder and name to 240 characters or fewer. This one is too long: ' + long.path.slice(0, 60) + '…', {field:'game'});
  if (files.reduce((sum, file) => sum + file.size, 0) > limits.unpacked) throw new Refusal('Keep the unpacked game to 500 MB or smaller.', {field:'game'});

  const records = [], list = [];
  let at = 0;
  for (const {path, file} of files) {
    const data = await readFile(file), name = Buffer.from(path, 'utf8');
    let packed = data, method = 0;
    if (data.length < limits.storeFrom || loadedWhole.test(path)) {
      const deflated = deflateRawSync(data);
      if (deflated.length < data.length) { packed = deflated; method = 8; }
    }
    // The fields both headers share: version, UTF-8 names, method, time, date, checksum, sizes, name length, no extra.
    const shared = [[2, 20], [2, 0x800], [2, method], [2, 0], [2, 33], [4, crc32(data)], [4, packed.length], [4, data.length], [2, name.length], [2, 0]];
    records.push(pack([4, 0x04034b50], ...shared), name, packed);
    list.push(pack([4, 0x02014b50], [2, 20], ...shared, [2, 0], [2, 0], [2, 0], [4, 0], [4, at]), name);
    at += 30 + name.length + packed.length;
    if (at > limits.zip) throw tooBig();
  }
  const listSize = list.reduce((sum, part) => sum + part.length, 0);
  if (at + listSize + 22 > limits.zip) throw tooBig();
  return Buffer.concat([...records, ...list, pack([4, 0x06054b50], [2, 0], [2, 0], [2, files.length], [2, files.length], [4, listSize], [4, at], [2, 0])]);
}
