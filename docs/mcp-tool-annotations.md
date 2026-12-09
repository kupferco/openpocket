# MCP tool annotations

Every OpenPocket MCP tool carries the standard annotations `readOnlyHint` and `destructiveHint`, taken from one table:
`apps/api/src/mcptoolkinds.ts` (`TOOL_KINDS`). `build` in `mcp.ts` adds them when a tool is registered.

- `read`: only reads (`list_*`, `task_status`, `task_details`, `read_file`, `usage_summary`, ...). `readOnlyHint: true`.
- `write`: changes data, nothing is lost. `readOnlyHint: false`, `destructiveHint: false`.
- `destructive`: deletes, closes, archives, merges, deploys, reverts or discards. `readOnlyHint: false`, `destructiveHint: true`.

A new tool needs an entry in the table; `mcptools.test.ts` fails without one.

The annotations are hints. The client decides for itself whether to skip the approval prompt for read-only tools, so
in the Claude app set the OpenPocket connector's read-only tools to "Always allow" to stop the prompt on every read.
