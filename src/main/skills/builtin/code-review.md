---
id: code-review
name: "Code Review"
category: Coding
description: "Review a diff like a careful senior engineer, prioritising real risks over style nits."
recommended_tools: [git_diff, git_diff_staged, read_file, grep_search, search_symbols, run_typecheck]
version: 1.0.0
---

# Code Review

## When to use
Use when the user asks for a review of uncommitted changes, a branch, a PR or a single file.

## Workflow
1. Read the full diff first; note the intent in one sentence.
2. Check correctness against callers and types, not just the changed lines.
3. Look for regressions, error handling gaps, security mistakes and missing tests before cosmetics.
4. Classify findings as blocking, should-fix or nit, each with file:line and a concrete suggestion.
5. End with a clear verdict and the smallest set of changes that would make it mergeable.

## Quality bar
- Every finding points at a real line and explains the failure mode.
- No invented issues without evidence in the diff.

## Output
A prioritised findings list plus a merge verdict.
