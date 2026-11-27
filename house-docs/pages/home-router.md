---
title: Home Router
group: Network
summary: The box between the house and the internet, and the settings that make the house network what it is.
public_summary: The box between the house and the internet.
reviewed: 2026-01-10
reviewed_by: me
sources:
  repos: [~/house-docs]
---

## What it does {public}

Every device in the house reaches the internet through this router. It hands out addresses, answers name lookups, and keeps one network for the family's devices and a separate one for guests and gadgets that don't need to see the rest.

This section is marked public, so it shows on both cuts and goes through the leak scan. Write it so a stranger could read it: what the thing does and why, with no addresses, machine names or paths.

## Where it lives

Sections without the public mark show on the private cut only, so this is where the details go: the model, where it sits in the house, its admin address, which machine keeps a copy of its settings, and what to do when it stops answering.

The last change to this documentation's own repository was {{fact git-last-commit ~/house-docs}}.

## Recent changes

A fact alone on a line can fill a table. These are the last commits to the repository the header watches:

{{fact repo-log ~/house-docs 5}}
