---
id: adr-writer
name: "ADR Writer"
category: Architecture
description: "Capture an architectural decision as a short, durable ADR."
recommended_tools: [read_file, write_file, git_log, grep_search]
version: 1.0.0
---

# ADR Writer

## When to use
Use right after a decision is made so future maintainers know why.

## Workflow
1. State the context and the forces at play in five lines or fewer.
2. Write the decision in active voice with the exact choice made.
3. List alternatives considered and why they lost.
4. Record consequences: what gets easier, what gets harder, what must be revisited.
5. Add status (proposed, accepted, superseded) and date.

## Quality bar
- The ADR fits on one screen.
- Alternatives and consequences are both present.

## Output
A one-page ADR saved in the docs folder.
