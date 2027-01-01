---
id: game-loop-optimization
name: "Game Loop Optimization"
category: Game Dev
description: "Find frame-time hot spots in a game loop and cut them safely."
recommended_tools: [read_file, grep_search, search_symbols, edit_file, run_tests, run_shell_command]
version: 1.0.0
---

# Game Loop Optimization

## When to use
Use when fps drops, updates spike or players report stutter.

## Workflow
1. Measure before optimising: per-frame allocation, entity counts and update costs.
2. Find per-frame work that can be event-driven, batched or pooled.
3. Replace repeated lookups with cached references and avoid table creation inside loops.
4. Move physics/raycast bursts off the critical frame when possible.
5. Re-measure and report frame-time deltas.

## Quality bar
- Behaviour and gameplay feel do not change unintentionally.
- Improvements are backed by numbers.

## Output
Hot-spot findings, applied optimisations and before/after frame timings.
