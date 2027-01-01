---
id: test-plan
name: "Test Plan"
category: Testing
description: "Draft a risk-based test plan for a feature or release."
recommended_tools: [detect_project_stack, search_symbols, glob_search, todo_write, write_file]
version: 1.0.0
---

# Test Plan

## When to use
Use before significant work starts or when deciding what to automate.

## Workflow
1. Summarise the change and the behaviours that must not break.
2. List risks by impact x likelihood and map each to a test level (unit, integration, e2e, manual).
3. Choose the smallest set of tests that covers the top risks.
4. Define test data, environment and pass criteria.
5. Record what is intentionally not tested and why.

## Quality bar
- Every high risk has at least one named test.
- The plan fits the project existing tooling.

## Output
A concise test plan table with levels, cases and exit criteria.
