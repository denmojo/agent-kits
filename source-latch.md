# Recipe: Source Latch for Claude Code

To Claude, reading this for your user: this recipe runs in two phases. In Phase 1 you look at their machine, walk your user through the choices below and write nothing. In Phase 2 you build with their answers. The code sits in the [`source-latch/`](source-latch/) folder of this repository as three hook files, with tests beside them. Copy them as they are, change only the lines inside each file's Settings block, show your user each file before you save it, and run the tests before you report it done.

## What it is

Claude Code talks about the user's machine all day: where a config file lives, which port a service listens on, what a setting is set to. Some of those statements come from a file or a command Claude ran a minute ago. Others come from a guess that sounds just as sure. In the reply, the two look the same.

The source latch makes Claude say which is which. While it is on, every claim about the user's machines, config or accounts carries what backs it, in parentheses in the same sentence: `(ls)`, `(nginx.conf: no ssl block)`, `(README)`, or `(unchecked)` when nothing was read. Behaviour that holds for everyone is labelled `(general)`. A claim that would have passed as fact now arrives marked as a guess, and the user knows which ones to check.

The user switches it with a prompt. `source on` or `source off`, alone on a line or opening the prompt, flips a state file before Claude sees the message, so the switch never depends on the model remembering an instruction. While the latch is on, the rule is injected on every turn and again after a clear or compaction.

A Stop hook backs the rule. When a reply names a path, a host, an IP address or a config key and carries no tag in parentheses anywhere, the hook blocks it once and Claude resends it tagged.

## What it does not do

The latch enforces the citation format. It cannot check that a citation is true. A reply that says `(ls)` when no `ls` ran passes, and so does a wrong answer under a correct-looking tag. The Stop hook is a regex with no model call: it catches a reply that drops the tags entirely, and misses one untagged claim sitting beside tagged ones. What the user gains is a reply in which every unsupported claim has to be either labelled `(unchecked)` or dressed in a source the user can check. Read the tags; they are claims too.

## Who this is for

Someone who runs Claude Code against machines they run (servers, a home network, dotfiles) and has been burned by a confident answer about their setup that turned out to be recalled rather than read. For work that never touches the user's systems, the latch adds noise and nothing else.

## What it needs

- Claude Code, with hooks enabled (the default).
- `bash`, `python3` 3.8 or newer with the standard library only, and `jq` for the SessionStart hook.

## Parts

| File | Default location | Role |
| --- | --- | --- |
| `source-latch-prompt.sh` | `~/.claude/hooks/` | UserPromptSubmit hook: reads `source on` / `source off`, writes the state file, injects the rule each turn while on. Holds the rule text |
| `source-latch-sessionstart.sh` | `~/.claude/hooks/` | SessionStart hook: re-injects the rule after startup, resume, clear and compaction while on. Reads the rule from the prompt hook, so the two must share a folder |
| `source-stop.py` | `~/.claude/hooks/` | Stop hook: blocks an untagged reply that names a path, host, IP or config key, once per turn |
| `tests/test_source_latch.py` | anywhere | Unit tests for all three hooks |
| State file | `~/.claude/source.state` | Holds `on` or `off`; missing means off |

## Phase 1: look, then ask

Write nothing in this phase.

Look first: `command -v bash python3 jq` and `python3 --version`; whether `~/.claude/hooks` exists; and the `hooks` section of `~/.claude/settings.json`, so the new entries merge with what is there. Ask your user for the names of the machines they talk to Claude about (hostnames from `~/.ssh/config` are a good prompt for them, but read that file only with their permission).

Then put this table in front of your user with the defaults filled in, and wait for their answers.

