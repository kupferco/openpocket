import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cannotTrack, isUntracked, untrackedChips, untrackedLine, withTaskLine, type UntrackedRow } from './untracked.js';

const OLD = ['Vi', 'ber'].join('');

test('a description without the task line is untracked, either name counts as tracked', () => {
  assert.ok(isUntracked(''));
  assert.ok(isUntracked(null));
  assert.ok(isUntracked('Fixes the header.\n\nSee OpenPocket-Task in the docs'));
  assert.ok(!isUntracked('Summary\n\nOpenPocket-Task: 12'));
  assert.ok(!isUntracked(`Summary\n\n${OLD}-Task: 7\n`));
});

test('the task line is added once, at the end', () => {
  const once = withTaskLine('Fixes the header.', 9);
  assert.equal(once, 'Fixes the header.\n\nOpenPocket-Task: 9\n');
  assert.equal(withTaskLine(once, 9), once.trimEnd());
  assert.equal(withTaskLine(null, 3), 'OpenPocket-Task: 3\n');
  assert.ok(!isUntracked(once));
});

const row = (o: Partial<UntrackedRow> = {}): UntrackedRow => ({
  id: 1, projectId: 1, projectName: 'Bakery', number: 14, title: 'Fix header', branch: 'dependabot/npm', url: 'https://github.com/a/b/pull/14', author: 'bot',
  draft: false, fork: false, files: 3, conflicts: null, checks: null, openedAt: '2026-01-01T00:00:00Z', ...o,
});

test('chips show only what needs a look', () => {
  assert.deepEqual(untrackedChips(row()), []);
  assert.deepEqual(untrackedChips(row({ conflicts: true, checks: 'failing' })), ['Merge conflict', 'Checks failing']);
  assert.deepEqual(untrackedChips(row({ checks: 'passing', draft: true })), ['Draft']);
});

test('a fork cannot be tracked, a branch of the repo can', () => {
  assert.equal(cannotTrack(row()), null);
  assert.match(cannotTrack(row({ fork: true }))!, /fork/);
});

test('the MCP line names number, title, project, branch and files', () => {
  const l = untrackedLine(row({ conflicts: true }));
  assert.match(l, /PR #14 Fix header \[untracked\] \(Bakery, dependabot\/npm, 3 files, merge conflict\)/);
});

test('the close comment is trimmed and empty means none', async () => {
  const { closeComment } = await import('./untracked.js');
  assert.equal(closeComment('  Superseded by #20.  '), 'Superseded by #20.');
  assert.equal(closeComment('   '), '');
  assert.equal(closeComment(undefined), '');
  assert.equal(closeComment(42), '');
});

test('the close reply says whether the comment went up', async () => {
  const { closeMessage } = await import('./untracked.js');
  assert.equal(closeMessage(14, 'feat/x', '', false), 'Closed pull request #14. The branch feat/x is kept.');
  assert.match(closeMessage(14, 'feat/x', 'bye', false), /comment was posted/);
  const failed = closeMessage(14, 'feat/x', 'bye', true);
  assert.match(failed, /Closed pull request #14/);
  assert.match(failed, /could not be posted/);
});
