---
id: database-migration-plan
name: "Database Migration Plan"
category: Backend & API
description: "Plan a schema change that is safe to deploy and reversible."
recommended_tools: [read_file, write_file, sqlite_describe_schema, sqlite_query_readonly, todo_write]
version: 1.0.0
---

# Database Migration Plan

## When to use
Use when adding columns, changing types or splitting tables.

## Workflow
1. Describe the current schema and the target state.
2. Design a phased migration: expand (add nullable), backfill, switch reads/writes, contract (drop old).
3. Write forward and rollback statements plus verification queries.
4. Assess locking and data volume risks; batch large backfills.
5. Update the data layer and tests in the same change.

## Quality bar
- Migration is safe on existing rows and re-runnable where possible.
- Rollback path is written down.

## Output
Ordered migration steps with SQL and verification queries.
