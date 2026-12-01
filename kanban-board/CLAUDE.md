# CLAUDE.md

Guidance for Claude Code when changing the board's code in this folder. Using the board is covered by `skills/kanban-cli/SKILL.md`.

## Commands

From this folder:

- `npm run dev` starts the client (port 5173) and the server (port 3001) together, both watching for changes.
- `npm run build` builds the three workspaces in order: client, server, cli.
- `npm start` runs the built server, which also serves the built board from `client/dist` on the API's port. A client change reaches that board only after `npm run build -w client`.
- `npx vitest run` runs the tests (145). Store tests build a `:memory:` database each. CLI tests check argument routing against a dead port and never reach a live server.

## Architecture

Three npm workspaces, `client/`, `server/` and `cli/`, all ES modules in strict TypeScript.

`server/src/store.ts` is the whole data layer: one class over `node:sqlite`, with the schema at the top of the file. Routes in `server/src/routes/` are thin and sit under `/api/projects/:projectId/...`, plus `/api/search` and `/api/events`. Every mutation goes through one wrapper in the store that runs the transaction, publishes a change on the in-process bus (`bus.ts`) and schedules the JSON export. `/api/events` forwards those changes to browsers as server-sent events.

`client/src/` is a React single-page app with hash routing: the projects list and one board. `useBoard` holds board state and `lib/api.ts` wraps fetch. A card move updates the page first and reconciles with the server's answer.

`cli/src/` is a Commander program that calls the API. It reads `KANBAN_API_URL`.

## Rules the code depends on

Types are written out three times, once per workspace. A new field on a card or a project has to be added in `server/src/types.ts`, `client/src/lib/api.ts` and `cli/src/types.ts`.

Adding an event type takes a change to `EVENT_TYPES` and nothing else. The events table carries a CHECK built from that list, and `ensureEventTypesCurrent()` rebuilds the table on start when the stored constraint is missing a type.

The search index is an external-content FTS5 table kept current by triggers. `count(*)` on it reads through to `cards`, which makes it useless for telling whether the index was ever built. The store stamps `meta.fts_built` and rebuilds once behind that marker.

Ready is read by position: the pool is the first column and closed is the last. Matching on the titles "To Do" and "Done" would empty the frontier the day someone renames a column.

`transferCard` moves a card to another board by updating its row. Deleting and recreating it would lose the GUID, the history and the search entry.

Nothing under `server/data/` is tracked. Board contents never belong in a commit.

After changing a CLI command, update `skills/kanban-cli/SKILL.md` and copy it over the installed skill.
