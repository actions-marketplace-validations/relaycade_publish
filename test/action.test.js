import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFile, writeFile, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { runAction } from '../src/action.js';
import { version } from '../src/api.js';
import { folder, withSite, png } from './helpers.js';

const here = path => fileURLToPath(new URL(path, import.meta.url));
const page = '<!doctype html><title>Lantern Run</title>';
const project = (more = {}) => folder({'dist/index.html':page, 'dist/game.js':'play();', 'game.html':page, 'cover.png':png, ...more});
const listed = {id:'lantern-run-1a2b3c4d', title:'Lantern Run', review:{status:'listed'}};
const tools = site => site.calls.map(call => call.tool);

// The environment GitHub gives a step: its inputs as INPUT_<NAME>, and the files outputs and the summary go to.
async function step(site, inputs) {
  const dir = await mkdtemp(join(tmpdir(), 'relaycade-step-')), env = {RELAYCADE_URL:site.url, GITHUB_OUTPUT:join(dir, 'output'), GITHUB_STEP_SUMMARY:join(dir, 'summary')};
  await writeFile(env.GITHUB_OUTPUT, '');
  await writeFile(env.GITHUB_STEP_SUMMARY, '');
  for (const [name, value] of Object.entries({token:site.token, ...inputs})) env['INPUT_' + name.toUpperCase()] = value;
  return env;
}
async function act(site, inputs, cwd) {
  const env = await step(site, inputs), stdout = {text:'', write(chunk) { this.text += chunk; return true; }};
  const code = await runAction({env, cwd:cwd ?? await project(), stdout});
  return {code, log:stdout.text, output:await readFile(env.GITHUB_OUTPUT, 'utf8'), summary:await readFile(env.GITHUB_STEP_SUMMARY, 'utf8')};
}
const first = {path:'game.html', title:'Lantern Run', genre:'Platformers', pitch:'Carry the lantern to the summit.', cover:'cover.png', consent:'true'};

test('action.yml runs src/main.js on node24, and its inputs are the ones the code reads', async () => {
  const yml = await readFile(here('../action.yml'), 'utf8'), code = await readFile(here('../src/action.js'), 'utf8');
  assert.match(yml, /^name: Publish to Relaycade$/m);
  assert.match(yml, /^  using: node24$/m);
  assert.match(yml, /^  main: src\/main\.js$/m);
  const section = (from, to) => yml.slice(yml.indexOf('\n' + from + ':\n'), yml.indexOf('\n' + to + ':\n'));
  const keys = text => [...text.matchAll(/^  ([a-z-]+):$/gm)].map(match => match[1]).sort();
  // The code reads an input with input('name'), or yes('name') for one that is true or false.
  const read = [...new Set([...code.matchAll(/\b(?:input|yes)\('([a-z-]+)'\)/g)].map(match => match[1]))].sort();
  assert.deepEqual(keys(section('inputs', 'outputs')), read);
  assert.deepEqual(read, ['config', 'consent', 'cover', 'creator', 'genre', 'id', 'path', 'pitch', 'price-cents', 'promo-links', 'replace-cover', 'tech-stack', 'threads', 'title', 'token']);
  assert.deepEqual(keys(section('outputs', 'runs')), ['action', 'id', 'page', 'status']);
  assert.match(section('inputs', 'outputs'), /  token:\n    description: .*\n    required: true/);
});

test('the Marketplace description fits and makes no promise it cannot keep', async () => {
  const description = /^description: (.*)$/m.exec(await readFile(here('../action.yml'), 'utf8'))[1];
  assert.ok(description.length <= 125, description.length + ' characters');
  assert.match(description, /Relaycade/);
  assert.doesNotMatch(description, /\$|%/);
});

