# Kanban Board

A Kanban board for one person and their Claude Code sessions on one machine. A web page shows the columns and cards and redraws when anything changes. A `kanban` command gives a session the same board from the terminal. Every project gets a short slug, and every card a ticket id made from it (`demo-7`).

This folder is the code behind the [Kanban Board kit](../kanban-board.md). The kit file tells Claude how to install it; this file documents the board itself.

## License and origin

GPL-3.0, the text is in [LICENSE](LICENSE). This folder is the one part of the Agent Kits repository under that license. Everything outside it is MIT.

The board began as the `claude-code-devtool-kanban-board` example in [zazencodes/zazencodes-season-3](https://github.com/zazencodes/zazencodes-season-3) by Alexander Galea, which is GPL-3.0: an Express server, a React board with drag and drop, projects, the dark theme and the first CLI. Slugs and ticket ids, the SQLite store, card history and restore, live updates, dependencies, search, cross-board moves and the network guards were added afterwards by Dennis M. Changes made for this kit are listed in the kit file under "Notes for the builder".

## What it needs

- Node.js with the built-in `node:sqlite` module and FTS5. Tested on Node 26.13.0. This one-liner prints `ok` when a Node has both:

  ```bash
  node -e "const {DatabaseSync}=require('node:sqlite');new DatabaseSync(':memory:').exec('CREATE VIRTUAL TABLE t USING fts5(x)');console.log('ok')"
  ```

- npm, which comes with Node.
- A browser on the same machine.

## Build and run

```bash
npm install
npm run build        # client, server and CLI
npm start            # board and API at http://127.0.0.1:3001
```

`bin/kanban` is a wrapper around the CLI that starts the server first when nothing answers on the port. Its settings block at the top holds the folder, the port, the log file and the export path.

For work on the board's code, `npm run dev` runs the server in watch mode and the Vite dev server on port 5173. Keep long-lived browser tabs on `npm start`: behind the Vite proxy, every closed tab leaves a stream open on the API.

## Parts

| Path | What it is |
| --- | --- |
| `server/` | Express API and the SQLite store (`server/data/kanban.db`); also serves the built board |
| `client/` | The board: React, Vite, Tailwind, shadcn/ui components, dnd-kit for drag and drop |
| `cli/` | The `kanban` command, built with Commander |
| `bin/kanban` | Wrapper that starts the server when it's down, then runs the CLI |
| `skills/kanban-cli/` | The skill that teaches Claude Code the CLI |
| `skills/card/` | The skill that turns proposed work into cards and suggests a model for each |
| `service/` | A launchd plist and a systemd unit that keep the server running |

## The board in the browser

The first page lists projects as tiles, sorted by last change, created date or name, with completed projects folded away under a Completed heading. A project opens to its columns. Cards drag from one column to another. Each card shows its ticket id, title, the first lines of its description and how long ago it changed. Clicking one opens it for editing with its history beside it. A card that waits on another carries a blocked mark with the count of open blockers.

Search opens from the Search box, matches words in titles and descriptions across every board, and jumps to the card.

A green Live dot beside the project name means the page is subscribed to changes. A card moved from the terminal shows up in the open page without a reload.

## Storage

The store is one SQLite file in WAL mode. CHECK constraints and foreign keys refuse invalid writes. A trigger refuses an update that blanks a non-empty description unless the caller forces it. Every change to a card saves the previous title and description into a history table, which is what `cards versions` and `cards restore` read, including for a deleted card. Events are append-only and outlive the project they belong to.

Search uses an FTS5 index over titles and descriptions, kept current by triggers.

With `KANBAN_EXPORT_PATH` set, the server also writes the whole database as one JSON file a moment after each change. That file is a readable backup and a restore source: `npm run migrate:sqlite -w server -- <export.json> <new.db>` builds a database from it and refuses to overwrite one that exists.

## Settings

All of them are environment variables read at server start.

| Variable | Default | What it does |
| --- | --- | --- |
| `PORT` | `3001` | Port for the board and the API |
| `KANBAN_DB_PATH` | `server/data/kanban.db` | The SQLite file |
| `KANBAN_EXPORT_PATH` | unset | JSON export path; unset means no export |
| `KANBAN_BIND` | `127.0.0.1,::1` | Addresses to listen on |
| `KANBAN_ALLOWED_HOSTS` | unset | Extra `Host` names to answer besides `localhost`, `127.0.0.1` and `::1` |
| `KANBAN_ALLOW_TAILNET` | unset | `1` also answers clients in the Tailscale address ranges |
| `KANBAN_CLIENT_DIST` | `client/dist` | Where the built board is read from |
| `KANBAN_API_URL` | `http://localhost:3001` | Read by the CLI: which server to talk to |

The board has no login. By default it listens on loopback only, answers only loopback clients, and refuses a request whose `Host` header names anything else, which stops a web page in the same browser from reaching it through a DNS trick. Reaching it from another device takes three settings together: the address in `KANBAN_BIND`, the name or address in `KANBAN_ALLOWED_HOSTS`, and `KANBAN_ALLOW_TAILNET=1`. Tailscale is the only network it can be opened to. A client on the ordinary home network gets a 403 whatever the settings say.

## CLI

```bash
kanban projects list | create <slug> <name...> | rename | delete | complete | reopen
kanban board <slug> [--ids]
kanban columns list | create | rename | move | delete
kanban cards show | create | update | move | history | versions | restore | delete
kanban deps add | remove | list        # blocked-by relations between cards on one board
kanban ready <slug>                    # first-column cards with no open blocker
kanban search <query...> [--project <slug>] [--limit <n>] [--since <date>]
```

`kanban <command> --help` prints the arguments for each. `skills/kanban-cli/SKILL.md` is the full reference, written for Claude and readable by anyone.

## Tests

```bash
npx vitest run
```

145 tests across the store, the search, the routes, the network guards and the CLI's argument routing. Store tests build an in-memory database each. CLI tests run against a dead port and never touch a live board.
