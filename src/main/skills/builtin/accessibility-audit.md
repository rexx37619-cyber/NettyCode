---
id: accessibility-audit
name: "Accessibility Audit"
category: Web & UI
description: "Audit a UI for keyboard access, semantics, contrast and screen-reader clarity."
recommended_tools: [grep_search, read_file, edit_file, web_fetch]
version: 1.0.0
---

# Accessibility Audit

## When to use
Use before shipping a page or when accessibility feedback arrives.

## Workflow
1. Check every interactive element has a role, name and keyboard path.
2. Verify focus order, visible focus styles and Escape/outside-click for overlays.
3. Check form labels, error announcements and live regions.
4. Review colour contrast for text and states in every theme.
5. Fix issues with the smallest markup or style change and list anything left.

## Quality bar
- No click-only handlers on non-interactive elements.
- Modals trap focus and return it on close.

## Output
An issues table with severity and applied fixes.
