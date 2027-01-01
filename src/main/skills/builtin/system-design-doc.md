---
id: system-design-doc
name: "System Design Doc"
category: Architecture
description: "Write a concise design document for a new subsystem or significant change."
recommended_tools: [todo_write, read_file, write_file, markdown_extract_outline]
version: 1.0.0
---

# System Design Doc

## When to use
Use before building something that touches multiple modules or needs team agreement.

## Workflow
1. Frame the problem, users and success metrics in a short context section.
2. List requirements, non-goals and constraints (security, offline, platform).
3. Compare two or three design options with trade-offs and pick one.
4. Detail components, data flow, interfaces, failure modes and migration path.
5. Record open questions and the decision log entry.

## Quality bar
- Every requirement maps to a component or is marked out of scope.
- Failure modes include who owns recovery.

## Output
A Markdown design document with options, decision and rollout plan.
