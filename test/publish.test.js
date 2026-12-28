import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { publish, imageType, sameTitle, consentWords } from '../src/publish.js';
import { client } from '../src/api.js';
import { limits } from '../src/zip.js';
import { Refusal } from '../src/errors.js';
import { token } from './fake-site.js';
import { folder, unzip, withSite, png } from './helpers.js';

const page = '<!doctype html><title>Lantern Run</title><script src="game.js"></script>';
const details = {title:'Lantern Run', genre:'Platformers', pitch:'Carry the lantern to the summit.', cover:'cover.png', build:'dist'};
// A project with a folder build in dist (about 3 KB, so several parts at the fake's 1 KB), one HTML game and a cover.
const project = (more = {}) => folder({'dist/index.html':page, 'dist/game.js':randomBytes(3000), 'game.html':page, 'cover.png':png, ...more});
const listed = {id:'lantern-run-1a2b3c4d', title:'Lantern Run', review:{status:'listed'}};
const refusal = check => error => { assert.ok(error instanceof Refusal, 'a Refusal, not ' + error); check(error); return true; };
const tools = site => site.calls.map(call => call.tool);
const zipOf = size => Buffer.concat([Buffer.alloc(size - 22, 7), Buffer.from([0x50, 0x4b, 5, 6]), Buffer.alloc(18)]);
// publish() against the fake site, as the creator.
const run = (site, cwd, options) => publish({api:client({token, base:site.url}), cwd, consent:true, ...options, details:{...details, ...options?.details}});

test('imageType knows PNG, JPEG and WebP by their first bytes', () => {
  assert.equal(imageType(png), 'image/png');
  assert.equal(imageType(Buffer.from([0xFF, 0xD8, 0xFF, 0xE0, 0, 0])), 'image/jpeg');
  assert.equal(imageType(Buffer.from('RIFF\x10\0\0\0WEBPVP8 ', 'latin1')), 'image/webp');
  assert.equal(imageType(Buffer.from('GIF89a')), null);
  assert.equal(imageType(Buffer.alloc(0)), null);
});

test('sameTitle ignores capitals and spacing', () => {
  assert.ok(sameTitle('  lantern   RUN ', 'Lantern Run'));
  assert.ok(!sameTitle('Lantern Run 2', 'Lantern Run'));
  assert.ok(!sameTitle('', ''));
});

test('a first publish of one HTML file submits it with its cover', () => withSite({}, async site => {
  const result = await run(site, await project(), {details:{build:'game.html', creator:'Moss Studio', tech_stack:'Phaser 3', promo_links:['https://example.com'], price_cents:25}});
  assert.deepEqual(tools(site), ['check_review_status', 'submit_game']);
  const {args} = site.calls[1];
  assert.equal(args.html, page);
  assert.ok(Buffer.from(args.cover_base64, 'base64').equals(png));
  assert.deepEqual({...args, html:undefined, cover_base64:undefined}, {title:'Lantern Run', genre:'Platformers', pitch:'Carry the lantern to the summit.', consent:true,
    creator:'Moss Studio', tech_stack:'Phaser 3', promo_links:['https://example.com'], price_cents:25, html:undefined, cover_base64:undefined});
  assert.equal(result.action, 'submitted');
  assert.equal(result.status, 'waiting_for_review');
  assert.equal(result.id, site.games[0].id);
  assert.equal(result.page, site.url + '/g/' + result.id);
  assert.match(result.message, /A person checks every game/);
  assert.equal(result.notes.length, 1, 'only the note on pinning the id');
  assert.equal(site.uploads.length, 0);
}));

// The cover goes with submit_game, where the site checks the picture before it holds the title. Sent afterwards, a
// picture the site cannot read would leave the title held by an upload that can never finish.
test('a first publish of a folder sends the cover with the listing, then the ZIP in parts', () => withSite({partSize:1024}, async site => {
  const result = await run(site, await project());
  assert.deepEqual(tools(site), ['check_review_status', 'submit_game']);
  const {args} = site.calls[1], zip = site.zips[result.id];
  assert.equal(args.zip_size, zip.length);
  assert.equal(args.cover_base64, png.toString('base64'));
  assert.equal(args.html, undefined);
  const parts = site.uploads.map(u => u.part);
  assert.ok(parts.length >= 3);
  assert.deepEqual(parts, parts.map((_, n) => n + 1));
  assert.deepEqual([...unzip(zip).keys()], ['game.js', 'index.html']);
  assert.deepEqual({action:result.action, status:result.status, page:result.page}, {action:'submitted', status:'waiting_for_review', page:site.url + '/g/' + result.id});
  assert.match(result.message, /A person checks every game/);
}));

