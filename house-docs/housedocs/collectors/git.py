"""Collectors that read a local git repository."""

import os

from housedocs.facts import CouldNotRead, Table, collector, run, settings


@collector("git-last-commit")
def git_last_commit(args: list[str]) -> str:
    """The date and subject of the last commit in a local repository: {{fact git-last-commit ~/code/x}}."""
    if len(args) != 1:
        raise CouldNotRead("takes one repository path")
    repo = os.path.expanduser(args[0])
    line = run([settings().git, "-C", repo, "log", "-1", "--format=%cs %s"]).strip()
    if not line:
        raise CouldNotRead("no commits")
    return line


@collector("repo-log")
def repo_log(args: list[str]) -> Table:
    """The last n commits of a local repository, date and subject: {{fact repo-log ~/code/x 5}}."""
    if len(args) != 2 or not args[1].isdigit() or not 1 <= int(args[1]) <= 50:
        raise CouldNotRead("takes a repository path and a count from 1 to 50")
    text = run([settings().git, "-C", os.path.expanduser(args[0]), "log", f"-{args[1]}", "--format=%cs%x09%s"])
    rows = [line.split("\t", 1) for line in text.splitlines() if "\t" in line]
    if not rows:
        raise CouldNotRead("no commits")
    return Table(["Date", "Commit"], rows)
