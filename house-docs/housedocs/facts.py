"""Fact blocks and the collectors that fill them.

A fact is written {{fact name arguments}}. Inline in a sentence it yields a
short text; alone on a line it may yield a table. One name maps to one
collector. A name the builder does not know fails the build. A collector that
cannot read its source puts "could not read" and the reason in that spot, and
the build carries on, because a blank would read as nothing being there.

Collectors are plugins: every .py file in housedocs/collectors/, then every .py
file in the folders listed under [collectors] dirs in the settings file. A
plugin registers its collectors with the @collector decorator below. Fact
blocks only ever run in private sections, so a collector may read anything
the machine holds; what it returns is escaped so it can't add markup.
"""

from __future__ import annotations

import importlib.util
import os
import re
import subprocess
from dataclasses import dataclass
from pathlib import Path
from typing import Callable

from .page import PageError

FACT = re.compile(r"\{\{fact\s+([a-z0-9][a-z0-9-]*)((?:\s+[^\s{}]+)*)\s*\}\}")
OPENER = re.compile(r"\{\{\s*fact\b|\{\{")
BUILTIN = Path(__file__).with_name("collectors")


class CouldNotRead(Exception):
    """A collector's source could not be read; the message says why."""


@dataclass
class Table:
    headers: list[str]
    rows: list[list[str]]


Collector = Callable[[list[str]], "str | Table"]
REGISTRY: dict[str, Collector] = {}
_SETTINGS = None


def collector(name: str):
    """Register a function as the collector for {{fact name ...}}."""
    def register(fn: Collector) -> Collector:
        if name in REGISTRY:
            raise ValueError(f"collector {name} registered twice")
        REGISTRY[name] = fn
        return fn
    return register


def settings():
    """The settings the program loaded, for collectors that need a tool path."""
    if _SETTINGS is None:
        from . import config
        return config.load()
    return _SETTINGS


def load_plugins(extra_dirs: list[Path] | None = None, settings_=None) -> dict[str, Collector]:
    """Import every collector plugin once: the built-in folder first, then each extra folder in order."""
    global _SETTINGS
    if settings_ is not None:
        _SETTINGS = settings_
    for folder in [BUILTIN, *(extra_dirs or [])]:
        folder = Path(folder)
        if not folder.is_dir():
            raise FileNotFoundError(f"collector folder {folder} does not exist")
        for path in sorted(folder.glob("*.py")):
            if path.name.startswith("_"):
                continue
            key = f"housedocs_collector_{abs(hash(str(path.resolve())))}"
            if key in _LOADED:
                continue
            spec = importlib.util.spec_from_file_location(key, path)
            module = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(module)
            _LOADED.add(key)
    return REGISTRY


_LOADED: set[str] = set()


def run(argv: list[str], timeout: int = 20) -> str:
    """Run a command and return its output, or raise CouldNotRead with the last line of its error."""
    try:
        out = subprocess.run(argv, capture_output=True, text=True, timeout=timeout)
    except (OSError, subprocess.TimeoutExpired) as err:
        raise CouldNotRead(f"{argv[0]}: {err}") from None
    if out.returncode != 0:
        reason = (out.stderr.strip().splitlines() or [f"exit {out.returncode}"])[-1]
        raise CouldNotRead(f"{os.path.basename(argv[0])}: {reason}")
    return out.stdout


def _escape(text: str) -> str:
    """Make collector output inert in markdown: no markup, no raw HTML, no table breaks."""
    text = text.replace("\n", " ").replace("\r", " ")
    return re.sub(r"([\\`*_\[\]<>|#!{}&~])", r"\\\1", text)


def _table_md(t: Table) -> list[str]:
    lines = ["| " + " | ".join(_escape(h) for h in t.headers) + " |",
             "| " + " | ".join("---" for _ in t.headers) + " |"]
    for row in t.rows:
        cells = [_escape(str(c)) for c in row] + [""] * (len(t.headers) - len(row))
        lines.append("| " + " | ".join(cells[: len(t.headers)]) + " |")
    return lines


def _call(name: str, args: list[str], registry: dict[str, Collector]):
    try:
        return registry[name](args)
    except CouldNotRead as err:
        return f"could not read ({err})"
    except Exception as err:  # a collector bug must not blank the page either
        return f"could not read ({name} failed: {type(err).__name__}: {err})"


def expand(lines: list[tuple[int, str]], where: str, registry: dict[str, Collector] | None = None
           ) -> list[tuple[int, str]]:
    """Fill every fact block in a private section's lines; returns (source line, text) pairs."""
    registry = REGISTRY if registry is None else registry
    out: list[tuple[int, str]] = []
    for lineno, text in lines:
        for m in FACT.finditer(text):
            if m.group(1) not in registry:
                raise PageError(f"{where}:{lineno}: unknown fact {m.group(1)}")
        if OPENER.search(FACT.sub("", text)):
            raise PageError(f"{where}:{lineno}: a {{{{ that is not a well-formed fact block")
        alone = FACT.fullmatch(text.strip())
        if alone:
            value = _call(alone.group(1), alone.group(2).split(), registry)
            if isinstance(value, Table):
                out += [(lineno, row) for row in _table_md(value)]
            else:
                out.append((lineno, _escape(value)))
            continue

        def inline(m: re.Match) -> str:
            value = _call(m.group(1), m.group(2).split(), registry)
            if isinstance(value, Table):
                raise PageError(f"{where}:{lineno}: fact {m.group(1)} yields a table; put it alone on a line")
            return _escape(value)

        out.append((lineno, FACT.sub(inline, text)))
    return out


def find_any(text: str) -> bool:
    """True when the text holds anything that opens a fact block, well formed or not."""
    return bool(OPENER.search(text))
