---
id: sql-query-optimize
name: "SQL Query Optimize"
category: Data & SQL
description: "Analyse a slow SQL query and improve it with evidence from the plan."
recommended_tools: [sqlite_list_tables, sqlite_describe_schema, sqlite_query_readonly, read_file, write_file]
version: 1.0.0
---

# SQL Query Optimize

## When to use
Use when a query scans too much or a page is slow because of the database.

## Workflow
1. Capture the query, tables involved and row counts.
2. Run EXPLAIN QUERY PLAN and note scans, temp B-trees and missing indexes.
3. Propose index or query rewrites; check selectivity and write cost of new indexes.
4. Rewrite incrementally and verify identical result sets.
5. Report plan before/after and the trade-offs.

## Quality bar
- Results are identical before and after.
- Index proposals justify their write overhead.

## Output
The optimised query, index statements and verification results.
