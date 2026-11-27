"""The builder's refusals, the two cuts, the scan, the index, settings, plugins and the server's gate."""

import ipaddress
import os
import tempfile
import textwrap
import unittest
from pathlib import Path

os.environ["HOUSE_DOCS_CONFIG"] = "/nonexistent/house-docs-tests.toml"  # never read the user's own settings

from housedocs import config, facts  # noqa: E402
from housedocs.build import INTRO_FILE, BuildError, build  # noqa: E402
from housedocs.facts import CouldNotRead, Table  # noqa: E402
from housedocs.page import PageError, parse_page  # noqa: E402
from housedocs.scan import Scanner, host_names, ssh_hosts  # noqa: E402
from housedocs.serve import allowed  # noqa: E402

facts.load_plugins()

REPO = Path(__file__).resolve().parent.parent
HOSTS = {"gateway1", "nas.local", "office-laptop-2"}


def fake_registry():
    def missing(args):
        raise CouldNotRead("ledger locked")

    def boom(args):
        raise KeyError("x")

    return {
        "count": lambda args: "7",
        "rows": lambda args: Table(["Name", "Port"], [["a|b", "22"], ["<script>", "80"]]),
        "missing": missing,
        "boom": boom,
    }


PAGE = """\
---
title: Patch Watch
group: Watching it
summary: Watches my projects and machines for known vulnerabilities.
reviewed: 2026-11-26
reviewed_by: Sam
sources:
  repos: [~/code/patchwatch]
  launchd: [com.example.patchwatch, com.example.patchwatch-weekly]
  board: patch
designs: ["2026-01-10 Patch watcher design"]
---

## What it is {public}

It watches software for published flaws.

## Where it runs

It reads {{fact count}} inventory rows.

{{fact rows}}

Ledger: {{fact missing}}. Bug: {{fact boom}}.
"""


