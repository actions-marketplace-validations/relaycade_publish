# relaycade

Publish a browser game to [Relaycade](https://relaycade.com), the free community arcade, with one command or one workflow step.

```sh
npx relaycade publish dist --title "Lantern Run" --genre Platformers \
  --pitch "Carry the lantern to the summit before the storm puts it out." \
  --cover cover.png --consent
```

```yaml
- uses: relaycade/publish@v1
  with:
    token: ${{ secrets.RELAYCADE_TOKEN }}
    path: dist
    title: Lantern Run
    genre: Platformers
    pitch: Carry the lantern to the summit before the storm puts it out.
    cover: cover.png
    consent: true
```

## What Relaycade is

Relaycade lists browser games made with any tool, AI tools included.

- Listing is free, and creators keep their rights.
- AI-made games are welcome. They follow the same rules as every other game: the creator must have the right to share every part of it.
- A person reviews every game before it is listed.
- Players vote for weekly and all-time charts.
- A game Relaycade hosts can win the cash prize in the Relaycade Game Contest. `npx relaycade contest` shows its dates, the prize, the standings and who can win, which is limited. One game wins.
- Creators 18 or older can charge per play. Credit sales have not opened yet, so a priced game plays free until they do.

## Publish from a terminal

1. The creator signs in at Relaycade and makes an agent token on their account page, https://relaycade.com/me/account.
2. Give the token as `RELAYCADE_TOKEN`, or save it once with `npx relaycade login`.
3. Run `npx relaycade publish` with the game and its listing details.

```text
$ npx relaycade publish dist --title "Lantern Run" --genre Platformers --pitch "…" --cover cover.png --consent
Sending 14 files from /home/moss/lantern-run/dist as a ZIP of 3.2 MB.
Submitted "Lantern Run" to Relaycade for review.
Page:   https://relaycade.com/g/lantern-run-1a2b3c4d
Review: waiting for review
Id:     lantern-run-1a2b3c4d
Submitted. A person checks every game before it is listed; until then only the creator can open its page.
To keep updating this game if it is renamed, give its id: "id": "lantern-run-1a2b3c4d" in relaycade.json, --id lantern-run-1a2b3c4d, or id: lantern-run-1a2b3c4d in the GitHub Action.
```

The first publish submits the game. Publishing again updates the game of yours with the same title, or the one `--id` names. A listed game keeps playing as it is until a person approves the change.

Node 20 or later is needed. The package has no dependencies.

### The game

`path` is one of:

- the folder your web build writes, with `index.html` at its top (the CLI makes the ZIP)
- a `.zip` of a web build, sent as it is
- one self-contained `.html` file, saved as UTF-8, 15 MB or smaller

Left out, it is `build` in `relaycade.json`, and then the current folder.

Every file in a published folder is served to players, so name the folder the build writes, not the project. A folder nobody named that holds `package.json` is refused for that reason; `relaycade publish .` publishes it anyway. The first line the command prints says what it is sending.

A game runs in a sandbox at its own address and cannot load anything from other sites, so it must carry its own scripts, pictures and sounds. A build is at most 1,000 files, 200 MB as a ZIP and 500 MB unpacked.

From a folder, these are left out: files and folders whose names start with a dot (`.git`, `.env`), `node_modules`, `relaycade.json` and symbolic links.

### The listing

| Flag | `relaycade.json` | |
|---|---|---|
| `--title` | `title` | The game's title, 64 characters or fewer. Needed for the first publish. |
| `--genre` | `genre` | A Relaycade genre, such as `Platformers`. A wrong one is answered with the list. Needed for the first publish. |
| `--pitch` | `pitch` | One sentence on what players try to do, 200 characters or fewer. Needed for the first publish. |
| `--cover` | `cover` | A screenshot of the game: PNG, JPEG or WebP, 5 MB or smaller. Needed for the first publish. |
| `--creator` | `creator` | The public credit. The account's name when left out. |
| `--tech-stack` | `tech_stack` | How the game was made: tools, engines, frameworks, AI models. |
| `--promo-link` | `promo_links` | The creator's own links, up to 5. Repeat the flag, or give a list in the file. |
| `--threads` | `threads` | The game needs SharedArrayBuffer. |
| `--price-cents` | `price_cents` | The price per play in US cents, set at the first publish. Later, the creator changes it on their dashboard. |
| `--id` | `id` | The game to update, whatever its title. |
| `--replace-cover` | | Send the cover with an update too. An update otherwise leaves the cover alone. |
| `--config` | | Read the listing details from this file instead of `relaycade.json`. |
| `--consent` | | The creator agrees. See below. It cannot be set in a file. |

Flags win over the file. A `relaycade.json` beside the game keeps the command short:

```json
{
  "title": "Lantern Run",
  "genre": "Platformers",
  "pitch": "Carry the lantern to the summit before the storm puts it out.",
  "cover": "cover.png",
  "build": "dist",
  "tech_stack": "Phaser 3, TypeScript, Vite. Code with Claude Code."
}
```

After the first publish the CLI prints the game's id. Add it as `"id"` if the game may be renamed, so later publishes still find it. A title that only found the game is never sent on, so typing it with other capitals does not rename the listing; to rename a game, give its `id` and the new title.

### When an upload does not finish

A build goes up in parts of 50 MB. A part that fails is sent again twice, after short pauses. The last part is sent once, because Relaycade takes it once.

If the upload still cannot finish, Relaycade keeps the unfinished upload for a day or two. Until it clears, a first publish finds its title held, and an update finds a new file for the game refused. Publish again after that, or publish a new game under another title. `relaycade status` shows whether the game arrived after all.

### Consent

A first publish needs `--consent`. It says the creator agrees to the [Relaycade Terms](https://relaycade.com/terms) and confirms they made the game or have permission to list it, including every asset and AI-generated part. While the Relaycade Game Contest takes entries, a hosted game is also entered in it, and consent covers the [Contest Rules](https://relaycade.com/contest/rules) too.

Without the flag, the CLI asks at a terminal and stops anywhere else. Updates need no consent.

### Other commands

```text
relaycade status [id]   The review status of your games, or of one
relaycade charts        What players are voting for (--sort week|all|new, --limit <n>)
relaycade contest       The Relaycade Game Contest now: dates, prize, who can win, standings
relaycade login         Save an agent token on this computer (typed without being shown, or read from stdin)
relaycade logout        Forget it
```

`charts` and `contest` need no token. `--json` on any command prints one JSON object instead of text; a failure is `{"error", "field"}`. `--help` and `--version` do what they say.

Exit codes: 0 done, 1 refused or failed, 2 wrong usage, 3 no working token.

## Publish from GitHub Actions

Save the creator's agent token as a repository secret named `RELAYCADE_TOKEN`, then add a workflow:

```yaml
name: Publish to Relaycade
on:
  release:
    types: [published]
  workflow_dispatch:

jobs:
  publish:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      # If the game has a build step, run it here, for example:
      # - run: npm ci && npm run build
      - id: relaycade
        uses: relaycade/publish@v1
        with:
          token: ${{ secrets.RELAYCADE_TOKEN }}
          path: dist
          title: Lantern Run
          genre: Platformers
          pitch: Carry the lantern to the summit before the storm puts it out.
          cover: cover.png
          consent: true
      - run: echo "${{ steps.relaycade.outputs.action }} ${{ steps.relaycade.outputs.page }}"
```

Run it on a release or by hand, not on every commit. Each publish is a change that a person reviews, so a workflow that publishes every commit fills the review queue with builds nobody meant to release. A listed contest entry also cannot change its game file while the contest runs.

| Input | |
|---|---|
| `token` | The creator's agent token. Required. Pass a secret. |
| `path` | The build folder, a `.zip` or one `.html` file. Left out, it is `build` in `relaycade.json`, and then the repository's root, which is refused if it holds `package.json`: name the build folder, or `.` to publish the root as it is. |
| `title`, `genre`, `pitch`, `cover` | As above. Needed for the first publish. |
| `creator`, `tech-stack`, `threads`, `price-cents`, `id` | As above. |
| `promo-links` | The creator's own links, one per line. |
| `replace-cover` | `true` to send the cover with an update too. |
| `config` | A file of listing details to read instead of `relaycade.json`. Inputs win over it. |
| `consent` | `true` only if the creator agrees, as under Consent above. Needed for the first publish. |

| Output | |
|---|---|
| `id` | The game's id on Relaycade. |
| `page` | The game's page. |
| `status` | `waiting_for_review`, `listed` or `not_listed`. |
| `action` | `submitted` or `updated`. |

The step also writes a job summary with the page and the review status. After the first run, add the id it prints as `id:` so that a later change of `title:` renames the game instead of submitting a second one.

## For AI agents

- Ask the creator before publishing, and before changing a game that is already published.
- Pass `--consent`, or `consent: true`, only after the creator agrees to what is under Consent above.
- Ask the creator for a price; never pick one. Only the creator can confirm, on their account page, that they are 18 or older.
- If a title is taken, ask the creator for another; never pick one yourself.
- Never vote, and never automate, buy or trade votes. That removes the votes and can disqualify the game.
- Pass on what the answer says, the contest note included. One game wins; never promise a prize.

The same actions are offered as an MCP server at `https://relaycade.com/mcp`. The agent guide is at https://relaycade.com/agents and the policy for AI-made games at https://relaycade.com/ai-policy.

## License

MIT
