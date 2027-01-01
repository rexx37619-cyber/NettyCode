---
id: schema-design-review
name: "Schema Design Review"
category: Data & SQL
description: "Review a database schema for normalisation, keys, constraints and indexing."
recommended_tools: [sqlite_describe_schema, sqlite_list_tables, read_file, sqlite_query_readonly]
version: 1.0.0
---

# Schema Design Review

## When to use
Use when designing tables or reviewing a data model that is hard to query.

## Workflow
1. List tables, primary keys, foreign keys and constraints.
2. Check normalisation vs deliberate denormalisation for hot paths.
3. Verify constraints live in the schema, not only application code.
4. Review index coverage for the actual query patterns.
5. Recommend targeted changes with migration notes.

## Quality bar
- Referential integrity is enforced where data permits.
- Every recommendation names the query it helps.

## Output
A schema findings list and concrete DDL suggestions.
