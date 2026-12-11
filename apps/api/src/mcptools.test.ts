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

// OP #665: every tool that takes a task accepts a ref ("OP-12") as well as the number; none keeps a raw numeric task id.
test('no MCP tool keeps a raw numeric task id', () => {
  const src = readFileSync(new URL('./mcp.ts', import.meta.url), 'utf8');
  const raw = [...src.matchAll(/\b(task_id|fix_task_id|task_ids|chain|after|after_merged|goes_live_with)\s*:\s*z\.(?:array\(z\.)?number\(\)/g)];
  // The plan splitter's `after` is the position of another new task in the same plan, not a task id.
  const bad = raw.filter((m) => !/tasks: z\.array\(z\.object\(\{ title/.test(src.slice(Math.max(0, m.index! - 120), m.index! + 10)));
  assert.deepEqual(bad.map((m) => m[0]), []);
  assert.match(src, /taskIdArg\(\)/);
});

// OP #782: every tool has an entry in the one table, so its annotations (read-only or not) are never missing.
test('every MCP tool has an entry in TOOL_KINDS, and the table has no stale names', async () => {
  const { TOOL_KINDS, toolAnnotations } = await import('./mcptoolkinds.js');
  const src = readFileSync(new URL('./mcp.ts', import.meta.url), 'utf8');
  const names = [...src.matchAll(/(?:registerTool|featureTool)\(\s*'([a-z0-9_]+)'/g)].map((m) => m[1]!);
  assert.deepEqual(names.filter((n) => !(n in TOOL_KINDS)), []);
  assert.deepEqual(Object.keys(TOOL_KINDS).filter((n) => !names.includes(n)), []);
  assert.deepEqual(toolAnnotations('task_status'), { readOnlyHint: true });
  assert.deepEqual(toolAnnotations('close_task'), { readOnlyHint: false, destructiveHint: true });
  assert.deepEqual(toolAnnotations('rename_task'), { readOnlyHint: false, destructiveHint: false });
  assert.throws(() => toolAnnotations('not_a_tool'));
});
