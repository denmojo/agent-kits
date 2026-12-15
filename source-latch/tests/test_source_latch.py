#!/usr/bin/env python3
"""Tests for the source latch. Run: python3 tests/test_source_latch.py

Set HOOKS_DIR to test installed copies instead of the files beside this folder."""
import importlib.util
import json
import os
import subprocess
import sys
import tempfile
import unittest

HOOKS = os.environ.get("HOOKS_DIR") or os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PROMPT = os.path.join(HOOKS, "source-latch-prompt.sh")
START = os.path.join(HOOKS, "source-latch-sessionstart.sh")
STOP = os.path.join(HOOKS, "source-stop.py")

sys.dont_write_bytecode = True
_spec = importlib.util.spec_from_file_location("source_stop", STOP)
_stop = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_stop)


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.state = os.path.join(self.tmp.name, "source.state")
        self.env = dict(os.environ, SOURCE_STATE=self.state)

    def tearDown(self):
        self.tmp.cleanup()

    def run_hook(self, argv, stdin):
        r = subprocess.run(argv, input=stdin, capture_output=True, text=True,
                           env=self.env, timeout=20)
        self.assertEqual(r.returncode, 0, r.stderr)
        return r.stdout

    def prompt(self, text):
        return self.run_hook(["bash", PROMPT], json.dumps({"prompt": text}))

    def read(self):
        if not os.path.exists(self.state):
            return None
        with open(self.state) as f:
            return f.read().strip()

    def set(self, value):
        with open(self.state, "w") as f:
            f.write(value + "\n")


class PromptHook(Base):
    def test_on(self):
        out = self.prompt("source on")
        self.assertEqual(self.read(), "on")
        self.assertIn("source latch set by hook: on", out)
        self.assertIn("(unchecked)", out)

    def test_off(self):
        self.set("on")
        out = self.prompt("Source off.")
        self.assertEqual(self.read(), "off")
        self.assertIn("source latch set by hook: off", out)
        self.assertNotIn("(unchecked)", out)

    def test_opening_with_a_following_clause(self):
        self.prompt("source on, then check the nas")
        self.assertEqual(self.read(), "on")

    def test_alone_on_a_line(self):
        self.prompt("check the router\nsource on\nthanks")
        self.assertEqual(self.read(), "on")

    def test_mid_sentence_ignored(self):
        for text in ("should I type source on here?", "source on the nas is stale",
                     "the card says 'source off' does it", "source ~/.zshrc",
                     "look:\nsource on, then what?"):
            self.assertEqual(self.prompt(text), "", text)
            self.assertIsNone(self.read(), text)

    def test_rule_injected_every_turn_while_on(self):
        self.set("on")
        out = self.prompt("what is on the board")
        self.assertIn("(unchecked)", out)
        self.assertIn("chat replies only", out)
        self.assertNotIn("set by hook", out)

    def test_silent_when_off_or_missing(self):
        self.assertEqual(self.prompt("hello"), "")
        self.set("off")
        self.assertEqual(self.prompt("hello"), "")

    def test_bad_input_never_fails_the_turn(self):
        self.assertEqual(self.run_hook(["bash", PROMPT], "not json"), "")
        self.assertEqual(self.run_hook(["bash", PROMPT], ""), "")


class SessionStartHook(Base):
    def test_reinjects_when_on(self):
        self.set("on")
        d = json.loads(self.run_hook(["bash", START], "{}"))
        self.assertEqual(d["hookSpecificOutput"]["hookEventName"], "SessionStart")
        self.assertIn("(unchecked)", d["hookSpecificOutput"]["additionalContext"])

    def test_silent_when_off_or_missing(self):
        self.assertEqual(self.run_hook(["bash", START], "{}"), "")
        self.set("off")
        self.assertEqual(self.run_hook(["bash", START], "{}"), "")


class QuietStderr(Base):
    def test_missing_state_prints_no_error(self):
        for hook in (START, PROMPT):
            r = subprocess.run(["bash", hook], input='{"prompt": "hi"}', capture_output=True,
                               text=True, env=self.env, timeout=20)
            self.assertEqual((r.returncode, r.stdout, r.stderr), (0, "", ""), hook)


class StopHook(Base):
    BARE = "The config lives in ~/.claude/settings.json and it is fine."

    def setUp(self):
        super().setUp()
        self.set("on")

    def stop(self, text, **extra):
        payload = dict(last_assistant_message=text, **extra)
        out = self.run_hook(["python3", STOP], json.dumps(payload))
        return json.loads(out) if out.strip() else None

    def assertBlocks(self, text):
        d = self.stop(text)
        self.assertIsNotNone(d, text)
        self.assertEqual(d["decision"], "block")
        self.assertIn("(unchecked)", d["reason"])

    def test_bare_reply_with_a_path_blocks(self):
        self.assertBlocks(self.BARE)

    def test_bare_ip_host_and_config_key_block(self):
        self.assertBlocks("The server answers at 192.0.2.10 today.")
        self.assertBlocks("Forgejo on git.lan has no mailer.")
        self.assertBlocks("Set `stop_hook_active` and it stops.")
        self.assertBlocks("See app.ini for that.")

    def test_configured_host_blocks(self):
        if not _stop.HOSTS:
            self.skipTest("HOSTS is empty in the settings block")
        self.assertBlocks("The backup on %s finished." % _stop.HOSTS[0])

    def test_tagged_reply_passes(self):
        for tag in ("(unchecked)", "(app.ini: no [mailer] section)", "(`ls`)", "(README)",
                    "(DB: key verified)", "(general behaviour)",
                    "(from `~/code/vsearch/README.md`)",
                    "(`git log` on the nas's bare repo and locally)"):
            self.assertIsNone(self.stop(self.BARE + " " + tag), tag)

    def test_ordinary_parentheses_are_not_a_tag(self):
        self.assertBlocks(self.BARE + " (the second one)")
        self.assertBlocks(self.BARE + " [docs](https://example.com/a/b)")
        self.assertBlocks(self.BARE + " Run `foo(a/b)` later.")

    def test_plain_general_reply_passes(self):
        self.assertIsNone(self.stop(
            "Git keeps history and/or branches 24/7. Use /clear to reset. "
            "See https://example.com/docs/page.html for more."))

    def test_stop_hook_active_passes(self):
        self.assertIsNone(self.stop(self.BARE, stop_hook_active=True))

    def test_off_and_missing_exit_before_parsing(self):
        self.set("off")
        self.assertEqual(self.run_hook(["python3", STOP], "not json"), "")
        os.remove(self.state)
        self.assertEqual(self.run_hook(["python3", STOP], "not json"), "")

    def test_transcript_fallback_reads_only_final_text(self):
        path = os.path.join(self.tmp.name, "t.jsonl")

        def said(text):
            return {"type": "assistant",
                    "message": {"content": [{"type": "text", "text": text}]}}

        rows = [
            {"type": "user", "message": {"content": "hi"}},
            said("Looking (unchecked)."),
            {"type": "user", "message": {"content": [{"type": "tool_result", "content": "x"}]}},
            said(self.BARE),
        ]
        with open(path, "w") as f:
            f.write("".join(json.dumps(r) + "\n" for r in rows))
        out = self.run_hook(["python3", STOP], json.dumps({"transcript_path": path}))
        self.assertEqual(json.loads(out)["decision"], "block")


if __name__ == "__main__":
    unittest.main()
