"""The public build's last gate.

After assembly the public cut is scanned for private address ranges (RFC 1918
and the 100.64.0.0/10 shared range Tailscale and carrier NAT use), the host
names listed under [scan] in the settings file and those in an ssh config,
home-directory paths, launchd labels, hardware addresses, email addresses and
phone numbers. One match fails the build and names the line.
"""

from __future__ import annotations

import ipaddress
import re
from pathlib import Path

PRIVATE_NETS = [ipaddress.ip_network(n) for n in
                ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "100.64.0.0/10")]
# A full stop after the address ends a sentence, so only a digit or ".digit" continues it.
IPV4 = re.compile(r"(?<![\d.])(\d{1,3}(?:\.\d{1,3}){3})(?!\d|\.\d)")
HOME = re.compile(r"(~/|/Users/|/home/|\$HOME\b|%USERPROFILE%)")
LAUNCHD = re.compile(r"\b(?:com|org|net|io|homebrew)\.[a-z0-9_-]+\.[a-z0-9_.-]*[a-z0-9]", re.I)
MAC = re.compile(r"\b[0-9a-f]{2}(?:[:-][0-9a-f]{2}){5}\b", re.I)
EMAIL = re.compile(r"\b[\w.+-]+@[\w-]+(?:\.[\w-]+)+\b")
PHONE = re.compile(r"(?<![\w-])(?:\+?1[\s.-]?)?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]\d{4}(?![\w-])"
                   r"|(?<![\w-])\+\d{1,3}[\s.-]?\d[\d\s.-]{6,}\d(?![\w-])")


def ssh_hosts(path: Path | None) -> set[str]:
    """Every Host alias and HostName in an ssh config, wildcard patterns left out."""
    names: set[str] = set()
    if path is None:
        return names
    try:
        text = path.read_text(encoding="utf-8")
    except OSError:
        return names
    for line in text.splitlines():
        parts = line.split("#", 1)[0].split()
        if len(parts) >= 2 and parts[0].lower() in ("host", "hostname"):
            names.update(p for p in parts[1:] if not any(c in p for c in "*?!"))
    return names


def host_names(settings) -> set[str]:
    """The names listed under [scan] hosts plus those in the ssh config it names. Names under three
    characters are dropped, since they would match ordinary words."""
    names = set(settings.scan_hosts) | ssh_hosts(settings.ssh_config)
    names = {n for n in names if len(n) >= 3}
    if not names:
        # A gate with nothing to compare against would pass anything.
        where = f" or {settings.ssh_config}" if settings.ssh_config else ""
        raise RuntimeError(f"no host names under [scan] hosts{where}; refusing to scan without them")
    return names


class Scanner:
    def __init__(self, hosts: set[str]):
        words = sorted(hosts, key=len, reverse=True)
        self.hosts = re.compile(r"(?<![\w.-])(" + "|".join(re.escape(h) for h in words) + r")(?![\w-])", re.I) \
            if words else None

    def problems(self, text: str) -> list[str]:
        found = []
        for m in IPV4.finditer(text):
            try:
                addr = ipaddress.ip_address(m.group(1))
            except ValueError:
                continue
            if any(addr in n for n in PRIVATE_NETS):
                found.append(f"private address {m.group(1)}")
        if self.hosts:
            found += [f"host name {m.group(1)}" for m in self.hosts.finditer(text)]
        found += [f"home-directory path {m.group(1)}" for m in HOME.finditer(text)]
        found += [f"launchd label {m.group(0)}" for m in LAUNCHD.finditer(text)]
        found += [f"hardware address {m.group(0)}" for m in MAC.finditer(text)]
        found += [f"email address {m.group(0)}" for m in EMAIL.finditer(text)]
        found += [f"phone number {m.group(0).strip()}" for m in PHONE.finditer(text)]
        return found

    def check(self, lines: list[tuple[str, str]]) -> list[str]:
        """lines are (where, text); returns one error per match, naming where it is."""
        return [f"{where}: {p}: {text.strip()}" for where, text in lines for p in self.problems(text)]
