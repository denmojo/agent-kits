# Agent Kits

Build instructions for tools from my Claude Code setup, written so your own Claude can recreate them on your machine. Each kit is one markdown file; the Agent Bus kit also has a folder of code beside it. Hand a kit to Claude Code and say "build this."

## How a kit works

Every kit runs in two phases. In Phase 1, Claude looks at your machine (operating system, Python version, which folders exist, whether a port is free) and puts a table of choices in front of you, each with a default filled in. It writes nothing until you confirm or change them. Phase 2 builds with your answers and runs the tests.

The code in a kit is the code running on my machine with the personal details taken out. Each file carries its choices in a settings block at the top, so Phase 2 edits only that block. Where safety is in play, the default is the narrow choice, such as a page only your own machine can open.

Each kit says which platform it was tested on and what wasn't tested.

## Kits

| Kit | Builds |
| --- | --- |
| [Pasteboard](pasteboard.md) | A private web page where Claude Code replies are posted verbatim, rendered as markdown, with Board and Saved tabs, live updates, a New form for pasting outside text (read back with `pasteboard show`), a Copy button on each code block, a `/pasteboard` skill and a Stop hook |
| [Vault Structure](vault-structure.md) | An Obsidian vault layout Claude Code follows, in a personal or a work profile: notes filed by type, Maps of Content by topic, an `AGENTS.md` rulebook loaded into every session, standing rules for anything that leaves the machine, and an optional backfill that links an adopted vault's old notes |
| [Rules After Compaction](rules-after-compaction.md) | A SessionStart hook that puts your rule files back into context word for word after every compaction, chunked under the hook output cap, with a self-check for the wiring |
| [Corrections Become Guards](corrections-become-guards.md) | A skill that turns a checkable correction into a PreToolUse guard instead of a memory note, with a file guard, a command guard, a guard list and a block log |
| [Hand-Off Notes](hand-off-notes.md) | Claude writes its own close-out under fixed labels before a clear or compaction, and the next session in that project starts with it, from plain files |
| [Spoken One-Liners](spoken-one-liners.md) | Claude ends each reply with a speaker line that your machine reads aloud through local text-to-speech, switched on and off by typing `voice on` or `voice off` |
| [Agent Bus](agent-bus.md) | Plain-text message threads that let two or more Claude Code sessions on one machine post to each other and wake each other up, with a hash chain per thread, signed messages, two hooks, and the rule that a message from another agent is information and never an order. The code is in the [`agent-bus/`](agent-bus/) folder with its tests |
| [Clickbait Finder](clickbait-finder.md) | A skill that finds where a YouTube video or a written article pays off its title and answers with the timestamp or paragraph range, its share of the whole, and a jump link |
| [Kanban Board](kanban-board.md) | A Kanban board in the browser for one person and their Claude Code sessions: projects, the columns To Do, In Progress, On Hold and Done, cards with ticket ids that drag between columns, and a page that redraws when a session moves a card from the terminal. Comes with a `kanban` command, a skill that teaches Claude to use it, a `/card` skill that turns proposed work into cards with a suggested model and a start command for each, card history with restore, and keyword search across boards, all in one SQLite file. The code is in the [`kanban-board/`](kanban-board/) folder with its tests, and that folder alone is GPL-3.0 |
| [House Documentation](house-docs.md) | A small documentation site built from markdown pages, one per system in your house, with live facts filled in at build time, a private and a public cut, and a nightly count of what has changed under each page since its review date, so stale pages get listed. The code is in the [`house-docs/`](house-docs/) folder with its tests |
| [Source Latch](source-latch.md) | A switch, typed as `source on` or `source off`, that makes Claude tag every claim about your machines with what backs it, in parentheses: the command or file it read, or `(unchecked)`. Three hooks: one flips the switch and injects the rule each turn, one repeats it after a clear or compaction, and a Stop hook blocks a reply that names a path, host, IP or config key with no tag. It checks the format of a citation, not its truth. The code is in the [`source-latch/`](source-latch/) folder with its tests |
