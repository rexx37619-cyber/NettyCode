---
id: pr-description
name: "PR Description"
category: Git & PR
description: "Write a clear pull request description from the actual diff and commits."
recommended_tools: [git_status, git_diff, git_log, git_diff_staged]
version: 1.0.0
---

# PR Description

## When to use
Use when opening or updating a pull request.

## Workflow
1. Summarise the intent in one sentence and the user-visible change in two or three bullets.
2. List what changed by area (API, UI, tests, docs).
3. Describe how it was verified (commands and outcomes).
4. Call out risks, migrations and follow-ups.
5. Link related issues by number if they exist in commit messages or notes.

## Quality bar
- No claim appears that the diff does not support.
- Verification steps reflect commands actually run.

## Output
A ready-to-paste Markdown PR description.
