// The Publish to Relaycade Action: a workflow step's inputs in, publish(), and the step's outputs, summary and log out.
import { appendFile } from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Refusal } from './errors.js';
import { baseURL, client, version } from './api.js';
import { readConfig, checkToken } from './config.js';
import { publish } from './publish.js';

const detailKeys = ['id', 'title', 'creator', 'genre', 'pitch', 'cover', 'build', 'tech_stack', 'promo_links', 'threads', 'price_cents'];
const words = status => String(status ?? 'unknown').replaceAll('_', ' ');
// A workflow command's text keeps to one line.
const oneLine = text => String(text).replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A');

// Runs the step and gives back its exit code. GitHub passes each input as INPUT_<NAME>, upper case with hyphens kept.
export async function runAction({env = process.env, cwd = env.GITHUB_WORKSPACE || process.cwd(), stdout = process.stdout} = {}) {
  const say = line => stdout.write(line + '\n');
  const input = name => String(env['INPUT_' + name.toUpperCase()] ?? '').trim();
  const yes = name => /^true$/i.test(input(name));
  const token = input('token');
  // Whatever arrived as the token is hidden from the log from here on, even if it turns out not to be one.
  if (token) say('::add-mask::' + oneLine(token));
  try {
    if (!token) throw new Refusal('The token input is empty. Add the creator’s Relaycade agent token as a repository secret, then pass it to this step: token: ${{ secrets.RELAYCADE_TOKEN }}');
    const api = client({token:checkToken(token), base:baseURL(env), agent:'relaycade-action/' + version});
    const config = await readConfig(cwd, input('config') || undefined), details = {};
    for (const key of detailKeys) if (config[key] !== undefined) details[key] = config[key];
    if (input('price-cents') && !/^\d{1,9}$/.test(input('price-cents'))) throw new Refusal('price-cents takes a whole number.');
    const links = input('promo-links').split('\n').map(link => link.trim()).filter(Boolean);
    const given = {title:input('title'), creator:input('creator'), genre:input('genre'), pitch:input('pitch'), cover:input('cover'), tech_stack:input('tech-stack'),
      id:input('id'), build:input('path'), promo_links:links.length ? links : '', threads:yes('threads') || '', price_cents:input('price-cents') && Number(input('price-cents'))};
    for (const [key, value] of Object.entries(given)) if (value !== '') details[key] = value;

    const result = await publish({api, cwd, details, consent:yes('consent'), replaceCover:yes('replace-cover')});
    const name = details.title ? '"' + String(details.title).trim() + '"' : 'the game', submitted = result.action === 'submitted';
    const said = [result.message, result.contest?.message, ...result.notes].filter(Boolean);
    say(submitted ? 'Submitted ' + name + ' to Relaycade for review.' : 'Updated ' + name + ' on Relaycade.');
    say('Page:   ' + result.page);
    say('Review: ' + words(result.status));
    say('Id:     ' + result.id);
    for (const line of said) say(line);
    if (env.GITHUB_OUTPUT) await appendFile(env.GITHUB_OUTPUT, ['id=' + result.id, 'page=' + result.page, 'status=' + result.status, 'action=' + result.action].map(oneLine).join('\n') + '\n');
    if (env.GITHUB_STEP_SUMMARY) await appendFile(env.GITHUB_STEP_SUMMARY, ['### ' + (submitted ? 'Submitted to Relaycade for review' : 'Updated on Relaycade'), '',
      '- Page: ' + result.page, '- Review: ' + words(result.status), '- Id: `' + result.id + '`', '', ...said.flatMap(line => [line, ''])].join('\n'));
    return 0;
  } catch (error) {
    say('::error::' + oneLine(error instanceof Refusal ? error.message : 'Something went wrong: ' + (error?.message ?? error)));
    return 1;
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await runAction();
