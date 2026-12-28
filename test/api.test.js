import test from 'node:test';
import assert from 'node:assert/strict';
import { baseURL, client, version } from '../src/api.js';
import { Refusal } from '../src/errors.js';
import { fakeSite, token } from './fake-site.js';

// Runs `run` against a fake site, which is closed afterwards whatever happens.
export async function withSite(options, run) {
  const site = await fakeSite(options);
  try { return await run(site); } finally { await site.close(); }
}
const refusal = check => error => { assert.ok(error instanceof Refusal, 'a Refusal, not ' + error); check(error); return true; };
const submission = {title:'Lantern Run', genre:'Platformers', pitch:'Carry the lantern to the summit.', consent:true};

test('baseURL defaults to https://relaycade.com', () => {
  assert.equal(baseURL({}), 'https://relaycade.com');
  assert.equal(baseURL({RELAYCADE_URL:'  '}), 'https://relaycade.com');
});

test('baseURL takes http only for this computer', () => {
  assert.equal(baseURL({RELAYCADE_URL:'http://127.0.0.1:4177/'}), 'http://127.0.0.1:4177');
  assert.equal(baseURL({RELAYCADE_URL:'http://localhost:4177'}), 'http://localhost:4177');
  assert.equal(baseURL({RELAYCADE_URL:'https://test.relaycade.net/'}), 'https://test.relaycade.net');
  assert.throws(() => baseURL({RELAYCADE_URL:'http://example.com'}), refusal(e => assert.equal(e.exit, 2)));
  assert.throws(() => baseURL({RELAYCADE_URL:'not a web address'}), refusal(e => assert.equal(e.exit, 2)));
});

test('tool returns structuredContent and sends the token and agent', () => withSite({}, async site => {
  const charts = await client({token, base:site.url}).tool('get_charts', {sort:'all'});
  assert.equal(charts.sort, 'all');
  assert.equal(charts.games[0].id, 'signal-summit');
  assert.deepEqual(site.calls, [{tool:'get_charts', args:{sort:'all'}, auth:'Bearer ' + token}]);
  assert.match(site.agents[0], /^relaycade-cli\/\d+\.\d+\.\d+$/);
  assert.equal(site.agents[0], 'relaycade-cli/' + version);
}));

test('a call without a token sends no Authorization header', () => withSite({}, async site => {
  await client({base:site.url, agent:'relaycade-action/9.9.9'}).tool('get_contest');
  assert.equal(site.calls[0].auth, undefined);
  assert.equal(site.agents[0], 'relaycade-action/9.9.9');
}));

test('a tool refusal carries the server\'s words and field', () => withSite({games:[{id:'lantern-run-1', title:'Lantern Run', review:{status:'listed'}}]}, async site => {
  await assert.rejects(client({token, base:site.url}).tool('submit_game', {...submission, html:'<!doctype html>'}), refusal(e => {
    assert.match(e.message, /already on Relaycade/);
    assert.equal(e.field, 'title');
    assert.equal(e.exit, 1);
  }));
}));

test('HTTP 401 is a token refusal that does not repeat the token', () => withSite({}, async site => {
  const wrong = 'rca_' + 'b'.repeat(64);
  await assert.rejects(client({token:wrong, base:site.url}).tool('check_review_status'), refusal(e => {
    assert.equal(e.exit, 3);
    assert.ok(e.message.includes(site.url + '/me/account'));
    assert.ok(!e.message.includes(wrong));
  }));
  await assert.rejects(client({base:site.url}).tool('check_review_status'), refusal(e => assert.equal(e.exit, 3)));
}));

test('an answer that is not JSON is a plain refusal', () => withSite({gateway:true}, async site => {
  await assert.rejects(client({token, base:site.url}).tool('get_charts'), refusal(e => {
    assert.match(e.message, /502/);
    assert.equal(e.exit, 1);
  }));
}));

test('a JSON-RPC error is a refusal with its message', () => withSite({}, async site => {
  await assert.rejects(client({token, base:site.url}).tool('no_such_tool'), refusal(e => assert.match(e.message, /Unknown tool/)));
}));

test('a site that cannot be reached is a refusal that names it', async () => {
  await assert.rejects(client({token, base:'http://127.0.0.1:1'}).tool('get_charts'), refusal(e => {
    assert.match(e.message, /Could not reach Relaycade \(127\.0\.0\.1:1\)/);
    assert.equal(e.exit, 1);
  }));
});

test('get reads JSON from the site', () => withSite({}, async site => {
  assert.deepEqual((await client({base:site.url}).get('/api/v1')).genres, ['Action', 'Platformers', 'Racing']);
}));

// A ZIP of `size` bytes announced by submit_game, ready for its cover and parts.
async function started(site, size) {
  const api = client({token, base:site.url});
  return {api, ...await api.tool('submit_game', {...submission, zip_size:size})};
}
const zipOf = size => Buffer.concat([Buffer.alloc(size - 22, 7), Buffer.from([0x50, 0x4b, 5, 6]), Buffer.alloc(18)]);

test('a cover and parts are sent to the upload address, with no Authorization header', () => withSite({partSize:1024}, async site => {
  const zip = zipOf(2500), {api, upload, cover_upload, parts, part_size} = await started(site, zip.length);
  assert.equal(parts, 3);
  assert.deepEqual(await api.sendCover(cover_upload, Buffer.from([137, 80, 78, 71]), 'image/png'), {cover:'received'});
  assert.deepEqual(await api.sendPart(upload, 1, zip.subarray(0, part_size), false), {});
  await api.sendPart(upload, 2, zip.subarray(part_size, 2 * part_size), false);
  const done = await api.sendPart(upload, 3, zip.subarray(2 * part_size), true);
  assert.equal(done.review.status, 'waiting_for_review');
  assert.deepEqual(site.uploads.map(u => [u.part, u.type, u.auth]), [['cover', 'image/png', undefined], [1, 'application/zip', undefined], [2, 'application/zip', undefined], [3, 'application/zip', undefined]]);
  assert.ok(Buffer.concat(site.uploads.slice(1).map(u => u.bytes)).equals(zip));
}));

test('a part that drops is sent again', () => withSite({partSize:1024, failPart:1}, async site => {
  const zip = zipOf(2500), {api, upload, part_size} = await started(site, zip.length);
  assert.deepEqual(await api.sendPart(upload, 1, zip.subarray(0, part_size), false), {});
  assert.equal(site.attempts[1], 2);
  assert.equal(site.uploads.filter(u => u.part === 1).length, 1);
}));

test('the last part is sent only once', () => withSite({partSize:1024, failPart:3}, async site => {
  const zip = zipOf(2500), {api, upload, part_size} = await started(site, zip.length);
  await assert.rejects(api.sendPart(upload, 3, zip.subarray(2 * part_size), true), refusal(e => {
    assert.match(e.message, /Could not reach Relaycade/);
    assert.ok(!e.message.includes('f'.repeat(48)), 'the upload address stays out of the message');
  }));
  assert.equal(site.attempts[3], 1);
}));

test('a refused part carries the server\'s words and field', () => withSite({partSize:1024}, async site => {
  const zip = zipOf(1000), {api, upload} = await started(site, zip.length);
  await assert.rejects(api.sendPart(upload, 1, zip, true), refusal(e => {
    assert.match(e.message, /cover picture/);
    assert.equal(e.field, 'cover');
  }));
}));
