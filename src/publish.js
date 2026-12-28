// Publishing one game: the first time it is submitted for review, and after that the same game is updated. The command
// and the GitHub Action both call publish().
import { readFile, stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { Refusal } from './errors.js';
import { home } from './api.js';
import { zipFolder, limits } from './zip.js';

export function imageType(bytes) {
  const starts = (...values) => values.every((value, i) => bytes[i] === value);
  if (starts(0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A)) return 'image/png';
  if (starts(0xFF, 0xD8, 0xFF)) return 'image/jpeg';
  if (bytes.length >= 12 && bytes.subarray(0, 4).toString('latin1') === 'RIFF' && bytes.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  return null;
}

// Titles as the site compares them: capitals and spacing do not count.
const plain = title => String(title ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
export const sameTitle = (a, b) => plain(a) !== '' && plain(a) === plain(b);

// What a creator agrees to before a first publish. It is the consent field of submit_game in the creator's terms.
export function consentWords(contestOpen) {
  return 'Before a first publish, the creator must agree to the Relaycade Terms (' + home + '/terms) and confirm they made this game or have permission to list it, including every asset and AI-generated part.' +
    (contestOpen ? ' The Relaycade Game Contest is taking entries, so a game Relaycade hosts is also entered in it, and they agree to the Contest Rules (' + home + '/contest/rules) too.' : '');
}

// The game to send: a build folder as a ZIP, a ZIP as it is, or one HTML file as text.
async function readBuild(path) {
  const found = await stat(path).catch(() => null);
  if (!found) throw new Refusal('There is nothing at ' + path + '. Give the folder your web build writes, a .zip, or one .html file.', {field:'game'});
  if (found.isDirectory()) return {zip:await zipFolder(path)};
  if (/\.zip$/i.test(path)) {
    if (found.size > limits.zip) throw new Refusal('Keep the ZIP to 200 MB or smaller.', {field:'game'});
    return {zip:await readFile(path)};
  }
  if (/\.html?$/i.test(path)) {
    if (found.size > limits.html) throw new Refusal('Keep a single HTML game to 15 MB or smaller. A bigger game goes in as its build folder or a ZIP.', {field:'game'});
    return {html:await readFile(path, 'utf8')};
  }
  throw new Refusal(path + ' is not a game Relaycade can host. Give the folder your web build writes, a .zip, or one .html file.', {field:'game'});
}

async function readCover(path) {
  const found = await stat(path).catch(() => null);
  if (!found?.isFile()) throw new Refusal('There is no cover picture at ' + path + '.', {field:'cover'});
  if (found.size > limits.cover) throw new Refusal('Keep the cover image to 5 MB or smaller.', {field:'cover'});
  const bytes = await readFile(path), type = imageType(bytes);
  if (!type) throw new Refusal('The cover image must be a PNG, JPEG or WebP picture.', {field:'cover'});
  return {bytes, type};
}

// The creator's game with this title. One that is listed or waiting is preferred to one that was not listed, and the
// site lists the newest first. A first upload that never finished holds its title for up to a day.
function pickGame(games, title) {
  const matches = games.filter(game => sameTitle(game.title, title));
  const state = game => game.review?.status;
  const game = matches.find(g => state(g) !== 'not_listed' && state(g) !== 'uploading') ?? matches.find(g => state(g) === 'not_listed');
  if (!game && matches.length) throw new Refusal('An earlier upload of "' + String(title).trim() + '" did not finish, and Relaycade holds its title for up to a day. Publish again tomorrow, or ask the creator for another title.', {field:'title'});
  return game ?? null;
}

// The ZIP in parts of exactly `size` bytes, the last one smaller; the last part's answer is the result.
async function sendZip(api, upload, zip, size) {
  const count = Math.ceil(zip.length / size);
  let answer;
  for (let part = 1; part <= count; part++) answer = await api.sendPart(upload, part, zip.subarray((part - 1) * size, part * size), part === count);
  return answer;
}

const waiting = 'Submitted. A person checks every game before it is listed; until then only the creator can open its page.';

// details: {id, title, creator, genre, pitch, cover, build, tech_stack, promo_links, threads, price_cents}; build and
// cover are paths, read from cwd. consent: the creator agreed (needed for a first publish only). confirm: asks the
// creator at a terminal, given the words they agree to. replaceCover: send the cover with an update too.
export async function publish({api, cwd, details, consent = false, replaceCover = false, confirm}) {
  const d = details ?? {}, given = key => d[key] !== undefined && d[key] !== null && d[key] !== '';
  const notes = [], build = await readBuild(resolve(cwd, d.build || '.'));
  const text = {};
  for (const key of ['title', 'creator', 'genre', 'pitch', 'tech_stack', 'promo_links']) if (given(key)) text[key] = d[key];
  if (d.threads === true) text.threads = true;
  const file = build.html !== undefined ? {html:build.html} : {zip_size:build.zip.length};

  const game = given('id') ? {id:String(d.id)} : given('title') ? pickGame((await api.tool('check_review_status')).games ?? [], d.title) : null;
  try {
    return game ? await update(game) : await submit();
  } catch (error) {
    // The site names the field; the list of genres is what the creator needs next.
    if (!(error instanceof Refusal) || error.field !== 'genre') throw error;
    const genres = await api.get('/api/v1').then(answer => answer.genres, () => null);
    throw Array.isArray(genres) ? new Refusal(error.message + ' Genres: ' + genres.join(', ') + '.', {field:'genre', exit:error.exit}) : error;
  }

  async function update({id}) {
    if (replaceCover && !given('cover')) throw new Refusal('To replace the cover, say which picture: --cover, or "cover" in relaycade.json.', {field:'cover', exit:2});
    const cover = replaceCover ? await readCover(resolve(cwd, d.cover)) : null;
    if (given('price_cents')) notes.push('The price was left as it is: publishing again does not change it. The creator changes it on their dashboard, ' + api.base + '/me.');
    let answer = await api.tool('update_game', {id, ...text, ...file, ...(cover ? {cover_base64:cover.bytes.toString('base64')} : {})});
    if (answer.upload) answer = await sendZip(api, answer.upload, build.zip, answer.part_size);
    return {action:'updated', id, page:answer.page ?? api.base + '/g/' + id, status:answer.review?.status, message:answer.message ?? 'Saved.', notes};
  }

  async function submit() {
    const missing = [['title', 'a title (--title)'], ['genre', 'a genre (--genre)'], ['pitch', 'a one-sentence pitch (--pitch)'], ['cover', 'a cover picture (--cover)']]
      .filter(([key]) => !given(key)).map(([, words]) => words);
    if (missing.length) throw new Refusal('A first publish needs ' + missing.join(', ') + '. Give them as flags or in relaycade.json.', {exit:2});
    const cover = await readCover(resolve(cwd, d.cover));
    if (!consent) {
      const words = consentWords(await api.tool('get_contest').then(contest => contest.accepting_entries !== false, () => true));
      if (!confirm) throw new Refusal(words + ' Ask the creator. When they agree, publish again with --consent (consent: true in the GitHub Action).', {field:'consent', exit:2});
      if (!await confirm(words)) throw new Refusal('Nothing was published: the creator did not agree.', {field:'consent'});
    }
    const args = {...text, ...(given('price_cents') ? {price_cents:Number(d.price_cents)} : {}), ...file, consent:true};
    const first = await api.tool('submit_game', build.html !== undefined ? {...args, cover_base64:cover.bytes.toString('base64')} : args);
    let answer = first;
    if (first.upload) {
      // The site wants the cover before the last part of the ZIP.
      if (first.cover_upload) await api.sendCover(first.cover_upload, cover.bytes, cover.type);
      answer = await sendZip(api, first.upload, build.zip, first.part_size);
    }
    const id = answer.id ?? first.id;
    return {action:'submitted', id, page:answer.page ?? api.base + '/g/' + id, status:answer.review?.status, message:answer.message ?? waiting,
      ...(first.contest ? {contest:first.contest} : {}), notes};
  }
}
