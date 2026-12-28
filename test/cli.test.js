import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFile, writeFile, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable, PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { run } from '../src/cli.js';
import { version } from '../src/api.js';
import { tokenFile } from '../src/config.js';
import { token } from './fake-site.js';
import { folder, withSite, png } from './helpers.js';

const page = '<!doctype html><title>Lantern Run</title>';
const project = (more = {}) => folder({'dist/index.html':page, 'dist/game.js':'play();', 'game.html':page, 'cover.png':png, ...more});
const listing = ['--title', 'Lantern Run', '--genre', 'Platformers', '--pitch', 'Carry the lantern to the summit.', '--cover', 'cover.png'];
const listed = {id:'lantern-run-1a2b3c4d', title:'Lantern Run', review:{status:'listed'}};
const tools = site => site.calls.map(call => call.tool);

// Runs the command as a person or an agent would, and gives back what it printed and its exit code.
// site: the fake site to talk to, with its token. typed: what arrives on stdin. terminal: stdin and stdout are a terminal.
// seen: a list that is given each thing written to stdout as it is written, for a test that minds the order.
async function cli(args, {site, cwd, env, typed = '', terminal = false, stdin = Readable.from([typed]), wait, seen} = {}) {
  const collect = () => ({text:'', isTTY:terminal, write(chunk) { this.text += chunk; seen?.push(String(chunk)); return true; }});
  const stdout = collect(), stderr = collect();
  stdin.isTTY = terminal;
  const home = await mkdtemp(join(tmpdir(), 'relaycade-home-'));
  const code = await run(args, {cwd:cwd ?? home, stdin, stdout, stderr, wait,
    env:{XDG_CONFIG_HOME:home, HOME:home, ...(site ? {RELAYCADE_URL:site.url, RELAYCADE_TOKEN:site.token} : {}), ...env}});
  return {code, out:stdout.text, err:stderr.text, home};
}

test('--version prints the package version', async () => {
  assert.deepEqual(await cli(['--version']).then(r => [r.code, r.out, r.err]), [0, version + '\n', '']);
});

test('--help names every command and the rules for agents', async () => {
  const {code, out} = await cli(['--help']);
  assert.equal(code, 0);
  for (const words of ['relaycade publish', 'relaycade status', 'relaycade charts', 'relaycade contest', 'relaycade login', 'relaycade logout',
    '--consent', '--replace-cover', '--json', 'RELAYCADE_TOKEN', 'https://relaycade.com/me/account', 'https://relaycade.com/terms', 'Ask the creator'])
    assert.ok(out.includes(words), words);
  assert.match(out, /never vote/i);
  assert.doesNotMatch(out, /\$\s?\d/, 'no prize amount');
  assert.doesNotMatch(out, /\d\s?%/, 'no share');
});

test('with no command, the help is printed', async () => {
  const {code, out} = await cli([]);
  assert.equal(code, 0);
  assert.ok(out.includes('relaycade publish'));
});

test('an unknown command or flag is exit 2 with the usage line', async () => {
  for (const args of [['deploy'], ['publish', '--no-such-flag'], ['charts', '--sort', 'sideways'], ['publish', '--price-cents', 'cheap']]) {
    const {code, out, err} = await cli(args);
    assert.equal(code, 2, args.join(' '));
    assert.equal(out, '');
    assert.match(err, /relaycade --help/);
  }
});

test('publish prints what it sends, the page, the review status and the id', () => withSite({}, async site => {
  const cwd = await project(), {code, out, err} = await cli(['publish', 'game.html', ...listing, '--consent'], {site, cwd});
  const id = site.games[0].id;
  assert.deepEqual([code, err], [0, '']);
  assert.ok(out.startsWith('Sending ' + join(cwd, 'game.html') + ', ' + page.length + ' bytes.\nSubmitted "Lantern Run" to Relaycade for review.\n'), out);
  for (const words of ['Page:   ' + site.url + '/g/' + id, 'Review: waiting for review', 'Id:     ' + id, 'A person checks every game', '"id": "' + id + '"']) assert.ok(out.includes(words), words);
  assert.ok(!out.includes(site.token));
}));

test('publish --json prints one object', () => withSite({}, async site => {
  const cwd = await project(), {code, out} = await cli(['publish', 'game.html', ...listing, '--consent', '--json'], {site, cwd});
  const id = site.games[0].id, result = JSON.parse(out);
  assert.equal(code, 0);
  assert.equal(result.notes.length, 1);
  assert.ok(result.notes[0].includes('--id ' + id));
  assert.deepEqual({...result, notes:[]}, {action:'submitted', id, page:site.url + '/g/' + id, status:'waiting_for_review',
    message:'Submitted. A person checks every game before it is listed; until then only the creator can open its page.',
    sent:{from:join(cwd, 'game.html'), bytes:page.length}, notes:[]});
}));

