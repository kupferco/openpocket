import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { MAX_TITLE, checkTitle, renamedLine } from './rename.js';
import { can } from './permissions.js';
import { RELEASE_EVENT_KINDS } from './releases.js';

const src = (f: string) => readFileSync(new URL(f, import.meta.url), 'utf8');

test('a new title is trimmed, squeezed and never empty or too long', () => {
  assert.deepEqual(checkTitle('  Clearer   name \n'), { ok: true, title: 'Clearer name' });
  for (const bad of ['', '   ', 5, null, undefined]) assert.equal(checkTitle(bad).ok, false);
  assert.equal(checkTitle('x'.repeat(MAX_TITLE)).ok, true);
  const long = checkTitle('x'.repeat(MAX_TITLE + 1));
  assert.equal(long.ok, false);
  assert.match(!long.ok ? long.error : '', /120 characters/);
});

test('the History row says what it was and what it is now', () => {
  assert.equal(renamedLine('Old', 'New'), 'Renamed from Old to New');
});

test('only owners and admins may rename; viewers and contributors may not', () => {
  assert.ok(can('owner', 'rename') && can('admin', 'rename'));
  assert.ok(!can('viewer', 'rename') && !can('contributor', 'rename') && !can('qa', 'rename'));
});

test('renaming a task writes one History round and touches only the title column', () => {
  const svc = src('./service.ts');
  const fn = svc.slice(svc.indexOf('export async function renameTask'), svc.indexOf('async function loadTask'));
  assert.match(fn, /checkTitle\(raw\)/);
  assert.match(fn, /setTaskTitle\(task\.id, checked\.title\)/);
  assert.equal((fn.match(/addRound\(/g) ?? []).length, 1);
  assert.match(fn, /renamedLine\(task\.title, checked\.title\)/);
  // Branch, PR and ref are never written by a rename.
  assert.doesNotMatch(fn, /updateTask|branch:|prUrl|prNumber|github\./);
  const repo = src('./repos/tasks.ts');
  const sql = repo.slice(repo.indexOf('export async function setTaskTitle'), repo.indexOf('// Tells open web pages'));
  assert.match(sql, /UPDATE tasks SET title = \$2, updated_at = now\(\) WHERE id = \$1/);
  assert.doesNotMatch(sql, /branch|pr_url|pr_number|project_number/);
  assert.match(sql, /publishTask\(id\)/);
});

test('renaming a feature records a renamed event and changes only the title', () => {
  assert.ok((RELEASE_EVENT_KINDS as readonly string[]).includes('renamed'));
  const api = src('./featureapi.ts');
  const fn = api.slice(api.indexOf('rename: async'), api.indexOf('comment: async (featureId'));
  assert.match(fn, /need\(r\.projectId, 'rename'/);
  assert.match(fn, /updateRelease\(r\.id, \{ title: checked\.title \}\)/);
  assert.match(fn, /kind: 'renamed'/);
  assert.doesNotMatch(fn, /branch:|prNumber|github\./);
});

test('MCP and REST reach the same two actions', () => {
  const mcp = src('./mcp.ts');
  assert.match(mcp, /'rename_task'/);
  assert.match(mcp, /'rename_feature'/);
  const admin = src('./routes/admin.ts');
  assert.match(admin, /'\/tasks\/:id\/rename'/);
  assert.match(admin, /'\/features\/:id\/rename'/);
});
