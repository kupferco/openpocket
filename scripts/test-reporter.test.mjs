import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { failureLine, annotation, summaryMarkdown, errorMessage, isLeafFailure, repoPath, finish } from './test-reporter.mjs';

const REPORTER = fileURLToPath(new URL('./test-reporter.mjs', import.meta.url));

test('one line per failure names the file, the test, the message and the line', () => {
  const f = { file: 'apps/api/src/a.test.ts', line: 12, name: 'adds up', message: 'Expected 1 to equal 2' };
  assert.equal(failureLine(f), 'FAIL apps/api/src/a.test.ts > adds up: Expected 1 to equal 2 (apps/api/src/a.test.ts:12)');
  assert.equal(failureLine({ ...f, message: '', line: null }), 'FAIL apps/api/src/a.test.ts > adds up');
});

test('annotations escape what GitHub would read as syntax', () => {
  const a = annotation({ file: 'a,b.test.ts', line: 3, name: 'x', message: '50%\nnext' });
  assert.equal(a, '::error file=a%2Cb.test.ts,line=3,title=Test failed::x: 50%25%0Anext');
});

test('the job summary says how many failed and lists them', () => {
  const r = { tests: 10, passed: 9, failed: 1, seconds: 4.2, failures: [{ file: 'a.test.ts', line: 1, name: 'n', message: 'm' }] };
  assert.match(summaryMarkdown(r, 'api'), /### Tests \(api\): 1 failed of 10 in 4\.2s\n\n- `a\.test\.ts` > n: m/);
  assert.match(summaryMarkdown({ ...r, failed: 0, failures: [] }), /9 passed in 4\.2s/);
});

test('error messages are one short line; a suite that only says a subtest failed is not a failure of its own', () => {
  assert.equal(errorMessage(new Error('first\nsecond\nthird')), 'first second');
  assert.equal(errorMessage({ cause: { message: 'inner' } }), 'inner');
  assert.equal(errorMessage(null), '');
  assert.equal(isLeafFailure({ details: { error: { failureType: 'subtestsFailed' } } }), false);
  assert.equal(isLeafFailure({ details: { error: { failureType: 'testCodeFailure' } } }), true);
});

test('paths are repo-relative', () => {
  assert.equal(repoPath('/r/apps/x.ts', '/r'), 'apps/x.ts');
  assert.equal(repoPath('file:///r/apps/x.ts', '/r'), 'apps/x.ts');
  assert.equal(repoPath(undefined, '/r'), '');
});

test('finish writes the recap, the summary and the result record, and nothing without failures', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rep-'));
  const state = { tests: 3, passed: 2, failures: [{ file: 'a.test.ts', line: 2, name: 'bad', message: 'boom' }], start: 0, end: 1500 };
  let out = '';
  const r = finish(state, { env: { GITHUB_ACTIONS: 'true', GITHUB_STEP_SUMMARY: join(dir, 's.md'), OPENPOCKET_TEST_RESULT: join(dir, 'r.json') }, write: (s) => { out += s; }, append: (f, t) => writeFileSync(f, t) });
  assert.equal(r.seconds, 1.5);
  assert.match(out, /1 test failed:\nFAIL a\.test\.ts > bad: boom \(a\.test\.ts:2\)\n::error file=a\.test\.ts,line=2/);
  assert.match(readFileSync(join(dir, 's.md'), 'utf8'), /1 failed of 3/);
  assert.deepEqual(JSON.parse(readFileSync(join(dir, 'r.json'), 'utf8')).failures.length, 1);
  out = '';
  finish({ ...state, failures: [] }, { env: {}, write: (s) => { out += s; } });
  assert.equal(out, '');
});

test('used with node --test it prints the failing test names last and keeps the exit code', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rep-'));
  const file = join(dir, 'x.test.mjs');
  writeFileSync(file, `import { test } from 'node:test'; import assert from 'node:assert/strict';
test('good', () => {});
test('bad one', () => { assert.equal(1, 2, 'one is not two'); });`);
  const result = join(dir, 'r.json');
  const p = spawnSync(process.execPath, ['--test', '--test-reporter=dot', '--test-reporter-destination=stdout', `--test-reporter=${REPORTER}`, '--test-reporter-destination=stdout', file], { encoding: 'utf8', env: { ...process.env, NODE_TEST_CONTEXT: undefined, OPENPOCKET_TEST_RESULT: result, GITHUB_STEP_SUMMARY: '' } });
  assert.equal(p.status, 1);
  assert.match(p.stdout, /1 test failed:\nFAIL .*x\.test\.mjs > bad one: one is not two/);
  const rec = JSON.parse(readFileSync(result, 'utf8'));
  assert.deepEqual([rec.tests, rec.passed, rec.failed], [2, 1, 1]);
});
