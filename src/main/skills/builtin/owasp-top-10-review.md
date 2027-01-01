---
id: owasp-top-10-review
name: "OWASP Top 10 Review"
category: Security
description: "Walk a web surface through the OWASP Top 10 with concrete checks per category."
recommended_tools: [grep_search, read_multiple_files, web_fetch, write_file]
version: 1.0.0
---

# OWASP Top 10 Review

## When to use
Use for web apps, APIs and Electron apps that expose HTTP or local bridges.

## Workflow
1. List entry points: routes, forms, file uploads, WebViews and IPC channels.
2. Check injection (SQL, command, template) and broken access control at each entry point.
3. Verify session, crypto and secret handling against current best practice.
4. Check logging, SSRF protections and dependency hygiene.
5. Record pass/fail/not-applicable per category with evidence.

## Quality bar
- Each category has evidence or an explicit not-applicable reason.
- Remediations are testable.

## Output
A Top 10 checklist with findings and fixes.