test('a ZIP that is an exact multiple of part_size sends no empty part', () => withSite({partSize:1024}, async site => {
  const zip = zipOf(2048), result = await run(site, await project({'build.zip':zip}), {details:{build:'build.zip'}});
  assert.deepEqual(site.uploads.map(u => [u.part, u.bytes.length]), [[1, 1024], [2, 1024]]);
  assert.equal(result.action, 'submitted');
}));

test('a .zip file is sent as it is', () => withSite({partSize:1024}, async site => {
  const zip = zipOf(2500), result = await run(site, await project({'build.ZIP':zip}), {details:{build:'build.ZIP'}});
  assert.equal(site.calls[1].args.zip_size, 2500);
  assert.ok(site.zips[result.id].equals(zip));
}));

test('publishing again updates the game with the same title', () => withSite({games:[listed]}, async site => {
  const result = await run(site, await project(), {consent:false, details:{title:'  lantern   RUN ', build:'game.html'}});
  assert.deepEqual(tools(site), ['check_review_status', 'update_game']);
  const {args} = site.calls[1];
  assert.equal(args.id, 'lantern-run-1a2b3c4d');
  assert.equal(args.html, page);
  assert.equal(args.consent, undefined);
  // The title only found the game. Sent on, it would rename the listing to what was typed.
  assert.equal(args.title, undefined);
  assert.equal(site.games[0].title, 'Lantern Run');
  assert.equal(result.action, 'updated');
  assert.equal(result.id, 'lantern-run-1a2b3c4d');
  assert.equal(result.status, 'listed');
  assert.equal(result.page, site.url + '/g/lantern-run-1a2b3c4d');
  assert.match(result.message, /keeps playing until a person approves/);
}));

test('an update of a folder build sends the new ZIP in parts and no cover', () => withSite({games:[listed], partSize:1024}, async site => {
  const result = await run(site, await project());
  assert.deepEqual(tools(site), ['check_review_status', 'update_game']);
  assert.equal(site.calls[1].args.zip_size, site.zips[listed.id].length);
  assert.ok(site.uploads.every(u => u.part !== 'cover'));
  assert.deepEqual([...unzip(site.zips[listed.id]).keys()], ['game.js', 'index.html']);
  assert.deepEqual({action:result.action, id:result.id, status:result.status}, {action:'updated', id:listed.id, status:'listed'});
  assert.match(result.message, /keeps playing until a person approves/);
}));

test('an id pins the game whatever its title', () => withSite({games:[listed, {id:'ember-circuit-9', title:'Ember Circuit', review:{status:'listed'}}]}, async site => {
  const result = await run(site, await project(), {details:{id:'lantern-run-1a2b3c4d', title:'Lantern Run Deluxe', build:'game.html'}});
  assert.deepEqual(tools(site), ['update_game']);
  assert.deepEqual([site.calls[0].args.id, site.calls[0].args.title], ['lantern-run-1a2b3c4d', 'Lantern Run Deluxe']);
  assert.equal(result.action, 'updated');
}));

test('a listed game is preferred to one that was not listed', () => withSite({games:[
  {id:'lantern-run-declined', title:'Lantern Run', review:{status:'not_listed'}}, {id:'lantern-run-live', title:'lantern run', review:{status:'listed'}}]}, async site => {
  await run(site, await project(), {details:{build:'game.html'}});
  assert.equal(site.calls[1].args.id, 'lantern-run-live');
}));

test('a game that was not listed is updated when it is the only match', () => withSite({games:[{id:'lantern-run-declined', title:'Lantern Run', review:{status:'not_listed'}}]}, async site => {
  const result = await run(site, await project(), {details:{build:'game.html'}});
  assert.deepEqual([result.action, site.calls[1].args.id], ['updated', 'lantern-run-declined']);
}));

