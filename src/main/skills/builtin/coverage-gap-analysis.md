---
id: coverage-gap-analysis
name: "Coverage Gap Analysis"
category: Testing
description: "Find untested or thinly tested modules and prioritise the next tests."
recommended_tools: [run_tests, search_symbols, glob_search, read_file, todo_write]
version: 1.0.0
---

# Coverage Gap Analysis

## When to use
Use when coverage is low or before a risky refactor.

## Workflow
1. Collect the file list with and without corresponding test files.
2. Spot critical paths lacking tests: money, auth, data writes, parsers.
3. Rank gaps by risk (complexity x usage x change frequency).
4. Propose the exact next three tests and what each should assert.
5. Note coverage tooling available in the project.

## Quality bar
- Priorities reflect risk, not just line count.
- Proposed tests are concrete, not generic.

## Output
A ranked gap list with the next tests to write.