test('publishing again says the game was updated', () => withSite({games:[listed]}, async site => {
  const {code, out} = await cli(['publish', 'game.html', '--title', 'Lantern Run'], {site, cwd:await project()});
  assert.equal(code, 0);
  assert.match(out, /^Sending .*game\.html, \d+ bytes\.\nUpdated "Lantern Run" on Relaycade/);
  assert.ok(out.includes('Review: listed'));
  assert.ok(!out.includes('"id":'));
}));

test('flags win over relaycade.json, and the path wins over its build', () => withSite({partSize:1024}, async site => {
  const cwd = await project({'relaycade.json':JSON.stringify({title:'From Config', genre:'Racing', pitch:'Config pitch.', cover:'cover.png', build:'game.html',
    creator:'Moss Studio', tech_stack:'Phaser 3', promo_links:['https://example.com'], threads:true, price_cents:10, consent:true})});
  assert.equal((await cli(['publish', '--title', 'From Flag', '--promo-link', 'https://a.example', '--promo-link', 'https://b.example', '--price-cents', '25', '--consent'], {site, cwd})).code, 0);
  const {args} = site.calls.find(call => call.tool === 'submit_game');
  assert.deepEqual({...args, html:undefined, cover_base64:undefined}, {title:'From Flag', genre:'Racing', pitch:'Config pitch.', creator:'Moss Studio', tech_stack:'Phaser 3',
    promo_links:['https://a.example', 'https://b.example'], threads:true, price_cents:25, consent:true, html:undefined, cover_base64:undefined});
  assert.equal(args.html, page);
  assert.equal((await cli(['publish', 'dist', '--title', 'Second Game', '--consent'], {site, cwd})).code, 0);
  assert.ok(site.calls.at(-1).args.zip_size > 0);
}));

test('relaycade.json cannot give consent', () => withSite({}, async site => {
  const cwd = await project({'relaycade.json':JSON.stringify({title:'Lantern Run', genre:'Racing', pitch:'p', cover:'cover.png', build:'game.html', consent:true})});
  assert.equal((await cli(['publish'], {site, cwd})).code, 2);
  assert.ok(!tools(site).includes('submit_game'));
}));

test('--config names another file', () => withSite({}, async site => {
  const cwd = await project({'other.json':JSON.stringify({title:'Ember Circuit', genre:'Racing', pitch:'p', cover:'cover.png', build:'game.html'})});
  assert.equal((await cli(['publish', '--config', 'other.json', '--consent'], {site, cwd})).code, 0);
  assert.equal(site.calls.at(-1).args.title, 'Ember Circuit');
  assert.equal((await cli(['publish', '--config', 'missing.json'], {site, cwd})).code, 2);
}));

test('no token is exit 3 and says where to make one', () => withSite({}, async site => {
  for (const args of [['publish', 'game.html', ...listing, '--consent'], ['status']]) {
    const {code, err} = await cli(args, {site, cwd:await project(), env:{RELAYCADE_TOKEN:''}});
    assert.equal(code, 3);
    assert.ok(err.includes(site.url + '/me/account'));
    assert.ok(err.includes('RELAYCADE_TOKEN'));
  }
  assert.deepEqual(site.calls, []);
}));

test('a token of the wrong shape is exit 3 and is not echoed', () => withSite({}, async site => {
  const {code, out, err} = await cli(['status'], {site, env:{RELAYCADE_TOKEN:'hunter2'}});
  assert.equal(code, 3);
  assert.ok(!(out + err).includes('hunter2'));
}));

test('a refusal is exit 1 on stderr, and with --json also {error, field} on stdout', () => withSite({}, async site => {
  const cwd = await project(), args = ['publish', 'game.html', ...listing, '--genre', 'Jumping', '--consent'];
  const plain = await cli(args, {site, cwd});
  assert.equal(plain.code, 1);
  // Only what it set out to send; the refusal is on stderr.
  assert.match(plain.out, /^Sending [^\n]*\n$/);
  assert.match(plain.err, /Choose a genre\. Genres: Action, Platformers, Racing\./);
  const json = await cli([...args, '--json'], {site, cwd});
  assert.equal(json.code, 1);
  assert.deepEqual(JSON.parse(json.out), {error:'Choose a genre. Genres: Action, Platformers, Racing.', field:'genre'});
  assert.match(json.err, /Choose a genre/);
}));

test('without --consent and without a terminal, publish is exit 2 and sends nothing', () => withSite({}, async site => {
  const {code, err} = await cli(['publish', 'game.html', ...listing], {site, cwd:await project()});
  assert.equal(code, 2);
  assert.ok(err.includes('https://relaycade.com/terms'));
  assert.match(err, /--consent/);
  assert.ok(!tools(site).includes('submit_game'));
}));

