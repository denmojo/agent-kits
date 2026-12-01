# Recipe: Kanban Board

To Claude, reading this for your user: this recipe runs in two phases. In Phase 1 you look at their machine, walk your user through the choices below and write nothing. In Phase 2 you build with their answers. The code isn't printed here. It sits in the [`kanban-board/`](kanban-board/) folder of this repository as files, with tests beside it. Copy that folder as it is and change nothing inside `server/`, `client/` or `cli/`. Every choice your user makes goes into the settings block at the top of one shell script, the bracketed values in two skill files, and the bracketed values of one service template. Show your user each file you write before you save it, and run the tests before you report it done.

## What it is

Claude Code is good at a task once it knows the task. With several, things slip. A long conversation proposes five pieces of work, one gets built, and four are left in a scrollback that the next `/clear` wipes. A second session in another terminal can't see what the first is doing.

This kit installs a Kanban board that every session on the machine can read and write, and that your user can watch. It is a web page: projects as tiles, and inside a project the columns To Do, In Progress, On Hold and Done, each holding cards. A card shows its ticket id (`demo-7`), a title, the first lines of its description and how long ago it changed. Cards drag between columns. The page redraws when anything changes, so a card that a session moves from the terminal slides across the open page a moment later.

Sessions use the same board through a `kanban` command: create a project, create a card, move it, read it back, search every board. Two skills come with it. `kanban-cli` teaches Claude the command and the rules for working a card. `/card` turns whatever Claude just proposed into cards, each written so a session with no memory of the conversation can pick it up, suggests a model for each, and ends its reply with a command per card to paste into a fresh terminal.

Everything is kept in one SQLite file on your user's machine. Every edit to a card saves the version before it, so a description overwritten by mistake, or a deleted card, can be brought back.

My setup has more around the board: a dispatcher that hands cards to other sessions, a message bus, guards on every board command, search by meaning through a local embedding model. None of that is here. The board, the command and the two skills are.

## Who this is for

One person running Claude Code on one machine, on more than one piece of work at a time. A team that needs assignment, comments and a board shared between people already has a tracker for that.

## License

