"""Which launch agents, commands and repositories no page names (docs-40).

Staleness (staleness.py) counts only pages that exist, so a system nobody wrote a
page for is invisible. This reads three places and prints every entry that no page
names, grouped by kind:

  launch agents   the labels of the property lists in [coverage] launchd that start with launchd_prefix
  commands        the entries of [coverage] bin
  repositories    the folders of [coverage] code

An entry is named when its name appears in any page file, header or text, as a
whole word: in `sources`, in a path, or in prose. A command with an extension also
counts under its bare name. Tests, backup copies (.bak), __pycache__, the retired
folder and hidden entries are skipped by rule and never counted. Entries listed in
the ignore file ([coverage] ignore; one per line, # starts a comment) are left out; only how many were
left out is printed.

Read only: no page and no status file is touched.
"""

from __future__ import annotations

import os
import plistlib
import re
from dataclasses import dataclass, field
from pathlib import Path

KINDS = ("launchd", "bin", "code")
HEADINGS = {"launchd": "Launch agents", "bin": "Commands", "code": "Repositories"}
SKIP_NAMES = {"__pycache__", "retired", "tests", "test"}


@dataclass
class Roots:
    """Where to look. Folders are kept as written (so `~/bin` prints as `~/bin`); an empty one skips that kind."""
    launchd: str = "~/Library/LaunchAgents"
    launchd_prefix: str = "com."
    bin: str = "~/bin"
    code: str = "~/code"
    ignore: str = "~/.config/house-docs/ignore"


@dataclass
class Result:
    unnamed: dict = field(default_factory=lambda: {k: [] for k in KINDS})
    total: dict = field(default_factory=lambda: {k: 0 for k in KINDS})
    ignored: int = 0


def _path(text: str) -> Path:
    return Path(os.path.expanduser(text))


def skipped(name: str) -> bool:
    """The skip rules, by entry name."""
    if name.startswith(".") or name in SKIP_NAMES or ".bak" in name:
        return True
    stem = name.rsplit(".", 1)[0]
    return name.startswith(("test_", "test-")) or stem.endswith(("_test", "-test"))


def read_ignore(path: str) -> set[str]:
    """The ignore file as a set of expanded entries; a missing file ignores nothing."""
    if not path:
        return set()
    try:
        lines = _path(path).read_text(encoding="utf-8").splitlines()
    except FileNotFoundError:
        return set()
    out = set()
    for line in lines:
        line = line.split("#", 1)[0].strip()
        if line:
            out.add(os.path.expanduser(line))
    return out


def _label(plist: Path) -> str:
    try:
        label = plistlib.loads(plist.read_bytes()).get("Label")
    except (OSError, plistlib.InvalidFileException, ValueError):
        label = None
    return label if isinstance(label, str) and label else plist.stem


def entries(roots: Roots) -> dict[str, list[tuple[str, list[str]]]]:
    """Every entry to check, as (name shown and ignored by, [words that count as naming it])."""
    found: dict[str, list[tuple[str, list[str]]]] = {k: [] for k in KINDS}
    if roots.launchd and _path(roots.launchd).is_dir():
        for plist in sorted(_path(roots.launchd).glob(f"{roots.launchd_prefix}*.plist")):
            if not skipped(plist.name):
                label = _label(plist)
                found["launchd"].append((label, [label]))
    for kind, folder, dirs_only in (("bin", roots.bin, False), ("code", roots.code, True)):
        if not folder or not _path(folder).is_dir():
            continue
        for entry in sorted(_path(folder).iterdir(), key=lambda p: p.name):
            if skipped(entry.name) or (dirs_only and not entry.is_dir()):
                continue
            words = [entry.name]
            stem, dot, _ = entry.name.rpartition(".")
            if dot and stem and not dirs_only:
                words.append(stem)
            found[kind].append((f"{folder.rstrip('/')}/{entry.name}", words))
    return found


def page_text(pages: Path) -> str:
    return "\n".join(p.read_text(encoding="utf-8") for p in sorted(Path(pages).glob("*.md")))


def named(words: list[str], text: str) -> bool:
    return any(re.search(rf"(?<![\w.-]){re.escape(w)}(?![\w-])", text) for w in words)


def coverage(pages: Path, roots: Roots) -> Result:
    text = page_text(pages)
    ignore = read_ignore(roots.ignore)
    result = Result()
    for kind, items in entries(roots).items():
        result.total[kind] = len(items)
        for shown, words in items:
            if named(words, text):
                continue
            if os.path.expanduser(shown) in ignore:
                result.ignored += 1
            else:
                result.unnamed[kind].append(shown)
    return result


def report(result: Result) -> str:
    lines = []
    for kind in KINDS:
        found = result.unnamed[kind]
        lines.append(f"{HEADINGS[kind]}: {len(found)} of {result.total[kind]} named in no page")
        lines.extend(f"  {name}" for name in found)
    lines.append(f"Left out by the ignore file: {result.ignored}")
    return "\n".join(lines)
