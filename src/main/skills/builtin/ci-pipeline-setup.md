---
id: ci-pipeline-setup
name: "CI Pipeline Setup"
category: DevOps
description: "Create or fix a CI pipeline that runs the right checks on every change."
recommended_tools: [detect_project_stack, package_json_inspect, run_tests, run_build, write_file]
version: 1.0.0
---

# CI Pipeline Setup

## When to use
Use when a repo has no CI or pipelines are slow and flaky.

## Workflow
1. Detect stack, package manager and lockfile from the workspace.
2. Choose a minimal job graph: install, lint, typecheck, test, build, with caching.
3. Pin action/tool versions and fail fast on lockfile drift.
4. Add artifacts or coverage upload only when useful.
5. Document required secrets and branch protection in the workflow file comments.

## Quality bar
- Pipeline commands match local scripts verified before committing.
- Secrets are referenced from CI secret stores, never inline.

## Output
A workflow file and an explanation of each stage.
