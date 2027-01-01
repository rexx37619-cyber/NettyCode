---
id: feature-implementation
name: "Feature Implementation"
category: Coding
description: "Plan and implement a new feature end to end with small, verified edits."
recommended_tools: [todo_write, read_file, grep_search, search_symbols, edit_file, apply_diff, run_typecheck, run_tests]
version: 1.0.0
---

# Feature Implementation

## When to use
Use when the user asks for a new feature, option, endpoint, command or UI control that does not exist yet.

## Workflow
1. Read the entry points and neighbouring code that the feature must plug into; list the exact files you expect to touch.
2. Write a short todo list (schema change, core logic, wiring, tests, docs) before editing.
3. Make the smallest coherent change per file using edit_file or apply_diff; keep existing naming and conventions.
4. Wire the feature through every layer it needs (types, main process, preload, renderer, tests) without leaving dead stubs.
5. Run typecheck and the relevant tests, then summarize what changed and how to try it.

## Quality bar
- No placeholder TODOs or fake no-op handlers remain.
- New public types and IPC inputs are validated.

## Output
A concise summary of behaviour, files changed, and verification commands with their results.
