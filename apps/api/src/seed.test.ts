import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PROJECTS, TASKS, pillCombos, statusKeys } from './seed.js';
import { previewDatabaseName, withDatabase } from './previewdb.js';
import { LABEL } from './status.js';

test('the seed shows every status', () => {
  // 'findings' is no longer produced: notes-only PRs are Ready for you.
  assert.deepEqual([...statusKeys()].sort(), Object.keys(LABEL).filter((k) => k !== 'findings').sort());
});

test('the seed has enough rows to page and several projects', () => {
  assert.ok(PROJECTS.length >= 2 && PROJECTS.length <= 3);
  assert.ok(TASKS.length > 50);
});

test('the seed has nothing real in it', () => {
  const text = JSON.stringify([PROJECTS, TASKS]);
  assert.doesNotMatch(text, /kupferco|ghp_|github_pat|sk-ant/);
});

test('a preview database is named after the task, digits only', () => {
  assert.equal(previewDatabaseName('13'), 'viber_preview_13');
  assert.throws(() => previewDatabaseName('13; DROP DATABASE x'));
  assert.equal(withDatabase('postgres://u:p@host/viber_viber_staging?sslmode=require', 'viber_preview_13'), 'postgres://u:p@host/viber_preview_13?sslmode=require');
});

test('the seed shows every stage and waiting pill', () => {
  const c = pillCombos();
  for (const want of [
    'In progress | -', 'Live | -', 'Closed | -', 'Paused | -',
    'Preview | Awaiting approval', 'Preview | Awaiting approval',
    'Staging | Awaiting approval: staging → prod', 'Preview | Awaiting approval',
    'Going live | Waiting for GitHub approval', 'Failed | Send back to fix: fix', 'Failed | Find out what failed', 'Failed | Retry deploy', 'Needs you | Do it: reason', 'Awaiting | -',
  ]) {
    assert.ok(c.has(want), `missing ${want}`);
  }
});

test('the seed has a failed deploy', () => {
  assert.ok(TASKS.some((t) => t.previewDeploy === 'failed'));
});
