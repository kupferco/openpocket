import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { cleanComment, commentsBrief, commentsText } from './comments.js';

const c = [{ id: 1, text: 'Keep the blue header', author: 'owner', createdAt: '2026-11-21T10:00:00.000Z' }];

test('comments are validated', () => {
  assert.equal(cleanComment('  hi '), 'hi');
  assert.throws(() => cleanComment('   '), /needs some text/);
  assert.throws(() => cleanComment(5), /needs some text/);
  assert.throws(() => cleanComment('x'.repeat(4001)), /at most/);
});

test('comments appear in a brief under "Owner comments", and not when there are none', () => {
  assert.equal(commentsBrief([]), '');
  const b = commentsBrief(c);
  assert.match(b, /^## Owner comments/);
  assert.match(b, /Keep the blue header/);
  assert.match(commentsText(c), /#1 .*owner.*Keep the blue header/);
  assert.equal(commentsText([]), '');
});

test('the next run (first and follow-up) loads the comments into its brief', async () => {
  const { brief, followUpBrief } = await import('./service.js');
  const task = { id: 7, title: 'T', plan: 'Do it', branch: 'feat/t', taskType: 'change', failure: null, baseBranch: null, sketchId: null } as never;
  const project = { name: 'P', defaultBranch: 'main', previewKind: 'cloudrun' } as never;
  assert.match(brief(task, project, c as never), /## Owner comments[\s\S]*Keep the blue header/);
  assert.doesNotMatch(brief(task, project), /Owner comments/);
  const items = [{ text: 'More', mode: 'queue' }] as never;
  assert.match(followUpBrief(task, project, items, false, c as never), /## Owner comments[\s\S]*Keep the blue header/);
  assert.doesNotMatch(followUpBrief(task, project, items, false), /Owner comments/);
});

test('adding a comment starts no run: the scope method only touches the comments table', () => {
  const src = readFileSync(new URL('./scope.ts', import.meta.url), 'utf8');
  const block = src.slice(src.indexOf('comments: {'), src.indexOf('requests: {'));
  assert.ok(block.includes('addComment'));
  assert.ok(!/service\.|svc|dispatch|continueTask/.test(block));
  const mcp = readFileSync(new URL('./mcp.ts', import.meta.url), 'utf8');
  const tool = mcp.slice(mcp.indexOf("'add_task_comment'"), mcp.indexOf("'task_status'"));
  assert.ok(!/svc\./.test(tool));
});
