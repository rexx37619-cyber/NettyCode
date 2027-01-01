---
id: ui-component-build
name: "UI Component Build"
category: Web & UI
description: "Build a reusable UI component that matches the existing design system."
recommended_tools: [read_file, grep_search, write_file, edit_file, run_typecheck, run_tests]
version: 1.0.0
---

# UI Component Build

## When to use
Use when adding a button, panel, modal, field or list component.

## Workflow
1. Inspect neighbouring components for tokens, spacing, states and naming.
2. Define props explicitly: variants, disabled, loading, accessibility labels.
3. Cover hover, focus-visible, active, disabled and empty states.
4. Keep markup semantic and keyboard operable; avoid inline magic numbers.
5. Verify in the running app at narrow and wide widths.

## Quality bar
- No native select elements or one-off colours outside tokens.
- Focus ring is visible and contrast is sufficient.

## Output
The component, usage example and visual check notes.
