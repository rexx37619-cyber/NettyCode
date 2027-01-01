---
id: auth-flow-review
name: "Auth Flow Review"
category: Security
description: "Review sign-in, token storage and session lifecycle for common mistakes."
recommended_tools: [read_multiple_files, grep_search, web_fetch]
version: 1.0.0
---

# Auth Flow Review

## When to use
Use when implementing OAuth, desktop sign-in, API keys or session cookies.

## Workflow
1. Trace the full flow from initiate to callback to token storage to logout.
2. Verify state/PKCE or CSRF protection on callbacks and exact redirect allowlists.
3. Confirm tokens live in the safest available store (OS keychain or main-process vault) and never in renderer logs.
4. Check expiry, refresh and revocation paths including failure handling.
5. List concrete fixes ordered by risk.

## Quality bar
- No tokens are exposed to untrusted renderers or URLs.
- Logout truly clears stored credentials.

## Output
A flow diagram in text plus findings and fixes.
