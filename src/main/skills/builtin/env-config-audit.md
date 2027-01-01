---
id: env-config-audit
name: "Env Config Audit"
category: DevOps
description: "Audit environment variables and config loading for safety and clarity."
recommended_tools: [grep_search, read_multiple_files, write_file, edit_file]
version: 1.0.0
---

# Env Config Audit

## When to use
Use when setup is confusing or secrets may be leaking into config files.

## Workflow
1. List every environment variable read by the code and its default.
2. Classify each as public config or secret; move secrets to env or a vault.
3. Fail fast at startup with a clear message when required config is missing.
4. Provide a .env.example with names and purposes only.
5. Document precedence between files, env and CLI flags.

## Quality bar
- No secret values appear in examples or logs.
- Missing required config produces a readable startup error.

## Output
An env var table with defaults, secret flags and fixes.