test('inputs become a publish and outputs are written', () => withSite({contest:{entered:true, message:'Tell the creator: this game is a free entry.'}}, async site => {
  const {code, log, output, summary} = await act(site, {...first, creator:'Moss Studio', 'tech-stack':'Phaser 3', threads:'true', 'price-cents':'25'});
  const id = site.games[0].id;
  assert.equal(code, 0);
  assert.deepEqual(tools(site), ['check_review_status', 'submit_game']);
  assert.deepEqual({...site.calls[1].args, html:undefined, cover_base64:undefined}, {title:'Lantern Run', genre:'Platformers', pitch:'Carry the lantern to the summit.',
    creator:'Moss Studio', tech_stack:'Phaser 3', threads:true, price_cents:25, consent:true, html:undefined, cover_base64:undefined});
  assert.equal(output, 'id=' + id + '\npage=' + site.url + '/g/' + id + '\nstatus=waiting_for_review\naction=submitted\n');
  for (const words of [site.url + '/g/' + id, 'waiting for review', 'Tell the creator: this game is a free entry.']) assert.ok(summary.includes(words), words);
  assert.ok(log.includes('Submitted "Lantern Run" to Relaycade for review.'));
  assert.match(log, /^Sending .*game\.html, \d+ bytes\.$/m);
  // With consent standing in the workflow, a changed title would submit a second game; the id is what prevents it.
  for (const text of [log, summary]) assert.ok(text.includes('id: ' + id), 'says to pin the id');
  assert.equal(site.agents.at(-1), 'relaycade-action/' + version);
}));

test('the token is masked first and never written again', () => withSite({}, async site => {
  const {log, output, summary} = await act(site, {...first, token:site.token + '\n'});
  const [mask, ...rest] = log.split('\n');
  assert.equal(mask, '::add-mask::' + site.token);
  assert.ok(!(rest.join('\n') + output + summary).includes(site.token));
  assert.equal(site.calls[0].auth, 'Bearer ' + site.token, 'a trailing newline is dropped');
}));

test('promo-links is one link per line, blank lines and \\r dropped', () => withSite({}, async site => {
  await act(site, {...first, 'promo-links':'https://a.example\r\n\r\n  https://b.example  \n'});
  assert.deepEqual(site.calls[1].args.promo_links, ['https://a.example', 'https://b.example']);
}));

test('consent must be the word true', () => withSite({}, async site => {
  for (const consent of ['yes', '', 'false']) {
    const {code, log, output} = await act(site, {...first, consent});
    assert.equal(code, 1, consent);
    assert.match(log, /^::error::.*https:\/\/relaycade\.com\/terms.*consent: true/m);
    assert.equal(output, '');
  }
  assert.ok(!tools(site).includes('submit_game'));
  assert.equal((await act(site, {...first, consent:' TRUE '})).code, 0, 'capitals and spaces around true are fine');
}));

test('an update needs no consent', () => withSite({games:[listed]}, async site => {
  const {code, output, log} = await act(site, {path:'game.html', title:'Lantern Run'});
  assert.equal(code, 0);
  assert.equal(output, 'id=lantern-run-1a2b3c4d\npage=' + site.url + '/g/lantern-run-1a2b3c4d\nstatus=listed\naction=updated\n');
  assert.ok(log.includes('Updated "Lantern Run" on Relaycade.'));
}));

test('replace-cover and id are passed on', () => withSite({games:[listed]}, async site => {
  await act(site, {path:'game.html', id:'lantern-run-1a2b3c4d', cover:'cover.png', 'replace-cover':'true'});
  assert.deepEqual(tools(site), ['update_game']);
  assert.ok(Buffer.from(site.calls[0].args.cover_base64, 'base64').equals(png));
}));

test('relaycade.json is read, inputs win, and without a path its build is used', () => withSite({}, async site => {
  const cwd = await project({'relaycade.json':JSON.stringify({title:'From Config', genre:'Racing', pitch:'Config pitch.', cover:'cover.png', build:'game.html', consent:true})});
  assert.equal((await act(site, {title:'From Input', consent:'true'}, cwd)).code, 0);
  assert.deepEqual([site.calls[1].args.title, site.calls[1].args.genre, site.calls[1].args.html], ['From Input', 'Racing', page]);
  const other = await project({'other.json':JSON.stringify({title:'Ember Circuit', genre:'Racing', pitch:'p', cover:'cover.png', build:'game.html'})});
  assert.equal((await act(site, {config:'other.json', consent:'true'}, other)).code, 0);
  assert.equal(site.calls.at(-1).args.title, 'Ember Circuit');
  assert.equal((await act(site, {title:'No Consent Here'}, cwd)).code, 1, 'relaycade.json cannot give consent');
}));