class Build(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.pages = Path(self.tmp.name) / "pages"
        self.out = Path(self.tmp.name) / "out"
        self.pages.mkdir()
        self.scanner = Scanner(HOSTS)
        self.settings = config.from_dict({"site": {"root": self.tmp.name, "public_url": "https://docs.example.org",
                                                   "groups": ["Network", "Watching it"]}})

    def tearDown(self):
        self.tmp.cleanup()

    def write(self, text, name="patchwatch.md"):
        (self.pages / name).write_text(textwrap.dedent(text))

    def build(self):
        return build(self.pages, self.out, self.scanner, fake_registry(), settings=self.settings)

    def errors(self) -> list[str]:
        with self.assertRaises(BuildError) as cm:
            self.build()
        return cm.exception.errors

    def test_both_cuts_build_and_an_unmarked_section_is_absent_from_the_public_cut(self):
        self.write(PAGE)
        self.build()
        public = (self.out / "public" / "patchwatch.html").read_text()
        private = (self.out / "private" / "patchwatch.html").read_text()
        self.assertIn("It watches software for published flaws.", public)
        self.assertNotIn("Where it runs", public)
        self.assertNotIn("inventory rows", public)
        self.assertNotIn("Sam", public, "only the review date shows on a public page")
        self.assertNotIn("2026-01-10 Patch watcher", public, "design notes stay off the public page")
        self.assertIn("Reviewed 2026-11-26.", public)
        self.assertIn("Where it runs", private)
        self.assertIn("It reads 7 inventory rows.", private)
        self.assertIn("2026-01-10 Patch watcher design", private)

    def test_a_favicon_is_copied_and_linked_only_when_one_is_set(self):
        self.write(PAGE)
        self.build()
        for cut in ("private", "public"):
            self.assertFalse((self.out / cut / "favicon.ico").exists())
            self.assertNotIn('rel="icon"', (self.out / cut / "index.html").read_text())
        icon = Path(self.tmp.name) / "favicon.ico"
        icon.write_bytes(b"\x00\x00\x01\x00icon")
        self.settings = config.from_dict({"site": {"root": self.tmp.name, "favicon": "favicon.ico"}})
        self.build()
        for cut in ("private", "public"):
            self.assertEqual((self.out / cut / "favicon.ico").read_bytes(), icon.read_bytes())
            for page in ("index.html", "patchwatch.html"):
                self.assertIn('<link rel="icon" href="favicon.ico">', (self.out / cut / page).read_text())

    def test_the_site_name_and_a_logo_come_from_the_settings(self):
        self.write(PAGE)
        logo = Path(self.tmp.name) / "logo.svg"
        logo.write_text('<svg viewBox="0 0 1 1">\n  <circle r="1"/>\n</svg>')
        self.settings = config.from_dict({"site": {"root": self.tmp.name, "name": "Casa Docs", "logo": "logo.svg"}})
        self.build()
        page = (self.out / "public" / "index.html").read_text()
        self.assertIn("<h1>Casa Docs</h1>", page)
        self.assertIn('<svg aria-hidden="true" viewBox="0 0 1 1"> <circle r="1"/> </svg>', page)

    def test_my_own_shows_on_both_cuts_and_both_indexes_and_is_scanned(self):
        self.write(PAGE.replace("\nsummary:", "\nmy_own: Snyk\nsummary:", 1))
        self.build()
        for cut in ("public", "private"):
            for name in ("patchwatch.html", "index.html"):
                self.assertIn("My own <b>Snyk</b>", (self.out / cut / name).read_text(), f"{cut}/{name}")
        self.write(PAGE.replace("\nsummary:", "\nmy_own: 192.168.1.1\nsummary:", 1))
        self.assertIn("my_own", self.errors()[0])

    def test_my_own_url_makes_the_pill_a_link_that_opens_a_new_tab(self):
        head = "\nmy_own: Snyk\nmy_own_url: https://snyk.io/\nsummary:"
        self.write(PAGE.replace("\nsummary:", head, 1))
        self.build()
        link = ('<a class="own" href="https://snyk.io/" target="_blank" rel="noopener noreferrer">'
                'My own <b>Snyk</b></a>')
        for cut in ("public", "private"):
            for name in ("patchwatch.html", "index.html"):
                self.assertIn(link, (self.out / cut / name).read_text(), f"{cut}/{name}")
        for bad in ("http://snyk.io/", "https://snyk.io/?q=1", "javascript:alert(1)", "https://a.b/\"x"):
            self.write(PAGE.replace("\nsummary:", f"\nmy_own: Snyk\nmy_own_url: {bad}\nsummary:", 1))
            self.assertIn("my_own_url", self.errors()[0], bad)
        self.write(PAGE.replace("\nsummary:", "\nmy_own_url: https://snyk.io/\nsummary:", 1))
        self.assertIn("my_own_url needs my_own", self.errors()[0])

    def test_the_intro_opens_both_indexes_and_is_scanned(self):
        self.write(PAGE)
        opening = Path(self.tmp.name) / INTRO_FILE
        opening.write_text("Built for my home.\n\nA second <b>paragraph</b>.\n")
        self.build()
        for cut in ("public", "private"):
            page = (self.out / cut / "index.html").read_text()
            self.assertIn('<p class="lede">Built for my home.</p>', page)
            self.assertIn("A second &lt;b&gt;paragraph&lt;/b&gt;.", page)
        opening.write_text("Reach it at 192.168.1.1 from home.\n")
        self.assertIn(f"{INTRO_FILE}: paragraph 1", self.errors()[0])
        opening.write_text("It reads {{fact rows}} things.\n")
        self.assertIn(f"{INTRO_FILE}: paragraph 1", self.errors()[0])

    def test_an_intro_link_opens_in_a_new_tab_and_other_markup_stays_escaped(self):
        self.write(PAGE)
        opening = Path(self.tmp.name) / INTRO_FILE
        opening.write_text("Try the [kit](https://example.org/k.md) <i>now</i>.\n")
        self.build()
        for cut in ("public", "private"):
            page = (self.out / cut / "index.html").read_text()
            self.assertIn('<a href="https://example.org/k.md" target="_blank" '
                          'rel="noopener noreferrer">kit</a>', page)
            self.assertIn("&lt;i&gt;now&lt;/i&gt;", page)

    def test_a_diagram_in_the_intro_sits_between_the_intro_and_the_page_list_and_is_scanned(self):
        self.write(PAGE)
        opening = Path(self.tmp.name) / INTRO_FILE
        opening.write_text("Built for my home.\n\n{{diagram overview}}\n")
        self.assertIn(f"{INTRO_FILE}: paragraph 2: no diagram overview.svg", self.errors()[0])
        d = Path(self.tmp.name) / "diagrams"
        d.mkdir(exist_ok=True)
        (d / "overview.svg").write_text('<svg class="dg" viewBox="0 0 10 10"><text>Ledger</text></svg>')
        self.build()
        for cut in ("public", "private"):
            page = (self.out / cut / "index.html").read_text()
            self.assertNotIn("{{diagram", page)
            lede, figure, cards = (page.index('<p class="lede">Built for my home.</p>'),
                                   page.index('<figure class="dg overview"><svg'), page.index('<ul class="pages">'))
            self.assertLess(lede, figure)
            self.assertLess(figure, cards)
        (d / "overview.svg").write_text('<svg class="dg" viewBox="0 0 10 10"><a href="#card-patchwatch">'
                                        '<text>Ledger</text></a></svg>')
        self.build()
        for cut in ("public", "private"):
            page = (self.out / cut / "index.html").read_text()
            self.assertIn('<a href="#card-patchwatch">', page)
            self.assertIn('<li id="card-patchwatch">', page)
        (d / "overview.svg").write_text('<svg class="dg" viewBox="0 0 10 10"><a href="#card-nowhere">'
                                        '<text>Ledger</text></a></svg>')
        self.assertIn("links to #card-nowhere", self.errors()[0])
        (d / "overview.svg").write_text('<svg class="dg" viewBox="0 0 10 10"><text>192.168.1.1</text></svg>')
        self.assertIn(f"{INTRO_FILE}: paragraph 2: diagram overview", self.errors()[0])

    def test_public_summary_shows_on_the_public_cut_and_is_scanned(self):
        self.write(PAGE.replace("\nsummary:", "\npublic_summary: Watches software for flaws.\nsummary:", 1))
        self.build()
        for name in ("patchwatch.html", "index.html"):
            public = (self.out / "public" / name).read_text()
            self.assertIn("Watches software for flaws.", public, name)
            self.assertNotIn("Watches my projects", public, "public_summary replaces the summary in public")
        self.write(PAGE.replace("\nsummary:", "\npublic_summary: Runs on nas.local at home.\nsummary:", 1))
        self.assertIn("public_summary", self.errors()[0])

    def test_a_summary_naming_a_machine_fails_the_build_until_it_has_a_public_summary(self):
        named = PAGE.replace("summary: Watches my projects", "summary: On nas.local, watches my projects", 1)
        self.assertIn("On nas.local", named)
        self.write(named)
        self.assertIn("patchwatch.md: summary", self.errors()[0])
        self.write(named.replace("\nsummary:", "\npublic_summary: Watches software for flaws.\nsummary:", 1))
        self.build()
        self.assertNotIn("nas.local", (self.out / "public" / "index.html").read_text())
        self.assertIn("On nas.local", (self.out / "private" / "index.html").read_text())

    def test_a_page_marked_public_no_is_left_out_of_the_public_cut_whole(self):
        self.write(PAGE)
        hidden = PAGE.replace("title: Patch Watch", "title: Back door", 1).replace(
            "\nsummary:", "\npublic: no\nsummary:", 1).replace(
            "It watches software for published flaws.", "Reach it at 192.168.1.1 from home.", 1)
        self.write(hidden, "backdoor.md")
        self.build()
        self.assertFalse((self.out / "public" / "backdoor.html").exists())
        self.assertNotIn("Back door", (self.out / "public" / "index.html").read_text())
        self.assertTrue((self.out / "private" / "backdoor.html").exists())
        self.assertIn("Back door", (self.out / "private" / "index.html").read_text())
        self.write(hidden.replace("public: no", "public: maybe", 1), "backdoor.md")
        self.assertIn("public must be yes or no", self.errors()[0])

    def test_a_link_that_leaves_the_site_opens_in_a_new_tab(self):
        self.write(PAGE.replace("It watches software for published flaws.",
                                "It watches [software](https://example.org/x) for published flaws.", 1))
        self.build()
        self.assertIn('<a href="https://example.org/x" target="_blank" rel="noopener noreferrer">software</a>',
                      (self.out / "public" / "patchwatch.html").read_text())

    def test_link_preview_tags_and_pictures_go_to_the_public_cut_only(self):
        cards = Path(self.tmp.name) / "cards"
        cards.mkdir()
        (cards / "patchwatch.jpg").write_bytes(b"picture")
        (cards / "left-at-home.jpg").write_bytes(b"picture")
        self.write(PAGE.replace("summary: Watches my projects",
                                "summary: Watches my [projects](https://example.org/p)", 1))
        self.build()
        public = (self.out / "public" / "patchwatch.html").read_text()
        self.assertIn('<meta property="og:title" content="Patch Watch">', public)
        self.assertIn('<meta property="og:url" content="https://docs.example.org/patchwatch.html">', public)
        self.assertRegex(public, r'og:image" content="https://docs\.example\.org/cards/patchwatch\.jpg\?v=[0-9a-f]{8}"')
        self.assertIn('<meta name="twitter:card" content="summary_large_image">', public)
        self.assertRegex(public, r'og:description" content="Watches my projects[^"\[\]]*"',
                         "a link in the summary is reduced to its words")
        index = (self.out / "public" / "index.html").read_text()
        self.assertIn('<meta property="og:url" content="https://docs.example.org/">', index)
        self.assertNotIn("og:image", index, "no picture drawn for the index, so no picture tag")
        self.assertTrue((self.out / "public" / "cards" / "patchwatch.jpg").is_file())
        self.assertFalse((self.out / "public" / "cards" / "left-at-home.jpg").exists(),
                         "a picture with no public page stays home")
        self.assertFalse((self.out / "private" / "cards").exists())
        self.assertNotIn("og:", (self.out / "private" / "patchwatch.html").read_text())
        self.settings = config.from_dict({"site": {"root": self.tmp.name}})
        self.build()
        self.assertNotIn("og:", (self.out / "public" / "patchwatch.html").read_text(),
                         "no public_url, no preview tags")

    def test_a_link_in_a_summary_shows_on_the_index_cards_and_opens_a_new_tab(self):
        linked = PAGE.replace("summary: Watches my projects",
                              "summary: Watches <b>my</b> [projects](https://example.org/p)", 1)
        self.assertIn("example.org/p", linked)
        self.write(linked)
        self.build()
        link = '<a href="https://example.org/p" target="_blank" rel="noopener noreferrer">projects</a>'
        for cut in ("public", "private"):
            for name in ("index.html", "patchwatch.html"):
                page = (self.out / cut / name).read_text()
                self.assertIn(link, page, f"{cut}/{name}")
                self.assertIn("Watches &lt;b&gt;my&lt;/b&gt; ", page, "the rest of a summary stays inert")

    def diagram(self, body, name="flow"):
        d = Path(self.tmp.name) / "diagrams"
        d.mkdir(exist_ok=True)
        (d / f"{name}.svg").write_text(body)

    def with_diagram(self):
        return PAGE.replace("It watches software for published flaws.",
                            "It watches software for published flaws.\n\n{{diagram flow}}", 1)

    def test_a_diagram_is_placed_in_a_public_section_on_both_cuts(self):
        self.assertIn("{{diagram flow}}", self.with_diagram())
        self.write(self.with_diagram())
        self.diagram('<svg class="dg" viewBox="0 0 10 10"><text>Ledger</text></svg>')
        self.build()
        for cut in ("public", "private"):
            page = (self.out / cut / "patchwatch.html").read_text()
            self.assertIn('<figure class="dg"><svg class="dg" viewBox="0 0 10 10"><text>Ledger</text></svg></figure>', page)
            self.assertNotIn("diagramslot", page)

    def test_a_picture_shows_with_its_caption_and_reaches_the_public_cut_only_from_a_public_section(self):
        shots = Path(self.tmp.name) / "images"
        shots.mkdir()
        public = PAGE.replace("It watches software for published flaws.",
                              "It watches software for published flaws.\n\n{{image board}}", 1)
        self.write(public)
        self.assertIn("no picture board.png", self.errors()[0])
        (shots / "board.png").write_bytes(b"\x89PNG")
        self.assertIn("has no caption", self.errors()[0])
        (shots / "board.txt").write_text("The board on a quiet day.\n")
        self.build()
        for cut in ("public", "private"):
            page = (self.out / cut / "patchwatch.html").read_text()
            self.assertIn('<figure class="shot"><a class="zoom" href="#shot-board"><img src="images/board.png" '
                          'alt="The board on a quiet day."', page)
            self.assertIn('<a class="lightbox" id="shot-board" href="#shot-closed"', page)
            self.assertIn("<figcaption>The board on a quiet day.</figcaption>", page)
            self.assertTrue((self.out / cut / "images" / "board.png").is_file())
        (shots / "board.txt").write_text("Reached at 192.168.1.1 from home.\n")
        self.assertIn("diagram IMAGE-board", self.errors()[0])
        (shots / "board.txt").write_text("The board on a quiet day.\n")
        self.write(PAGE.replace("It reads {{fact count}} inventory rows.",
                                "It reads {{fact count}} inventory rows.\n\n{{image board}}", 1))
        self.build()
        self.assertIn('<figure class="shot">', (self.out / "private" / "patchwatch.html").read_text())
        self.assertFalse((self.out / "public" / "images").exists())

    def test_a_missing_or_unsafe_diagram_fails_the_build(self):
        self.write(self.with_diagram())
        self.assertIn("no diagram flow.svg", self.errors()[0])
        for bad in ('<svg><script>x()</script></svg>', '<svg><a href="https://example.com">x</a></svg>',
                    '<svg onload="x()"></svg>', '<p>not a drawing</p>'):
            self.diagram(bad)
            self.assertIn("diagram flow.svg", self.errors()[0], bad)

    def test_a_diagram_label_in_a_public_section_is_scanned(self):
        self.write(self.with_diagram())
        self.diagram('<svg><text>reaches 192.168.1.1</text></svg>')
        err = self.errors()[0]
        self.assertIn("diagram flow", err)
        self.assertIn("192.168.1.1", err)

    def test_a_fact_alone_on_a_line_yields_a_table_with_its_cells_made_inert(self):
        self.write(PAGE)
        self.build()
        private = (self.out / "private" / "patchwatch.html").read_text()
        self.assertIn("<table>", private)
        self.assertIn("a|b", private)
        self.assertNotIn("<script>", private)
        self.assertIn("&lt;script&gt;", private)

    def test_a_collector_that_cannot_read_says_so_with_the_reason_and_the_build_goes_on(self):
        self.write(PAGE)
        self.build()
        private = (self.out / "private" / "patchwatch.html").read_text()
        self.assertIn("Ledger: could not read (ledger locked).", private)
        self.assertIn("could not read (boom failed: KeyError", private)

    def test_text_above_the_first_heading_is_refused(self):
        self.write(PAGE.replace("---\n\n## What it is", "---\n\nStray words.\n\n## What it is"))
        [err] = self.errors()
        self.assertRegex(err, r"patchwatch.md:14: text above the first section heading")

    def test_a_first_level_heading_is_text_above_the_first_section(self):
        self.write(PAGE.replace("---\n\n## What it is", "---\n\n# Patch Watch\n\n## What it is"))
        self.assertIn("text above the first section heading", self.errors()[0])

    def test_an_unknown_fact_fails_the_build(self):
        self.write(PAGE.replace("{{fact count}}", "{{fact nosuch}}"))
        [err] = self.errors()
        self.assertEqual(err, "patchwatch.md:20: unknown fact nosuch")

    def test_a_malformed_fact_block_fails_the_build(self):
        self.write(PAGE.replace("{{fact count}}", "{{ fact Count }}"))
        self.assertIn("not a well-formed fact block", self.errors()[0])

    def test_a_table_fact_inline_fails_the_build(self):
        self.write(PAGE.replace("{{fact count}}", "{{fact rows}}"))
        self.assertIn("fact rows yields a table; put it alone on a line", self.errors()[0])

    def test_a_fact_inside_a_public_section_fails_the_build(self):
        self.write(PAGE.replace("It watches software", "It watches {{fact count}} things,"))
        [err] = self.errors()
        self.assertEqual(err, "patchwatch.md:16: a fact block in the public section 'What it is'")

    def test_a_fact_inside_a_public_section_fails_even_when_unknown_or_malformed(self):
        for planted in ("{{fact nosuch}}", "{{ oops"):
            with self.subTest(planted=planted):
                self.write(PAGE.replace("It watches software", f"It watches {planted}"))
                self.assertIn("a fact block in the public section", self.errors()[0])

    def test_the_scan_fails_on_each_kind_of_leak_and_names_the_line(self):
        cases = {
            "private address 192.168.20.5": "reach it at 192.168.20.5 today",
            "private address 10.1.2.3": "or 10.1.2.3",
            "private address 172.20.0.5": "or 172.20.0.5",
            "private address 100.101.102.103": "the tailnet node 100.101.102.103",
            "host name Gateway1": "the guest Pi Gateway1 does it",
            "private address 10.0.0.9": "it ends a sentence at 10.0.0.9.",
            "host name nas.local": "on nas.local",
            "home-directory path ~/": "kept in ~/code/patchwatch",
            "home-directory path /Users/": "kept in /Users/someone/x",
            "launchd label com.example.patchwatch-weekly": "the job com.example.patchwatch-weekly",
            "hardware address dc:a6:32:01:02:03": "its MAC dc:a6:32:01:02:03",
            "email address someone@example.com": "write to someone@example.com",
            "phone number (212) 555-0134": "call (212) 555-0134",
            "phone number +44 20 7946 0958": "or +44 20 7946 0958",
        }
        for expected, sentence in cases.items():
            with self.subTest(expected=expected):
                self.write(PAGE.replace("It watches software for published flaws.", sentence))
                errs = self.errors()
                self.assertTrue(any(e.startswith(f"patchwatch.md:16: {expected}") for e in errs), errs)

    def test_the_scan_leaves_ordinary_prose_dates_and_versions_alone(self):
        self.write(PAGE.replace("It watches software for published flaws.",
                                "Since 2026-11-18 it has read 3 lanes; CVSS 3.1 and 8.8 scores; 1.2.3.4 is public."))
        self.build()

    def test_a_leak_in_the_title_fails_the_scan(self):
        self.write(PAGE.replace("title: Patch Watch", "title: Patch Watch on gateway1"))
        self.assertTrue(any("title: host name gateway1" in e for e in self.errors()))

    def test_a_private_section_may_hold_anything_the_scan_would_refuse(self):
        self.write(PAGE.replace("It reads", "On 192.168.20.5 (gateway1, ~/code) it reads"))
        self.build()

    def test_a_failed_build_leaves_the_previous_output_in_place(self):
        self.write(PAGE)
        self.build()
        before = (self.out / "public" / "patchwatch.html").read_text()
        self.write(PAGE.replace("It watches software for published flaws.", "Lives on 10.0.0.9."))
        self.errors()
        self.assertEqual((self.out / "public" / "patchwatch.html").read_text(), before)
        self.assertEqual(sorted(p.name for p in self.out.iterdir()), ["private", "public"])

    def test_the_index_lists_pages_by_group_in_the_order_the_settings_give(self):
        self.write(PAGE)
        self.write(PAGE.replace("title: Patch Watch", "title: Home router").replace("group: Watching it",
                                                                                   "group: Network"), "router.md")
        self.build()
        private = (self.out / "private" / "index.html").read_text()
        public = (self.out / "public" / "index.html").read_text()
        self.assertLess(private.index("<h2>Network</h2>"), private.index("<h2>Watching it</h2>"))
        self.assertIn('<a href="router.html">Home router</a>', public)
        self.assertIn("Watches my projects", private)
        self.assertIn("Watches my projects", public, "the summary shows on both indexes, scanned on the public one")

    def test_a_broken_page_fails_the_whole_build(self):
        self.write(PAGE)
        self.write("no header\n", "broken.md")
        errs = self.errors()
        self.assertEqual(errs, ["broken.md:1: a page must open with a --- header"])
        self.assertFalse((self.out / "public").exists())


class Header(unittest.TestCase):
    def page(self, text):
        with tempfile.TemporaryDirectory() as tmp:
            p = Path(tmp) / "x.md"
            p.write_text(textwrap.dedent(text))
            return parse_page(p)

    def test_refusals(self):
        good = PAGE
        cases = {
            "header lacks reviewed_by": good.replace("reviewed_by: Sam\n", ""),
            "reviewed must be a date": good.replace("reviewed: 2026-11-26", "reviewed: yesterday"),
            "unknown header field owner": good.replace("group:", "owner: me\ngroup:"),
            "unknown source kind hosts": good.replace("  board: patch", "  hosts: [x]"),
            "nested collections are not supported": good.replace("[~/code/patchwatch]", "[[a]]"),
            "unsupported YAML value": good.replace("summary: Watches", "summary: &anchor Watches"),
            "unexpected indentation": good.replace("  board: patch", "    board: patch"),
            "the header is never closed": good.replace("---\n\n## What", "\n## What"),
            "the only mark a heading takes": good.replace("## Where it runs", "## Where it runs {private}"),
            "a code fence is never closed": good + "\n```\nopen\n",
        }
        for expected, text in cases.items():
            with self.subTest(expected=expected):
                with self.assertRaises(PageError) as cm:
                    self.page(text)
                self.assertIn(expected, str(cm.exception))

    def test_a_heading_inside_a_code_fence_is_not_a_section(self):
        p = self.page(PAGE + "\n```\n## not a section\n```\n")
        self.assertEqual([s.title for s in p.sections], ["What it is", "Where it runs"])
        self.assertEqual([s.public for s in p.sections], [True, False])

    def test_the_header_reads_lists_and_one_nested_level(self):
        h = self.page(PAGE).header
        self.assertEqual(h["sources"]["launchd"], ["com.example.patchwatch", "com.example.patchwatch-weekly"])
        self.assertEqual(h["designs"], ["2026-01-10 Patch watcher design"])


class Collectors(unittest.TestCase):
    def test_no_shipped_collector_logs_in_to_another_machine(self):
        for path in sorted((REPO / "housedocs" / "collectors").glob("*.py")) + [REPO / "housedocs" / "facts.py"]:
            source = path.read_text().lower()
            for word in ("ssh", "scp", "sftp", "rsync", "paramiko", "telnet"):
                self.assertNotRegex(source, rf"['\"/]{word}\b", f"{path.name}: {word}")

    def test_the_shipped_collectors_are_registered(self):
        for name in ("git-last-commit", "repo-log", "launchd-jobs", "disk-free"):
            self.assertIn(name, facts.REGISTRY)

    def test_a_plugin_folder_from_the_settings_adds_collectors(self):
        with tempfile.TemporaryDirectory() as tmp:
            (Path(tmp) / "mine.py").write_text(
                "from housedocs.facts import collector\n\n"
                "@collector('test-plugin-hello')\ndef hello(args):\n    return 'hi ' + ' '.join(args)\n")
            (Path(tmp) / "_skipped.py").write_text("raise SystemExit('loaded a private file')\n")
            facts.load_plugins([Path(tmp)])
            self.assertEqual(facts.REGISTRY["test-plugin-hello"](["there"]), "hi there")
            facts.load_plugins([Path(tmp)])  # loading again registers nothing twice
        with self.assertRaises(FileNotFoundError):
            facts.load_plugins([Path("/nonexistent/collectors")])

    def test_the_example_collector_reads_free_space(self):
        self.assertRegex(facts.REGISTRY["disk-free"]([str(REPO)]), r"^\d+ GiB free of \d+ GiB$")
        with self.assertRaises(CouldNotRead):
            facts.REGISTRY["disk-free"](["/nonexistent/path"])

    def test_git_collectors_read_a_repository(self):
        import subprocess
        with tempfile.TemporaryDirectory() as tmp:
            run = lambda *a: subprocess.run(["git", "-C", tmp, *a], check=True, capture_output=True)  # noqa: E731
            run("init", "-q")
            run("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "first light")
            self.assertTrue(facts.REGISTRY["git-last-commit"]([tmp]).endswith(" first light"))
            table = facts.REGISTRY["repo-log"]([tmp, "5"])
            self.assertEqual([r[1] for r in table.rows], ["first light"])
            with self.assertRaises(CouldNotRead):
                facts.REGISTRY["repo-log"]([tmp, "99"])

    def test_schedule_in_words(self):
        schedule = facts.REGISTRY["launchd-jobs"].__globals__["schedule"]
        self.assertEqual(schedule({"StartCalendarInterval": {"Weekday": 1, "Hour": 7, "Minute": 0}}),
                         "Mondays at 07:00")
        self.assertEqual(schedule({"StartCalendarInterval": {"Hour": 4, "Minute": 45}}), "daily at 04:45")
        self.assertEqual(schedule({"KeepAlive": True}), "kept running")
        self.assertEqual(schedule({"StartInterval": 300}), "every 300 seconds")
        self.assertEqual(schedule({}), "on demand")


class Sources(unittest.TestCase):
    def test_host_names_come_from_the_settings_and_an_ssh_config(self):
        with tempfile.TemporaryDirectory() as tmp:
            cfg = Path(tmp) / "config"
            cfg.write_text("Host netmap 203.0.113.7\n  HostName 203.0.113.7\nHost *\n  User x\n")
            self.assertEqual(ssh_hosts(cfg), {"netmap", "203.0.113.7"})
            s = config.from_dict({"scan": {"hosts": ["gateway1", "pi"], "ssh_config": str(cfg)}})
            self.assertEqual(host_names(s), {"gateway1", "netmap", "203.0.113.7"}, "names under 3 letters drop")
            s = config.from_dict({"scan": {"hosts": ["gateway1"], "ssh_config": ""}})
            self.assertEqual(host_names(s), {"gateway1"})

    def test_no_host_names_refuses_to_scan(self):
        s = config.from_dict({"scan": {"hosts": [], "ssh_config": "/nonexistent/ssh_config"}})
        with self.assertRaises(RuntimeError):
            host_names(s)


class Settings(unittest.TestCase):
    def write(self, text):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        path = Path(self.tmp.name) / "config.toml"
        path.write_text(textwrap.dedent(text))
        return path

    def test_a_missing_file_gives_the_defaults(self):
        s = config.load("/nonexistent/config.toml")
        self.assertIsNone(s.source)
        self.assertEqual(s.limits, {"commits": 5, "files": 1, "cards": 3})
        self.assertEqual(s.get("serve", "bind"), "127.0.0.1")
        self.assertEqual([str(n) for n in s.allow], ["127.0.0.0/8", "::1/128"])
        self.assertEqual(s.board_command, "")

    def test_values_are_read_and_paths_resolved(self):
        s = config.load(self.write("""\
            [site]
            root = "~/docs-here"
            out = "/srv/built"
            groups = ["Network"]
            [staleness]
            commits = 0
            [serve]
            allow = ["127.0.0.1", "100.64.0.0/10"]
            """))
        self.assertEqual(s.root, Path.home() / "docs-here")
        self.assertEqual(s.pages, Path.home() / "docs-here" / "pages")
        self.assertEqual(s.out, Path("/srv/built"))
        self.assertEqual(s.limits["commits"], 0)
        self.assertIn(ipaddress.ip_network("100.64.0.0/10"), s.allow)

    def test_the_env_variable_names_the_file(self):
        path = self.write('[site]\nname = "From env"\n')
        old = os.environ["HOUSE_DOCS_CONFIG"]
        os.environ["HOUSE_DOCS_CONFIG"] = str(path)
        try:
            self.assertEqual(config.load().name, "From env")
        finally:
            os.environ["HOUSE_DOCS_CONFIG"] = old

    def test_refusals(self):
        cases = {
            "unknown table [sitee]": "[sitee]\nname = 'x'\n",
            "unknown setting site.nmae": "[site]\nnmae = 'x'\n",
            "staleness.commits must be int": "[staleness]\ncommits = '5'\n",
            "scan.hosts must be a list of strings": "[scan]\nhosts = [1, 2]\n",
            "staleness.files can't be negative": "[staleness]\nfiles = -1\n",
            "serve.port must be between": "[serve]\nport = 70000\n",
            "not an address or network": "[serve]\nallow = ['everyone']\n",
            "Expected": "[site\n",
        }
        for expected, text in cases.items():
            with self.subTest(expected=expected):
                with self.assertRaises(config.ConfigError) as cm:
                    config.load(self.write(text))
                self.assertIn(expected, str(cm.exception))


class Gate(unittest.TestCase):
    def test_only_the_listed_addresses_and_networks_get_an_answer(self):
        loopback = config.load("/nonexistent").allow
        self.assertTrue(allowed("127.0.0.1", loopback))
        self.assertTrue(allowed("::1", loopback))
        self.assertFalse(allowed("100.101.102.103", loopback), "loopback alone by default")
        nets = config.from_dict({"serve": {"allow": ["127.0.0.0/8", "100.64.0.0/10", "192.168.1.20"]}}).allow
        self.assertTrue(allowed("100.101.102.103", nets))
        self.assertTrue(allowed("::ffff:100.101.102.103", nets))
        self.assertTrue(allowed("192.168.1.20", nets))
        self.assertFalse(allowed("192.168.1.99", nets))
        self.assertFalse(allowed("8.8.8.8", nets))
        self.assertFalse(allowed("not an address", nets))


if __name__ == "__main__":
    unittest.main()
