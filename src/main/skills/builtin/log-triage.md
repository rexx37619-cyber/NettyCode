---
id: log-triage
name: "Log Triage"
category: Debugging
description: "Turn a noisy log file into a short list of distinct failures ranked by impact."
recommended_tools: [read_file, grep_search, grep_count, regex_test, process_logs]
version: 1.0.0
---

# Log Triage

## When to use
Use when the user shares logs, crash output or background process output.

## Workflow
1. Identify the log format and time range, then filter to errors and warnings.
2. Normalise variable data (ids, paths, timestamps) to group repeated messages.
3. Rank groups by count and severity; pick the earliest occurrence of each group.
4. Trace the top two groups back to source lines with grep_search.
5. Propose next diagnostics or fixes per group instead of dumping the log.

## Quality bar
- Counts come from the actual log, not estimates.
- Secrets and personal data are redacted in the summary.

## Output
Ranked findings with counts, first occurrence and source references.
