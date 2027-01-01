---
id: module-boundaries
name: "Module Boundaries"
category: Architecture
description: "Find and fix tangled module boundaries without a big-bang rewrite."
recommended_tools: [dir_tree, grep_search, search_symbols, read_multiple_files]
version: 1.0.0
---

# Module Boundaries

## When to use
Use when import cycles, deep relative paths or mixed responsibilities slow development.

## Workflow
1. Map import edges between top-level folders and flag cycles or upward dependencies.
2. Label each module with a single responsibility sentence; note where responsibilities blur.
3. Propose target ownership for shared types and side-effectful code.
4. Pick one boundary to enforce now (barrel exports, zone rules, dependency direction check).
5. List follow-up moves in order with risk notes.

## Quality bar
- The target dependency graph is acyclic.
- Shared contracts live in one obvious place.

## Output
Current vs target dependency map and a sequenced cleanup plan.
