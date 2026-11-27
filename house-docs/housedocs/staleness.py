"""How far each page's sources have moved since its last review.

For every page, three counts are taken against the page's review date:
commits to the repositories it lists, listed files changed, and cards that
reached done on its board (only when a board command is set). They go into
one status file, written whole on each run over the last one. The builder
reads that file and shows one line on the private cut. Nothing is ever
written to a page.

The counts start the day after the review date, at local midnight. A review
is done some time on its day, so counting from the start of that day would
charge the review's own work against it and moving the date would never
bring the counts to zero.

A repository may be named by a path inside it; the commits are then those
that touched that path.

A page is stale when any one count reaches its limit under [staleness] in the
settings file. `house-docs staleness` lists the stale pages and exits 2 when
there are any, which is what lets cron mail, a systemd OnFailure unit or a
one-line ntfy call pick them up. This module sends nothing itself.
"""

from __future__ import annotations

import json
import os
import re
import shlex
import subprocess
import tempfile
from datetime import date, datetime, time, timedelta, timezone
from pathlib import Path

from .page import Page

ANSI = re.compile(r"\x1b\[[0-9;]*m")
KINDS = ("commits", "files", "cards")


class CountError(Exception):
    """A source that could not be counted; the message says why."""


def cutoff(reviewed: str) -> datetime:
    """Local midnight at the end of the review day, as an aware datetime."""
    day = date.fromisoformat(reviewed) + timedelta(days=1)
    return datetime.combine(day, time()).astimezone()


def _run(argv: list[str], timeout: int = 60) -> str:
    try:
        out = subprocess.run(argv, capture_output=True, text=True, timeout=timeout)
    except (OSError, subprocess.TimeoutExpired) as err:
        raise CountError(f"{os.path.basename(argv[0])}: {err}") from None
    if out.returncode != 0:
        reason = (ANSI.sub("", out.stderr).strip().splitlines() or [f"exit {out.returncode}"])[-1]
        raise CountError(f"{os.path.basename(argv[0])}: {reason}")
    return out.stdout


def repo_commits(path: str, since: datetime, git: str = "git") -> int:
    """Commits after `since` in the repository holding `path`, narrowed to `path` when it lies inside it."""
    target = Path(os.path.expanduser(path))
    if not target.exists():
        raise CountError(f"{path}: no such path")
    where = target if target.is_dir() else target.parent
    top = _run([git, "-C", str(where), "rev-parse", "--show-toplevel"]).strip()
    argv = [git, "-C", top, "log", "--format=%H", f"--since={since.isoformat()}"]
    if target.resolve() != Path(top).resolve():
        argv += ["--", str(target.resolve())]
    return len(_run(argv).split())


def file_changed(path: str, since: datetime) -> bool:
    try:
        mtime = os.stat(os.path.expanduser(path)).st_mtime
    except OSError as err:
        raise CountError(f"{path}: {err.strerror.lower()}") from None
    return mtime >= since.timestamp()


def board_counter(template: str):
    """A function counting cards done on a board since a time, from the board_command setting.

    The template is split like a shell line (no shell runs it) and {board} and {since} are filled in
    each word; {since} is UTC, like 2026-11-27T08:00:00Z. The command prints one line per card that
    reached done in that span; distinct non-empty lines are counted. With no template, returns None."""
    if not template.strip():
        return None
    words = shlex.split(template)

    def count(board: str, since: datetime) -> int:
        stamp = since.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        argv = [os.path.expanduser(w.replace("{board}", board).replace("{since}", stamp)) for w in words]
        text = ANSI.sub("", _run(argv))
        return len({line.strip() for line in text.splitlines() if line.strip()})
    return count