test('a refusal fails the step with the server\'s words', () => withSite({}, async site => {
  const {code, log, output} = await act(site, {...first, genre:'Jumping'});
  assert.equal(code, 1);
  assert.ok(log.includes('::error::Choose a genre. Genres: Action, Platformers, Racing.'));
  assert.equal(output, '');
}));

test('an error of several lines stays one annotation', () => withSite({games:[{id:'half-off-0', title:'50% Off Sale', review:{status:'uploading'}}]}, async site => {
  const {code, log} = await act(site, {...first, title:'50% Off\nSale'});
  const errors = log.split('\n').filter(line => line.startsWith('::error::'));
  assert.equal(code, 1);
  assert.equal(errors.length, 1);
  assert.ok(errors[0].includes('"50%25 Off%0ASale" did not finish'), errors[0]);
}));

test('price-cents must be a whole number', () => withSite({}, async site => {
  const {code, log} = await act(site, {...first, 'price-cents':'cheap'});
  assert.equal(code, 1);
  assert.match(log, /^::error::price-cents takes a whole number/m);
  assert.deepEqual(site.calls, []);
}));

test('a missing or malformed token fails the step without echoing it', () => withSite({}, async site => {
  const none = await act(site, {...first, token:''});
  assert.equal(none.code, 1);
  assert.match(none.log, /^::error::.*secrets\.RELAYCADE_TOKEN/m);
  const bad = await act(site, {...first, token:'hunter2'});
  assert.equal(bad.code, 1);
  assert.deepEqual(bad.log.split('\n').filter(line => line.includes('hunter2')), ['::add-mask::hunter2']);
  assert.deepEqual(site.calls, []);
}));

// GitHub runs the file action.yml names. It runs the step whatever path it was started by; a file that first checks
// whether it is the main one would do nothing, and pass, the day that check is wrong.
test('the file GitHub runs publishes, and fails the step when the site refuses', () => withSite({}, async site => {
  const env = await step(site, first), cwd = await project(), main = here('../src/main.js');
  const node = (file, more = {}) => promisify(execFile)(process.execPath, [file], {cwd:dirname(main), env:{...env, PATH:process.env.PATH, GITHUB_WORKSPACE:cwd, ...more}});
  const {stdout} = await node(main);
  assert.ok(stdout.includes('Submitted "Lantern Run" to Relaycade for review.'));
  assert.match(await readFile(env.GITHUB_OUTPUT, 'utf8'), /^action=submitted$/m);
  // Started by a relative path, as a runner may.
  assert.ok((await node('main.js')).stdout.includes('Updated "Lantern Run" on Relaycade.'));
  await assert.rejects(node(main, {INPUT_GENRE:'Jumping', INPUT_TITLE:'Ember Circuit'}), error => error.code === 1);
}));

test('loading the Action\'s code does not run it', async () => {
  const code = await readFile(here('../src/action.js'), 'utf8');
  assert.doesNotMatch(code, /process\.argv|process\.exitCode/);
  assert.match(await readFile(here('../src/main.js'), 'utf8'), /process\.exitCode = await runAction\(\);/);
});

test('an unnamed repository root with package.json fails the step and says to name the folder', () => withSite({}, async site => {
  const cwd = await folder({'index.html':page, 'cover.png':png, 'package.json':'{}'});
  const refused = await act(site, {...first, path:''}, cwd);
  assert.equal(refused.code, 1);
  assert.match(refused.log, /^::error::.*package\.json.*path: dist/m);
  assert.equal((await act(site, {...first, path:'.'}, cwd)).code, 0);
}));
