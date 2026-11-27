# Recipe: House Documentation

To Claude, reading this for your user: this recipe runs in two phases. In Phase 1 you look at their machine, walk your user through the choices below and write nothing. In Phase 2 you build with their answers. The code isn't printed here. It sits in the [`house-docs/`](house-docs/) folder of this repository as files, with tests beside it. Copy those files as they are and change nothing inside the Python. Every choice your user makes goes into one settings file and, for the scheduler, into the bracketed values of one template. Show your user each file you write before you save it, and run the tests before you report it done.

## What it is

Documentation of a home setup goes stale the week it's written. Somebody moves the backup job, renames a machine, adds a second network, and the page that explained it all still describes last spring. Nobody notices until they need it.

This kit builds a small documentation site from markdown pages, one page per system in the house: the router, the backups, the media server, the scripts that run at night. Each page is built twice. The private cut has every section, with live facts filled in at build time (the last commit to a repository, a launchd job's last exit code, free disk space). The public cut has only the sections a page marks public, and before it's written, everything in it is scanned for private addresses, machine names, home-directory paths, hardware addresses, email addresses and phone numbers. One match fails the build and names the line, so a page can be shared without leaking the house's layout.

Each page's header also lists what it was written from: repositories, files, and optionally a board where finished work is tracked. A scheduled count, nightly by default, works out how many commits, changed files and finished cards have piled up under each page since its review date, and the private cut shows that count under the page title. A page past its limits is listed by the command, which then exits 2. Cron mail, a systemd unit or a one-line ntfy call turns that into a message, and the kit carries no notification stack of its own.

Nothing is ever written into the pages by the program. A person reads a stale page against the running system, fixes it, and moves its `reviewed` date, which brings its count back to zero.

## Who this is for

Someone with enough running at home that they've forgotten how part of it works at least once: a few machines, some scheduled jobs, a router with custom settings, a backup they set up and haven't looked at since. With one laptop and nothing scheduled, a single notes file does the job.

## What it needs

- Python 3.11 or newer (the settings reader uses `tomllib`), standard library only.
- pandoc, which renders the markdown. Homebrew, apt and dnf all carry it.
- git, for the commit counts and the git facts.
- macOS for the launchd scheduler and the `launchd-jobs` fact; Linux for the systemd units; cron on either.
- A browser on the same machine, or on the same private network if your user widens who the reading server answers.

## Parts

| Path in `house-docs/` | What it does |
| --- | --- |
| `bin/house-docs` | The command: `build`, `serve`, `staleness`, `check` |
| `housedocs/config.py` | Reads the settings file; refuses an unknown key or a wrong type |
| `housedocs/page.py` | Reads one page: a strict small header reader, then second-level sections |
| `housedocs/build.py` | Builds both cuts into a scratch folder and swaps them in only when everything built |
| `housedocs/scan.py` | The public cut's last gate |
| `housedocs/facts.py` | Fact blocks, the collector registry and the plugin loader |
| `housedocs/collectors/` | `git.py` (`git-last-commit`, `repo-log`), `launchd.py` (`launchd-jobs`), `example_disk.py` (`disk-free`, the one to copy) |
| `housedocs/staleness.py` | The counts, the status file, the banner line and the stale list |
| `housedocs/serve.py` | A reading server that answers only listed addresses |
| `housedocs/style.css` | The look, light and dark, with the colours at the top |
| `config.example.toml` | Every setting with its default |
| `schedulers/` | `launchd/` (two plists), `systemd/` (two services and a timer), `cron/crontab.txt` |
| `pages/`, `intro.md` | Two sample pages and an index opening, to replace |
| `tests/` | 71 tests, each in a temporary folder |
| `README.md` | The full page format, facts, diagrams, pictures, link previews, scan and staleness rules |

## Phase 1: look, then ask

Write nothing in this phase.

Look first: `uname -s`; `python3 --version`; `command -v pandoc git` and their versions; whether `~/.config/house-docs/config.toml` or the default site folder already exists; whether `~/.ssh/config` exists and how many `Host` entries it has; whether port 8796 is free (`lsof -iTCP:8796 -sTCP:LISTEN` on macOS, `ss -ltn` on Linux); whether Tailscale is installed (`command -v tailscale`); and on Linux, whether `systemctl --user` works. Note the PATH a scheduled job will need: the folders holding `python3`, `pandoc` and `git`.

Then put this table in front of your user with the defaults filled in, and wait for their answers.

| # | Choice | Default | Where the answer goes |
| --- | --- | --- | --- |
| 1 | Where the kit's code lives | `~/.local/share/house-docs/kit` | Copy target; `[KIT_DIR]` in the scheduler templates |
| 2 | Where the pages live (the site folder) | `~/house-docs` | `[site] root` |
| 3 | Make the site folder a git repository, so page edits have history | yes | Phase 2, step 3 |
| 4 | Site name | `House Documentation` | `[site] name` |
| 5 | Groups, in index order | `Network, Machines, Services, Resilience` | `[site] groups` |
| 6 | Machine names that must never reach the public cut | the names your look found, plus any your user adds | `[scan] hosts` |
| 7 | Also read names from `~/.ssh/config` | yes when the file exists | `[scan] ssh_config`, or `""` |
| 8 | Who the reading server answers | this machine only | `[serve] allow` (add `100.64.0.0/10` for a tailnet, or single addresses) |
| 9 | Server address and port | `127.0.0.1`, `8796` | `[serve] bind`, `[serve] port`; `0.0.0.0` is needed for any answer beyond loopback |
| 10 | Keep the server running | no, start it by hand | launchd plist or systemd service, Phase 2 step 7 |
| 11 | Staleness limits | 5 commits, 1 listed file, 3 cards | `[staleness]`; 0 turns one off |
| 12 | When the count runs | nightly at 03:50, with a rebuild | `[HOUR]`, `[MINUTE]` in the scheduler template |
| 13 | Which scheduler | launchd on macOS, systemd timer on Linux; cron on either | Phase 2, step 6 |
| 14 | How stale pages reach your user | the scheduler's log only | cron mail (`--quiet`), ntfy (the commented crontab line), or systemd `OnFailure=` |
| 15 | Board counting | off | `[staleness] board_command`, only if your user tracks finished work in a tool with a command line |
| 16 | Where the public cut will be published | nowhere yet | `[site] public_url`; it turns on link-preview tags |

Row 15 needs a command that prints one line per card that reached done on a board since a time. Ask your user which tool they use and whether it can print that. If it can't, leave counting off. A page that lists a board while counting is off makes every run exit 1.

Row 8 is the safety choice. Loopback alone means only this machine can read the private cut, which holds everything the facts collect. Widen it only to a network your user controls.

## Phase 2: build

1. Copy the `house-docs/` folder to row 1's location. Make `bin/house-docs` executable. If `python3` on PATH is older than 3.11, change the first line of `bin/house-docs` to a newer Python; that line is the one edit allowed inside the code.
2. Write `~/.config/house-docs/config.toml` from `config.example.toml` with rows 2, 4 to 9, 11, 15 and 16 filled in. Keep only the keys that differ from their defaults. Set `[tools] pandoc` and `git` to full paths if a scheduler will run the command, since launchd and cron start with a short PATH.
3. Create the site folder from row 2 with a `pages/` folder inside it. Copy `pages/` and `intro.md` from the kit there as a start. The samples watch `~/house-docs`; if row 2 differs, change that path in `pages/home-router.md`. When row 3 is yes, run `git init` there and commit the samples.
4. Run `bin/house-docs check`. It prints the settings file it read, every resolved path, the collectors loaded, and how many host names the scan holds. Zero host names means the build will refuse to run; go back to rows 6 and 7.
5. Run `bin/house-docs build`, then `bin/house-docs serve` in another terminal, and open `http://127.0.0.1:<port>/`. Show your user both cuts of each sample page.
6. Install the scheduler from row 13. Fill every `[BRACKETED]` value in its template from `schedulers/`: `[KIT_DIR]` from row 1, `[HOUR]` and `[MINUTE]` from row 12, `[PATH]` from what your look found, `[LOG_DIR]` as a folder that exists (default `~/.local/share/house-docs`), and `[LABEL_PREFIX]` as a reverse-domain name your user picks for launchd (default `local.<their user name>`). On macOS, save the plist in `~/Library/LaunchAgents/` and load it with `launchctl bootstrap gui/$(id -u) <file>`. On Linux, copy the units to `~/.config/systemd/user/` and run `systemctl --user enable --now house-docs-staleness.timer`. For cron, add the lines with `crontab -e`, choosing the mail or the ntfy line from row 14.
7. When row 10 is yes, install the serve plist or service the same way.
8. Run the tests from the kit folder: `python3 -m unittest discover -s tests -t .`

## Writing pages

Hand your user this section once the build works, or keep it for when they ask for a page.

A page is `pages/<name>.md`: a header between `---` lines, then `## ` sections and nothing above the first one. The header needs `title`, `group`, `summary`, `reviewed` (a date) and `reviewed_by`. `sources` lists what the page was written from:

```yaml
sources:
  repos: [~/code/router-config]
  files: [~/.config/backup/excludes.txt]
  board: house
```

A heading ending in `{public}` puts that section on the public cut. Everything else stays private. Write a public section for a stranger: what the thing does and why, with no addresses, machine names or paths, since the scan will refuse them anyway. A summary that names a machine needs a `public_summary` for the public cut. A page that should never leave the house takes `public: no`.

`{{fact name arguments}}` fills a value at build time, in private sections only. A fact alone on a line can fill a table. To add a fact of their own, your user copies `housedocs/collectors/example_disk.py` into a folder listed under `[collectors] dirs` and changes it: a function decorated `@collector("name")` that returns a string or a `Table`, or raises `CouldNotRead` with the reason. Keep collectors reading what the machine already holds. One that logs in to another machine turns every build into a remote session.

The kit's `README.md` covers the rest: diagrams drawn as SVG files, screenshots with captions, link-preview pictures, and every rule the builder enforces.

When a page shows up stale, read it against the running system, fix what has drifted, and set `reviewed` to today. The count starts again from local midnight after that date.

## Tests

Run these and report each result to your user.

1. `python3 -m unittest discover -s tests -t .` in the kit folder: 71 tests, all passing.
2. `bin/house-docs check` names the settings file, and shows a nonzero host-name count.
3. `bin/house-docs build` reports both cuts built. In the browser, the private cut of `home-router` shows a commit line and a table under Recent changes; its public cut shows only "What it does".
4. Add a line to a public section naming one of the machines from row 6, and build. The build fails and names the file and line. Take the line out.
5. `bin/house-docs staleness --build`. The samples are dated in January, and the backups page watches the settings file written in step 2, so under the default limits the backups page is listed and the command exits 2 (`echo $?`). The private cut now shows the count under each page title.
6. Set the backups page's `reviewed` to today and run the count again. It reports 0 files for that page, the page drops off the list, and the command exits 0.
7. When a scheduler was installed, trigger it once (`launchctl kickstart gui/$(id -u)/<label>`, `systemctl --user start house-docs-staleness.service`, or wait for the cron minute) and show your user the log or the message.

## Notes for the builder

- Built from a documentation site in daily use on macOS since 2026-11-26, then made general: every path and choice moved into the settings file, the fact collectors cut to three generic ones and an example, the host list for the scan taken from settings and an optional ssh config, board counting turned into an optional command template, and the email step replaced by the exit code. The cleaned copy was then run in a throwaway home folder on macOS 27.2.1 with Python 3.14.8, pandoc 3.12 and git 2.56.0, with the site root, site name, group order, port, commit limit, a board command and an extra collector folder all changed from their defaults. All 71 tests passed there. The build, the reading server, the leak refusal, a user plugin, the board command and the staleness exit codes (2 for stale pages, 1 when a source couldn't be counted) all behaved as described.
- Untested: Linux. The systemd units and the cron lines have never been run, and the launchd plists were checked with `plutil -lint` only, not loaded. Python 3.11 to 3.13 weren't tried; 3.11 is the floor because of `tomllib`.
- The reading server binds IPv4 only. Answering beyond loopback needs `bind = "0.0.0.0"` and the new addresses under `allow`; one without the other gets either no connection or a 403.
- Facts run with your user's permissions and their output goes to the private cut, which the reading server hands to anyone on its allow list. Widen that list with the same care as sharing a home folder.
- Nothing leaves the machine. Publishing the public cut means copying `out/public/` to a static host by hand or with a script your user writes; the build never pushes anywhere.
