"""A collector for macOS launchd jobs in the user's own domain. On another system it reports that it
could not read, which is what a page should show there."""

import os
import plistlib
import re
from pathlib import Path

from housedocs.facts import CouldNotRead, Table, collector, run

LAUNCH_AGENTS = Path.home() / "Library" / "LaunchAgents"
WEEKDAYS = ("Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday")


def _when(entry: dict) -> str:
    hour, minute = entry.get("Hour"), entry.get("Minute", 0)
    at = f"{hour:02d}:{minute:02d}" if hour is not None else f"minute {minute} of every hour"
    day = entry.get("Weekday")
    if day is not None:
        return f"{WEEKDAYS[day % 8]}s at {at}"
    if "Day" in entry:
        return f"day {entry['Day']} of each month at {at}"
    return f"daily at {at}" if hour is not None else at


def schedule(plist: dict) -> str:
    """A launchd job's schedule in words, from its plist."""
    cal = plist.get("StartCalendarInterval")
    if cal:
        return "; ".join(_when(e) for e in (cal if isinstance(cal, list) else [cal]))
    if plist.get("StartInterval"):
        return f"every {plist['StartInterval']} seconds"
    if plist.get("KeepAlive"):
        return "kept running"
    if plist.get("RunAtLoad"):
        return "at load"
    return "on demand"


@collector("launchd-jobs")
def launchd_jobs(args: list[str]) -> Table:
    """One row per launchd label: loaded or not, last exit code, and the schedule from its plist."""
    if not args:
        raise CouldNotRead("takes one or more launchd labels")
    if not Path("/bin/launchctl").exists():
        raise CouldNotRead("no launchctl on this system")
    domain = f"gui/{os.getuid()}"
    rows = []
    for label in args:
        try:
            with open(LAUNCH_AGENTS / f"{label}.plist", "rb") as fh:
                when = schedule(plistlib.load(fh))
        except (OSError, plistlib.InvalidFileException) as err:
            when = f"could not read plist ({type(err).__name__})"
        try:
            text = run(["/bin/launchctl", "print", f"{domain}/{label}"])
        except CouldNotRead:
            rows.append([label, "no", "", when])
            continue
        last = re.search(r"^\tlast exit code = (.+)$", text, re.M)
        rows.append([label, "yes", last.group(1) if last else "", when])
    return Table(["Job", "Loaded", "Last exit", "Schedule"], rows)