test('an update leaves the cover alone unless replaceCover', () => withSite({games:[listed]}, async site => {
  const cwd = await project();
  await run(site, cwd, {details:{build:'game.html'}});
  assert.equal(site.calls[1].args.cover_base64, undefined);
  await run(site, cwd, {replaceCover:true, details:{build:'game.html'}});
  assert.ok(Buffer.from(site.calls[3].args.cover_base64, 'base64').equals(png));
}));

test('an update does not mind a cover file that is not there', () => withSite({games:[listed]}, async site => {
  const result = await run(site, await project(), {details:{build:'game.html', cover:'no-such-cover.png'}});
  assert.equal(result.action, 'updated');
}));

test('an update ignores price_cents and says so', () => withSite({games:[listed]}, async site => {
  const result = await run(site, await project(), {details:{build:'game.html', price_cents:25}});
  assert.equal(site.calls[1].args.price_cents, undefined);
  assert.equal(result.notes.length, 1);
  assert.match(result.notes[0], /price/i);
  assert.ok(result.notes[0].includes(site.url + '/me'));
}));

test('an unfinished earlier upload stops with a plain message', () => withSite({games:[{id:'lantern-run-0', title:'Lantern Run', review:{status:'uploading'}}]}, async site => {
  await assert.rejects(run(site, await project()), refusal(e => {
    assert.match(e.message, /did not finish/);
    assert.match(e.message, /a day or two/);
    assert.doesNotMatch(e.message, /tomorrow/);
  }));
  assert.deepEqual(tools(site), ['check_review_status']);
}));

test('a first publish without consent sends nothing', () => withSite({contest:{entered:true, message:'Tell the creator: this game is a free entry.'}}, async site => {
  await assert.rejects(run(site, await project(), {consent:false}), refusal(e => {
    assert.equal(e.exit, 2);
    assert.ok(e.message.includes('https://relaycade.com/terms'));
    assert.ok(e.message.includes('https://relaycade.com/contest/rules'));
    assert.match(e.message, /--consent/);
  }));
  assert.ok(!tools(site).includes('submit_game'));
  assert.equal(site.uploads.length, 0);
}));

test('consentWords names the Contest Rules only while the contest takes entries', () => {
  assert.ok(consentWords(false).includes('https://relaycade.com/terms'));
  assert.match(consentWords(false), /made this game or have permission to list it, including every asset and AI-generated part/);
  assert.ok(!consentWords(false).includes('/contest/rules'));
  assert.ok(consentWords(true).includes('https://relaycade.com/contest/rules'));
});

test('confirm stands in for consent at a terminal', () => withSite({}, async site => {
  const cwd = await project(), asked = [];
  const yes = await run(site, cwd, {consent:false, confirm:async words => { asked.push(words); return true; }, details:{build:'game.html'}});
  assert.equal(yes.action, 'submitted');
  assert.equal(site.calls.at(-1).args.consent, true);
  assert.deepEqual(asked, [consentWords(false)]);
  const before = site.calls.length;
  await assert.rejects(run(site, cwd, {consent:false, confirm:async () => false, details:{title:'Ember Circuit', build:'game.html'}}), refusal(e => assert.equal(e.exit, 1)));
  assert.ok(!tools(site).slice(before).includes('submit_game'));
}));

test('a first publish says every missing detail at once', () => withSite({}, async site => {
  await assert.rejects(publish({api:client({token, base:site.url}), cwd:await project(), consent:true, details:{build:'dist'}}), refusal(e => {
    assert.equal(e.exit, 2);
    for (const flag of ['--title', '--genre', '--pitch', '--cover']) assert.ok(e.message.includes(flag), flag);
    assert.match(e.message, /relaycade\.json/);
  }));
  assert.ok(!tools(site).includes('submit_game'));
}));

