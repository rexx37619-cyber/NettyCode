---
id: write-unit-tests
name: "Write Unit Tests"
category: Testing
description: "Write focused unit tests around observable behaviour and edge cases."
recommended_tools: [read_file, search_symbols, write_file, run_tests, edit_file]
version: 1.0.0
---

# Write Unit Tests

## When to use
Use when a function or module needs coverage or a bug fix needs a regression test.

## Workflow
1. Read the module and list its contract: inputs, outputs, side effects and errors.
2. Pick cases: happy path, boundaries, invalid input, empty and large values.
3. Mock only true externals (time, fs, network); keep tests deterministic.
4. Assert on behaviour, not private implementation details.
5. Run the suite and confirm new tests fail without the fix when applicable.

## Quality bar
- Tests run fast and do not depend on order.
- Test names describe the expected behaviour.

## Output
New test files or cases plus a run summary.
