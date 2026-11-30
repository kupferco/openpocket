import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// OP #630: a GitHub error read as "no pull request" crashed refresh with
// "Cannot read properties of null (reading 'number')". findTaskPull throws on errors
// (github.test.ts); this keeps refresh on it and off the null assertion.
const src = readFileSync(new URL('./service.ts', import.meta.url), 'utf8');
const refreshBody = src.slice(src.indexOf('const [run, progress, pr] = await Promise.all(['));

test('refresh reads the pull request strictly and keeps the stored state on a GitHub error', () => {
  const lookup = refreshBody.slice(0, refreshBody.indexOf('const ciFirst'));
  assert.match(lookup, /github\.findTaskPull\(repo, task\.branch, task\.prNumber\)/);
  assert.doesNotMatch(lookup, /github\.findPull\(/);
  assert.match(lookup, /Could not read GitHub just now/);
});

test('the pr_open summary never asserts the pull request is present', () => {
  const at = refreshBody.indexOf("case 'pr_open'");
  assert.ok(at > 0);
  assert.doesNotMatch(refreshBody.slice(at, at + 3000), /pr!\.number/);
});
