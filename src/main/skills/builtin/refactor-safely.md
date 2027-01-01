---
id: refactor-safely
name: "Refactor Safely"
category: Coding
description: "Refactor code without changing behaviour, using characterisation checks and small moves."
recommended_tools: [read_multiple_files, grep_search, search_symbols, todo_write, multi_edit_file, run_typecheck, run_tests]
version: 1.0.0
---

# Refactor Safely

## When to use
Use when code works but needs clearer structure, smaller modules, renamed symbols or removed duplication.

## Workflow
1. Map every caller of the symbol or module you plan to move using search_symbols and grep_search.
2. Identify a behaviour check that passes before you start (tests or a concrete manual command).
3. Move or rename in one mechanical step per commit-sized change; prefer multi_edit_file for repeated call-site updates.
4. Re-run typecheck and tests after each step; if something breaks, fix structure before adding features.
5. Report what got simpler: files split, duplication removed, public surface kept stable.

## Quality bar
- No behaviour change is hidden inside the refactor.
- Old names do not linger in exports, docs or tests.

## Output
A before/after outline of the structure plus verification output.
