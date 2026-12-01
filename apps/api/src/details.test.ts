import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isFailed, stepState, summarize, tailLog, taskDetails, type Job } from './details.js';

const job = (steps: [string, string, string | null][], over: Partial<Job> = {}): Job => ({
  id: 1,
  name: 'build',
  status: 'in_progress',
  conclusion: null,
  seconds: null,
  steps: steps.map(([name, status, conclusion]) => ({ name, status, conclusion, seconds: 1 })),
  ...over,
});

test('stepState names each state', () => {
  assert.equal(stepState({ status: 'completed', conclusion: 'success' }), 'done');
  assert.equal(stepState({ status: 'completed', conclusion: 'failure' }), 'failed');
  assert.equal(stepState({ status: 'completed', conclusion: 'skipped' }), 'skipped');
  assert.equal(stepState({ status: 'in_progress', conclusion: null }), 'running');
  assert.equal(stepState({ status: 'pending', conclusion: null }), 'to come');
  assert.ok(isFailed('cancelled') && !isFailed('success') && !isFailed(null));
});

test('summary of a running run', () => {
  const j = job([['Checkout', 'completed', 'success'], ['Run tests', 'in_progress', null], ['Deploy', 'pending', null]]);
  assert.equal(
    summarize([{ name: 'Checks', status: 'in_progress', conclusion: null, jobs: [j] }]),
    "Checks running: 1 of 3 steps done, now on 'Run tests'",
  );
});

test('summary of a failed run carries the error line', () => {
  const j = job([['Checkout', 'completed', 'success'], ['Push the branch', 'completed', 'failure']], { status: 'completed', conclusion: 'failure' });
  assert.equal(
    summarize([{ name: 'OpenPocket', status: 'completed', conclusion: 'failure', jobs: [j], errorLine: 'remote: Permission denied' }]),
    "Failed at 'Push the branch': remote: Permission denied",
  );
  assert.match(summarize([]), /No Actions runs/);
});

test('tailLog keeps the end, strips timestamps, marks errors, caps size', () => {
  const raw = Array.from({ length: 500 }, (_, i) => `2026-01-01T00:00:00.000Z line ${i}`).concat('2026-01-01T00:00:01Z ##[error]Process completed with exit code 1.').join('\n');
  const t = tailLog(raw, 200);
  const lines = t.text.split('\n');
  assert.equal(lines.length, 200);
  assert.ok(lines.at(-1)!.startsWith('>> '));
  assert.deepEqual(t.errors, ['Process completed with exit code 1.']);
  assert.ok(!t.text.includes('2026-01-01'));
  assert.ok(tailLog('x'.repeat(100) + '\n' + 'y'.repeat(100), 200, 50).text.length < 80);
});

const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });

