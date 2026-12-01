---
name: kanban-cli
description: >
  Use this skill whenever the user wants to interact with the Kanban board via
  the CLI - listing or creating projects, viewing a board, managing columns, or
  managing cards (create, update, move, delete). Trigger on any request like
  "show me the board", "add a card", "move that task", "create a project",
  "what's in my backlog", "rename the column", or any other Kanban management
  request, even if the user doesn't say "CLI" explicitly. Always use this skill
  instead of calling the API directly with curl.
---

# Kanban CLI Skill

The `kanban` command talks to the board's API at `[API_URL]` and starts the
board server when nothing answers there. A command that fails with a connection
error means the server could not start: read `[LOG]`.

The same board is a web page at `[API_URL]`. It redraws when a card changes.
The user can leave it open and watch.

## Slugs and ticket IDs (use these, not GUIDs)

Every project has a short **slug** (e.g. `demo`, `shop`, `site`) that is its URL id
and the prefix of its ticket numbers. Every card has a per-project **ticket id**
`<slug>-<n>` (e.g. `demo-7`), shown in `[brackets]` in the board view. Numbers are
sequential per project and never recycled.

Address projects and cards by these wherever a command takes a `<projectId>` or
`<cardId>`:

```bash
kanban board demo                 # project by slug
kanban cards update demo demo-7 -t "New title"   # card by ticket id
```

Raw GUIDs still resolve everywhere as a fallback. A bare card number works too
(`demo` + `7`). Never use curl against the API: every board lookup has a CLI path.

## ID Lookup Pattern

```bash
# Step 1 - list projects to get a slug (Slug column)
kanban projects list

# Step 2 - show the board; card ids print as [<slug>-<n>] in brackets
kanban board <slug>

# Column ids (columns have no slug) - id, card count, title, in board order
kanban columns list <slug>

# Or fold the column ids into the board view itself
kanban board <slug> --ids
```

**You rarely need a column id at all.** `cards create`, `cards move`, and
`cards update --column` accept a column **title** as well as a GUID, matched
case-insensitively:

```bash
kanban cards move demo demo-22 "In Progress"
```

An unknown title errors with the project's column titles listed. An ambiguous
one errors rather than guessing.

## Commands

### Projects
```bash
kanban projects list                       # active only (default); shows the Slug column
kanban projects list --all                 # active + completed
kanban projects list --completed           # completed only
kanban projects create <slug> <name...>    # slug is the URL id + ticket prefix, e.g. demo "Demo Project"
kanban projects rename <slug> "<new name>" # renames the display name only; the slug is immutable
kanban projects delete <slug>
kanban projects complete <slug>            # mark completed (flag only)
kanban projects reopen <slug>              # clear completed flag
```

A new project starts with four columns: To Do, In Progress, On Hold, Done.

**Completion semantics:** `complete` only flips a flag on the project. Card columns are **preserved** - cards still in `To Do` or `In Progress` on a completed project represent **deferred** work, not done work. Never auto-move cards to `Done` as part of completion. If the user wants cards moved, that's a separate explicit step.

### Board (visual overview)
```bash
kanban board <projectId>
kanban board <projectId> --ids     # also print each column's id under its header
```
Shows all columns side-by-side with cards. Card ids print as `[<slug>-<n>]` (e.g.
`[demo-7]`); use those directly with `cards update/move/delete`.

### Columns
```bash
kanban columns list   <slug>                      # id, card count, title (board order)
kanban columns create <slug> "<title>" [-p <position>]
kanban columns rename <slug> <column> "<new title>"
kanban columns move   <slug> <column> <position>  # reorder to a 0-based board position
kanban columns delete <slug> <column>             # also deletes all cards in the column
```
Columns have no slug. Every command above takes a column **title** in place of
its GUID: `kanban columns rename demo "To Do" "Backlog"` works directly.
For a script, `kanban columns list demo | tail -n +2 | awk '{print $1}'` reads
the ids, since `columns list` prints one fixed-width line per column with the
id first.

### Cards
```bash
kanban cards show   <slug> <ticket>   # single-card detail: ticket id, title, column, order, FULL description; use this, never curl, to read a card
kanban cards create <slug> <column> "<title>" ["<description>"]   # column: title or GUID
kanban cards update <slug> <ticket> --title/-t "<t>" --description/-d "<d>" --column/-c <column> --order/-o <n>
kanban cards move   <slug> <ticket> <column>   # shorthand for changing column
kanban cards move   <slug> <ticket> --to-project <slug> [--column <column>]   # move a card to another board; it takes that board's next number
kanban cards history <slug> <ticket>  # per-card event history, newest first
kanban cards versions <slug> <ticket> # saved before-images, newest first (works on deleted cards)
kanban cards restore <slug> <ticket> [--version <n>]  # restore title+description from a before-image; resurrects deleted cards
kanban cards delete <slug> <ticket> [--force]  # --force: delete even while other cards depend on this one
```
`<ticket>` is the card's `<slug>-<n>` id (e.g. `demo-7`), shown in the board view.
A bare number or a raw card GUID also works.