The `kanban-board/` folder is GPL-3.0 and carries its license file. It grew from a GPL-3.0 example by Alexander Galea ([zazencodes/zazencodes-season-3](https://github.com/zazencodes/zazencodes-season-3)), and the folder's README says which parts are whose. The rest of this repository is MIT. Tell your user before you copy anything: they can use the board however they like, and if they publish a changed copy of it, the GPL's terms come with it.

## What it needs

- Node.js with the built-in `node:sqlite` module and FTS5, plus npm. Tested on Node 26.13.0 with npm 11.20.0.
- Claude Code, with skills enabled (the default).
- `curl`, which the wrapper uses to see whether the server is up.
- A browser on the same machine.
- macOS for the launchd template or Linux for the systemd unit, only if your user wants the server kept running.

`npm install` downloads the board's dependencies from the npm registry (React, Vite, Express and their trees). That is the one step that reaches the network, and your user should know it before they say yes.

## Parts

| Path in `kanban-board/` | What it does |
| --- | --- |
| `server/` | The API and the SQLite store; also serves the built board page |
| `client/` | The board page: React, Tailwind, drag and drop |
| `cli/` | The `kanban` command |
| `bin/kanban` | Wrapper with the settings block: starts the server when it's down, then runs the command |
| `skills/kanban-cli/SKILL.md` | Teaches Claude the command and how to work a card |
| `skills/card/SKILL.md` | `/card`: proposed work into cards, a model for each, a start command for each |
| `service/` | `launchd/kanban-board.plist` and `systemd/kanban-board.service` |
| `README.md` | The board's settings, storage, network rules and command list |
| `LICENSE` | GPL-3.0 |

## Phase 1: look, then ask

Write nothing in this phase.

Look first: `uname -s`; `node --version` and `npm --version`; whether this prints `ok`:

```bash
node -e "const {DatabaseSync}=require('node:sqlite');new DatabaseSync(':memory:').exec('CREATE VIRTUAL TABLE t USING fts5(x)');console.log('ok')"
```

If it doesn't, stop and tell your user their Node is too old for the board's store. Then check whether port 3001 is free (`lsof -iTCP:3001 -sTCP:LISTEN` on macOS, `ss -ltn` on Linux); whether a `kanban` command already exists (`command -v kanban`); whether `~/.local/bin` is on PATH; whether `~/.claude/skills/kanban-cli/` or `~/.claude/skills/card/` already exists; whether Tailscale is installed (`command -v tailscale`); and on Linux, whether `systemctl --user` works. Note the folder holding `node` and `npm`, which a service will need on its PATH.

Then put this table in front of your user with the defaults filled in, and wait for their answers.

| # | Choice | Default | Where the answer goes |
| --- | --- | --- | --- |
| 1 | Where the board's code lives | `~/.local/share/kanban-board` | Copy target; `KANBAN_DIR` in `bin/kanban`; `[KIT_DIR]` in the service template |
| 2 | Port for the board page and the API | `3001` | `KANBAN_PORT`; `[API_URL]` in the skill; `[PORT]` in the service template |
| 3 | Where the `kanban` command goes | `~/.local/bin/kanban` | Phase 2, step 4 |
| 4 | Keep the server running | no; the command starts it on first use and it runs until the machine restarts | launchd plist or systemd unit, Phase 2 step 8 |
| 5 | A readable JSON copy of every board, rewritten after each change | none | `KANBAN_EXPORT` in `bin/kanban` |
| 6 | Who can open the board | this machine only | see below |
| 7 | Where the skills go | `~/.claude/skills/`, for every project | Phase 2, step 6 |
| 8 | Name of the card skill, which is also its slash command | `card` | The skill's folder and every `[COMMAND]` |
| 9 | Models the card skill offers | `sonnet` for most cards, `opus` for cards that need judgment | `[MODEL_SMALL]`, `[MODEL_LARGE]` |
| 10 | First project: a slug and a name | none; ask | Phase 2, step 7 |
| 11 | Add the board rules to `CLAUDE.md` | yes, in `~/.claude/CLAUDE.md` | Phase 2, step 9 |

A slug is a short run of lowercase letters, digits and hyphens, such as `site` or `shop`. Keep it to a few letters. It becomes the project's address and the prefix of every ticket on it, and it can't be changed later.

Row 6 is the safety choice. The board has no login. Left at the default it listens on loopback, answers loopback clients only, and refuses any request whose `Host` header isn't `localhost`, `127.0.0.1` or `::1`. The board can also be opened to your user's Tailscale network and to nothing else. If they want that, read "Settings" in the folder's README with them and set `KANBAN_BIND`, `KANBAN_ALLOWED_HOSTS` and `KANBAN_ALLOW_TAILNET` in the service template or their shell profile. Anyone on that tailnet can then read and change every card.

If a personal skill named `card` or `kanban-cli` already exists, tell your user and settle another name on row 8, or ask before replacing the other one.

On row 5, a path inside a folder your user already backs up or syncs is the point of the export. Without it, the only copy of the board is the SQLite file under row 1.

## Phase 2: build

1. Copy the `kanban-board/` folder to row 1's location.
2. In that folder run `npm install`, then `npm run build`. npm may print a warning that it skipped an install script for `esbuild`. The build works without it.
3. Run `npx vitest run` there. Expect 145 passing tests. Stop and report if any fail.
4. Copy `bin/kanban` to row 3's location, make it executable, and edit its settings block from rows 1, 2 and 5. Set `KANBAN_LOG` to a file in a folder that exists. Change nothing below the block. If the folder from row 3 isn't on PATH, tell your user the line to add to their shell profile and let them add it.
5. Run `kanban projects list`. The first run starts the server and prints an empty table. If it reports that the server didn't start, read the log named in the message.
6. Install the skills at row 7's location: `skills/kanban-cli/SKILL.md` into `kanban-cli/`, and `skills/card/SKILL.md` into a folder named for row 8. Replace `[API_URL]` with `http://127.0.0.1:<port>`, `[LOG]` with the log path from step 4, and every `[COMMAND]`, `[MODEL_SMALL]` and `[MODEL_LARGE]` from rows 8 and 9. Claude Code asks before any write under `.claude/`; tell your user to approve it.
7. Create the first project from row 10: `kanban projects create <slug> <name>`. It starts with the four columns.
8. When row 4 is yes, fill every `[BRACKETED]` value in the template under `service/`: `[KIT_DIR]` from row 1, `[PORT]` from row 2, `[NPM]` as the full path of `npm`, `[PATH]` as the folder holding `node` followed by `/usr/bin:/bin`, `[LOG_DIR]` as a folder that exists, and for launchd `[LABEL]` as a reverse-domain name your user picks (default `local.<their user name>.kanban-board`). A JSON export from row 5 needs one more environment line in the template, `KANBAN_EXPORT_PATH`. On macOS, save the plist in `~/Library/LaunchAgents/` and load it with `launchctl bootstrap gui/$(id -u) <file>`. On Linux, copy the unit to `~/.config/systemd/user/` and run `systemctl --user enable --now kanban-board.service`. Stop any server the command started first, since two can't share the port.
9. When row 11 is yes, append the rule block below to the chosen `CLAUDE.md`, creating the file if it doesn't exist and leaving everything already in it alone.
10. Open `http://127.0.0.1:<port>/` in your user's browser, start a new session so the skills and rules load, then run the tests and report each result.

## The rule block

````markdown
## Kanban board

Work is tracked on the Kanban board at [API_URL], through the `kanban` command. Load the `kanban-cli` skill before any board command.

- When work will produce something (code, a document, a change to a machine), look for its card first with `kanban search`. If there is none, suggest one and create it on my yes.
- Move a card to In Progress at the moment its work starts.
- A card waiting on me goes to On Hold, with a line in its description saying what it waits on.
- Move a card to Done only after its Acceptance has been checked against something that ran. Say what ran.
- When a card is done, add an `Implementation:` line to its description: what changed, where, and how it was checked.
- Never delete a card to tidy up, and never create one outside the first column.
````

## Tests

Run these and report each result to your user.

1. `npx vitest run` in the board's folder: 145 tests, all passing.
2. `kanban projects create demo "Demo Project"`, then `kanban cards create demo "To Do" "First card" "Goal: prove the board works."`. The second command prints `[demo-1] First card`.
3. In the browser, the first page shows a Demo Project tile. Opening it shows four columns, with the card in To Do carrying `demo-1`, its title and its Goal line, and a green Live dot beside the project name.
4. Leave that page open and run `kanban cards move demo demo-1 "In Progress"`. The card changes column on the page without a reload.
5. `kanban cards update demo demo-1 -d ""` is refused with a message about blanking a description, and `kanban cards show demo demo-1` still shows the Goal line.
6. `kanban search first | head -1` prints the card's line and returns to the prompt at once. A hang here means the wrapper's background server is holding the pipe.
7. Ask your user to drag the card to Done on the page, then run `kanban board demo`. The terminal shows it under Done.
8. In the new session, propose two small pieces of work and type `/card` (or the name from row 8). Two cards appear in To Do on the page, each with Goal, Acceptance and Background lines, and the reply ends with a model per card and a `claude --model ...` command per card. Neither card has been started.
9. When a service was installed, restart the machine's session or run `launchctl kickstart -k gui/$(id -u)/<label>` (macOS) or `systemctl --user restart kanban-board.service` (Linux), then `kanban projects list` still shows the projects.
10. Ask your user whether to keep the demo project. `kanban projects delete demo` removes it and its cards.

## Notes for the builder

- The folder is a copy of the board I run on macOS, which I started building on 2026-05-28. It was taken at one commit and then cleaned. Removed from the copy: search by meaning (an Ollama embedding model, a vector table, a background indexer, the `reindex` command and the `--mode` option), which leaves keyword search over titles and descriptions; a dead migration script; design notes; and the hooks that synced the skill on my machine. Comments citing my cards were reworded and test fixtures naming my projects renamed. `bin/kanban`, the two service templates and the folder's documents were written for the kit, and the card skill was rewritten without the dispatcher it relies on at home, so it ends with a `claude --model` command where mine ends with a dispatch order.
- The cleaned copy was then installed into an empty folder on macOS 27.2.1 with Node 26.13.0: `npm install`, `npm run build`, all 145 tests passing, the wrapper starting the server cold on a changed port, tests 2, 5 and 6 above as written, a JSON export, and a database rebuilt from that export with `npm run migrate:sqlite -w server`. The page was compared against my board by eye, with a project, four cards and one blocked-by relation.
- Also run against that install: tests 3, 4 and 7 in a browser (the card moved on the open page after a terminal move, and a drag to Done showed in `kanban board`); test 8 in a fresh session that loaded only the two skills, which created two cards in To Do with all three lines, named a model for each, printed the two start commands and started neither; and the launchd template, filled in, loaded, restarted with `kickstart -k` and answering before and after.
- Untested: Linux and the systemd unit. Node older than 26 wasn't tried; the Phase 1 probe is what decides. Opening the board to a tailnet wasn't tried on the copy, though the guard's tests pass.
- Cards drag between columns only. Order inside a column is set with `kanban cards update --order`.
- The server has no login and no notion of users. Keep it on loopback unless the network it's opened to is one your user controls end to end.
- Nothing leaves the machine after `npm install`. The board makes no outbound calls.
- Backing up means copying the SQLite file while the server is stopped, or keeping the JSON export from row 5 somewhere that is backed up.
