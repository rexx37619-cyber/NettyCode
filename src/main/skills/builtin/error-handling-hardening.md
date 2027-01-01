---
id: error-handling-hardening
name: "Error Handling Hardening"
category: Coding
description: "Audit and harden error paths so failures are explicit, recoverable and never silent."
recommended_tools: [grep_search, read_file, search_symbols, edit_file, run_tests]
version: 1.0.0
---

# Error Handling Hardening

## When to use
Use when catch blocks swallow errors, promises reject unhandled, or users see vague failure messages.

## Workflow
1. Find swallowed errors with grep_search patterns like empty catch blocks and ignored promises.
2. For each site decide: recover, retry with backoff, surface to the user, or fail fast.
3. Make error messages actionable (what failed, where, what to try next) without leaking secrets or stack internals to UI.
4. Add a test or a deterministic reproduction for each newly handled path.
5. Summarize the failure modes covered and anything intentionally left to bubble up.

## Quality bar
- No new empty catch blocks.
- Error text never includes tokens, keys or absolute user paths.

## Output
A list of hardened sites with the new behaviour and tests.