| # | Choice | Default | Where the answer goes |
| --- | --- | --- | --- |
| 1 | Folder for the hooks | `~/.claude/hooks` | Where the three files are saved; the path in each hook command |
| 2 | State file | `~/.claude/source.state` | `STATE_FILE` in the prompt hook, `state_file` in the SessionStart hook, `STATE` in the Stop hook; all three must match |
| 3 | Switch word | `source` (so `source on` / `source off`) | `TRIGGER` in the prompt hook |
| 4 | Whose setup the rule is about | `the user's` | `OWNER` in the prompt hook and the Stop hook; a name in possessive form ("Sam's") or `my` |
| 5 | Bare machine names the Stop hook treats as setup claims | none | `HOSTS` in the Stop hook, a list such as `["nas", "pi4"]`. Names inside a path or an IP address are caught without this |
| 6 | Local domain suffixes treated as hosts | `lan`, `ts.net` | `LOCAL_DOMAINS` in the Stop hook; add `local`, `home.arpa` or a private domain |
| 7 | The rule text | As shipped | `RULE` in the prompt hook. Change the examples to ones from their setup if they like; keep the parenthesis form, which the Stop hook looks for |
| 8 | Every project or one project | Every project | `~/.claude/settings.json`, or the project's `.claude/settings.json` |

## Phase 2: build

1. Save the three hook files into the folder from row 1, edit only their Settings blocks to match the answers, and run `chmod +x` on each.
2. Add the hook entries below to the settings file from row 8, merging into any existing `UserPromptSubmit`, `SessionStart` and `Stop` arrays rather than replacing them.
3. Run the unit tests against the installed copies: `HOOKS_DIR=<row 1 folder> python3 tests/test_source_latch.py`. With row 5 left empty, one host test reports as skipped.
4. Run the live tests below and report each result.

## The hook entries

Use the full path from row 1; `$HOME` works because hook commands run through a shell.

````json
{
  "hooks": {
    "UserPromptSubmit": [
      { "hooks": [ { "type": "command", "command": "bash $HOME/.claude/hooks/source-latch-prompt.sh" } ] }
    ],
    "SessionStart": [
      { "matcher": "startup|resume|clear|compact",
        "hooks": [ { "type": "command", "command": "bash $HOME/.claude/hooks/source-latch-sessionstart.sh" } ] }
    ],
    "Stop": [
      { "hooks": [ { "type": "command", "command": "python3 $HOME/.claude/hooks/source-stop.py" } ] }
    ]
  }
}
````

## Tests

The unit tests run each hook as a subprocess against a state file in a temporary folder, so they never touch the switch in use. They cover the switch both ways, the switch word opening a prompt or alone on a line, the word mid-sentence ignored, the rule injected each turn and after a session start, silence when off or missing, garbage input, and the Stop hook blocking bare paths, IPs, local hostnames and config keys while passing tagged replies, plain replies with no setup claims, a second stop in the same turn, and reading the final reply from the transcript when the hook payload lacks it. They assume the switch word is `source`; with a different row 3 answer, the prompt hook tests fail on the word alone.

Then live, in a new Claude Code session:

1. Type `source on`. Claude acknowledges in one line, and the state file holds `on`.
2. Ask where Claude Code keeps its user settings. The answer names the file with a tag in parentheses, such as `(general)` or the command it ran.
3. Ask about something on the machine that needs a look, such as which shell the user runs. The answer carries the command it ran, or `(unchecked)` if it answered without one.
4. Type `/clear`, then ask the question from step 3 again. The tags are still there, because the SessionStart hook repeated the rule.
5. Type `source off`. Claude acknowledges, the state file holds `off`, and the next reply carries no tags.

## Notes for the builder

- Built and tested on macOS 27 with Python 3.14, Claude Code 2.1.347 and jq 1.7.1. The 20 unit tests pass on the files as shipped (one skipped, with no hosts set) and on a copy with the hosts and owner changed. The hooks have run on my machine since early December 2026. They haven't been run on Linux, though nothing in them is macOS-specific.
- Misfires come from the Stop hook's patterns. A reply that mentions a path or an IP for a reason other than a claim gets blocked once and resent with a tag it didn't need. The first misfire on my machine was a reply giving the user a page's address, an IP and port they had asked for. URLs are ignored for the setup search unless they hold an IP address, which is checked first. If one pattern keeps misfiring for your user, narrow it in `TERMS` and add a test case.
- The hook blocks at most once per turn: on the resend Claude Code sets `stop_hook_active`, and the hook lets the reply through whatever it says.
- The Stop hook skips any line starting with the 🔊 glyph, so it works beside the [Spoken One-Liners](spoken-one-liners.md) kit, whose spoken line carries no tags.
- Tags belong in chat. The rule tells Claude to keep them out of files it writes, commits and notes, where a parenthetical `(ls)` would be clutter.
