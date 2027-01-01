---
id: architecture-review
name: "Architecture Review"
category: Architecture
description: "Evaluate a codebase structure for coupling, boundaries and scaling risks."
recommended_tools: [dir_tree, search_symbols, read_multiple_files, grep_search, todo_write]
version: 1.0.0
---

# Architecture Review

## When to use
Use when a project is growing, a module is hard to change, or the user asks for an architecture opinion.

## Workflow
1. Skim the directory tree and detect the stack and entry points.
2. Identify module boundaries and how data crosses them (imports, IPC, shared types).
3. Find hotspots: circular dependencies, god modules, global state and leaky abstractions.
4. Score the current design against the changes the roadmap will demand.
5. Recommend three to five concrete improvements ordered by risk reduction per effort.

## Quality bar
- Each observation cites files or symbols.
- Recommendations are incremental, not rewrites.

## Output
An architecture snapshot, risks and prioritised recommendations.
