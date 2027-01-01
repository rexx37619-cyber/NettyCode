---
id: release-rollback-plan
name: "Release & Rollback Plan"
category: DevOps
description: "Prepare a release with a clear checklist and a tested rollback path."
recommended_tools: [git_status, git_log, git_diff, run_tests, run_build, write_file]
version: 1.0.0
---

# Release & Rollback Plan

## When to use
Use before tagging production releases or shipping a risky change.

## Workflow
1. Verify the release candidate: green tests, clean build, changelog updated.
2. List deploy steps in order with owners and approximate times.
3. Define rollback triggers and exact commands, including data migrations that are not reversible.
4. Plan post-release monitoring signals and who watches them.
5. Capture sign-off and artifact versions in the release notes.

## Quality bar
- Rollback is rehearsed or explicitly marked risky with a safer alternative.
- Version numbers match across manifests and tags.

## Output
A release checklist and rollback runbook.
