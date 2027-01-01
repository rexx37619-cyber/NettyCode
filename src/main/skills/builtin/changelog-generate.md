---
id: changelog-generate
name: "Changelog Generator"
category: Git & PR
description: "Turn commits since the last release into a grouped, user-focused changelog."
recommended_tools: [git_log, git_diff, read_file, write_file]
version: 1.0.0
---

# Changelog Generator

## When to use
Use before tagging a release or updating release notes.

## Workflow
1. Find the last release tag or commit boundary and list commits since then.
2. Group entries into Added, Changed, Fixed, Security and Breaking.
3. Rewrite commit noise into user-facing outcomes.
4. Call out breaking changes and migration notes first.
5. Update the changelog file and keep entries in reverse chronological order.

## Quality bar
- Every entry maps to a real commit or PR.
- Internal-only churn is omitted.

## Output
Changelog entries ready to paste or committed to the changelog file.
