---
id: roblox-script-architecture
name: "Roblox Script Architecture"
category: Game Dev
description: "Organise Roblox experiences with server-authoritative, modular Luau."
recommended_tools: [dir_tree, search_symbols, read_file, write_file, edit_file, grep_search]
version: 1.0.0
---

# Roblox Script Architecture

## When to use
Use when adding systems to a Roblox game or untangling RemoteEvent spaghetti.

## Workflow
1. Map server, client and shared folders and confirm the server owns all currency and state.
2. Define remotes with validation on the server for every argument.
3. Keep systems as services/modules that communicate through explicit functions.
4. Use Config modules for tunables and DataStore with session locking for saves.
5. Test with two simulated players for replication and exploit attempts.

## Quality bar
- No client-trusted values affect inventory, currency or damage.
- No infinite yields or busy loops on the main thread.

## Output
A folder plan, module boundaries and the validation checklist.
