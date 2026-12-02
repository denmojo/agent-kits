# house-docs

Pages explaining a household's network, machines and tools, written in markdown and built into two static sites: a private cut with every section and live facts filled in, and a public cut holding only the sections marked public, scanned for leaks before it is written. Each page also records what it was written from, and a scheduled count shows on the private cut how far those sources have moved since the page was last checked.

Python 3.11 or newer, standard library only. Markdown is rendered by pandoc (GitHub-flavoured input). Settings live in one TOML file, `~/.config/house-docs/config.toml` or wherever `HOUSE_DOCS_CONFIG` points; `config.example.toml` lists every key with its default.

## Commands

```
bin/house-docs build                       build pages/ into out/private and out/public
bin/house-docs serve                       serve out/ to the addresses under [serve] allow
bin/house-docs staleness [--build] [--quiet]
bin/house-docs coverage                    list what no page names, minus the ignore file
bin/house-docs check                       print the settings in use and the collectors loaded
```

`build` reads every `pages/*.md` under `site.root` and writes `out/private/` and `out/public/`, each with an `index.html` listing the pages by group. Any refusal fails the whole build, prints every problem with its file and line, and leaves the previous output as it was.

`serve` answers only the addresses and networks listed under `[serve] allow`, loopback alone by default, and gives everyone else 403. It serves files under the output folder with no directory listings. The root page links both cuts. Publishing the public cut is a separate step: copy `out/public/` to any static host.

## Page format

A page opens with a YAML header and holds second-level sections and nothing else. Its header goes through a strict, small reader: scalars, one-line lists in brackets, and one level of nesting under `sources`. Required fields are `title`, `group`, `summary`, `reviewed` (a date) and `reviewed_by`. Optional fields are `sources` (`repos`, `files`, `launchd`, `board`), `designs`, `my_own`, `my_own_url`, `public_summary` and `public`. Any other field is refused.

A section is private unless its heading ends in `{public}`. On the public cut a page shows its title, its review date and its public sections. Reviewer, design notes and sources show on the private cut only. The summary shows on both cuts, and on the public cut it goes through the scan; a summary that names a machine fails the build until the page gets a `public_summary`, which the public cut shows in its place. A page whose header says `public: no` is left out of the public cut whole, with no file and no index entry, and nothing in it is scanned.

`my_own` names the commercial product a homemade system stands in for: `my_own: Dropbox` shows as "My own Dropbox" under the title and on the index in both cuts. With `my_own_url`, a plain https address with no query string, it links to the product in a new tab. A link in a page's prose that leaves the site opens in a new tab.

The builder refuses:

- text above the first `## ` heading, a first-level heading included;
- a header it cannot read, a missing or unknown field, or a review date that isn't a date;
- any mark on a heading other than `{public}` at its end, and a code fence left open;
- a fact block in a public section, well formed or not;
- a fact name with no collector, a `{{` that isn't a well-formed fact block, and a table fact used inside a sentence;
- anything in the public cut that the scan matches.

## Intro

`intro.md` beside `pages/` opens both indexes: plain paragraphs separated by blank lines, with `[words](https://...)` links and no other markup. The public cut's copy goes through the scan.

## Facts and collectors

`{{fact name arguments}}` is filled at build time, in private sections only, by the collector registered under that name. Inline it yields text; alone on a line it may yield a table. Output is escaped so it can't add markup. A collector that can't read its source leaves "could not read" and the reason in that spot, and the build goes on.

Collectors are plugins. Every `.py` file in `housedocs/collectors/` is loaded, then every `.py` file in each folder listed under `[collectors] dirs`; files whose names start with `_` are skipped. A plugin registers a function with `@collector("name")` from `housedocs.facts`. The function takes the block's arguments as a list of strings and returns a string or a `Table(headers, rows)`, or raises `CouldNotRead` with the reason. `example_disk.py` is a short one to copy.

| Name | Arguments | Gives |
| --- | --- | --- |
| `git-last-commit` | a repository path | date and subject of its last commit |
| `repo-log` | a repository path and a count (1 to 50) | table: date and subject of its last commits |
| `launchd-jobs` | one or more launchd labels (macOS) | table: job, loaded, last exit, schedule from its plist |
| `disk-free` | a path | free and total space on the volume holding it (the example) |

A collector runs with your own permissions and its output reaches the private cut only. Keep collectors to reading what the machine already holds: one that logs in to another machine turns every build into a remote session. The tests check the shipped collectors for ssh, scp, sftp, rsync and telnet.

## Diagrams

`{{diagram name}}` alone on a line places `diagrams/name.svg` at that spot, in a public or a private section. A diagram is an SVG file drawn by hand. It takes its colours from classes in `housedocs/style.css` (`box`, `key`, `in`, `t`, `s`, `lbl`, `ln`, `ah`), which keeps it in step with the light and dark schemes. The build fails, naming the page and line, when the file is missing, isn't a single `svg` element, or holds a script, an event handler or a reference outside the file. Every word a diagram shows in a public section goes through the scan.