test('at a terminal, publish asks the creator and takes y', () => withSite({}, async site => {
  const cwd = await project();
  const yes = await cli(['publish', 'game.html', ...listing], {site, cwd, terminal:true, typed:'y\n'});
  assert.equal(yes.code, 0);
  assert.ok(yes.out.includes('https://relaycade.com/terms'));
  assert.equal(site.calls.at(-1).args.consent, true);
  const no = await cli(['publish', 'game.html', ...listing, '--title', 'Ember Circuit'], {site, cwd, terminal:true, typed:'\n'});
  assert.equal(no.code, 1);
  assert.equal(tools(site).filter(tool => tool === 'submit_game').length, 1);
}));

test('at a terminal with --json, publish does not ask', () => withSite({}, async site => {
  const {code} = await cli(['publish', 'game.html', ...listing, '--json'], {site, cwd:await project(), terminal:true, typed:'y\n'});
  assert.equal(code, 2);
  assert.ok(!tools(site).includes('submit_game'));
}));

test('status lists the creator\'s games', () => withSite({games:[listed, {id:'ember-circuit-9', title:'Ember Circuit', review:{status:'not_listed', note:'The cover is a blank picture.'}}]}, async site => {
  const {code, out} = await cli(['status'], {site});
  assert.equal(code, 0);
  for (const words of ['Lantern Run', 'listed', 'lantern-run-1a2b3c4d', site.url + '/g/lantern-run-1a2b3c4d', 'Ember Circuit', 'not listed', 'The cover is a blank picture.']) assert.ok(out.includes(words), words);
  assert.deepEqual(JSON.parse((await cli(['status', '--json'], {site})).out).games.map(g => g.id), ['lantern-run-1a2b3c4d', 'ember-circuit-9']);
}));

test('status <id> shows one game, and refuses an id that is not the creator\'s', () => withSite({games:[listed]}, async site => {
  const one = await cli(['status', 'lantern-run-1a2b3c4d'], {site});
  assert.equal(one.code, 0);
  assert.ok(one.out.includes('Lantern Run') && one.out.includes('Review: listed'));
  assert.deepEqual(site.calls.at(-1), {tool:'check_review_status', args:{id:'lantern-run-1a2b3c4d'}, auth:'Bearer ' + token});
  const none = await cli(['status', 'someone-elses-game'], {site});
  assert.equal(none.code, 1);
  assert.match(none.err, /No game of yours has that id/);
}));

test('status with no games says how to publish one', () => withSite({}, async site => {
  const {code, out} = await cli(['status'], {site});
  assert.equal(code, 0);
  assert.match(out, /relaycade publish/);
}));

test('charts and contest need no token', () => withSite({}, async site => {
  const charts = await cli(['charts', '--sort', 'all', '--limit', '5'], {site, env:{RELAYCADE_TOKEN:''}});
  assert.equal(charts.code, 0);
  assert.ok(charts.out.includes('Signal Summit') && charts.out.includes('42 votes') && charts.out.includes(site.url + '/g/signal-summit'));
  assert.deepEqual(site.calls.at(-1), {tool:'get_charts', args:{sort:'all', limit:5}, auth:undefined});
  const contest = await cli(['contest'], {site, env:{RELAYCADE_TOKEN:''}});
  assert.equal(contest.code, 0);
  for (const words of ['Relaycade Game Contest', 'No contest is taking entries right now.', 'One game wins the cash prize.', '18 or older', 'Signal Summit', site.url + '/contest/rules']) assert.ok(contest.out.includes(words), words);
  assert.equal(JSON.parse((await cli(['contest', '--json'], {site, env:{RELAYCADE_TOKEN:''}})).out).name, 'Relaycade Game Contest');
}));

test('login reads a token from stdin, checks it and saves it; logout forgets it', () => withSite({}, async site => {
  const env = {RELAYCADE_TOKEN:''};
  const login = await cli(['login'], {site, env, typed:token + '\n'});
  const file = tokenFile({XDG_CONFIG_HOME:login.home});
  assert.equal(login.code, 0);
  assert.equal(await readFile(file, 'utf8'), token + '\n');
  assert.ok(!(login.out + login.err).includes(token));
  assert.deepEqual(tools(site), ['check_review_status']);
  // The saved token is used when RELAYCADE_TOKEN is not set.
  const run2 = stdinless => run(stdinless, {cwd:login.home, stdin:Readable.from([]), stdout:{write() { return true; }}, stderr:{write() { return true; }},
    env:{XDG_CONFIG_HOME:login.home, HOME:login.home, RELAYCADE_URL:site.url}});
  assert.equal(await run2(['status']), 0);
  assert.equal(site.calls.at(-1).auth, 'Bearer ' + token);
  assert.equal(await run2(['logout']), 0);
  await assert.rejects(readFile(file));
  assert.equal(await run2(['status']), 3);
}));

