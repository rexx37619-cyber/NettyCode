---
id: root-cause-analysis
name: "Root Cause Analysis"
category: Debugging
description: "Dig past the first symptom to the underlying cause using history and call chains."
recommended_tools: [read_multiple_files, git_blame, git_log, git_show_commit, grep_search]
version: 1.0.0
---

# Root Cause Analysis

## When to use
Use when a bug fix looks like whack-a-mole or the same class of failure keeps returning.

## Workflow
1. Collect the symptom timeline: when it started, what changed nearby (git_log, git_blame).
2. Trace the data or control flow across module boundaries to the point where invariants break.
3. Separate the trigger (what exposed it) from the defect (what was wrong).
4. Identify sibling code paths with the same defect pattern.
5. Recommend a fix plus a guard (test, assertion or type) that makes the defect class visible.

## Quality bar
- The explanation covers why existing tests did not catch it.
- Sibling instances are listed or explicitly ruled out.

## Output
A causal chain with evidence and a prevention plan.
