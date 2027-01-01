---
id: dependency-upgrade
name: "Dependency Upgrade"
category: Coding
description: "Upgrade one dependency or framework major version with a controlled blast radius."
recommended_tools: [package_json_inspect, dependency_audit_summary, read_file, grep_search, run_tests, run_build]
version: 1.0.0
---

# Dependency Upgrade

## When to use
Use when a package is outdated, vulnerable or blocking a new feature.

## Workflow
1. Read the current version, changelog highlights and breaking changes for the target major.
2. Search the codebase for every import of the package and note the API surface actually used.
3. Upgrade the package, fix compile errors at the call sites, and remove obsolete shims.
4. Run typecheck, tests and a production build; check audit output if the upgrade was security-driven.
5. Report version deltas, breaking changes encountered and follow-ups.

## Quality bar
- Lockfile and manifest agree.
- No unrelated packages were upgraded in the same change.

## Output
A short upgrade report with verification results and rollback notes.
