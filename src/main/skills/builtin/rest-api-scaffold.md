---
id: rest-api-scaffold
name: "REST API Scaffold"
category: Backend & API
description: "Design and scaffold a resource endpoint with validation, errors and tests."
recommended_tools: [read_file, write_file, edit_file, run_typecheck, run_tests]
version: 1.0.0
---

# REST API Scaffold

## When to use
Use when adding a new REST resource or extending an existing router.

## Workflow
1. Define the resource model and endpoints (list, get, create, update, delete) with status codes.
2. Validate input at the boundary with a schema shared by handlers.
3. Implement thin handlers calling a service/repository layer.
4. Add consistent error envelopes and pagination on list endpoints.
5. Write route tests for happy paths and validation failures.

## Quality bar
- No business logic lives in route handlers.
- Errors never leak stack traces.

## Output
Endpoint summary, files added and passing route tests.
