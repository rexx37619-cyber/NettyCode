---
id: csv-data-profiling
name: "CSV Data Profiling"
category: Data & SQL
description: "Profile a CSV file quickly: columns, gaps, value shapes and anomalies."
recommended_tools: [csv_inspect_filter, csv_to_json, write_file, todo_write]
version: 1.0.0
---

# CSV Data Profiling

## When to use
Use when a data file lands and nobody knows its quality yet.

## Workflow
1. Inspect headers and row count, then sample the first 20 rows.
2. For each column note null rate, distinct count, min/max and suspicious values.
3. Filter rows around anomalies to confirm patterns.
4. Summarise quality issues and cleaning suggestions.
5. If asked, write a cleaned copy rather than overwriting the source.

## Quality bar
- Counts and samples come from the file itself.
- The original file is never modified silently.

## Output
A column-by-column profile and cleaning recommendations.
