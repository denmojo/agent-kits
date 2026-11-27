---
title: Backups
group: Resilience
summary: What gets copied, where the copies go, and how to tell the last one worked.
reviewed: 2026-01-10
reviewed_by: me
sources:
  files: [~/.config/house-docs/config.toml]
---

## What is kept {public}

Each machine's photos, documents and settings are copied every night to a second disk in the house, and once a week to a copy outside it. A copy nobody has restored from is a hope, so the private part of this page says when a restore was last tried.

## Where the copies go

Name the disk, the folders it holds, and the job that writes it. Facts keep the numbers current without you typing them: the backup disk here has {{fact disk-free /}}.

On a Mac, the jobs that run the copies can be listed with their schedule and last exit code (replace the label with your own job's):

{{fact launchd-jobs com.example.backup}}

## Restoring

Write the steps you would follow at two in the morning, in order, with the commands to type.