The same line as a paragraph of its own in `intro.md` places the diagram on both indexes, between the intro and the page list. A label there can link to a page's entry on the index as `#card-<page>`, and the build fails when that page isn't on the public index.

## Pictures

`{{image name}}` alone on a line places `images/name.png` at that spot with its caption, the text of `images/name.txt`. The caption doubles as the alternative text, and clicking the picture shows it enlarged, with no script. The build fails when the picture or its caption is missing. A picture in a private section is copied to the private cut only.

The scan reads a picture's caption. It can't read the picture. Whatever a screenshot shows has to be checked by eye before its section is marked public.

## Link previews

With `[site] public_url` set, every page of the public cut carries Open Graph tags, so a shared link shows a preview with the page's title and public summary. A picture at `cards/<page>.jpg` (and `cards/index.jpg` for the index), 1200 by 630, is added to the preview and copied into the public cut; its address carries a short hash of the file, so a redrawn picture is fetched again. With no `public_url`, no preview tags are written. The private cut never carries them.

## Public scan

After assembly, everything the public cut shows (titles, groups, review dates, summaries, public sections, diagram labels, captions, the intro) is scanned for private addresses (10/8, 172.16/12, 192.168/16 and the shared 100.64/10 range Tailscale uses), the host names under `[scan] hosts` plus those in the ssh config `[scan] ssh_config` names, home-directory paths, launchd labels, hardware addresses, email addresses and phone numbers. One match fails the build and names the line. With no host names to read, the build refuses rather than scan without them. Names shorter than three characters are dropped, since they would match ordinary words.

## Staleness

```
bin/house-docs staleness [--build] [--quiet]
```

For every page this counts, against the page's review date, the commits to each repository under `sources.repos`, the files under `sources.files` that changed, and, when board counting is on, the cards that reached done on `sources.board`. A repository named by a path inside it counts only commits touching that path. A file counts as changed when its modification time falls after the cutoff. The counts go to the status file, `[staleness] status`, replaced whole on each run. With `--build` both cuts are rebuilt afterwards.

Counting starts at local midnight after the review date, since commits on the review day itself are the review's own work. Moving `reviewed` to today brings the page back to zero at the next count.

A page is stale when any one count reaches its limit (`commits`, `files` and `cards` under `[staleness]`, defaults 5, 1 and 3; 0 turns a limit off). The command lists stale pages, most moved first, and exits 2 when there are any. It exits 1 when a page couldn't be read, a source couldn't be counted, or the rebuild failed, and still lists stale pages. It exits 0 otherwise. `--quiet` prints only the stale list and errors, so a cron job set up with it mails only when there is something to read. The program sends nothing itself; `schedulers/` holds a launchd job, systemd units with a timer, and a crontab line, plus a commented line that posts the list to a phone through ntfy.

Board counting is off until `board_command` is set. It is a command line, split like a shell line but not run through a shell, in which `{board}` becomes the page's `sources.board` and `{since}` the cutoff in UTC (`2026-11-27T08:00:00Z`). The command prints one line per card that reached done in that span; distinct non-empty lines are counted. A page that lists a board while counting is off shows that on its banner line and makes the run exit 1.

Each private page shows one line under its review date: the three counts and when they were taken, "No change to its sources since this review", "Not yet counted against its sources", or, when `reviewed` has moved since the last count, a note that the next count starts from the new date. Any source that couldn't be counted is named on that line. The public cut shows only the review date. Nothing is written to the pages themselves.

## Coverage

Staleness counts only the pages that exist. A system with no page never shows up in it. `coverage` lists what no page names, in three groups: launch agent labels (the property lists in `[coverage] launchd` whose names start with `launchd_prefix`), the entries of `[coverage] bin`, and the folders of `[coverage] code`. Each group prints its entries under a count of how many are named in no page. An entry is named when its name appears as a whole word anywhere in a page file, in a header's `sources` or in prose. A command with an extension also counts under its bare name. Tests, `.bak` copies, `__pycache__`, a folder named `retired` and hidden entries are skipped by rule and never counted. Set a folder to `""` to skip that group. On a machine without launchd the launch agent group is simply empty.

The file named by `[coverage] ignore` holds the entries to leave out, one per line. `ignore.example` shows the format and the default path is `~/.config/house-docs/ignore`. An entry is a launch agent label, or a command or repository written as the `bin` and `code` settings write it, such as `~/bin/NAME`. A `#` starts a comment. The output says only how many entries it left out. The command reads and prints. It changes no page and writes no status file.

## Tests

```
python3 -m unittest discover -s tests -t .
```

The tests build in temporary folders, set `HOUSE_DOCS_CONFIG` to a file that doesn't exist so your own settings are never read, and need pandoc and git on PATH.
