---
id: background-job-design
name: "Background Job Design"
category: Backend & API
description: "Design retryable background jobs with clear ownership and observability."
recommended_tools: [read_file, write_file, edit_file, run_tests]
version: 1.0.0
---

# Background Job Design

## When to use
Use when work must happen outside a request: emails, imports, syncs or cleanup.

## Workflow
1. Define the job payload, trigger, idempotency key and expected duration.
2. Choose retry policy with backoff and dead-letter handling.
3. Make the handler idempotent and safe under duplicate delivery.
4. Add structured logs and status metrics per job.
5. Write tests for success, retry and permanent-failure paths.

## Quality bar
- Duplicate execution cannot corrupt data.
- Permanent failures are visible, not silent.

## Output
Job spec, implementation notes and test coverage list.
