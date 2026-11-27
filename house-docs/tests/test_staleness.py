"""The counts, the status file, the banner line, board counting, the stale report and the exit codes."""

import json
import os
import subprocess
import sys
import tempfile
import textwrap
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

os.environ["HOUSE_DOCS_CONFIG"] = "/nonexistent/house-docs-tests.toml"  # never read the user's own settings

from housedocs import config, staleness  # noqa: E402
from housedocs.build import build  # noqa: E402
from housedocs.page import parse_page  # noqa: E402
from housedocs.scan import Scanner  # noqa: E402

GIT = "git"
REPO = Path(__file__).resolve().parent.parent
HOSTS = {"gateway1", "nas.local", "office-laptop-2"}


def git(repo, *args, when=None):
    env = dict(os.environ, GIT_AUTHOR_NAME="t", GIT_AUTHOR_EMAIL="t@example.invalid",
               GIT_COMMITTER_NAME="t", GIT_COMMITTER_EMAIL="t@example.invalid")
    if when:
        env["GIT_AUTHOR_DATE"] = env["GIT_COMMITTER_DATE"] = when.isoformat()
    subprocess.run([GIT, "-C", str(repo), *args], check=True, capture_output=True, env=env)


def commit(repo, name, when):
    path = Path(repo) / name
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(f"{name} {when}\n")
    git(repo, "add", "-A")
    git(repo, "commit", "-m", f"touch {name}", when=when)


