import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prNumberOf, setupTaskTitle } from './setuptask.js';

test('the setup task is named after the project', () => {
  assert.equal(setupTaskTitle('Bakery orders'), 'Set up Bakery orders');
});

test('the PR number is read from the pull request link', () => {
  assert.equal(prNumberOf('https://github.com/a/b/pull/7'), 7);
  assert.equal(prNumberOf('https://github.com/a/b/pull/12/files'), 12);
  assert.equal(prNumberOf(null), null);
  assert.equal(prNumberOf('https://github.com/a/b'), null);
});
