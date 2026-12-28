import test from 'node:test';
import assert from 'node:assert/strict';
import { baseURL, client, version } from '../src/api.js';
import { Refusal } from '../src/errors.js';
import { token } from './fake-site.js';
import { withSite, png } from './helpers.js';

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
    assert.match(e.message, /Could not reach Relaycade \(127\.0\.0\.1:1\) while calling get_charts \(ECONNREFUSED\)/);
    assert.equal(e.exit, 1);
    assert.equal(e.unreached, true);
  }));
});

test('get reads JSON from the site', () => withSite({}, async site => {
  assert.deepEqual((await client({base:site.url}).get('/api/v1')).genres, ['Action', 'Platformers', 'Racing']);
}));

// A ZIP of `size` bytes announced by submit_game with its cover, ready for its parts. `more` goes to the client.
async function started(site, size, more = {}, cover = png) {
  const api = client({token, base:site.url, ...more});
  return {api, ...await api.tool('submit_game', {...submission, zip_size:size, ...(cover ? {cover_base64:cover.toString('base64')} : {})})};
}
const zipOf = size => Buffer.concat([Buffer.alloc(size - 22, 7), Buffer.from([0x50, 0x4b, 5, 6]), Buffer.alloc(18)]);

test('parts are sent to the upload address, with no Authorization header', () => withSite({partSize:1024}, async site => {
  const zip = zipOf(2500), {api, upload, cover_upload, parts, part_size} = await started(site, zip.length);
  assert.equal(parts, 3);
  assert.equal(cover_upload, undefined, 'the cover went with submit_game');
  assert.deepEqual(await api.sendPart(upload, 1, zip.subarray(0, part_size), false), {});
  await api.sendPart(upload, 2, zip.subarray(part_size, 2 * part_size), false);
  const done = await api.sendPart(upload, 3, zip.subarray(2 * part_size), true);
  assert.equal(done.review.status, 'waiting_for_review');
  assert.deepEqual(site.uploads.map(u => [u.part, u.type, u.auth]), [[1, 'application/zip', undefined], [2, 'application/zip', undefined], [3, 'application/zip', undefined]]);
  assert.ok(Buffer.concat(site.uploads.map(u => u.bytes)).equals(zip));
}));

test('calls and uploads do not go through fetch, whose five-minute limit cuts off a slow part', () => withSite({partSize:1024}, async site => {
  const real = globalThis.fetch;
  globalThis.fetch = () => { throw new Error('fetch was used'); };
  try {
    const zip = zipOf(1000), {api, upload} = await started(site, zip.length);
    assert.equal((await api.sendPart(upload, 1, zip, true)).review.status, 'waiting_for_review');
    assert.deepEqual((await api.get('/api/v1')).genres, ['Action', 'Platformers', 'Racing']);
  } finally { globalThis.fetch = real; }
}));

test('a part that drops is sent again, after a pause', () => withSite({partSize:1024, failPart:1}, async site => {
  const slept = [], zip = zipOf(2500), {api, upload, part_size} = await started(site, zip.length, {sleep:async ms => { slept.push(ms); }});
  assert.deepEqual(await api.sendPart(upload, 1, zip.subarray(0, part_size), false), {});
  assert.equal(site.attempts[1], 2);
  assert.equal(site.uploads.filter(u => u.part === 1).length, 1);
  assert.deepEqual(slept, [2000]);
}));

test('a part that keeps dropping is given up after three tries, with longer pauses', () => withSite({partSize:1024, failPart:1, failTimes:9}, async site => {
  const slept = [], zip = zipOf(2500), {api, upload, part_size} = await started(site, zip.length, {sleep:async ms => { slept.push(ms); }});
  await assert.rejects(api.sendPart(upload, 1, zip.subarray(0, part_size), false), refusal(e => {
    assert.match(e.message, /Could not reach Relaycade .* while sending part 1 of the ZIP \((ECONNRESET|ECONNABORTED|EPIPE)\)/);
    assert.equal(e.unreached, true);
  }));
  assert.equal(site.attempts[1], 3);
  assert.deepEqual(slept, [2000, 10000]);
}));

test('the last part is sent only once', () => withSite({partSize:1024, failPart:3}, async site => {
  const slept = [], zip = zipOf(2500), {api, upload, part_size} = await started(site, zip.length, {sleep:async ms => { slept.push(ms); }});
  await assert.rejects(api.sendPart(upload, 3, zip.subarray(2 * part_size), true), refusal(e => {
    assert.match(e.message, /Could not reach Relaycade/);
    assert.equal(e.unreached, true);
    assert.ok(!e.message.includes('f'.repeat(48)), 'the upload address stays out of the message');
  }));
  assert.equal(site.attempts[3], 1);
  assert.deepEqual(slept, []);
}));

test('an upload address in the site\'s own words is taken out', () => withSite({partSize:1024}, async site => {
  const zip = zipOf(1000), {api, upload, cover_upload} = await started(site, zip.length, {}, null);
  assert.ok(cover_upload.endsWith('?part=cover'));
  await assert.rejects(api.sendPart(upload, 1, zip, true), refusal(e => {
    assert.match(e.message, /^Send the cover picture to \[the upload address\] before the last part of the ZIP\.$/);
    assert.equal(e.field, 'cover');
    assert.ok(!e.unreached);
    assert.ok(!e.message.includes('f'.repeat(48)) && !e.message.includes('/uploads/'));
  }));
}));

test('a site that never answers is given up on, and says so', () => withSite({stall:true}, async site => {
  await assert.rejects(client({token, base:site.url, idle:60}).tool('get_charts'), refusal(e => {
    assert.match(e.message, /Could not reach Relaycade .* while calling get_charts \(no answer\)/);
    assert.equal(e.unreached, true);
  }));
}));
