---
id: e2e-smoke-test
name: "E2E Smoke Test"
category: Testing
description: "Define and run a short end-to-end smoke path before shipping."
recommended_tools: [detect_project_stack, run_build, run_tests, run_shell_command, check_cli_tool]
version: 1.0.0
---

# E2E Smoke Test

## When to use
Use before a release or after wiring a new integration.

## Workflow
1. Identify the five to eight critical user journeys.
2. Check the app builds and starts cleanly in a production-like mode.
3. Exercise each journey, capturing console and network errors.
4. Verify failure states (offline, invalid input, missing config) degrade gracefully.
5. Report pass/fail per journey with evidence.

## Quality bar
- No uncaught console errors during the smoke run.
- Failures include reproduction steps.

## Output
A smoke checklist with results and any blockers.
