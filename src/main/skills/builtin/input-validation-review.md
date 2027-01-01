---
id: input-validation-review
name: "Input Validation Review"
category: Security
description: "Verify every external input is validated at the boundary with allowlists."
recommended_tools: [grep_search, read_multiple_files, regex_test, edit_file]
version: 1.0.0
---

# Input Validation Review

## When to use
Use when adding forms, APIs, file imports, IPC handlers or query parameters.

## Workflow
1. Enumerate external inputs and where they enter the system.
2. Check each is validated for type, length, range and format before use.
3. Prefer allowlists and schema parsers over ad-hoc regexes; confirm file paths are confined.
4. Add tests for malformed, oversized and hostile inputs.
5. Summarise gaps fixed and remaining assumptions.

## Quality bar
- Validation happens at the boundary, not deep in business logic.
- Error responses do not leak internals.

## Output
A boundary validation matrix with fixes and tests.
