---
id: commit-hygiene
name: "Commit Hygiene"
category: Git & PR
description: "Split messy changes into small, coherent commits with clear messages."
recommended_tools: [git_status, git_diff, git_diff_staged, git_log, git_stage_commit]
version: 1.0.0
---

# Commit Hygiene

## When to use
Use before pushing when the working tree mixes unrelated work.

## Workflow
1. Group changed files by intent (feature, refactor, tests, docs, chore).
2. Review each group with git_diff and ensure it is self-contained.
3. Write imperative subject lines under 72 characters with a why in the body.
4. Stage and commit one group at a time using explicit paths.
5. Verify git status is clean and history reads top to bottom.

## Quality bar
- Each commit builds and passes tests on its own.
- No generated or secret files are committed.

## Output
A proposed commit sequence with messages, applied on approval.
