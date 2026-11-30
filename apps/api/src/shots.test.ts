import test from 'node:test';
import assert from 'node:assert/strict';
import { committedShots, shotLifecycle, repoShotObject, shotRules } from './shots.js';

test('object names are per project and task, plain PNG names only', () => {
  assert.equal(repoShotObject('o/app', 7, 'Tasks-collapsed-phone-light.png'), 'o/app/task-7/tasks-collapsed-phone-light.png');
  assert.equal(repoShotObject('o/app', 7, '../x.png'), null);
  assert.equal(repoShotObject('o/app', 7, 'a.jpg'), null);
  assert.equal(repoShotObject('bad', 7, 'a.png'), null);
  assert.equal(repoShotObject('o/app', 0, 'a.png'), null);
});

test('the bucket expires images', () => {
  assert.deepEqual(shotLifecycle(10).rule, [{ action: { type: 'Delete' }, condition: { age: 10 } }]);
});

test('finds screenshots committed to git, ignores removals and other PNGs', () => {
  assert.deepEqual(committedShots([
    { path: 'docs/screenshots/task-9/a.png' },
    { path: 'docs/screenshots/task-9/b.png', status: 'removed' },
    { path: 'docs/screenshots/desktop-dark-tasks.png' },
    { path: 'renders/x.png' },
  ]), ['docs/screenshots/task-9/a.png']);
});

test('the rule forbids committing', () => assert.match(shotRules(), /Never commit/));
