---
id: dockerfile-review
name: "Dockerfile Review"
category: DevOps
description: "Review a Dockerfile for security, size and reproducibility."
recommended_tools: [read_file, grep_search, write_file, edit_file, run_shell_command]
version: 1.0.0
---

# Dockerfile Review

## When to use
Use before deploying a container or when builds are slow and images huge.

## Workflow
1. Check base image pinning, multi-stage usage and layer ordering for cache friendliness.
2. Verify non-root user, minimal runtime packages and no secrets in layers or ARG defaults.
3. Add .dockerignore entries for node_modules, build output and local config.
4. Add a HEALTHCHECK and correct signal handling (exec form or tini).
5. Suggest the exact edits and a rebuild/run verification command.

## Quality bar
- No credentials can bake into image layers.
- Image runs as a non-root user.

## Output
A prioritised review with concrete Dockerfile edits.