def count_page(page: Page, now: datetime | None = None, board_count=None, git: str = "git") -> dict:
    """One page's counts against its review date, with every source that could not be counted."""
    reviewed = page.header["reviewed"]
    since = cutoff(reviewed)
    sources = page.header.get("sources", {})
    entry = {"reviewed": reviewed, "commits": 0, "files": 0, "cards": 0, "errors": []}
    if (now or datetime.now().astimezone()) < since:
        return entry
    for repo in sources.get("repos", []):
        try:
            entry["commits"] += repo_commits(repo, since, git)
        except CountError as err:
            entry["errors"].append(str(err))
    for f in sources.get("files", []):
        try:
            entry["files"] += file_changed(f, since)
        except CountError as err:
            entry["errors"].append(str(err))
    if sources.get("board"):
        if board_count is None:
            entry["errors"].append(f"board {sources['board']}: board counting is off (no board_command)")
        else:
            try:
                entry["cards"] = board_count(sources["board"], since)
            except CountError as err:
                entry["errors"].append(str(err))
    return entry


def write_status(pages: list[Page], status: Path, now: datetime | None = None, board_count=None,
                 git: str = "git") -> dict:
    """Count every page and replace the status file with the result, atomically."""
    now = now or datetime.now().astimezone()
    data = {"counted": now.isoformat(timespec="minutes"),
            "pages": {p.slug: count_page(p, now, board_count, git) for p in pages}}
    status = Path(status)
    status.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(prefix=".staleness-", dir=status.parent)
    with os.fdopen(fd, "w", encoding="utf-8") as fh:
        json.dump(data, fh, indent=2)
        fh.write("\n")
    os.replace(tmp, status)
    return data


def read_status(status: Path) -> dict | None:
    try:
        data = json.loads(Path(status).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return data if isinstance(data, dict) and isinstance(data.get("pages"), dict) else None


def stale_pages(data: dict, limits: dict[str, int]) -> dict:
    """The pages whose counts reach any limit, by slug. A limit of 0 never trips."""
    return {slug: e for slug, e in data.get("pages", {}).items()
            if any(limits.get(k) and e.get(k, 0) >= limits[k] for k in KINDS)}


def _n(count: int, one: str, many: str) -> str:
    return f"{count} {one if count == 1 else many}"


def _moved(e: dict) -> str:
    return (f"{_n(e['commits'], 'commit', 'commits')}, "
            f"{_n(e['files'], 'listed file changed', 'listed files changed')}, "
            f"{_n(e['cards'], 'card done', 'cards done')} since {e['reviewed']}")


def report(data: dict, titles: dict, limits: dict[str, int]) -> str:
    """The stale pages, most moved first, one line each; empty when none is stale."""
    stale = stale_pages(data, limits)
    if not stale:
        return ""
    order = sorted(stale.items(), key=lambda kv: (-sum(kv[1][k] for k in KINDS), kv[0]))
    shown = ", ".join(f"{limits[k]} {k}" for k in KINDS if limits.get(k))
    rows = [f"- {titles.get(s, s)} ({s}.md): {_moved(e)}" for s, e in order]
    return (f"{_n(len(stale), 'page has', 'pages have')} sources moved past the limits ({shown}):\n"
            + "\n".join(rows)
            + "\nRead each against the running system, fix what is wrong, then move its reviewed date.")


def banner(page: Page, data: dict | None) -> str:
    """The private cut's one line on how far this page's sources have moved since its review."""
    entry = (data or {}).get("pages", {}).get(page.slug)
    if not entry:
        return "Not yet counted against its sources."
    if entry.get("reviewed") != page.header["reviewed"]:
        return "Reviewed since the last count; the next count starts from the new date."
    when = str(data.get("counted", "")).replace("T", " ")[:16]
    moved = [(entry["commits"], "commit", "commits"), (entry["files"], "listed file changed", "listed files changed"),
             (entry["cards"], "card done", "cards done")]
    if any(c for c, _, _ in moved):
        line = "Since this review: " + ", ".join(_n(c, one, many) for c, one, many in moved) + "."
    else:
        line = "No change to its sources since this review."
    if entry.get("errors"):
        line += " Could not count " + "; ".join(entry["errors"]) + "."
    return f"{line} Counted {when}."
