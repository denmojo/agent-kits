"""docs-40: what no page names, the ignore file and the skip rules."""

import plistlib
import tempfile
import unittest
from pathlib import Path

from housedocs import config, coverage

PAGE = """---
title: Example
group: Misc
summary: One page.
reviewed: 2026-11-20
reviewed_by: test
sources:
  launchd: [com.example.sourced]
  repos: [~/code/sourced-repo]
---

## What it is

The weekly job runs `mover` from cron and the helper tool alpha.py moves files.
"""


def agent(folder: Path, label: str, name: str | None = None):
    (folder / f"{name or label}.plist").write_bytes(plistlib.dumps({"Label": label}))


class Coverage(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.pages = self.tmp / "pages"
        self.launchd = self.tmp / "LaunchAgents"
        self.bin = self.tmp / "bin"
        self.code = self.tmp / "code"
        for d in (self.pages, self.launchd, self.bin, self.code):
            d.mkdir()
        (self.pages / "sample.md").write_text(PAGE)
        self.ignore = self.tmp / "ignore"
        self.roots = coverage.Roots(str(self.launchd), "com.", str(self.bin), str(self.code), str(self.ignore))

    def run_cov(self):
        return coverage.coverage(self.pages, self.roots)

    def test_unnamed_entries_are_listed_by_kind_with_counts(self):
        agent(self.launchd, "com.example.lonely")
        (self.bin / "lonely-tool").write_text("x")
        (self.code / "lonely-repo").mkdir()
        r = self.run_cov()
        self.assertEqual(r.unnamed["launchd"], ["com.example.lonely"])
        self.assertEqual(r.unnamed["bin"], [f"{self.bin}/lonely-tool"])
        self.assertEqual(r.unnamed["code"], [f"{self.code}/lonely-repo"])
        self.assertEqual(r.total, {"launchd": 1, "bin": 1, "code": 1})
        text = coverage.report(r)
        self.assertIn("Launch agents: 1 of 1 named in no page", text)
        self.assertIn("Repositories: 1 of 1 named in no page", text)

    def test_named_in_prose_only_counts_as_named(self):
        (self.bin / "mover").write_text("x")
        self.assertEqual(self.run_cov().unnamed["bin"], [])

    def test_named_in_sources_counts_as_named(self):
        agent(self.launchd, "com.example.sourced")
        (self.code / "sourced-repo").mkdir()
        r = self.run_cov()
        self.assertEqual(r.unnamed["launchd"], [])
        self.assertEqual(r.unnamed["code"], [])

    def test_a_command_with_an_extension_is_named_by_either_form(self):
        (self.bin / "alpha.py").write_text("x")
        (self.bin / "mover.sh").write_text("x")
        self.assertEqual(self.run_cov().unnamed["bin"], [])

    def test_a_name_inside_a_longer_word_is_not_a_mention(self):
        (self.bin / "move").write_text("x")      # "mover" in the page must not name it
        (self.bin / "alph").write_text("x")
        self.assertEqual(len(self.run_cov().unnamed["bin"]), 2)

    def test_label_comes_from_the_plist_not_the_file_name(self):
        agent(self.launchd, "com.example.real-label", name="com.example.other-file")
        self.assertEqual(self.run_cov().unnamed["launchd"], ["com.example.real-label"])

    def test_only_the_prefix_is_read(self):
        agent(self.launchd, "org.other.thing")
        self.assertEqual(self.run_cov().total["launchd"], 0)

    def test_skip_rules(self):
        for name in ("tests", "__pycache__", "retired"):
            (self.bin / name).mkdir()
        for name in ("test_one.py", "test-two", "thing_test.py", "x.bak", "x.bak-20261101", ".hidden", ".DS_Store"):
            (self.bin / name).write_text("x")
        (self.code / "retired").mkdir()
        (self.code / "tests").mkdir()
        (self.code / "stray.zip").write_text("x")       # a file, not a repository
        agent(self.launchd, "com.example.old", name="com.example.old.bak-1")
        r = self.run_cov()
        self.assertEqual(r.total, {"launchd": 0, "bin": 0, "code": 0})
        self.assertEqual(r.unnamed, {"launchd": [], "bin": [], "code": []})

    def test_ignore_file_leaves_entries_out_and_counts_them(self):
        agent(self.launchd, "com.example.quiet")
        (self.bin / "quiet").write_text("x")
        (self.code / "quiet").mkdir()
        (self.code / "loud").mkdir()
        self.ignore.write_text(f"# comment\n\ncom.example.quiet\n{self.bin}/quiet   # trailing note\n{self.code}/quiet\n")
        r = self.run_cov()
        self.assertEqual(r.ignored, 3)
        self.assertEqual(r.unnamed["launchd"] + r.unnamed["bin"], [])
        self.assertEqual(r.unnamed["code"], [f"{self.code}/loud"])
        text = coverage.report(r)
        self.assertIn("Left out by the ignore file: 3", text)
        self.assertNotIn("quiet", text)

    def test_ignore_entries_may_start_with_a_tilde(self):
        self.ignore.write_text("~/bin/zzz-no-such-thing\n")
        self.assertEqual(coverage.read_ignore(str(self.ignore)), {str(Path.home() / "bin" / "zzz-no-such-thing")})

    def test_a_missing_ignore_file_ignores_nothing(self):
        (self.bin / "loud").write_text("x")
        r = self.run_cov()
        self.assertEqual(r.ignored, 0)
        self.assertEqual(len(r.unnamed["bin"]), 1)

    def test_an_empty_folder_setting_skips_that_kind(self):
        (self.bin / "loud").write_text("x")
        self.roots.bin = ""
        self.assertEqual(self.run_cov().total["bin"], 0)

    def test_reading_changes_no_page_and_makes_no_file(self):
        (self.bin / "loud").write_text("x")
        snap = lambda: {str(p): (p.read_bytes(), p.stat().st_mtime_ns) for p in self.tmp.rglob("*") if p.is_file()}
        before = snap()
        self.run_cov()
        self.assertEqual(before, snap())


class CoverageSettings(unittest.TestCase):
    def test_defaults_name_the_four_places_and_the_ignore_file(self):
        c = config.from_dict({}).coverage_settings
        self.assertEqual(set(c), {"launchd", "launchd_prefix", "bin", "code", "ignore"})
        self.assertEqual(c["ignore"], "~/.config/house-docs/ignore")

    def test_settings_feed_the_roots(self):
        c = config.from_dict({"coverage": {"bin": "/opt/tools", "launchd": ""}}).coverage_settings
        roots = coverage.Roots(c["launchd"], c["launchd_prefix"], c["bin"], c["code"], c["ignore"])
        self.assertEqual((roots.bin, roots.launchd), ("/opt/tools", ""))

    def test_a_misspelt_key_stops_the_program(self):
        with self.assertRaises(config.ConfigError):
            config.from_dict({"coverage": {"bins": "/x"}})


if __name__ == "__main__":
    unittest.main()