test('login saves nothing when the site refuses the token or none is given', () => withSite({}, async site => {
  const wrong = 'rca_' + 'b'.repeat(64);
  const refused = await cli(['login'], {site, env:{RELAYCADE_TOKEN:''}, typed:wrong + '\n'});
  assert.equal(refused.code, 3);
  assert.ok(!(refused.out + refused.err).includes(wrong));
  await assert.rejects(readFile(tokenFile({XDG_CONFIG_HOME:refused.home})));
  const empty = await cli(['login'], {site, env:{RELAYCADE_TOKEN:''}, typed:''});
  assert.equal(empty.code, 3);
  assert.ok(empty.err.includes(site.url + '/me/account'));
}));

test('login gives up when nothing arrives on stdin, rather than wait for ever', () => withSite({}, async site => {
  const open = new PassThrough();
  const {code, err, home} = await cli(['login'], {site, env:{RELAYCADE_TOKEN:''}, stdin:open, wait:30});
  assert.equal(code, 3);
  assert.match(err, /relaycade login < /);
  assert.ok(err.includes('RELAYCADE_TOKEN'));
  await assert.rejects(readFile(tokenFile({XDG_CONFIG_HOME:home})));
  assert.deepEqual(site.calls, []);
}));

test('login takes a token from a pipe that stays open after it', () => withSite({}, async site => {
  const open = new PassThrough();
  open.write(token + '\n');
  const {code, home} = await cli(['login'], {site, env:{RELAYCADE_TOKEN:''}, stdin:open, wait:5000});
  assert.equal(code, 0);
  assert.equal(await readFile(tokenFile({XDG_CONFIG_HOME:home}), 'utf8'), token + '\n');
}));

// A terminal shows what is typed unless it is told not to, and a token on screen ends up in recordings and scrollback.
test('at a terminal, login reads the token without showing it', () => withSite({}, async site => {
  const stdin = new PassThrough(), modes = [], seen = [];
  stdin.setRawMode = mode => { modes.push(mode); seen.push(mode ? 'echo off' : 'echo on'); return stdin; };
  // As a terminal sends a paste in raw mode: the characters, a mistyped one rubbed out, then Enter as a carriage return.
  stdin.write(token + 'x\u007f\r');
  const login = await cli(['login'], {site, env:{RELAYCADE_TOKEN:''}, stdin, terminal:true, seen});
  assert.deepEqual([login.code, login.err], [0, '']);
  assert.deepEqual(modes, [true, false]);
  // Echo goes off before the prompt appears, so a token that arrives the moment it does is not shown either.
  assert.ok(seen.indexOf('echo off') < seen.findIndex(text => text.includes('Paste the agent token')), seen.join(' | '));
  assert.equal(await readFile(tokenFile({XDG_CONFIG_HOME:login.home}), 'utf8'), token + '\n');
  assert.ok(login.out.includes('Paste the agent token'));
  assert.match(login.out, /not shown/);
  assert.ok(!login.out.includes(token));
}));

test('at a terminal, Ctrl-C at the token prompt saves nothing', () => withSite({}, async site => {
  const stdin = new PassThrough(), modes = [];
  stdin.setRawMode = mode => { modes.push(mode); return stdin; };
  stdin.write(token.slice(0, 20) + '\u0003');
  const login = await cli(['login'], {site, env:{RELAYCADE_TOKEN:''}, stdin, terminal:true});
  assert.equal(login.code, 3);
  assert.deepEqual(modes, [true, false]);
  await assert.rejects(readFile(tokenFile({XDG_CONFIG_HOME:login.home})));
  assert.deepEqual(tools(site), []);
}));

test('an unnamed project folder is exit 2', () => withSite({}, async site => {
  const cwd = await folder({'index.html':page, 'cover.png':png, 'package.json':'{}'});
  const {code, err} = await cli(['publish', ...listing, '--consent'], {site, cwd});
  assert.equal(code, 2);
  assert.match(err, /package\.json/);
  assert.equal((await cli(['publish', '.', ...listing, '--consent'], {site, cwd})).code, 0);
}));

test('the bin file runs', async () => {
  const bin = fileURLToPath(new URL('../bin/relaycade.js', import.meta.url));
  const {stdout} = await promisify(execFile)(process.execPath, [bin, '--version']);
  assert.equal(stdout, version + '\n');
  await assert.rejects(promisify(execFile)(process.execPath, [bin, 'deploy']), error => error.code === 2);
});
