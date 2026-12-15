#!/usr/bin/env bash
# source-latch-sessionstart.sh: SessionStart hook that re-injects the source
# latch rule so it survives /clear and /compact. The rule text lives in
# source-latch-prompt.sh, which must sit in the same folder. Off or missing
# latch: silent. Needs jq.
set -u

# ---- Settings ----------------------------------------------------------
state_file="${SOURCE_STATE:-$HOME/.claude/source.state}"   # same file as the prompt hook
# ------------------------------------------------------------------------

[ -r "$state_file" ] || exit 0
mode=$(tr -d '[:space:]' < "$state_file")
[ "$mode" = on ] || exit 0

rule=$(bash "$(dirname "${BASH_SOURCE[0]}")/source-latch-prompt.sh" --rule 2>/dev/null)
[ -n "$rule" ] || exit 0

jq -cn --arg ctx "$rule" \
    '{hookSpecificOutput:{hookEventName:"SessionStart",additionalContext:$ctx}}'
exit 0
