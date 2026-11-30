import test from 'node:test';
import assert from 'node:assert/strict';
import { nightlyBody, nightlyBodyText, nightlySummary } from './nightly.js';

test('summary counts the failing tests', () => {
  assert.equal(nightlySummary({ failing: [] }), 'The full test run on main failed.');
  assert.equal(nightlySummary({ failing: ['a'] }), 'The full test run on main failed: 1 test.');
  assert.equal(nightlySummary({ failing: ['a', 'b'] }), 'The full test run on main failed: 2 tests.');
});

test('body names the first five and counts the rest', () => {
  const failing = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((x) => `x.test.ts > ${x}`);
  const text = nightlyBodyText({ failing, sha: '' });
  assert.match(text, /- x\.test\.ts > a/);
  assert.match(text, /and 2 more/);
  assert.doesNotMatch(text, /> f/);
});

test('body without names says so', () => {
  assert.match(nightlyBodyText({ failing: [], sha: '' }), /no test names/);
});

test('body parses with defaults and refuses a bad repo', () => {
  assert.deepEqual(nightlyBody.parse({ repo: 'a/b', outcome: 'failed' }).failing, []);
  assert.equal(nightlyBody.safeParse({ repo: 'nope', outcome: 'failed' }).success, false);
});
