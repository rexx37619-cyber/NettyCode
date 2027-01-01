---
id: web-performance-audit
name: "Web Performance Audit"
category: Web & UI
description: "Find the biggest front-end performance wins before micro-optimising."
recommended_tools: [find_large_files, read_file, grep_search, web_fetch, package_json_inspect]
version: 1.0.0
---

# Web Performance Audit

## When to use
Use when a page feels slow, bundles are bloated or Core Web Vitals regress.

## Workflow
1. Measure the current baseline: bundle sizes, largest assets and slow interactions.
2. Identify oversized bundles, synchronous work on startup and unnecessary re-renders.
3. Prioritise changes by user-visible impact: code splitting, lazy loading, memoisation, asset compression.
4. Apply one change at a time and re-measure.
5. Report deltas with numbers.

## Quality bar
- Optimisations are evidence-based, not speculative.
- No feature behaviour regressed.

## Output
Baseline vs after metrics and the changes applied.
