"""One page: a YAML header and a run of second-level sections.

The header is read by a small strict reader, not a YAML library: scalars,
flow lists ([a, b]) and one level of nested mapping, nothing else. Anything
it does not understand stops the build, as does any text above the first
second-level heading.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from datetime import date
from pathlib import Path

REQUIRED = ("title", "group", "summary", "reviewed", "reviewed_by")
OPTIONAL = ("sources", "designs", "my_own", "my_own_url", "public_summary", "public")
SOURCE_KEYS = ("repos", "files", "launchd", "board")
SLUG = re.compile(r"^[a-z0-9][a-z0-9-]*$")
HEADING = re.compile(r"^## (.+?)\s*$")
PUBLIC_MARK = re.compile(r"\s*\{public\}$")
FENCE = re.compile(r"^(```|~~~)")


class PageError(ValueError):
    """A page the builder refuses; the message names the file and line."""


@dataclass
class Section:
    title: str
    public: bool
    line: int  # 1-based line of the heading in the page file
    body: list[tuple[int, str]] = field(default_factory=list)  # (line, text)


@dataclass
class Page:
    slug: str
    path: Path
    header: dict
    sections: list[Section]

    @property
    def title(self) -> str:
        return self.header["title"]

    @property
    def group(self) -> str:
        return self.header["group"]


def _scalar(text: str, where: str):
    text = text.strip()
    if not text:
        raise PageError(f"{where}: empty value")
    if text[0] in "\"'":
        if len(text) < 2 or text[-1] != text[0]:
            raise PageError(f"{where}: unterminated quote")
        return text[1:-1]
    if text[0] in "{&*!|>%@`":
        raise PageError(f"{where}: unsupported YAML value {text!r}")
    return text


def _value(text: str, where: str):
    text = text.strip()
    if text.startswith("["):
        if not text.endswith("]"):
            raise PageError(f"{where}: a list must close on the same line")
        inner = text[1:-1].strip()
        if not inner:
            return []
        items, buf, quote = [], "", ""
        for ch in inner:
            if quote:
                buf += ch
                if ch == quote:
                    quote = ""
            elif ch in "\"'":
                buf += ch
                quote = ch
            elif ch == ",":
                items.append(_scalar(buf, where))
                buf = ""
            elif ch in "[]{}":
                raise PageError(f"{where}: nested collections are not supported")
            else:
                buf += ch
        if quote:
            raise PageError(f"{where}: unterminated quote")
        items.append(_scalar(buf, where))
        return items
    return _scalar(text, where)


def parse_header(lines: list[str], name: str) -> dict:
    """lines are the header's lines between the --- fences; numbering starts at line 2."""
    header: dict = {}
    parent: str | None = None
    for i, raw in enumerate(lines, start=2):
        where = f"{name}:{i}"
        if not raw.strip() or raw.lstrip().startswith("#"):
            continue
        if "\t" in raw:
            raise PageError(f"{where}: tabs are not allowed in the header")
        indent = len(raw) - len(raw.lstrip(" "))
        key, sep, rest = raw.strip().partition(":")
        if not sep or not re.fullmatch(r"[a-z_]+", key):
            raise PageError(f"{where}: expected 'key: value', got {raw.strip()!r}")
        if indent == 0:
            if key in header:
                raise PageError(f"{where}: {key} given twice")
            if rest.strip():
                header[key] = _value(rest, where)
                parent = None
            else:
                header[key] = {}
                parent = key
        elif indent == 2 and parent is not None:
            if key in header[parent]:
                raise PageError(f"{where}: {parent}.{key} given twice")
            header[parent][key] = _value(rest, where)
        else:
            raise PageError(f"{where}: unexpected indentation")
    return header


def _check_header(header: dict, name: str) -> None:
    for key in REQUIRED:
        if key not in header:
            raise PageError(f"{name}: header lacks {key}")
        if not isinstance(header[key], str):
            raise PageError(f"{name}: {key} must be a single value")
    extra = set(header) - set(REQUIRED) - set(OPTIONAL)
    if extra:
        raise PageError(f"{name}: unknown header field {', '.join(sorted(extra))}")
    if header.get("public", "yes") not in ("yes", "no"):
        raise PageError(f"{name}: public must be yes or no")
    try:
        date.fromisoformat(header["reviewed"])
    except ValueError:
        raise PageError(f"{name}: reviewed must be a date like 2026-11-26, not {header['reviewed']!r}") from None
    sources = header.get("sources", {})
    if not isinstance(sources, dict):
        raise PageError(f"{name}: sources must be a mapping")
    bad = set(sources) - set(SOURCE_KEYS)
    if bad:
        raise PageError(f"{name}: unknown source kind {', '.join(sorted(bad))}")
    for key in ("repos", "files", "launchd"):
        if key in sources and not isinstance(sources[key], list):
            raise PageError(f"{name}: sources.{key} must be a list")
    if "board" in sources and not isinstance(sources["board"], str):
        raise PageError(f"{name}: sources.board must be one board slug")
    if "my_own_url" in header:
        if "my_own" not in header:
            raise PageError(f"{name}: my_own_url needs my_own")
        if not re.fullmatch(r"https://[A-Za-z0-9.-]+(/[A-Za-z0-9._~/%-]*)?", str(header["my_own_url"])):
            raise PageError(f"{name}: my_own_url must be a plain https address")
    if "designs" in header and not isinstance(header["designs"], list):
        raise PageError(f"{name}: designs must be a list")


def parse_page(path: Path) -> Page:
    name = path.name
    slug = path.stem
    if not SLUG.match(slug):
        raise PageError(f"{name}: a page file name must be lowercase letters, digits and hyphens")
    lines = path.read_text(encoding="utf-8").splitlines()
    if not lines or lines[0].strip() != "---":
        raise PageError(f"{name}:1: a page must open with a --- header")
    try:
        end = next(i for i in range(1, len(lines)) if lines[i].strip() == "---")
    except StopIteration:
        raise PageError(f"{name}: the header is never closed with ---") from None
    header = parse_header(lines[1:end], name)
    _check_header(header, name)

    sections: list[Section] = []
    in_fence = False
    for n in range(end + 1, len(lines)):
        text, lineno = lines[n], n + 1
        if FENCE.match(text):
            in_fence = not in_fence
        m = None if in_fence else HEADING.match(text)
        if m:
            title = m.group(1)
            public = bool(PUBLIC_MARK.search(title))
            title = PUBLIC_MARK.sub("", title).strip()
            if not title:
                raise PageError(f"{name}:{lineno}: a section heading needs a title")
            if "{" in title or "}" in title:
                raise PageError(f"{name}:{lineno}: the only mark a heading takes is {{public}} at its end")
            sections.append(Section(title, public, lineno))
            continue
        if not sections:
            if text.strip():
                raise PageError(f"{name}:{lineno}: text above the first section heading belongs to no section")
            continue
        sections[-1].body.append((lineno, text))
    if in_fence:
        raise PageError(f"{name}: a code fence is never closed")
    if not sections:
        raise PageError(f"{name}: a page needs at least one section")
    return Page(slug, path, header, sections)
