"""An example collector to copy when writing your own.

A collector is a function that takes the fact block's arguments as a list of strings and returns
either a short string (usable inline in a sentence) or a Table (alone on a line). When it can't
read its source it raises CouldNotRead with the reason; the page then shows "could not read" and
the reason, and the build goes on. Register it with @collector("name") and the page writes
{{fact name arguments}}.

This one reports free space on the volume holding a path: {{fact disk-free /}}.
"""

import shutil

from housedocs.facts import CouldNotRead, collector


@collector("disk-free")
def disk_free(args: list[str]) -> str:
    if len(args) != 1:
        raise CouldNotRead("takes one path")
    try:
        usage = shutil.disk_usage(args[0])
    except OSError as err:
        raise CouldNotRead(f"{args[0]}: {err.strerror}") from None
    gib = 1024 ** 3
    return f"{usage.free / gib:.0f} GiB free of {usage.total / gib:.0f} GiB"
