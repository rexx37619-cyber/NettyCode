---
id: rate-limit-design
name: "Rate Limit Design"
category: Backend & API
description: "Pick and implement a rate limit that protects the service without hurting good users."
recommended_tools: [read_file, grep_search, edit_file, write_file]
version: 1.0.0
---

# Rate Limit Design

## When to use
Use for public endpoints, login routes and expensive operations.

## Workflow
1. Classify endpoints by abuse risk and cost.
2. Choose algorithm (token bucket, sliding window) and key (user, IP, API key).
3. Return standard 429 responses with Retry-After and clear messages.
4. Add limits to config and cover with tests for boundary bursts.
5. Document limits for API consumers.

## Quality bar
- Limits are configurable and have sane defaults.
- Tests cover under, at and over the limit.

## Output
The chosen policy, config keys and test results.
