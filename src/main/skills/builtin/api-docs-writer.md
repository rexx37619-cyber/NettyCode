---
id: api-docs-writer
name: "API Docs Writer"
category: Docs & Writing
description: "Document an API from the code so integrators can succeed without reading source."
recommended_tools: [read_multiple_files, search_symbols, web_fetch, write_file]
version: 1.0.0
---

# API Docs Writer

## When to use
Use when sharing an API, module or CLI with other teams.

## Workflow
1. List exported functions/endpoints with signature, purpose and since-version.
2. For each, document parameters, defaults, return shape and errors thrown.
3. Add one minimal runnable example per major operation.
4. Note rate limits, pagination and authentication requirements.
5. Check that documented names match the code today.

## Quality bar
- Every signature matches the current source.
- Examples are complete enough to paste and run.

## Output
Markdown API reference ready to commit or publish.
