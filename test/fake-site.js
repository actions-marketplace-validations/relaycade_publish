// A stand-in for relaycade.com that answers the way agents.js does: the tools at /mcp, the keyed upload addresses and
// GET /api/v1. It records what it was sent, so a test can say exactly what the CLI did.
import { createServer } from 'node:http';

export const token = 'rca_' + 'a'.repeat(64);
const creatorTools = new Set(['check_review_status', 'submit_game', 'update_game']);
const genres = ['Action', 'Platformers', 'Racing'];
const same = text => String(text ?? '').trim().replace(/\s+/g, ' ').toLowerCase();

// games: the creator's games so far, as check_review_status lists them ({id, title, review:{status}}).
// partSize: what a ZIP is cut into. failPart: the part whose connection drops the first time it arrives.
// contest: a contest note to add to a hosted submission's answer, which also makes get_contest say entries are open.
// gateway: answer every tool call with a proxy's HTML error page.
// failTimes: how many times that part drops. stall: tool calls are never answered.
export async function fakeSite({games = [], partSize = 1024, failPart, failTimes = 1, contest, gateway = false, stall = false} = {}) {
  const site = {token, calls:[], uploads:[], attempts:{}, games:games.map(game => ({...game})), agents:[]};
  const open = new Map();
  let made = 0;
  const listing = game => ({id:game.id, title:game.title, page:site.url + '/g/' + game.id, review:{update_waiting:false, ...game.review}});
  const refuse = (error, field) => ({isError:true, value:{error, ...(field ? {field} : {})}});

  function tool(name, args) {
    if (name === 'get_charts') return {value:{sort:args.sort ?? 'week', page:1, pages:1,
      games:[{rank:1, id:'signal-summit', title:'Signal Summit', creator:'Relaycade', genre:'Platformers', votes:42, page:site.url + '/g/signal-summit'}].slice(0, args.limit ?? 20)}};
    if (name === 'get_contest') return {value:{name:'Relaycade Game Contest', phase:contest ? 'open' : 'unscheduled', accepting_entries:!!contest,
      summary:contest ? 'The Relaycade Game Contest is taking entries.' : 'No contest is taking entries right now.',
      prize:{about:'One game wins the cash prize.'}, who_can_win:'Legal residents of the 50 United States and DC who are 18 or older.',
      standings:[{rank:1, id:'signal-summit', title:'Signal Summit', creator:'Relaycade', votes:42, page:site.url + '/g/signal-summit'}],
      page:site.url + '/contest', rules:site.url + '/contest/rules'}};
    if (name === 'check_review_status') {
      if (args.id === undefined) return {value:{games:site.games.map(listing)}};
      const game = site.games.find(g => g.id === args.id);
      return game ? {value:listing(game)} : refuse('No game of yours has that id.');
    }
    if (name === 'submit_game') {
      if (site.games.some(g => same(g.title) === same(args.title) && g.review?.status !== 'not_listed'))
        return refuse('A game called "' + String(args.title).trim() + '" is already on Relaycade. Ask the creator for a different title, then submit again with that title.', 'title');
      if (!genres.some(g => same(g) === same(args.genre))) return refuse('Choose a genre.', 'genre');
      if (!args.html && !args.zip_size) return refuse('Attach a single HTML file or the ZIP of your web build.', 'game');
      if (args.consent !== true) return refuse('Check the box to agree and confirm you have permission to list this game.', 'consent');
      if (args.html && !args.cover_base64) return refuse('Add a cover image — a screenshot or photo of your game (PNG, JPEG or WebP).', 'cover');
      const id = same(args.title).replace(/[^a-z0-9]+/g, '-') + '-' + String(++made).padStart(8, '0');
      const note = contest ? {contest} : {};
      if (args.zip_size) {
        const upload = site.url + '/api/v1/uploads/' + id + '/' + 'f'.repeat(48);
        open.set(id, {size:args.zip_size, title:args.title, cover:!!args.cover_base64, update:false, got:new Map()});
        return {value:{id, upload, part_size:partSize, parts:Math.ceil(args.zip_size / partSize), ...(args.cover_base64 ? {} : {cover_upload:upload + '?part=cover'}),
          message:'Send the ZIP to the upload address in parts.', ...note}};
      }
      site.games.unshift({id, title:args.title, review:{status:'waiting_for_review'}});
      return {value:{id, review:{status:'waiting_for_review'}, page:site.url + '/g/' + id, status_url:site.url + '/api/v1/games/' + id,
        message:'Submitted. A person checks every game before it is listed; until then only the creator can open its page.', ...note}};
    }
    if (name === 'update_game') {
      const game = site.games.find(g => g.id === args.id);
      if (!game) return refuse('No game of yours has that id.');
      if (args.html && args.zip_size) return refuse('Send one new game file: html or zip_size, not both.', 'game');
      if (args.title) game.title = args.title;
      if (args.zip_size) {
        const upload = site.url + '/api/v1/uploads/' + game.id + '/' + 'e'.repeat(48);
        open.set(game.id, {size:args.zip_size, update:true, got:new Map()});
        return {value:{id:game.id, upload, part_size:partSize, parts:Math.ceil(args.zip_size / partSize), message:'Send the ZIP to the upload address in parts.'}};
      }
      return {value:{...listing(game), review:{...listing(game).review, update_waiting:game.review?.status === 'listed'},
        message:'Saved. The listed version keeps playing until a person approves the change; check_review_status shows when it has.'}};
    }
    return null;
  }

  function upload(request, url, body, answer) {
    const [, id] = /^\/api\/v1\/uploads\/([^/]+)\/[0-9a-f]{48}$/.exec(url.pathname), which = url.searchParams.get('part'), up = open.get(id);
    if (!up) return answer(404, {error:'This upload has ended. Please submit the game again.'});
    site.uploads.push({id, part:which === 'cover' ? 'cover' : Number(which), bytes:body, type:request.headers['content-type'], auth:request.headers.authorization});
    if (which === 'cover') {
      if (up.update) return answer(400, {error:'Send a new cover as cover_base64 in update_game.', field:'cover'});
      up.cover = true;
      return answer(200, {cover:'received'});
    }
    const part = Number(which), count = Math.ceil(up.size / partSize);
    const drop = () => { open.delete(id); answer(503, {error:'The upload did not finish. Check your connection and submit the game again.'}); };
    if (!(Number.isInteger(part) && part >= 1 && part <= count)) return answer(404, {error:'This upload has ended. Please submit the game again.'});
    // As the site words it: with the upload address, key and all.
    if (part === count && !up.update && !up.cover) return answer(400, {error:'Send the cover picture to ' + site.url + url.pathname + '?part=cover before the last part of the ZIP.', field:'cover'});
    if (body.length !== (part < count ? partSize : up.size - (count - 1) * partSize)) return drop();
    up.got.set(part, body);
    if (part < count) return answer(200, {});
    if (up.got.size !== count) return drop();
    const zip = Buffer.concat([...up.got].sort(([a], [b]) => a - b).map(([, bytes]) => bytes));
    open.delete(id);
    site.zips = {...site.zips, [id]:zip};
    if (zip.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6])) < 0) return answer(400, {error:'That is not a ZIP file, or it is incomplete. Export your game’s web build as a .zip and try again.', field:'game'});
    if (up.update) {
      const game = site.games.find(g => g.id === id);
      return answer(200, {...listing(game), review:{...listing(game).review, update_waiting:true}, message:'Saved. The listed version keeps playing until a person approves the change; check_review_status shows when it has.'});
    }
    site.games.unshift({id, title:up.title, review:{status:'waiting_for_review'}});
    return answer(201, {id, review:{status:'waiting_for_review'}, page:site.url + '/g/' + id, status_url:site.url + '/api/v1/games/' + id});
  }

  const server = createServer((request, response) => {
    const url = new URL(request.url, site.url), chunks = [];
    const answer = (status, body, headers = {}) => { response.writeHead(status, {'Content-Type':'application/json', ...headers}); response.end(JSON.stringify(body)); };
    request.on('data', chunk => chunks.push(chunk));
    request.on('end', () => {
      const body = Buffer.concat(chunks);
      site.agents.push(request.headers['user-agent']);
      if (request.method === 'GET' && url.pathname === '/api/v1') return answer(200, {name:'Relaycade agent API', genres});
      if (request.method === 'POST' && url.pathname.startsWith('/api/v1/uploads/')) {
        const which = url.searchParams.get('part');
        site.attempts[which] = (site.attempts[which] ?? 0) + 1;
        if (String(failPart) === which && site.attempts[which] <= failTimes) return request.socket.destroy();
        return upload(request, url, body, answer);
      }
      if (request.method === 'POST' && url.pathname === '/mcp') {
        if (stall) return;
        if (gateway) { response.writeHead(502, {'Content-Type':'text/html'}); return response.end('<html><h1>Bad gateway</h1></html>'); }
        const message = JSON.parse(body.toString()), {name, arguments:args = {}} = message.params ?? {};
        site.calls.push({tool:name, args, auth:request.headers.authorization});
        if (creatorTools.has(name) && request.headers.authorization !== 'Bearer ' + token)
          return answer(401, {error:'invalid_token', error_description:'Sign in to Relaycade to use this tool.'}, {'WWW-Authenticate':'Bearer error="invalid_token"'});
        const result = tool(name, args);
        if (!result) return answer(200, {jsonrpc:'2.0', id:message.id, error:{code:-32602, message:'Unknown tool: ' + name}});
        return answer(200, {jsonrpc:'2.0', id:message.id, result:{content:[{type:'text', text:JSON.stringify(result.value, null, 2)}], structuredContent:result.value, isError:!!result.isError}});
      }
      answer(404, {error:'Not found.'});
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  site.url = 'http://127.0.0.1:' + server.address().port;
  site.close = () => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); });
  return site;
}
