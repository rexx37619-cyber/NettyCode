---
id: incident-postmortem
name: "Incident Postmortem"
category: DevOps
description: "Write a blameless postmortem that turns an outage into durable fixes."
recommended_tools: [process_logs, git_log, git_diff, write_file, read_file]
version: 1.0.0
---

# Incident Postmortem

## When to use
Use after an incident or near-miss to capture what happened and prevent repeats.

## Workflow
1. Build a timestamped timeline from logs, deploys and alerts.
2. State impact in user terms and duration.
3. Identify contributing causes (trigger vs underlying conditions).
4. Choose action items with owners and due dates, prioritising detection and prevention.
5. Record what went well in the response.

## Quality bar
- Language is blameless and specific.
- Every action item is assigned and verifiable.

## Output
A postmortem document with timeline, causes and action items.
