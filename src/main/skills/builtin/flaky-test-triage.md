---
id: flaky-test-triage
name: "Flaky Test Triage"
category: Debugging
description: "Diagnose and stabilise intermittent tests instead of retrying them away."
recommended_tools: [run_tests, read_file, grep_search, git_blame, edit_file]
version: 1.0.0
---

# Flaky Test Triage

## When to use
Use when a test passes locally but fails in CI or on reruns.

## Workflow
1. Reproduce with repeated runs and record the failure rate and failing assertion.
2. Classify the flake: timing/async, shared state, ordering, network, clock or random data.
3. Fix the root cause with deterministic waits, isolated fixtures or injected clocks rather than sleep bumps.
4. Run the test in a loop (for example 20 times) to confirm stability.
5. Document any environment assumption that remains.

## Quality bar
- No arbitrary sleeps were added.
- The test is deterministic under parallel execution.

## Output
The flake class, the fix and loop-run evidence.
