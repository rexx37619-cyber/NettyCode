---
id: merge-conflict-resolve
name: "Merge Conflict Resolution"
category: Git & PR
description: "Resolve merge conflicts by understanding both intents, then verifying behaviour."
recommended_tools: [git_status, git_diff, read_multiple_files, run_tests, edit_file]
version: 1.0.0
---

# Merge Conflict Resolution

## When to use
Use when a rebase or merge stops on conflicted files.

## Workflow
1. List conflicted files and for each read both sides plus the common ancestor intent.
2. Reconstruct the desired combined behaviour before editing markers.
3. Resolve with the smallest edit, removing all conflict markers.
4. Run typecheck and the tests around each resolved file.
5. Summarise how each conflict was decided.

## Quality bar
- No conflict markers remain.
- Both sides documented as preserved or deliberately dropped.

## Output
Per-file resolution notes and a passing verification run.
