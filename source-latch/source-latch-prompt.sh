#!/usr/bin/env bash
# source-latch-prompt.sh: UserPromptSubmit hook behind the `source on` /
# `source off` prompts. Sets the latch from the user's typed line before the
# model sees the prompt, and while the latch is on injects the claim-tagging
# rule on every turn. source-latch-sessionstart.sh re-injects the same text
# (--rule) and source-stop.py checks the reply.
#
# Forms (case-insensitive, TRIGGER is "source" by default):
#   source on | source off     alone on a line, or opening the prompt and
#                              followed by punctuation ("source on, then ...")
# A mention mid-sentence is not a trigger. Never fails the turn.
set -u

# ---- Settings ----------------------------------------------------------
STATE_FILE="${SOURCE_STATE:-$HOME/.claude/source.state}"   # holds on or off
TRIGGER="source"                 # the word before on/off in the switch prompt
OWNER="the user's"               # possessive used in the rule: "Sam's", "my", "the user's"
RULE="source latch is ON. In chat replies, every claim about ${OWNER} machines, config or accounts carries what backs it, in parentheses in the sentence: the command, file, DB or output read this session, e.g. (\`ls\`), (app.ini: no mailer section), (README), or else (unchecked). General behaviour is labelled general, e.g. (general git behaviour). Run a one-command check instead of writing (unchecked) when you can. These tags go in chat replies only, never into notes, commits or any Write/Edit content."
# ------------------------------------------------------------------------

if [ "${1:-}" = "--rule" ]; then
    printf '%s\n' "$RULE"
    exit 0
fi

input=$(cat 2>/dev/null) || exit 0
[ -n "$input" ] || exit 0
command -v python3 >/dev/null 2>&1 || exit 0

SL_INPUT="$input" SL_STATE="$STATE_FILE" SL_RULE="$RULE" SL_TRIGGER="$TRIGGER" python3 - <<'PY'
import json, os, re, sys

try:
    prompt = json.loads(os.environ.get("SL_INPUT", "")).get("prompt") or ""
except Exception:
    sys.exit(0)

state_file = os.environ["SL_STATE"]
rule = os.environ["SL_RULE"]
word = re.escape(os.environ.get("SL_TRIGGER") or "source")

opening = re.search(r"\A\s*" + word + r"[ \t]+(on|off)[ \t]*(?=[.,;:!]|$)", prompt, re.I | re.M)
alone = re.search(r"^[ \t]*" + word + r"[ \t]+(on|off)[ \t]*[.!]?[ \t]*$", prompt, re.I | re.M)
m = opening or alone

if not m:
    try:
        with open(state_file) as f:
            if f.read().strip() == "on":
                print(rule)
    except Exception:
        pass
    sys.exit(0)

mode = m.group(1).lower()
try:
    with open(state_file, "w") as f:
        f.write(mode + "\n")
except Exception as e:
    print("source latch: hook FAILED to set %s (%s). Tell the user the latch did not change." % (mode, e))
    sys.exit(0)

if mode == "off":
    print("source latch set by hook: off. Stop tagging claims. Acknowledge in one line; do not write the state file.")
else:
    print("source latch set by hook: on. Acknowledge in one line; do not write the state file. " + rule)
PY
exit 0
