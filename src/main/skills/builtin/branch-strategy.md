---
id: branch-strategy
name: "Branch Strategy"
category: Git & PR
description: "Choose or clean up a branching workflow for a repo and current task."
recommended_tools: [git_branch_list, git_log, git_status, git_branch_create]
version: 1.0.0
---

# Branch Strategy

## When to use
Use when branches drift, releases are messy or a hotfix is needed.

## Workflow
1. Inspect existing branches, naming and merge patterns.
2. Match the team size and release cadence with a simple model (trunk-based or short-lived feature branches).
3. Name the new branch by type and intent, for example fix/login-timeout.
4. Define merge rules: rebase vs merge, required checks and who ships.
5. Document the rules in one short section of the contributing guide.

## Quality bar
- Recommendations fit the repo existing conventions unless there is a clear problem.
- Release and hotfix paths are explicit.

## Output
A short workflow recommendation and the commands for this task.
