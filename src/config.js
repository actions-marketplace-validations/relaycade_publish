// Where the CLI finds what it was not told on the command line: the game's listing details in relaycade.json, and the
// creator's agent token in RELAYCADE_TOKEN or the file `relaycade login` saves.
import { readFile, writeFile, mkdir, chmod, rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { Refusal } from './errors.js';
import { home } from './api.js';

export const tokenShape = /^rca_[0-9a-f]{64}$/;

// The listing details in relaycade.json, or in the file that was named. No file is fine unless one was named.
export async function readConfig(cwd, file) {
  const path = resolve(cwd, file ?? 'relaycade.json');
  let text;
  try { text = await readFile(path, 'utf8'); }
  catch {
    if (!file) return {};
    throw new Refusal('There is no file at ' + path + '.', {exit:2});
  }
  let config;
  try { config = JSON.parse(text); } catch { config = null; }
  if (!config || typeof config !== 'object' || Array.isArray(config))
    throw new Refusal(path + ' is not a JSON object. It holds the listing details, such as {"title": "Lantern Run", "genre": "Platformers"}.', {exit:2});
  return config;
}

// Where the saved token is kept: under XDG_CONFIG_HOME when that is set, on any system; otherwise under APPDATA on
// Windows and ~/.config everywhere else.
export function tokenFile(env = process.env, platform = process.platform) {
  const userHome = env.HOME || env.USERPROFILE || homedir();
  const folder = env.XDG_CONFIG_HOME || (platform === 'win32' ? env.APPDATA || join(userHome, 'AppData', 'Roaming') : join(userHome, '.config'));
  return join(folder, 'relaycade', 'token');
}

// The token as the site wants it, or a refusal that never repeats what was given.
export function checkToken(text) {
  const token = String(text ?? '').trim().toLowerCase();
  if (!tokenShape.test(token)) throw new Refusal('That is not a Relaycade agent token: one starts with rca_ and has 64 more characters. Make one on your Relaycade account page (' + home + '/me/account).', {exit:3});
  return token;
}

// RELAYCADE_TOKEN, else the saved token, else null.
export async function findToken(env = process.env) {
  let given = (env.RELAYCADE_TOKEN ?? '').trim();
  if (!given) try { given = (await readFile(tokenFile(env), 'utf8')).trim(); } catch {}
  return given ? checkToken(given) : null;
}

// Saves the token where only this user can read it, and says where.
export async function saveToken(token, env = process.env) {
  const file = tokenFile(env), text = checkToken(token) + '\n';
  await mkdir(dirname(file), {recursive:true, mode:0o700});
  await writeFile(file, text, {mode:0o600});
  await chmod(file, 0o600);
  return file;
}

export async function forgetToken(env = process.env) {
  try { await rm(tokenFile(env)); return true; } catch { return false; }
}