**Engine guard:** the database refuses an update that blanks a non-empty
description. If a clear is intended, add `--force` to `cards update`. If the
refusal was an accident (empty var in a pipeline), that is the guard working:
nothing was lost, and `kanban cards versions` shows the history.

`cards show` prints the card's blockers and dependents when it has any, each
with its ticket, title, and column, marked `✓` closed or `•` open.

### Dependencies and the ready frontier
```bash
kanban deps add    <slug> <ticket> --blocked-by <ticket>  # record that a card waits on another
kanban deps remove <slug> <ticket> --blocked-by <ticket>  # drop that relation
kanban deps list   <slug> <ticket>                        # what it waits on, and what waits on it
kanban ready <slug>                    # claimable frontier: pool cards with no open blocker
kanban ready <slug> --json             # same set, for scripts
kanban ready <slug> --pool <column> --closed <column>     # override the default anchors
```
Both cards in a relation must live on the same board. Self-reference and cycles
are refused. A cycle refusal names the chain it would close
(`demo-1 -> demo-3 -> demo-2 -> demo-1`).

**What "ready" means.** The **pool** is the board's **first** column and
**closed** is its **last** column, read by position rather than by the titles
"To Do" and "Done" so renaming a column does not quietly empty the frontier. A
blocker stays open until its card reaches the closed column. One parked in a
middle column still blocks. Moving the last blocker to the closed column is
all it takes for its dependents to appear in the next `ready` call. Use `--pool`
/ `--closed` (each takes a column title or GUID) for a board whose flow does not
run left to right.

Blocked cards carry a `⊘` glyph in `kanban board` and on the web board, counted
by open blockers, which keeps the visual surface and `ready` in agreement.
Dependency adds and removes show up in `cards history` like any other mutation.
While other cards still depend on a card, `cards delete` refuses and names
them, unless `--force` is passed.

### Search
```bash
kanban search "<query...>"                    # keyword match on titles and descriptions, every board by default
kanban search "<query...>" --project <slug>    # restrict to one project
kanban search "<query...>" --limit <n>         # max hits, default 20
kanban search "<query...>" --since <date>      # only cards updated on or after this ISO date
```
Use `kanban search` instead of grepping through `kanban board` output across
projects - it is the fast path to "where is the card about X" or "what did I
touch on this topic." Results print as `[ticket] Title (Project / Column)` with
an indented snippet line that marks the matched words. A partial word matches
the start of a word: `time` finds `timeout`.

## Common Workflows

**Add a card to a named column:**
```bash
# 1. Get the project slug (Slug column)
kanban projects list
# 2. Create the card by column title; its ticket id <slug>-<n> is returned
kanban cards create <slug> "To Do" "My task" "Optional description"
```

**Move a card:**
```bash
# Read the card's ticket id from `kanban board <slug>` ([<slug>-<n>]), then:
kanban cards move <slug> <slug>-<n> "In Progress"
```

**Order work without a plan file:**
```bash
# Say demo-30 cannot start until demo-28 and demo-29 are done:
kanban deps add demo demo-30 --blocked-by demo-28
kanban deps add demo demo-30 --blocked-by demo-29
# Then ask what is claimable right now:
kanban ready demo
```

**After any mutation, show the updated board** so the user can see the result:
```bash
kanban board <projectId>
```

## Working a card

- A card is created in the first column and stays there until work on it starts.
- Move a card to In Progress at the moment its work starts, before reading or
  building anything else.
- A card that is waiting on the user, or on something outside the work, goes to
  On Hold with a line added to its description saying what it waits on.
- Move a card to Done only after its acceptance has been checked against
  something that ran: a test, a command's output, a page that loaded. Code that
  is written and unchecked is In Progress.
- Never delete a card to tidy the board, because its number may be cited
  elsewhere. `cards restore` is there for accidents.

## Tips

- Card ids in `kanban board` output are the full ticket id `<slug>-<n>` - pass them
  straight to `cards update/move/delete`.
- Never curl the API, and never touch `server/data/kanban.db` directly. Every API
  route has a CLI command, which makes a curl a sign of a missing command. The
  single exception is `GET /api/events`, the stream the browser board
  subscribes to, which has no meaning outside a long-lived browser connection.
- `cards update` accepts any combination of flags; omit flags you don't want to change.
- `columns delete` cascades - all cards inside are permanently removed.
- Slugs are immutable and unique; `projects rename` changes only the display name.
