---
id: json-schema-modeling
name: "JSON Schema Modeling"
category: Data & SQL
description: "Model a JSON payload as a clear schema and validate real samples against it."
recommended_tools: [json_query, json_validate_format, write_file, edit_file, read_file]
version: 1.0.0
---

# JSON Schema Modeling

## When to use
Use when defining API payloads, config files or event formats.

## Workflow
1. Collect representative samples and note optional fields and variants.
2. Write a schema with required fields, types, enums and formats.
3. Validate samples and report mismatches.
4. Add examples and descriptions so the schema doubles as documentation.
5. Version the schema and note compatibility rules.

## Quality bar
- Every required field has a justification in the samples.
- Validation results are shown, not assumed.

## Output
A JSON Schema file plus validation results.
