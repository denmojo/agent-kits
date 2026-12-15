#!/usr/bin/env python3
"""Stop hook for the source latch.

While the state file holds "on", a reply that names a path, host, IP or config
key and carries no evidence tag in parentheses is blocked once. The check is
regex only, with no model call, by design. It catches a reply that drops the
format, not a wrong tag or one bare claim beside tagged ones. Off or missing
state exits before stdin is read; every error passes.
"""
import json
import os
import re
import sys

# ---- Settings ----------------------------------------------------------
STATE = os.path.expanduser(os.environ.get("SOURCE_STATE") or "~/.claude/source.state")
HOSTS = []                       # bare machine names that count as setup claims, e.g. ["nas", "pi4"]
LOCAL_DOMAINS = ["lan", "ts.net"]  # name.<domain> counts as a host, e.g. printer.lan
OWNER = "the user's"             # possessive used in the block message
# ------------------------------------------------------------------------

IP = re.compile(r"\b(?:\d{1,3}\.){3}\d{1,3}\b")
_PATTERNS = [
    (r"~/[\w.-]+", 0),                                          # home path
    (r"(?<![\w/.~-])/[\w.-]+/[\w.-]+", 0),                      # absolute path
    (r"\b[\w.-]+/[\w./-]*\.[A-Za-z]\w{0,5}\b", 0),              # relative path
    (r"\b[\w-]+(?:\.[\w-]+)*\.(?:md|json|sh|py|ini|toml|ya?ml|conf|cfg|db|log|state|plist|env)\b", 0),
    (r"\b[A-Za-z][A-Za-z0-9]*(?:_[A-Za-z0-9]+)+\b", 0),         # config key
    (r"\b[A-Z][A-Z0-9]{2,}=", 0),                               # VAR=value
]
if HOSTS:
    _PATTERNS.append((r"\b(?:" + "|".join(map(re.escape, HOSTS)) + r")\b", re.I))
if LOCAL_DOMAINS:
    _PATTERNS.append((r"\b[\w-]+\.(?:" + "|".join(map(re.escape, LOCAL_DOMAINS)) + r")\b", re.I))
TERMS = [re.compile(p, f) for p, f in _PATTERNS]

EVIDENCE = re.compile(
    r"\bunchecked\b|\bgeneral\b|\bfrom memory\b|CODESPAN|~/|\w/[\w.-]+/"
    r"|\b[\w-]+\.(?:md|json|sh|py|ini|toml|ya?ml|conf|cfg|db|log|state|plist|env)\b"
    r"|^[\w .'-]{1,30}:\s"
    r"|\b(?:README|DB|CLI|ran|read|output|log|board view|this session|this turn)\b",
    re.I)
PARENS = re.compile(r"\(((?:[^()]|\([^()]*\))*)\)")


def tagged(text):
    text = re.sub(r"```.*?```", " ", text, flags=re.S)
    text = re.sub(r"`[^`\n]*`", "CODESPAN", text)
    text = re.sub(r"\]\([^)]*\)", "]", text)          # markdown link targets
    return any(EVIDENCE.search(m.group(1).strip()) for m in PARENS.finditer(text))


def names_setup(text):
    if IP.search(text):
        return True
    text = re.sub(r"\]\([^)]*\)|https?://[^\s)>\]]+", " ", text)
    return any(p.search(text) for p in TERMS)


def final_text(ev):
    text = ev.get("last_assistant_message")
    if text:
        return text
    last = ""
    with open(ev.get("transcript_path") or "", encoding="utf-8") as f:
        for line in f:
            try:
                d = json.loads(line)
            except Exception:
                continue
            content = (d.get("message") or {}).get("content")
            if d.get("type") == "user":
                if isinstance(content, str) or any(
                        isinstance(b, dict) and b.get("type") == "text" for b in content or []):
                    last = ""
            elif d.get("type") == "assistant" and isinstance(content, list):
                parts = [b.get("text", "") for b in content
                         if isinstance(b, dict) and b.get("type") == "text"]
                if parts:
                    last = "\n".join(parts)
    return last


def main():
    try:
        with open(STATE) as f:
            if f.read().strip() != "on":
                return
        ev = json.load(sys.stdin)
        if ev.get("stop_hook_active"):
            return
        text = "\n".join(l for l in final_text(ev).splitlines()
                         if not l.lstrip().startswith("\U0001f50a"))
        if not names_setup(text) or tagged(text):
            return
    except Exception:
        return
    print(json.dumps({
        "decision": "block",
        "reason": "source latch is on: this reply names a path, host, IP or config key "
                  "and carries no tag. Resend it with each claim about %s setup "
                  "followed by its evidence in parentheses (command, file or output read "
                  "this session) or (unchecked); label general behaviour as general." % OWNER}))


if __name__ == "__main__":
    main()
