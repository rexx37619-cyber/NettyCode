---
id: security-audit
name: "Security Audit"
category: Security
description: "Run a practical security pass over auth, input handling, secrets and dependencies."
recommended_tools: [dir_tree, grep_search, read_multiple_files, check_cli_tool, todo_write]
version: 1.0.0
---

# Security Audit

## When to use
Use before a release or when reviewing a security-sensitive feature.

## Workflow
1. Map trust boundaries: user input, IPC/network endpoints, file system, shell and credentials.
2. Check authentication and authorisation on every privileged action.
3. Grep for hardcoded secrets, eval, unsafe deserialisation and shell interpolation.
4. Review dependency audit output and pin or replace risky packages.
5. Report findings by severity with exact file:line and remediation steps.

## Quality bar
- No secret values are printed in the report.
- Each finding has a concrete reproduction or code citation.

## Output
A severity-ranked findings report with fixes and verification steps.