test('a cover that is not a picture, or over 5 MB, is refused before sending', () => withSite({}, async site => {
  const cwd = await project({'notes.png':'not a picture', 'huge.png':Buffer.concat([png, Buffer.alloc(limits.cover)])});
  await assert.rejects(run(site, cwd, {details:{cover:'notes.png'}}), refusal(e => { assert.match(e.message, /PNG, JPEG or WebP/); assert.equal(e.field, 'cover'); }));
  await assert.rejects(run(site, cwd, {details:{cover:'huge.png'}}), refusal(e => { assert.match(e.message, /5 MB/); assert.equal(e.field, 'cover'); }));
  await assert.rejects(run(site, cwd, {details:{cover:'missing.png'}}), refusal(e => { assert.match(e.message, /missing\.png/); assert.equal(e.field, 'cover'); }));
  assert.ok(!tools(site).includes('submit_game'));
  assert.equal(site.uploads.length, 0);
}));

test('replaceCover without a cover is refused', () => withSite({games:[listed]}, async site => {
  await assert.rejects(publish({api:client({token, base:site.url}), cwd:await project(), replaceCover:true, details:{title:'Lantern Run', build:'game.html'}}),
    refusal(e => { assert.equal(e.exit, 2); assert.match(e.message, /--cover/); }));
  assert.ok(!tools(site).includes('update_game'));
}));

test('a wrong genre comes back with the list of genres', () => withSite({}, async site => {
  await assert.rejects(run(site, await project(), {details:{genre:'Jumping', build:'game.html'}}), refusal(e => {
    assert.equal(e.field, 'genre');
    assert.ok(e.message.includes('Action, Platformers, Racing'));
  }));
}));

test('the contest note is passed on', () => withSite({contest:{entered:true, message:'Tell the creator: this game is a free entry.'}, partSize:1024}, async site => {
  const cwd = await project();
  assert.equal((await run(site, cwd, {details:{build:'game.html'}})).contest.message, 'Tell the creator: this game is a free entry.');
  assert.equal((await run(site, cwd, {details:{title:'Ember Circuit'}})).contest.message, 'Tell the creator: this game is a free entry.');
}));

test('an HTML file over 15 MB is refused before sending', () => withSite({}, async site => {
  const cwd = await project();
  await writeFile(join(cwd, 'big.html'), Buffer.alloc(limits.html + 1, 32));
  await assert.rejects(run(site, cwd, {details:{build:'big.html'}}), refusal(e => { assert.match(e.message, /15 MB/); assert.equal(e.field, 'game'); }));
  assert.deepEqual(tools(site), []);
}));

test('a build that is neither a folder, a ZIP nor an HTML file is refused', () => withSite({}, async site => {
  const cwd = await project({'game.exe':'MZ'});
  await assert.rejects(run(site, cwd, {details:{build:'game.exe'}}), refusal(e => assert.match(e.message, /\.zip/)));
  await assert.rejects(run(site, cwd, {details:{build:'nothing-here'}}), refusal(e => assert.match(e.message, /nothing-here/)));
  assert.deepEqual(tools(site), []);
}));

test('the build defaults to the folder itself', () => withSite({partSize:1024}, async site => {
  const cwd = await folder({'index.html':page, 'cover.png':png, 'relaycade.json':'{}', '.env':'SECRET=1'});
  const result = await publish({api:client({token, base:site.url}), cwd, consent:true, details:{...details, build:undefined}});
  assert.deepEqual([...unzip(site.zips[result.id]).keys()], ['cover.png', 'index.html']);
}));

const quiet = site => client({token, base:site.url, sleep:async () => {}});

test('a first upload that cannot be finished says what Relaycade now holds', () => withSite({partSize:1024, failPart:1, failTimes:9}, async site => {
  await assert.rejects(run(site, await project(), {api:quiet(site)}), refusal(e => {
    assert.match(e.message, /^Could not reach Relaycade .* while sending part 1 of the ZIP/);
    assert.match(e.message, /keeps the unfinished upload, and the title with it, for a day or two/);
    assert.match(e.message, /relaycade status/);
    assert.doesNotMatch(e.message, /try again\./);
    assert.ok(!e.message.includes('f'.repeat(48)));
    assert.equal(e.unreached, true);
  }));
  assert.equal(site.attempts[1], 3);
}));

test('an update whose upload cannot be finished says a new file is refused for a while', () => withSite({games:[listed], partSize:1024, failPart:2, failTimes:9}, async site => {
  await assert.rejects(run(site, await project(), {api:quiet(site), consent:false}), refusal(e => {
    assert.match(e.message, /while sending part 2 of the ZIP/);
    assert.match(e.message, /for a day or two, and until then it refuses a new file for this game/);
    assert.doesNotMatch(e.message, /title with it/);
  }));
}));

