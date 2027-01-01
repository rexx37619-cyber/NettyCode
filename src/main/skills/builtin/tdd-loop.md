---
id: tdd-loop
name: "TDD Loop"
category: Testing
description: "Drive a change through a tight red-green-refactor loop."
recommended_tools: [run_tests, write_file, edit_file, read_file, todo_write]
version: 1.0.0
---

# TDD Loop

## When to use
Use when the behaviour is clear enough to express as a failing test first.

## Workflow
1. Write the smallest failing test for the next behaviour.
2. Run it and confirm it fails for the right reason.
3. Write the minimum code to pass; run the test again.
4. Refactor under green: remove duplication and improve names, rerunning tests after each move.
5. Repeat until the todo list is complete, then run the full suite.

## Quality bar
- Each commit-sized step ends green.
- No test is skipped or weakened to pass.

## Output
The sequence of tests added, code changes and final suite result.