test('taskDetails assembles PR, runs, and failed log; job option picks a log', async () => {
  const fetcher = async (url: string) => {
    const u = url.replace('https://api.github.com/repos/o/r', '');
    if (u.startsWith('/actions/runs?branch=')) return json({ workflow_runs: [{ id: 7, name: 'OpenPocket', display_title: 'OpenPocket #3: x', html_url: 'http://run', status: 'completed', conclusion: 'failure', head_branch: 'feat/x', event: 'workflow_dispatch', run_started_at: '2026-01-01T00:00:00Z', updated_at: '' }] });
    if (u.startsWith('/actions/workflows/')) return json({ workflow_runs: [] });
    if (u === '/actions/runs/7/jobs?per_page=30')
      return json({ jobs: [{ id: 11, name: 'code', status: 'completed', conclusion: 'failure', started_at: '2026-01-01T00:00:00Z', completed_at: '2026-01-01T00:01:05Z', steps: [{ name: 'Checkout', status: 'completed', conclusion: 'success', started_at: '2026-01-01T00:00:00Z', completed_at: '2026-01-01T00:00:02Z' }, { name: 'Push the branch', status: 'completed', conclusion: 'failure', started_at: '2026-01-01T00:00:02Z', completed_at: '2026-01-01T00:00:03Z' }] }] });
    if (u === '/actions/jobs/11/logs') return new Response('ok\nfatal: could not push\n', { status: 200 });
    if (u === '/pulls/5') return json({ title: 'PR', body: 'desc', state: 'open', merged_at: null, draft: false, html_url: 'http://pr', head: { ref: 'feat/x' }, base: { ref: 'main' }, additions: 3, deletions: 1, changed_files: 1 });
    if (u.startsWith('/pulls/5/files')) return json([{ filename: 'a.ts', additions: 3, deletions: 1, status: 'modified' }]);
    if (u.startsWith('/pulls/5/comments')) return json([]);
    if (u.startsWith('/issues/5/comments')) return json([{ user: { login: 'dani' }, created_at: '2026-01-02T00:00:00Z', body: 'looks good' }]);
    return new Response('{}', { status: 404 });
  };
  const task = { id: 3, title: 'x', branch: 'feat/x', prNumber: 5 };
  const out = await taskDetails({ owner: 'o', name: 'r' }, task, { fetcher });
  assert.match(out, /Failed at 'Push the branch': fatal: could not push/);
  assert.match(out, /a\.ts \(\+3 -1\)/);
  assert.match(out, /dani \(comment\): looks good/);
  assert.match(out, /Push the branch: failed \(1s\)/);
  assert.match(out, />> fatal: could not push/);
  const one = await taskDetails({ owner: 'o', name: 'r' }, task, { fetcher, job: 'checkout' });
  assert.match(one, /Log of job 'code', step 'Checkout'/);
  const none = await taskDetails({ owner: 'o', name: 'r' }, task, { fetcher, job: 'nope' });
  assert.match(none, /No job or step matching "nope"/);
});

test('tailLog ignores Postgres shutdown noise and keeps the real error', () => {
  const raw = ['not ok 1 - assertion failed in foo', '2026-11-14 10:42:18.227 UTC [46] LOG:  background worker "logical replication launcher" (PID 52) exited with exit code 1'].join('\n');
  assert.deepEqual(tailLog(raw).errors, ['not ok 1 - assertion failed in foo']);
});

