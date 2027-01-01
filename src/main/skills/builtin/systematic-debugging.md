---
id: systematic-debugging
name: "Systematic Debugging"
category: Debugging
description: "Trace a bug from reproduction to verified root cause before proposing a fix."
recommended_tools: [todo_write, grep_search, read_file, run_tests, run_shell_command, apply_diff]
version: 1.0.0
---

# Systematic Debugging

## When to use
Use when something is broken and the cause is not yet proven.

## Workflow
1. State the observable failure and the expected behaviour in one sentence.
2. Reproduce it deterministically; capture exact input, output and error text.
3. Narrow the search with grep_search and targeted log reads, forming one hypothesis at a time.
4. Confirm the root cause by a targeted experiment before editing.
5. Apply the smallest fix, re-run the reproduction and the surrounding tests, and explain why it will not regress.

## Quality bar
- You can explain the failure mechanism without guessing.
- The reproduction fails before the fix and passes after.

## Output
Root cause, fix, and evidence from the reproduction.
