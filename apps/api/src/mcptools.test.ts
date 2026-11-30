// A tool name registered twice makes the MCP server throw while it is built, so every /mcp request
// fails and Claude's connector reports "Couldn't start sign-in" (OP #583, set_checks_mode in #557 and #558).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

test('every MCP tool name is registered once', () => {
  const src = readFileSync(new URL('./mcp.ts', import.meta.url), 'utf8');
  const names = [...src.matchAll(/(?:registerTool|featureTool)\(\s*'([a-z0-9_]+)'/g)].map((m) => m[1]!);
  assert.ok(names.length > 50, 'the tool names were not found');
  const dupes = names.filter((n, i) => names.indexOf(n) !== i);
  assert.deepEqual(dupes, []);
});
