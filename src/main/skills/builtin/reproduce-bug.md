---
id: reproduce-bug
name: "Reproduce the Bug"
category: Debugging
description: "Build a minimal, reliable reproduction before changing any product code."
recommended_tools: [read_file, grep_search, run_tests, run_shell_command, write_file]
version: 1.0.0
---

# Reproduce the Bug

## When to use
Use when a bug report is vague, intermittent or hard to trigger.

## Workflow
1. Extract the exact conditions from the report: version, input, environment, frequency.
2. Find the closest existing test or script and reduce it to the smallest failing case.
3. Capture the failing output as a scratch test or script without touching product code.
4. Verify the reproduction fails consistently and note what makes it flaky, if anything.
5. Hand over the reproduction command and the suspected area to the fix step.

## Quality bar
- The reproduction is self-contained and under a minute to run.
- It fails for the reported reason, not a setup mistake.

## Output
The reproduction command, observed failure and suspected location.
