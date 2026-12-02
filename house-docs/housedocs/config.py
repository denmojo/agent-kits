"""Settings for house-docs, read from one TOML file.

The file is $HOUSE_DOCS_CONFIG when that is set, else ~/.config/house-docs/config.toml.
A missing file means every default below. A key the reader does not know stops the
program, so a misspelt setting can't be silently ignored. Paths may start with ~;
a relative path under [site] is read against site.root.

config.example.toml beside this package lists every key with its default.
"""

from __future__ import annotations

import ipaddress
import os
import tomllib
from dataclasses import dataclass, field
from pathlib import Path

DEFAULT_FILE = Path.home() / ".config" / "house-docs" / "config.toml"

DEFAULTS: dict[str, dict] = {
    "site": {
        "root": "~/house-docs",       # holds pages/, diagrams/, images/, cards/ and intro.md
        "out": "out",                 # the two cuts are built into out/private and out/public
        "name": "House Documentation",
        "groups": [],                 # index order for groups; groups not listed follow alphabetically
        "public_url": "",             # where the public cut is published; empty means no link-preview tags
        "logo": "",                   # an SVG for the top bar; empty means the built-in mark
        "favicon": "",                # a .ico copied into both cuts; empty means none
    },
    "tools": {
        "pandoc": "pandoc",           # a name on PATH or a full path
        "git": "git",
    },
    "scan": {
        "hosts": [],                  # machine names that must never reach the public cut
        "ssh_config": "~/.ssh/config",  # Host and HostName lines here are added to hosts; "" skips it
    },
    "serve": {
        "bind": "127.0.0.1",
        "port": 8796,
        "allow": ["127.0.0.0/8", "::1/128"],  # networks or single addresses that get an answer
    },
    "staleness": {
        "status": "~/.local/share/house-docs/staleness.json",
        "commits": 5,                 # a page is stale when any one count reaches its limit; 0 turns a limit off
        "files": 1,
        "cards": 3,
        "board_command": "",          # see README; empty turns board counting off
    },
    "coverage": {
        "launchd": "~/Library/LaunchAgents",  # launch agent property lists to check; "" skips them
        "launchd_prefix": "com.",     # only files starting with this are read
        "bin": "~/bin",               # commands to check; "" skips them
        "code": "~/code",             # repository folders to check; "" skips them
        "ignore": "~/.config/house-docs/ignore",  # entries to leave out, one per line; see ignore.example
    },
    "collectors": {
        "dirs": [],                   # extra folders of collector plugins, loaded after the built-in ones
    },
}


class ConfigError(ValueError):
    """The settings file can't be used; the message names the file and the key."""


def _path(value: str, base: Path | None = None) -> Path:
    p = Path(os.path.expanduser(value))
    if base is not None and not p.is_absolute():
        p = base / p
    return p


@dataclass
class Settings:
    source: Path | None
    raw: dict = field(repr=False)

    def get(self, table: str, key: str):
        return self.raw[table][key]

    # site
    @property
    def root(self) -> Path:
        return _path(self.raw["site"]["root"])

    def site_path(self, key: str) -> Path | None:
        value = self.raw["site"][key]
        return _path(value, self.root) if value else None

    @property
    def pages(self) -> Path:
        return self.root / "pages"

    @property
    def out(self) -> Path:
        return _path(self.raw["site"]["out"], self.root)

    @property
    def name(self) -> str:
        return self.raw["site"]["name"]

    @property
    def groups(self) -> list[str]:
        return list(self.raw["site"]["groups"])

    @property
    def public_url(self) -> str:
        return self.raw["site"]["public_url"].rstrip("/")

    # tools
    @property
    def pandoc(self) -> str:
        return os.path.expanduser(self.raw["tools"]["pandoc"])

    @property
    def git(self) -> str:
        return os.path.expanduser(self.raw["tools"]["git"])

    # scan
    @property
    def scan_hosts(self) -> list[str]:
        return list(self.raw["scan"]["hosts"])

    @property
    def ssh_config(self) -> Path | None:
        value = self.raw["scan"]["ssh_config"]
        return _path(value) if value else None

    # serve
    @property
    def allow(self) -> list:
        return [ipaddress.ip_network(n, strict=False) for n in self.raw["serve"]["allow"]]

    # coverage
    @property
    def coverage_settings(self) -> dict[str, str]:
        return dict(self.raw["coverage"])

    # staleness
    @property
    def status(self) -> Path:
        return _path(self.raw["staleness"]["status"])

    @property
    def limits(self) -> dict[str, int]:
        return {k: self.raw["staleness"][k] for k in ("commits", "files", "cards")}

    @property
    def board_command(self) -> str:
        return self.raw["staleness"]["board_command"]

    @property
    def collector_dirs(self) -> list[Path]:
        return [_path(d) for d in self.raw["collectors"]["dirs"]]


def _check(raw: dict, where: str) -> dict:
    merged: dict[str, dict] = {t: dict(v) for t, v in DEFAULTS.items()}
    for table, values in raw.items():
        if table not in DEFAULTS:
            raise ConfigError(f"{where}: unknown table [{table}]")
        if not isinstance(values, dict):
            raise ConfigError(f"{where}: [{table}] must be a table")
        for key, value in values.items():
            if key not in DEFAULTS[table]:
                raise ConfigError(f"{where}: unknown setting {table}.{key}")
            default = DEFAULTS[table][key]
            if isinstance(default, bool) or type(value) is not type(default):
                raise ConfigError(f"{where}: {table}.{key} must be {type(default).__name__}, "
                                  f"not {type(value).__name__}")
            if isinstance(default, list) and not all(isinstance(v, str) for v in value):
                raise ConfigError(f"{where}: {table}.{key} must be a list of strings")
            merged[table][key] = value
    for key in ("commits", "files", "cards"):
        if merged["staleness"][key] < 0:
            raise ConfigError(f"{where}: staleness.{key} can't be negative")
    if not 0 < merged["serve"]["port"] < 65536:
        raise ConfigError(f"{where}: serve.port must be between 1 and 65535")
    for net in merged["serve"]["allow"]:
        try:
            ipaddress.ip_network(net, strict=False)
        except ValueError:
            raise ConfigError(f"{where}: serve.allow holds {net!r}, which is not an address or network") from None
    return merged


def load(path: Path | str | None = None) -> Settings:
    """Read the settings file; a missing file gives the defaults."""
    if path is None:
        path = os.environ.get("HOUSE_DOCS_CONFIG") or DEFAULT_FILE
    path = Path(os.path.expanduser(str(path)))
    try:
        text = path.read_text(encoding="utf-8")
    except FileNotFoundError:
        return Settings(None, _check({}, str(path)))
    except OSError as err:
        raise ConfigError(f"{path}: {err.strerror}") from None
    try:
        raw = tomllib.loads(text)
    except tomllib.TOMLDecodeError as err:
        raise ConfigError(f"{path}: {err}") from None
    return Settings(path, _check(raw, str(path)))


def from_dict(raw: dict) -> Settings:
    """Settings from a dict shaped like the file, for tests."""
    return Settings(None, _check(raw, "settings"))