test('a refusal in the site\'s own words is passed on as it is', () => withSite({partSize:1024}, async site => {
  const cwd = await project({'bad.zip':Buffer.alloc(2000, 7)});
  await assert.rejects(run(site, cwd, {details:{build:'bad.zip'}}), refusal(e => {
    assert.match(e.message, /^That is not a ZIP file, or it is incomplete\./);
    assert.doesNotMatch(e.message, /a day or two/);
    assert.equal(e.field, 'game');
  }));
}));

test('an HTML file that is not UTF-8 is refused before sending', () => withSite({}, async site => {
  const cwd = await project({'latin.html':Buffer.from('<!doctype html><title>Caf\xe9</title>', 'latin1')});
  await assert.rejects(run(site, cwd, {details:{build:'latin.html'}}), refusal(e => {
    assert.match(e.message, /UTF-8/);
    assert.equal(e.field, 'game');
  }));
  assert.deepEqual(tools(site), []);
  // A byte-order mark is not part of the page.
  const marked = await project({'marked.html':Buffer.concat([Buffer.from([0xEF, 0xBB, 0xBF]), Buffer.from(page)])});
  await run(site, marked, {details:{build:'marked.html'}});
  assert.equal(site.calls.at(-1).args.html, page);
}));

test('publish says what it is about to send, and reports it', () => withSite({partSize:1024}, async site => {
  const cwd = await project({'game.zip':zipOf(1500)}), said = [];
  const say = line => said.push([line, site.calls.length]);
  const built = await run(site, cwd, {say});
  assert.deepEqual(built.sent, {from:join(cwd, 'dist'), files:2, bytes:site.zips[built.id].length});
  const page1 = await run(site, cwd, {say, details:{title:'Ember Circuit', build:'game.html'}});
  assert.deepEqual(page1.sent, {from:join(cwd, 'game.html'), bytes:page.length});
  const zipped = await run(site, cwd, {say, details:{title:'Third Game', build:'game.zip'}});
  assert.deepEqual(zipped.sent, {from:join(cwd, 'game.zip'), bytes:1500});
  assert.deepEqual(said.map(([line]) => line), [
    'Sending 2 files from ' + join(cwd, 'dist') + ' as a ZIP of ' + (built.sent.bytes / 1024).toFixed(1) + ' KB.',
    'Sending ' + join(cwd, 'game.html') + ', ' + page.length + ' bytes.',
    'Sending ' + join(cwd, 'game.zip') + ', 1.5 KB.']);
  // Said before anything goes to the site.
  assert.equal(said[0][1], 0);
}));

test('a project folder is not published unless it is named', () => withSite({partSize:1024}, async site => {
  const cwd = await folder({'index.html':page, 'cover.png':png, 'package.json':'{}', 'src/main.ts':'let secret = 1;'});
  const api = client({token, base:site.url});
  await assert.rejects(publish({api, cwd, consent:true, details:{...details, build:undefined}}), refusal(e => {
    assert.match(e.message, /package\.json/);
    assert.match(e.message, /relaycade publish dist/);
    assert.match(e.message, /path: dist/);
    assert.equal(e.exit, 2);
    assert.equal(e.field, 'game');
  }));
  assert.deepEqual(tools(site), []);
  const result = await publish({api, cwd, consent:true, details:{...details, build:'.'}});
  assert.deepEqual([...unzip(site.zips[result.id]).keys()], ['cover.png', 'index.html', 'package.json', 'src/main.ts']);
}));

test('a first publish says how to pin the game by its id; an update does not', () => withSite({games:[]}, async site => {
  const cwd = await project(), first = await run(site, cwd, {details:{build:'game.html'}});
  assert.equal(first.notes.length, 1);
  for (const words of ['"id": "' + first.id + '"', '--id ' + first.id, 'id: ' + first.id]) assert.ok(first.notes[0].includes(words), words);
  assert.deepEqual((await run(site, cwd, {details:{build:'game.html'}})).notes, []);
}));
