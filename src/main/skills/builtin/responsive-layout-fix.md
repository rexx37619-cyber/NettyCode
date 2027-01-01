---
id: responsive-layout-fix
name: "Responsive Layout Fix"
category: Web & UI
description: "Fix clipping, overlap and overflow issues across mobile, laptop and desktop widths."
recommended_tools: [read_file, edit_file, grep_search, run_shell_command]
version: 1.0.0
---

# Responsive Layout Fix

## When to use
Use when controls collide or text truncates at certain viewport sizes.

## Workflow
1. Reproduce at 375, 768, 1024, 1366 and 1920 px and note failures.
2. Identify fixed widths, missing min-width:0 or missing flex-wrap causes.
3. Fix with fluid constraints, truncation on inner text and wrap at sane breakpoints.
4. Re-check every width plus both themes and zoom levels.
5. Document before/after measurements.

## Quality bar
- No horizontal scrollbars at target widths.
- Chevrons and icons never clip.

## Output
Root causes, CSS changes and verified width results.
