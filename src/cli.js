// The relaycade command: what it takes on the command line and what it prints. The work is in publish.js and api.js.
import { parseArgs } from 'node:util';
import { createInterface } from 'node:readline/promises';
import { Refusal } from './errors.js';
import { baseURL, client, home, version } from './api.js';
import { readConfig, findToken, checkToken, saveToken, forgetToken } from './config.js';
import { publish } from './publish.js';

const help = `relaycade ${version}: publish browser games to Relaycade (${home})

Relaycade is a free community arcade for browser games made with any tool, AI tools included.
Listing is free. A person reviews every game before it is listed, and players vote for weekly and
all-time charts. A game Relaycade hosts can win the cash prize in the Relaycade Game Contest, and
creators 18 or older can charge per play. "relaycade contest" shows the contest as it stands.

Usage
  relaycade publish [path]   Submit a game for review, or update one you already published
  relaycade status [id]      The review status of your games, or of one
  relaycade charts           What players are voting for (--sort week|all|new, --limit <n>)
  relaycade contest          The Relaycade Game Contest now: dates, prize, who can win, standings
  relaycade login            Save an agent token on this computer
  relaycade logout           Forget it

Publish
  path is the folder your web build writes (index.html at its top), a .zip, or one .html file.
  Left out, it is "build" in relaycade.json, and then the current folder. From a folder, files and
  folders whose names start with a dot, node_modules, relaycade.json and symbolic links are left out.
  Every other file in it is served to players, so name the folder the build writes, not the project:
  a folder nobody named that holds package.json is refused ("relaycade publish ." publishes it anyway).

  The first publish submits the game. Publishing again updates the game of yours with the same
  title, or the one --id names. A listed game keeps playing as it is until a person approves the change.

  --title <text>        The game's title, 64 characters or fewer
  --genre <name>        A Relaycade genre, such as Platformers; a wrong one is answered with the list
  --pitch <sentence>    One sentence on what players try to do, 200 characters or fewer
  --cover <file>        A screenshot of the game: PNG, JPEG or WebP, 5 MB or smaller
  --creator <name>      The public credit; the account's name when left out
  --tech-stack <text>   How the game was made: tools, engines, frameworks, AI models
  --promo-link <url>    One of the creator's own links; repeat it for up to 5
  --threads             The game needs SharedArrayBuffer
  --price-cents <n>     The price per play in US cents, set at the first publish
  --id <id>             The game to update, whatever its title
  --replace-cover       Send the cover with an update too
  --config <file>       Read the listing details from this file instead of relaycade.json
  --consent             The creator agrees to the Terms and confirms they may list the game

  relaycade.json holds the same details: title, genre, pitch, cover, creator, build, tech_stack,
  promo_links, threads, price_cents and id. Flags win. It cannot give consent.

Token
  Publishing acts for one creator. They make an agent token on their account page,
  ${home}/me/account, and give it as RELAYCADE_TOKEN or with "relaycade login"
  (typed without being shown, or read from stdin). Reading the charts and the contest needs no token.

Everywhere
  --json                Print one JSON object instead of text; a failure is {"error", "field"}
  --help, --version
  Exit codes: 0 done, 1 refused or failed, 2 wrong usage, 3 no working token.

For AI agents
  Ask the creator before publishing, and before changing a game that is already published.
  Pass --consent only after they agree to the Relaycade Terms (${home}/terms) and confirm they
  made the game or have permission to list it, including every asset and AI-generated part.
  Ask the creator for a price; never pick one. If a title is taken, ask them for another.
  Never vote, and never automate, buy or trade votes: that removes the votes and can disqualify the game.
  Pass on what the answer says, the contest note included. One game wins; never promise a prize.
  Credit sales have not opened yet, so a priced game plays free until they do.
  Guide: ${home}/agents   Policy for AI-made games: ${home}/ai-policy
`;

const flags = {
  help:{type:'boolean', short:'h'}, version:{type:'boolean', short:'v'}, json:{type:'boolean'},
  title:{type:'string'}, genre:{type:'string'}, pitch:{type:'string'}, cover:{type:'string'}, creator:{type:'string'}, 'tech-stack':{type:'string'},
  'promo-link':{type:'string', multiple:true}, threads:{type:'boolean'}, 'price-cents':{type:'string'}, id:{type:'string'}, 'replace-cover':{type:'boolean'},
  config:{type:'string'}, consent:{type:'boolean'}, sort:{type:'string'}, limit:{type:'string'},
};
// What relaycade.json may hold. Consent is not among them: only the creator gives it, on the command line.
const detailKeys = ['id', 'title', 'creator', 'genre', 'pitch', 'cover', 'build', 'tech_stack', 'promo_links', 'threads', 'price_cents'];
const usage = message => new Refusal(message, {exit:2});
const words = status => String(status ?? 'unknown').replaceAll('_', ' ');
const count = (n, one) => n + ' ' + one + (n === 1 ? '' : 's');
function whole(text, flag) {
  if (text === undefined) return undefined;
  if (!/^\d{1,9}$/.test(text)) throw usage(flag + ' takes a whole number.');
  return Number(text);
}

