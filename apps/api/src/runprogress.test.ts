import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Job } from './details.js';
import { buildProgress, estimateSeconds, mapSteps, median, sayDuration, stepMedians } from './runprogress.js';

const step = (name: string, status: string, conclusion: string | null, seconds: number | null) => ({ name, status, conclusion, seconds });
const job = (name: string, status: string, steps: ReturnType<typeof step>[]): Job => ({ id: 1, name, status, conclusion: status === 'completed' ? 'success' : null, seconds: null, steps });
const ok = (n: string, s: number) => step(n, 'completed', 'success', s);

test('median of an odd and an even number of runs, none', () => {
  assert.equal(median([30, 10, 20]), 20);
  assert.equal(median([10, 20, 30, 50]), 25);
  assert.equal(median([]), null);
});

test('step mapping drops bookkeeping steps and names each state', () => {
  const steps = mapSteps([job('deploy', 'in_progress', [
    ok('Set up job', 1), ok('Checkout', 2), step('Build', 'in_progress', null, null), step('Database', 'queued', null, null),
    step('Skipped one', 'completed', 'skipped', 0), step('Post Checkout', 'queued', null, null), step('Complete job', 'queued', null, null),
  ])]);
  assert.deepEqual(steps.map((s) => [s.name, s.state]), [['Checkout', 'done'], ['Build', 'running'], ['Database', 'todo'], ['Skipped one', 'skipped']]);
});

test('"Step 5 of 9" counts finished steps and names the running one', () => {
  const jobs = [job('deploy', 'in_progress', [
    ...['a', 'b', 'c', 'd'].map((n) => ok(n, 5)), step('Database', 'in_progress', null, null),
    ...['f', 'g', 'h', 'i'].map((n) => step(n, 'queued', null, null)),
  ])];
  const p = buildProgress({ kind: 'prod', run: 'Deploy prod', jobs })!;
  assert.equal(p.step, 5);
  assert.equal(p.total, 9);
  assert.equal(p.label, 'Database');
  assert.equal(p.etaSeconds, null);
  assert.equal(p.text, 'Step 5 of 9: Database');
  assert.equal(p.speech, 'deploying to production, step 5 of 9');
});

test('estimate: median of recent successful runs for the steps left, minus time already spent', () => {
  const past = (a: number, b: number): Job[] => [job('deploy', 'completed', [ok('Build', a), ok('Database', b)])];
  const medians = stepMedians([past(60, 30), past(80, 50), past(100, 40)]);
  assert.equal(medians.get('deploy/Build'), 80);
  assert.equal(medians.get('deploy/Database'), 40);
  const now = Date.parse('2026-01-01T00:01:00Z');
  const jobs = [job('deploy', 'in_progress', [step('Build', 'in_progress', null, null), step('Database', 'queued', null, null)])];
  assert.equal(estimateSeconds(jobs, medians, now, { 'deploy/Build': '2026-01-01T00:00:30Z' }), 50 + 40);
  const p = buildProgress({ kind: 'prod', run: 'r', jobs, medians, now, startedAt: { 'deploy/Build': '2026-01-01T00:00:30Z' } })!;
  assert.equal(p.etaSeconds, 90);
  assert.equal(p.text, 'Step 1 of 2: Build, about 2 min left');
  assert.equal(p.speech, 'deploying to production, step 1 of 2, about 2 minutes left');
});

test('no history: steps only, no time estimate', () => {
  const jobs = [job('deploy', 'in_progress', [step('Build', 'in_progress', null, null)])];
  assert.equal(estimateSeconds(jobs, new Map()), null);
  const p = buildProgress({ kind: 'preview', run: 'r', jobs, medians: stepMedians([]) })!;
  assert.equal(p.etaSeconds, null);
  assert.ok(!/left/.test(p.text) && !/left/.test(p.speech));
});

test('a remaining step with no history makes the estimate unknown, never a guess', () => {
  const medians = new Map([['deploy/Build', 30]]);
  const jobs = [job('deploy', 'in_progress', [step('Build', 'in_progress', null, null), step('New step', 'queued', null, null)])];
  assert.equal(estimateSeconds(jobs, medians), null);
});

test('failed and skipped runs do not count as history', () => {
  const m = stepMedians([[job('j', 'completed', [step('A', 'completed', 'failure', 500), step('B', 'completed', 'skipped', 0), ok('C', 7)])]]);
  assert.deepEqual([...m.keys()], ['j/C']);
});

test('the coding session is a pulsing segment with no percentage and no time estimate', () => {
  const jobs = [job('task', 'in_progress', [ok('Checkout', 3), step('Claude Code', 'in_progress', null, null), step('Push the branch', 'queued', null, null)])];
  const p = buildProgress({ kind: 'coding', run: 'OpenPocket #1', jobs, medians: new Map([['task/Push the branch', 5], ['task/Claude Code', 300]]), latest: 'edited src/a.ts' })!;
  assert.equal(p.indeterminate, true);
  assert.equal(p.etaSeconds, null);
  assert.equal(p.latest, 'edited src/a.ts');
  assert.equal(p.speech, 'working on it, step 2 of 3');
  // After the session, the steps behind it are real progress again.
  jobs[0]!.steps[1] = ok('Claude Code', 200);
  jobs[0]!.steps[2] = step('Push the branch', 'in_progress', null, null);
  const after = buildProgress({ kind: 'coding', run: 'x', jobs, latest: 'ignored' })!;
  assert.equal(after.indeterminate, false);
  assert.equal(after.latest, null);
});

test('durations read well aloud', () => {
  assert.equal(sayDuration(20, true), 'less than a minute');
  assert.equal(sayDuration(180, true), '3 minutes');
  assert.equal(sayDuration(60, true), '1 minute');
});
