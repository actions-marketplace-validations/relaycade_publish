// Talks to Relaycade: the tools of its MCP server, called as plain JSON POSTs with the creator's agent token, and the
// upload addresses those tools hand out, which carry their own key and take no token.
import { readFileSync } from 'node:fs';
import { request as plain } from 'node:http';
import { request as secure } from 'node:https';
import { Refusal } from './errors.js';

export const version = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
export const home = 'https://relaycade.com';
const thisComputer = new Set(['localhost', '127.0.0.1', '[::1]']);

// The site to talk to. RELAYCADE_URL names another copy of it; the token is sent there, so it must be https unless it
// is this computer.
export function baseURL(env = process.env) {
  const given = (env.RELAYCADE_URL ?? '').trim();
  if (!given) return home;
  let url;
  try { url = new URL(given); } catch { throw new Refusal('RELAYCADE_URL is not a web address.', {exit:2}); }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && thisComputer.has(url.hostname)))
    throw new Refusal('RELAYCADE_URL must start with https://, unless it is this computer.', {exit:2});
  return url.origin;
}

// An upload address is its own key, so it never reaches a message, a log or an output, not even inside the site's words.
export const hideUploads = text => String(text).replace(/(?:https?:\/\/[^\s"'<>]*)?\/api\/v1\/uploads\/[^\s"'<>]*/g, '[the upload address]');

// One request, and its answer as {status, text}. fetch gives a site five minutes from the start of a request to begin
// its answer, which one 50 MB part on a slow line does not make. Here the only limit is `idle`: that long with nothing
// moving in either direction. Each request has its own connection, so none meets one the site has just closed.
function request(url, {method = 'GET', headers = {}, body, idle}) {
  return new Promise((resolve, reject) => {
    const target = new URL(url);
    const sent = (target.protocol === 'https:' ? secure : plain)(target, {method, agent:false, headers:{...headers, ...(body ? {'Content-Length':body.length} : {})}}, answer => {
      const chunks = [];
      answer.on('data', chunk => chunks.push(chunk));
      answer.on('end', () => resolve({status:answer.statusCode, text:Buffer.concat(chunks).toString('utf8')}));
      answer.on('error', reject);
    });
    sent.setTimeout(idle, () => sent.destroy(Object.assign(new Error('no answer'), {code:'no answer'})));
    sent.on('error', reject);
    if (!body) return sent.end();
    // In pieces, so that every piece that leaves counts as the line still moving.
    let at = 0;
    const more = () => {
      while (at < body.length) if (!sent.write(body.subarray(at, at += 262144))) return sent.once('drain', more);
      sent.end();
    };
    more();
  });
}

// idle: how long a request may go with nothing moving, in milliseconds. sleep: how a pause between tries is taken.
export function client({token, base = home, agent = 'relaycade-cli/' + version, idle = 300000, sleep = ms => new Promise(done => setTimeout(done, ms))} = {}) {
  const tokenHelp = 'Make an agent token on your Relaycade account page (' + base + '/me/account), then set it as RELAYCADE_TOKEN or run: relaycade login';
  const pauses = [2000, 10000];

  // One request, tried again after a pause when the network fails or the site answers 5xx, up to `tries` times. `doing`
  // says what was being done, for the message; an address is never part of a message. `advice` is what to do when the
  // site cannot be reached; an upload has its own, because the site keeps what it was sent.
  async function send(doing, url, options, {tries = 1, advice = ' Check the connection and try again.'} = {}) {
    for (let attempt = 1; ; attempt++) {
      let answer;
      try {
        answer = await request(url, {idle, ...options, headers:{'User-Agent':agent, Accept:'application/json', ...options.headers}});
      } catch (error) {
        if (attempt < tries) { await sleep(pauses[attempt - 1]); continue; }
        throw new Refusal('Could not reach Relaycade (' + new URL(base).host + ') while ' + doing + ' (' + (error?.code ?? 'network error') + ').' + advice, {unreached:true});
      }
      if (answer.status >= 500 && attempt < tries) { await sleep(pauses[attempt - 1]); continue; }
      let body = null;
      try { body = JSON.parse(answer.text); } catch {}
      return {status:answer.status, body:body && typeof body === 'object' ? body : null};
    }
  }
  const notJSON = (status, doing) => new Refusal('Relaycade answered ' + status + ' with something other than JSON while ' + doing + '. Try again in a minute.');
  const refused = (words, field) => new Refusal(hideUploads(words), {field});

  // Calls one tool and gives back its answer. A tool's refusal is thrown with the site's own words.
  async function tool(name, args = {}) {
    const doing = 'calling ' + name, text = Buffer.from(JSON.stringify({jsonrpc:'2.0', id:1, method:'tools/call', params:{name, arguments:args}}));
    const {status, body} = await send(doing, base + '/mcp', {method:'POST', body:text,
      headers:{'Content-Type':'application/json', ...(token ? {Authorization:'Bearer ' + token} : {})}});
    if (status === 401) throw new Refusal((token ? 'Relaycade did not accept this agent token: it is not valid, has expired or was revoked. ' : 'This needs an agent token. ') + tokenHelp, {exit:3});
    if (!body) throw notJSON(status, doing);
    if (body.error) throw refused(typeof body.error === 'string' ? body.error : String(body.error.message ?? 'Relaycade refused the request.'));
    const value = body.result?.structuredContent;
    if (body.result?.isError) throw refused(String(value?.error ?? 'Relaycade refused the request.'), value?.field);
    if (!value || typeof value !== 'object') throw notJSON(status, doing);
    return value;
  }

  async function get(path) {
    const doing = 'reading ' + path, {status, body} = await send(doing, base + path, {idle:Math.min(idle, 60000)});
    if (!body) throw notJSON(status, doing);
    if (status >= 400) throw refused(String(body.error ?? 'Relaycade answered ' + status + ' while ' + doing + '.'));
    return body;
  }

  // One part of a ZIP, sent to the address a tool gave. The site takes the last part only once, so that one is never
  // sent again.
  async function sendPart(url, part, bytes, last) {
    const doing = 'sending part ' + part + ' of the ZIP';
    const {status, body} = await send(doing, url + '?part=' + part, {method:'POST', headers:{'Content-Type':'application/zip'}, body:bytes}, {tries:last ? 1 : 3, advice:''});
    if (!body) throw notJSON(status, doing);
    if (status >= 400) throw refused(String(body.error ?? 'Relaycade answered ' + status + ' while ' + doing + '.'), body.field);
    return body;
  }

  return {base, tool, get, sendPart};
}
