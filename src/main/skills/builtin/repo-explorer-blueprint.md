---
id: repo-explorer-blueprint
name: "Repo Explorer Blueprint"
category: Research
description: "Create a readable blueprint of any repository: map, entry points, data flow and read-first files."
recommended_tools: [dir_tree, detect_project_stack, read_multiple_files, search_symbols, grep_search, todo_write]
version: 1.0.0
---

# Repo Explorer Blueprint

## When to use
Use when opening an unfamiliar codebase or returning to one after a break.

## Workflow
1. Detect stack and read top-level docs and manifests.
2. Trace the entry point into the main runtime loop and note the critical path.
3. Map modules by responsibility and how they connect (imports, IPC, HTTP).
4. Identify the three files a newcomer should read first and why.
5. Summarise build/test commands and risky areas.

## Quality bar
- All claims cite files you actually read.
- The blueprint stays short enough to skim in five minutes.

## Output
A Markdown blueprint with folder map, flow and reading order.
