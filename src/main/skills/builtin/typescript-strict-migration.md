---
id: typescript-strict-migration
name: "TypeScript Strict Migration"
category: Coding
description: "Move a project or module toward strict TypeScript in safe, reviewable increments."
recommended_tools: [detect_project_stack, read_file, grep_search, search_symbols, edit_file, run_typecheck]
version: 1.0.0
---

# TypeScript Strict Migration

## When to use
Use when enabling strict, noUncheckedIndexedAccess or noImplicitAny, or when any-heavy code causes bugs.

## Workflow
1. Inspect tsconfig and run the typechecker first to capture the existing error baseline.
2. Group errors by root cause (missing types, any leaks, unsafe indexing) instead of fixing line by line.
3. Introduce accurate domain types at module boundaries and replace any with unknown plus narrowing.
4. Enable one strict flag at a time, fixing errors before moving on.
5. Re-run typecheck and tests, then report which flags are now enforced.

## Quality bar
- No new non-null assertions or ts-ignore comments added as shortcuts.
- Public exports keep their runtime shape.

## Output
The flags enabled, remaining blockers and the commands used to verify.