class Staleness(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.repo = self.tmp / "repo"
        self.repo.mkdir()
        git(self.repo, "init", "-q", "-b", "main")
        self.reviewed = "2026-11-20"
        self.since = staleness.cutoff(self.reviewed)
        commit(self.repo, "old.txt", self.since - timedelta(hours=3))  # on the review day: not counted
        self.watched = self.tmp / "watched.txt"
        self.watched.write_text("x")
        old = (self.since - timedelta(days=2)).timestamp()
        os.utime(self.watched, (old, old))
        self.pages = self.tmp / "pages"
        self.pages.mkdir()
        self.board_calls = []

    def board_count(self, board, since):
        self.board_calls.append((board, since))
        return 3

    def page(self, reviewed=None, repos=None, extra=""):
        repos = repos or [str(self.repo)]
        path = self.pages / "thing.md"
        path.write_text(textwrap.dedent(f"""\
            ---
            title: Thing
            group: Network
            summary: A thing.
            reviewed: {reviewed or self.reviewed}
            reviewed_by: Sam
            sources:
              repos: [{", ".join(repos)}]
              files: [{self.watched}{extra}]
              board: things
            ---

            ## What it is {{public}}

            It is a thing.

            ## Where it runs

            Somewhere.
            """))
        return parse_page(path)

    def test_cutoff_is_midnight_after_the_review_day(self):
        c = staleness.cutoff("2026-11-20")
        self.assertEqual((c.year, c.month, c.day, c.hour, c.minute), (2026, 11, 21, 0, 0))
        self.assertIsNotNone(c.tzinfo)

    def test_nothing_counted_before_any_change(self):
        e = staleness.count_page(self.page(), now=self.since + timedelta(days=3), board_count=lambda b, s: 0)
        self.assertEqual((e["commits"], e["files"], e["cards"], e["errors"]), (0, 0, 0, []))

    def test_a_commit_after_the_review_date_raises_the_count(self):
        page = self.page()
        commit(self.repo, "new.txt", self.since + timedelta(hours=5))
        e = staleness.count_page(page, now=self.since + timedelta(days=1), board_count=self.board_count)
        self.assertEqual(e["commits"], 1)
        self.assertEqual(e["cards"], 3)
        self.assertEqual(self.board_calls, [("things", self.since)])

    def test_a_path_inside_a_repo_narrows_the_count(self):
        commit(self.repo, "a/one.txt", self.since + timedelta(hours=1))
        commit(self.repo, "b/two.txt", self.since + timedelta(hours=2))
        e = staleness.count_page(self.page(repos=[str(self.repo / "a")]), now=self.since + timedelta(days=1),
                                 board_count=lambda b, s: 0)
        self.assertEqual(e["commits"], 1)

    def test_a_changed_listed_file_counts(self):
        page = self.page()
        new = (self.since + timedelta(hours=1)).timestamp()
        os.utime(self.watched, (new, new))
        e = staleness.count_page(page, now=self.since + timedelta(days=1), board_count=lambda b, s: 0)
        self.assertEqual(e["files"], 1)

    def test_a_missing_source_is_named_not_counted_as_zero(self):
        page = self.page(extra=", /nonexistent/file")
        e = staleness.count_page(page, now=self.since + timedelta(days=1), board_count=lambda b, s: 0)
        self.assertEqual(len(e["errors"]), 1)
        self.assertIn("/nonexistent/file", e["errors"][0])
        self.assertIn("Could not count /nonexistent/file", staleness.banner(page, {"counted": "x", "pages": {"thing": e}}))

    def test_moving_the_review_date_returns_the_counts_to_zero(self):
        commit(self.repo, "new.txt", self.since + timedelta(hours=5))
        now = self.since + timedelta(days=2)
        before = staleness.count_page(self.page(), now=now, board_count=lambda b, s: 0)
        self.assertEqual(before["commits"], 1)
        moved = (self.since + timedelta(days=1)).date().isoformat()
        after = staleness.count_page(self.page(reviewed=moved), now=now, board_count=lambda b, s: 0)
        self.assertEqual((after["commits"], after["files"], after["cards"]), (0, 0, 0))
        self.assertEqual(after["reviewed"], moved)

    def test_status_file_is_replaced_not_appended(self):
        status = self.tmp / "state" / "staleness.json"
        page = self.page()
        staleness.write_status([page], status, now=self.since + timedelta(days=1), board_count=lambda b, s: 0)
        commit(self.repo, "new.txt", self.since + timedelta(days=1, hours=1))
        staleness.write_status([page], status, now=self.since + timedelta(days=2), board_count=lambda b, s: 0)
        data = json.loads(status.read_text())
        self.assertEqual(list(data["pages"]), ["thing"])
        self.assertEqual(data["pages"]["thing"]["commits"], 1)
        self.assertEqual([p.name for p in status.parent.iterdir()], ["staleness.json"])

    def test_banner_lines(self):
        page = self.page()
        self.assertEqual(staleness.banner(page, None), "Not yet counted against its sources.")
        entry = {"reviewed": self.reviewed, "commits": 4, "files": 1, "cards": 0, "errors": []}
        data = {"counted": "2026-11-27T03:50-08:00", "pages": {"thing": entry}}
        self.assertEqual(staleness.banner(page, data),
                         "Since this review: 4 commits, 1 listed file changed, 0 cards done. Counted 2026-11-27 03:50.")
        entry.update(commits=0, files=0)
        self.assertEqual(staleness.banner(page, data),
                         "No change to its sources since this review. Counted 2026-11-27 03:50.")
        entry["reviewed"] = "2026-11-01"
        self.assertIn("Reviewed since the last count", staleness.banner(page, data))

    def test_banner_on_private_cut_only_and_page_untouched(self):
        page = self.page()
        commit(self.repo, "new.txt", self.since + timedelta(hours=5))
        status = self.tmp / "staleness.json"
        staleness.write_status([page], status, now=self.since + timedelta(days=1), board_count=lambda b, s: 2)
        source = page.path.read_bytes()
        out = self.tmp / "out"
        build(self.pages, out, Scanner(HOSTS), registry={}, diagrams_dir=self.tmp, status_file=status,
              settings=config.from_dict({"site": {"root": str(self.tmp)}}))
        private = (out / "private" / "thing.html").read_text()
        public = (out / "public" / "thing.html").read_text()
        self.assertIn('<p class="stale">Since this review: 1 commit, 0 listed files changed, 2 cards done.', private)
        self.assertNotIn('class="stale"', public)
        self.assertNotIn("Since this review", public)
        self.assertIn(f"Reviewed {self.reviewed}.", public)
        self.assertEqual(page.path.read_bytes(), source)

    def test_a_board_listed_while_board_counting_is_off_is_named(self):
        e = staleness.count_page(self.page(), now=self.since + timedelta(days=1), board_count=None)
        self.assertEqual(e["cards"], 0)
        self.assertIn("board things: board counting is off", e["errors"][0])


class BoardCommand(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.tool = self.tmp / "done-since"
        # Prints its arguments, then three card lines with one repeat and colour codes.
        self.tool.write_text('#!/bin/sh\necho "args $1 $2" > "$(dirname "$0")/args"\n'
                             'printf "card-1\\n\\033[32mcard-2\\033[0m\\ncard-1\\n\\n"\n')
        self.tool.chmod(0o755)

    def test_no_template_means_no_counter(self):
        self.assertIsNone(staleness.board_counter(""))
        self.assertIsNone(staleness.board_counter("   "))

    def test_the_template_is_filled_and_distinct_lines_are_counted(self):
        count = staleness.board_counter(f"{self.tool} {{board}} --since={{since}}")
        since = datetime(2026, 11, 21, 8, 0, tzinfo=timezone.utc)
        self.assertEqual(count("things", since), 2)
        self.assertEqual((self.tmp / "args").read_text().strip(), "args things --since=2026-11-21T08:00:00Z")

    def test_a_failing_command_is_a_count_error(self):
        count = staleness.board_counter("false {board}")
        with self.assertRaises(staleness.CountError):
            count("things", datetime.now().astimezone())


class Report(unittest.TestCase):
    LIMITS = {"commits": 5, "files": 1, "cards": 3}

    def data(self, **pages):
        return {"pages": {s: {"reviewed": "2026-11-01", "commits": c[0], "files": c[1], "cards": c[2], "errors": []}
                          for s, c in pages.items()}}

    def test_a_page_is_stale_at_any_limit_and_a_zero_limit_never_trips(self):
        data = self.data(a=(5, 0, 0), b=(0, 1, 0), c=(0, 0, 3), d=(4, 0, 2))
        self.assertEqual(sorted(staleness.stale_pages(data, self.LIMITS)), ["a", "b", "c"])
        self.assertEqual(sorted(staleness.stale_pages(data, {"commits": 0, "files": 0, "cards": 3})), ["c"])

    def test_the_report_lists_the_most_moved_first_and_is_empty_when_nothing_is_stale(self):
        text = staleness.report(self.data(a=(5, 0, 0), b=(9, 1, 0), d=(1, 0, 0)), {"a": "Page A"}, self.LIMITS)
        lines = text.splitlines()
        self.assertEqual(lines[0], "2 pages have sources moved past the limits (5 commits, 1 files, 3 cards):")
        self.assertEqual(lines[1], "- b (b.md): 9 commits, 1 listed file changed, 0 cards done since 2026-11-01")
        self.assertEqual(lines[2], "- Page A (a.md): 5 commits, 0 listed files changed, 0 cards done since 2026-11-01")
        self.assertEqual(staleness.report(self.data(d=(1, 0, 0)), {}, self.LIMITS), "")


class Command(unittest.TestCase):
    """The staleness command run as cron would run it, in a throwaway home."""

    def setUp(self):
        self.home = Path(tempfile.mkdtemp())
        self.site = self.home / "docs"
        (self.site / "pages").mkdir(parents=True)
        self.repo = self.home / "repo"
        self.repo.mkdir()
        git(self.repo, "init", "-q", "-b", "main")
        commit(self.repo, "a.txt", datetime.now().astimezone() - timedelta(days=30))
        self.conf = self.home / "config.toml"
        self.conf.write_text(textwrap.dedent(f"""\
            [site]
            root = "{self.site}"
            [scan]
            hosts = ["gateway1"]
            ssh_config = ""
            [staleness]
            status = "{self.home}/state/staleness.json"
            commits = 2
            """))
        self.write_page(reviewed=(datetime.now() - timedelta(days=60)).date().isoformat())

    def write_page(self, reviewed):
        (self.site / "pages" / "thing.md").write_text(textwrap.dedent(f"""\
            ---
            title: Thing
            group: Network
            summary: A thing.
            reviewed: {reviewed}
            reviewed_by: Sam
            sources:
              repos: [{self.repo}]
            ---

            ## What it is {{public}}

            It is a thing.
            """))

    def run_cli(self, *args):
        env = dict(os.environ, HOME=str(self.home), HOUSE_DOCS_CONFIG=str(self.conf))
        return subprocess.run([sys.executable, str(REPO / "bin" / "house-docs"), *args],
                              capture_output=True, text=True, env=env)

    def test_fresh_pages_exit_zero_and_quiet_prints_nothing(self):
        out = self.run_cli("staleness", "--quiet")
        self.assertEqual((out.returncode, out.stdout), (0, ""), out.stderr)
        out = self.run_cli("staleness")
        self.assertEqual(out.returncode, 0)
        self.assertIn("thing: 1 commits", out.stdout)

    def test_a_stale_page_is_listed_and_exits_two(self):
        commit(self.repo, "b.txt", datetime.now().astimezone() - timedelta(days=2))
        out = self.run_cli("staleness", "--quiet", "--build")
        self.assertEqual(out.returncode, 2, out.stdout + out.stderr)
        self.assertIn("- Thing (thing.md): 2 commits", out.stdout)
        self.assertNotIn("built", out.stdout)
        private = (self.site / "out" / "private" / "thing.html").read_text()
        self.assertIn("Since this review: 2 commits", private)

    def test_a_source_that_cannot_be_counted_exits_one(self):
        self.repo.rename(self.home / "gone")
        out = self.run_cli("staleness", "--quiet")
        self.assertEqual(out.returncode, 1)
        self.assertIn("could not count", out.stdout)

    def test_a_bad_settings_file_exits_one_and_names_the_key(self):
        self.conf.write_text("[staleness]\ncomits = 2\n")
        out = self.run_cli("staleness")
        self.assertEqual(out.returncode, 1)
        self.assertIn("unknown setting staleness.comits", out.stdout)

    def test_check_names_the_settings_file_and_the_collectors(self):
        out = self.run_cli("check")
        self.assertEqual(out.returncode, 0, out.stdout)
        self.assertIn(f"settings: {self.conf}", out.stdout)
        self.assertIn("collectors: disk-free, git-last-commit, launchd-jobs, repo-log", out.stdout)
        self.assertIn("board counting: off", out.stdout)


if __name__ == "__main__":
    unittest.main()
