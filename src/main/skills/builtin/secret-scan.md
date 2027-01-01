---
id: secret-scan
name: "Secret Scan"
category: Security
description: "Search the workspace and recent history for leaked keys, tokens and passwords."
recommended_tools: [grep_search, glob_search, git_log, edit_file]
version: 1.0.0
---

# Secret Scan

## When to use
Use before publishing a repo or after accidentally committing credentials.

## Workflow
1. Grep for token patterns (API keys, private keys, bearer headers, connection strings).
2. Check config, test fixtures, notebooks and CI files, not just source.
3. Inspect git history when a leak was committed then removed.
4. Rotate any exposed secret and replace code with environment or vault references.
5. Add a pre-commit or CI guard pattern for the class of secret found.

## Quality bar
- Do not echo full secret values; reference location and prefix only.
- Rotation is stated as required for confirmed leaks.

## Output
Findings with locations, rotation advice and prevention steps.
