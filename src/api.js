// Talks to Relaycade: the tools of its MCP server, called as plain JSON POSTs with the creator's agent token, and the
// upload addresses those tools hand out, which carry their own key and take no token.
import { readFileSync } from 'node:fs';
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

export function client({token, base = home, agent = 'relaycade-cli/' + version} = {}) {
  const tokenHelp = 'Make an agent token on your Relaycade account page (' + base + '/me/account), then set it as RELAYCADE_TOKEN or run: relaycade login';

  // One request, tried again when the network fails or the site answers 5xx, up to `tries` times. `doing` says what was
  // being done, for the message; an address is never part of a message, because an upload address is its own key.
  async function send(doing, url, options, tries = 1) {
    for (let attempt = 1; ; attempt++) {
      let response;
      try {
        response = await fetch(url, {...options, headers:{'User-Agent':agent, Accept:'application/json', ...options.headers}});
      } catch {
        if (attempt < tries) continue;
        throw new Refusal('Could not reach Relaycade (' + new URL(base).host + ') while ' + doing + '. Check the connection and try again.');
      }
      if (response.status >= 500 && attempt < tries) continue;
      let body = null;
      try { body = JSON.parse(await response.text()); } catch {}
      return {status:response.status, body:body && typeof body === 'object' ? body : null};
    }
  }
  const notJSON = (status, doing) => new Refusal('Relaycade answered ' + status + ' with something other than JSON while ' + doing + '. Try again in a minute.');

  // Calls one tool and gives back its answer. A tool's refusal is thrown with the site's own words.
  async function tool(name, args = {}) {
    const doing = 'calling ' + name;
    const {status, body} = await send(doing, base + '/mcp', {method:'POST', signal:AbortSignal.timeout(300000),
      headers:{'Content-Type':'application/json', ...(token ? {Authorization:'Bearer ' + token} : {})},
      body:JSON.stringify({jsonrpc:'2.0', id:1, method:'tools/call', params:{name, arguments:args}})});
    if (status === 401) throw new Refusal((token ? 'Relaycade did not accept this agent token: it is not valid, has expired or was revoked. ' : 'This needs an agent token. ') + tokenHelp, {exit:3});
    if (!body) throw notJSON(status, doing);
    if (body.error) throw new Refusal(typeof body.error === 'string' ? body.error : String(body.error.message ?? 'Relaycade refused the request.'));
    const value = body.result?.structuredContent;
    if (body.result?.isError) throw new Refusal(String(value?.error ?? 'Relaycade refused the request.'), {field:value?.field});
    if (!value || typeof value !== 'object') throw notJSON(status, doing);
    return value;
  }

  async function get(path) {
    const doing = 'reading ' + path, {status, body} = await send(doing, base + path, {signal:AbortSignal.timeout(60000)});
    if (!body) throw notJSON(status, doing);
    if (status >= 400) throw new Refusal(String(body.error ?? 'Relaycade answered ' + status + ' while ' + doing + '.'));
    return body;
  }

  async function post(doing, url, bytes, type, tries) {
    const {status, body} = await send(doing, url, {method:'POST', headers:{'Content-Type':type}, body:bytes}, tries);
    if (!body) throw notJSON(status, doing);
    if (status >= 400) throw new Refusal(String(body.error ?? 'Relaycade answered ' + status + ' while ' + doing + '.'), {field:body.field});
    return body;
  }
  // The cover of a first ZIP submission, sent to the address submit_game gave as cover_upload.
  const sendCover = (url, bytes, type) => post('sending the cover', url, bytes, type, 3);
  // One part of a ZIP. The site takes the last part only once, so that one is never sent again.
  const sendPart = (url, part, bytes, last) => post('sending part ' + part + ' of the ZIP', url + '?part=' + part, bytes, 'application/zip', last ? 1 : 3);

  return {base, tool, get, sendCover, sendPart};
}