test('tailLog strips ANSI codes and never takes the echoed script as the error', () => {
  const raw = [
    '2026-11-10T10:00:00.1Z ##[group]Run npm run ui:check',
    '2026-11-10T10:00:00.2Z \u001b[36;1melif [ "" = reused ] || [ "" = docs ] || [ "failure" = success ]; then \u001b[0m',
    '2026-11-10T10:00:00.3Z [36;1melif [ "" = reused ] || [ "failure" = success ]; then [0m',
    '2026-11-10T10:00:00.4Z shell: /usr/bin/bash -e {0}',
    '2026-11-10T10:00:00.5Z env:',
    '2026-11-10T10:00:00.6Z   CI: true',
    '2026-11-10T10:00:01.1Z ##[endgroup]',
    '2026-11-10T10:00:02.1Z \u001b[31mError: Tasks page: expected 3 cards, found 0\u001b[0m',
    '2026-11-10T10:00:03.1Z ##[error]Process completed with exit code 1.',
  ].join('\n');
  const t = tailLog(raw);
  assert.equal(t.errors.at(-1), 'Error: Tasks page: expected 3 cards, found 0');
  assert.ok(!t.errors.some((e) => /elif|\[36/.test(e)));
  assert.doesNotMatch(t.text, /\u001b|\[36;1m/);
  assert.doesNotMatch(t.text, />>.*elif/);
});

test('tailLog with only the echoed script and a bare exit code gives no shell code', () => {
  const raw = ['\u001b[36;1mif [ "failure" = success ]; then \u001b[0m', '##[error]Process completed with exit code 1.'].join('\n');
  const t = tailLog(raw);
  assert.deepEqual(t.errors, ['Process completed with exit code 1.']);
});

test('#527: tailLog ignores Node deprecation warnings and picks the Playwright failure, keyError keeps its context', async () => {
  const { keyError } = await import('./details.js');
  const raw = [
    '2026-11-25T10:00:00.1Z ##[group]Run npm run ui:check',
    '2026-11-25T10:00:00.2Z ##[endgroup]',
    '2026-11-25T10:00:10.1Z FAIL Tasks page (phone, dark): locator.waitFor: Timeout 15000ms exceeded.',
    '2026-11-25T10:00:10.2Z Call log:',
    "2026-11-25T10:00:10.3Z   - waiting for locator('.manual-card') to be visible",
    '2026-11-25T10:00:10.4Z     23 × locator resolved to hidden <div class="manual-card">…</div>',
    '2026-11-25T10:00:11.1Z FAILED: Tasks page (phone, dark): locator.waitFor: Timeout 15000ms exceeded.',
    '2026-11-25T10:00:11.2Z ui:check failed (2)',
    '2026-11-25T10:00:11.3Z (node:2345) [DEP0169] DeprecationWarning: `url.parse()` behavior is not standardized and prone to errors that have security implications. Use the WHATWG URL API instead.',
    '2026-11-25T10:00:11.4Z (Use `node --trace-deprecation ...` to show where the warning was created)',
    '2026-11-25T10:00:11.5Z (node:2345) [DEP0040] DeprecationWarning: The `punycode` module is deprecated.',
    '2026-11-25T10:00:12.1Z ##[error]Process completed with exit code 1.',
  ].join('\n');
  const t = tailLog(raw);
  assert.ok(!t.errors.some((e) => /DEP0|DeprecationWarning|trace-deprecation/.test(e)), 'no deprecation noise among the errors');
  assert.equal(t.errors[0], 'Process completed with exit code 1.');
  assert.ok(t.errors.indexOf('ui:check failed (2)') < t.errors.indexOf("- waiting for locator('.manual-card') to be visible"));
  const key = keyError(t.errors);
  assert.match(key, /waiting for locator\('\.manual-card'\) to be visible/);
  assert.match(key, /resolved to hidden/);
  const { makeFailure, failureLine } = await import('./failure.js');
  const f = makeFailure({ step: 'Run npm run ui:check', error: key, runUrl: 'https://x/actions/runs/45791908166', kind: 'checks' }, null);
  assert.equal(f.category, 'code');
  assert.match(failureLine(f), /^A browser check timed out waiting for locator\('\.manual-card'\) to be visible, it was on the page but hidden at 'Run npm run ui:check'/);
});

test('#527: only noise left means no error, and a lone "failed (N)" summary still explains', async () => {
  assert.deepEqual(tailLog('(node:1) [DEP0169] DeprecationWarning: `url.parse()` behavior is not standardized and prone to errors').errors, []);
  const { explainFailure, classify } = await import('./failure.js');
  assert.equal(explainFailure({ step: 'Run npm run ui:check', error: 'ui:check failed (2)' })!.reason, "ui:check found 2 problems at 'Run npm run ui:check'");
  assert.equal(classify({ step: 'Run npm run ui:check', error: 'locator.waitFor: Timeout 15000ms exceeded … waiting for locator(\'.x\')' }), 'code');
});

import { supersededCancel } from './details.js';
test('a cancelled run next to a finished sibling on the same commit is superseded', () => {
  const a = { id: 1, name: 'Deploy', head_sha: 'abc', status: 'completed', conclusion: 'cancelled' };
  const b = { id: 2, name: 'Deploy', head_sha: 'abc', status: 'completed', conclusion: 'success' };
  assert.equal(supersededCancel(a, [a, b]), true);
  assert.equal(supersededCancel(a, [a]), false);
  assert.equal(supersededCancel(a, [a, { ...b, head_sha: 'def' }]), false);
  assert.equal(supersededCancel({ ...a, conclusion: 'failure' }, [a, b]), false);
});
