---
id: api-contract-review
name: "API Contract Review"
category: Backend & API
description: "Check an API against its contract for breaking changes and inconsistent naming."
recommended_tools: [read_multiple_files, grep_search, web_fetch, write_file]
version: 1.0.0
---

# API Contract Review

## When to use
Use before changing request/response shapes or sharing an API with another team.

## Workflow
1. Compare implementation against the documented contract or OpenAPI spec.
2. Flag breaking changes: removed fields, type changes, new required inputs, status shifts.
3. Check naming, pagination, error format and idempotency consistency.
4. Propose versioning or a compatibility window where needed.
5. Provide an updated contract excerpt for the changes.

## Quality bar
- Each difference between code and contract is listed.
- Backward-compatible defaults are suggested for new fields.

## Output
A contract diff with compatibility notes.