// Runs one command and gives back its exit code. Everything it reads and writes comes in here, so tests can stand in.
// wait: how long login waits, in milliseconds, for a token to arrive on stdin when there is no terminal.
export async function run(argv, {env = process.env, cwd = process.cwd(), stdin = process.stdin, stdout = process.stdout, stderr = process.stderr, wait = 15000} = {}) {
  const say = text => stdout.write(text + '\n'), json = argv.includes('--json');
  const terminal = !!(stdin.isTTY && stdout.isTTY);

  // One line typed at the terminal; nothing when input ends first. Input that ends right after a line closes the
  // reader before the line's promise settles, so the close waits a turn and the line wins.
  async function ask(prompt) {
    const lines = createInterface({input:stdin, output:stdout, terminal:false});
    try {
      return await new Promise(resolve => { lines.once('close', () => setImmediate(resolve, '')); lines.question(prompt).then(resolve, () => resolve('')); });
    } finally { lines.close(); }
  }
  // A token typed or pasted at the terminal, which is told not to show it: a token on screen ends up in recordings and
  // scrollback. Without its own echo the terminal sends each key as it is, so Enter, rubbing out and Ctrl-C are read
  // here. Ctrl-C and Ctrl-D give nothing.
  function hidden(prompt) {
    return new Promise(resolve => {
      let text = '';
      const raw = typeof stdin.setRawMode === 'function';
      const finish = value => { stdin.off('data', take); stdin.off('end', ended); if (raw) stdin.setRawMode(false); stdin.pause(); stdout.write('\n'); resolve(value); };
      const ended = () => finish(text);
      function take(chunk) {
        for (const key of String(chunk)) {
          if (key === '\r' || key === '\n') return finish(text);
          if (key === '\u0003' || key === '\u0004') return finish('');
          text = key === '\u007f' || key === '\b' ? text.slice(0, -1) : text + key;
        }
      }
      // Echo goes off before the prompt appears, so a token that arrives the moment it does is not shown either.
      if (raw) stdin.setRawMode(true);
      stdout.write(prompt);
      stdin.on('data', take);
      stdin.once('end', ended);
      stdin.resume();
    });
  }
  // The first line that arrives on stdin, or everything before it ends. An agent's shell often leaves stdin open and
  // silent, so this gives up after `wait` rather than hang.
  function piped() {
    return new Promise(resolve => {
      let text = '';
      const finish = () => { clearTimeout(timer); stdin.off('data', take); stdin.off('end', finish); stdin.pause(); resolve(text); };
      const take = chunk => { text += chunk; if (text.includes('\n')) finish(); };
      const timer = setTimeout(finish, wait);
      stdin.on('data', take);
      stdin.once('end', finish);
    });
  }
  const tokenHelp = base => 'Make an agent token on your Relaycade account page (' + base + '/me/account), then set it as RELAYCADE_TOKEN or run: relaycade login';
  async function signedIn(base) {
    const token = await findToken(env);
    if (!token) throw new Refusal('This needs an agent token. ' + tokenHelp(base), {exit:3});
    return client({token, base});
  }

  const commands = {
    async publish({values, positionals}) {
      if (positionals.length > 1) throw usage('publish takes one path: a build folder, a .zip or an .html file.');
      const config = await readConfig(cwd, values.config), details = {};
      for (const key of detailKeys) if (config[key] !== undefined) details[key] = config[key];
      const given = {title:values.title, creator:values.creator, genre:values.genre, pitch:values.pitch, cover:values.cover, 'tech_stack':values['tech-stack'],
        promo_links:values['promo-link'], threads:values.threads, price_cents:whole(values['price-cents'], '--price-cents'), id:values.id, build:positionals[0]};
      for (const [key, value] of Object.entries(given)) if (value !== undefined) details[key] = value;
      const api = await signedIn(baseURL(env));
      const confirm = async agreement => { say(agreement); return /^y(es)?$/i.test((await ask('Does the creator agree? [y/N] ')).trim()); };
      const result = await publish({api, cwd, details, consent:values.consent === true, replaceCover:values['replace-cover'] === true, confirm:terminal && !json ? confirm : undefined,
        say:json ? undefined : say});
      if (json) return say(JSON.stringify(result));
      const name = details.title ? '"' + String(details.title).trim() + '"' : 'the game';
      say(result.action === 'submitted' ? 'Submitted ' + name + ' to Relaycade for review.' : 'Updated ' + name + ' on Relaycade.');
      say('Page:   ' + result.page);
      say('Review: ' + words(result.status));
      say('Id:     ' + result.id);
      for (const line of [result.message, result.contest?.message, ...result.notes]) if (line) say(line);
    },

    async status({positionals}) {
      if (positionals.length > 1) throw usage('status takes one game id, or none for all your games.');
      const api = await signedIn(baseURL(env));
      const review = game => words(game.review?.status) + (game.review?.update_waiting ? ', and a change is waiting for review' : '');
      if (positionals[0]) {
        const game = await api.tool('check_review_status', {id:positionals[0]});
        if (json) return say(JSON.stringify(game));
        say(game.title ?? game.id);
        say('Review: ' + review(game));
        for (const line of [game.review?.explanation, game.review?.note && 'Reviewer’s note: ' + game.review.note, game.review?.update_note && 'Note on the change: ' + game.review.update_note]) if (line) say(line);
        if (game.page) say('Page:   ' + game.page);
        return say('Id:     ' + game.id);
      }
      const answer = await api.tool('check_review_status');
      if (json) return say(JSON.stringify(answer));
      if (!answer.games?.length) return say('You have no games on Relaycade yet. Publish one with: relaycade publish');
      for (const game of answer.games) {
        say(game.title + ': ' + review(game));
        if (game.review?.note) say('  Reviewer’s note: ' + game.review.note);
        if (game.page) say('  ' + game.page);
        say('  Id: ' + game.id);
      }
    },

    async charts({values, positionals}) {
      if (positionals.length) throw usage('charts takes no arguments, only --sort and --limit.');
      if (values.sort !== undefined && !['week', 'all', 'new'].includes(values.sort)) throw usage('--sort is week, all or new.');
      const limit = whole(values.limit, '--limit');
      const charts = await client({base:baseURL(env)}).tool('get_charts', {...(values.sort ? {sort:values.sort} : {}), ...(limit !== undefined ? {limit} : {})});
      if (json) return say(JSON.stringify(charts));
      if (charts.about) say(charts.about);
      for (const game of charts.games ?? []) {
        say((game.rank ? game.rank + '. ' : '') + game.title + ' by ' + game.creator + ', ' + count(game.votes ?? 0, 'vote'));
        say('   ' + game.page);
      }
      if (!charts.games?.length) say('No games on this chart yet.');
    },

    async contest({positionals}) {
      if (positionals.length) throw usage('contest takes no arguments.');
      const contest = await client({base:baseURL(env)}).tool('get_contest');
      if (json) return say(JSON.stringify(contest));
      for (const line of [contest.name, contest.summary, contest.prize?.about, contest.who_can_win, contest.how_to_enter, contest.voting]) if (line) say(line);
      const top = (contest.standings ?? []).slice(0, 5);
      if (top.length) say('Standings:');
      for (const game of top) say('  ' + (game.rank ? game.rank + '. ' : '') + game.title + ' by ' + game.creator + ', ' + count(game.votes ?? 0, 'vote'));
      if (contest.page) say('Page:  ' + contest.page);
      if (contest.rules) say('Rules: ' + contest.rules);
    },

    async login({positionals}) {
      if (positionals.length) throw usage('login takes no arguments. It reads the token from the terminal or from stdin.');
      const base = baseURL(env);
      if (terminal) say('Make an agent token on your Relaycade account page: ' + base + '/me/account');
      const typed = terminal ? await hidden('Paste the agent token (it is not shown): ') : await piped();
      if (!typed.trim()) throw new Refusal('No token arrived. Type it at a terminal, pipe it in (relaycade login < token.txt), or skip login and set RELAYCADE_TOKEN. ' + tokenHelp(base), {exit:3});
      const token = checkToken(typed), {games = []} = await client({token, base}).tool('check_review_status');
      const file = await saveToken(token, env);
      if (json) return say(JSON.stringify({saved:true, file, games:games.length}));
      say('Saved. This computer can now publish to Relaycade for this creator, who has ' + count(games.length, 'game') + ' there.');
      say('The token is kept in ' + file + '. "relaycade logout" forgets it.');
    },

    async logout({positionals}) {
      if (positionals.length) throw usage('logout takes no arguments.');
      const forgot = await forgetToken(env);
      if (json) return say(JSON.stringify({forgot}));
      say(forgot ? 'Forgot the saved token.' : 'There was no saved token.');
    },
  };

  try {
    let parsed;
    try { parsed = parseArgs({args:argv, options:flags, allowPositionals:true, strict:true}); }
    catch (error) { throw usage(String(error.message).split('. ')[0].replace(/\.$/, '') + '.'); }
    const {values, positionals:[name, ...positionals]} = parsed;
    if (values.version) return say(version), 0;
    if (values.help || name === undefined || name === 'help') return stdout.write(help), 0;
    if (!Object.hasOwn(commands, name)) throw usage('There is no "' + name + '" command.');
    await commands[name]({values, positionals});
    return 0;
  } catch (error) {
    const refusal = error instanceof Refusal ? error : new Refusal('Something went wrong: ' + (error?.message ?? error));
    stderr.write(refusal.message + (refusal.exit === 2 ? '\nRun relaycade --help for usage.' : '') + '\n');
    if (json) say(JSON.stringify({error:refusal.message, ...(refusal.field ? {field:refusal.field} : {})}));
    return refusal.exit;
  }
}
