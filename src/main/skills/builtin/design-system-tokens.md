---
id: design-system-tokens
name: "Design System Tokens"
category: Web & UI
description: "Replace scattered colours and spacing values with a coherent token set."
recommended_tools: [read_file, grep_search, edit_file, glob_search]
version: 1.0.0
---

# Design System Tokens

## When to use
Use when hardcoded values make theming and consistency hard.

## Workflow
1. Inventory raw colour, radius, shadow and spacing values with grep_search.
2. Cluster near-duplicates and name tokens by role, not appearance.
3. Define tokens for both themes and dark/light parity.
4. Migrate usages in batches, checking visuals after each batch.
5. Document token usage rules briefly.

## Quality bar
- No new hardcoded colours are introduced during migration.
- Contrast checks still pass in both themes.

## Output
Token definitions, migration summary and any exceptions.
