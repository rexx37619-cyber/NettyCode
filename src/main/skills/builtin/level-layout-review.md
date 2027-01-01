---
id: level-layout-review
name: "Level Layout Review"
category: Game Dev
description: "Review a level for readability, pacing and player flow."
recommended_tools: [read_file, grep_search, write_file, todo_write]
version: 1.0.0
---

# Level Layout Review

## When to use
Use when playtesting shows players lost, bored or stuck on geometry.

## Workflow
1. Sketch the critical path from spawn to objective and list landmarks.
2. Check sightlines: the next goal should be visible from decision points.
3. Review pacing: introduce, combine and test mechanics in that order.
4. Verify wayfinding, checkpoints and no soft-locks or fall-through spots.
5. List layout changes with the player problem each one solves.

## Quality bar
- Every change addresses a concrete playtest observation.
- Blocking volumes and collision are checked in the editor.

## Output
A layout review with annotated fixes.
