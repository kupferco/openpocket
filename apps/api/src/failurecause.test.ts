// #527 follow-up: a failure's "known cause" is what failed (the test, the error), never only the step where it stopped.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { knownCause, parseCause, makeFailure, failureBrief, type Failure } from './failure.js';
import { failureSteps } from './lifecycle.js';
import { taskStatus, type StatusInput } from './status.js';
import { investigationBrief } from './service.js';
import type { Project } from './repos/projects.js';
import type { Task } from './repos/tasks.js';

const fail = (step: string, error: string, kind: Failure['kind'] = 'checks'): Failure =>
  makeFailure({ step, error, kind, runUrl: 'https://github.com/o/r/actions/runs/42', conclusion: 'failure' }, null, '2026-01-01T00:00:00.000Z');

const base: StatusInput = {
  state: 'pr_open', runActive: false, lastNote: null, summary: null, followups: 0,
  previewUrl: null, checks: 'failed', checksDetail: null, conflicts: false, previewDeploy: null,
};

test('only the step is not a cause', () => {
  assert.equal(knownCause(fail('Coding run', 'The run stopped: tests failed and could not be fixed', 'run')), null);
  assert.equal(knownCause(fail('npm run ui:check', 'ui:check failed (2)')), null);
  assert.equal(knownCause(fail('npm test', '')), null);
  assert.equal(knownCause(null), null);
});

test('a failing test, browser check or compile error from the log is a cause, in plain words', () => {
  assert.equal(knownCause(fail('npm test', 'FAIL src/csv.test.ts > the export has a due date column')), 'The test "the export has a due date column" in src/csv.test.ts failed.');
  assert.match(knownCause(fail('npm run ui:check', "waiting for locator('.manual-card') to be visible ... resolved to hidden"))!, /^A browser check waited for locator\('\.manual-card'\) to be visible, but it stayed hidden\.$/);
  assert.match(knownCause(fail('typecheck', "src/App.tsx(12,3): error TS2304: Cannot find name 'x'."))!, /^Type error in src\/App\.tsx: Cannot find name 'x'\.$/);
  assert.equal(knownCause(makeFailure({ step: 'Merge with main', error: 'Merge conflicts with main', kind: 'conflict', conflicts: true }, null)), 'The branch has merge conflicts with main.');
});

test('the cause the investigation found wins over the log line', () => {
  const f = { ...fail('Coding run', 'exit code 1', 'run'), cause: 'The test "saves a draft" expected 2 rows but got 0' };
  assert.equal(knownCause(f), 'The test "saves a draft" expected 2 rows but got 0.');
  assert.match(failureBrief(f), /Cause: The test "saves a draft" expected 2 rows but got 0\./);
});

test('the investigation answer names the cause on its last OpenPocket-Cause line', () => {
  assert.equal(parseCause('I read the log.\nOpenPocket-Cause: first\nmore\nOpenPocket-Cause: The login test timed out on the submit button'), 'The login test timed out on the submit button');
  assert.equal(parseCause('no line here'), null);
  assert.equal(parseCause(null), null);
});

test('a code failure with only the step known asks to find out first, then offers send back', () => {
  assert.deepEqual(failureSteps({ where: 'task', category: 'code', causeKnown: false }), ['find_out']);
  assert.deepEqual(failureSteps({ where: 'task', category: 'code', causeKnown: false, diagnosed: true }), ['send_back']);
  assert.deepEqual(failureSteps({ where: 'task', category: 'code', causeKnown: true }), ['send_back']);
});

test('a known cause is the status line, said once; an unknown one says where it stopped and offers Find out', () => {
  const known = taskStatus({ ...base, failure: fail('npm test', 'FAIL src/csv.test.ts > the export has a due date column') });
  assert.equal(known.key, 'fixing');
  assert.equal(known.reason, 'The test "the export has a due date column" in src/csv.test.ts failed.');
  assert.deepEqual(known.steps, ['send_back']);
  const unknown = taskStatus({ ...base, failure: fail('Coding run', 'The run stopped: tests failed and could not be fixed', 'run'), state: 'failed', checks: null });
  assert.equal(unknown.key, 'diagnose');
  assert.equal(unknown.reason, "It stopped at 'Coding run'. What failed isn't known yet.");
  assert.deepEqual(unknown.steps, ['find_out']);
});

test('while the investigation runs the task shows the agent investigating', () => {
  const f = { ...fail('Coding run', 'exit code 1', 'run'), investigating: { from: 'failed', at: '2026-01-01T00:00:00.000Z' } };
  const s = taskStatus({ ...base, state: 'queued', runActive: true, failure: f });
  assert.equal(s.key, 'working');
  assert.equal(s.reason, 'Agent is investigating…');
});

test('the investigation brief changes nothing, and reads the machine run log or says the run was cut off', () => {
  const task = { id: 529, title: 'Fix it', branch: 'feat/fix-it', plan: 'The brief.' } as Task;
  const project = { name: 'Demo', repoOwner: 'o', repoName: 'r' } as Project;
  const gh = investigationBrief(task, project, fail('npm test', 'exit code 1'));
  assert.match(gh, /Investigate only\. Do not change, fix, commit or push anything/);
  assert.match(gh, /gh run view 42 --repo o\/r --log-failed/);
  assert.match(gh, /OpenPocket-Cause:/);
  const onMachine = { ...fail('Coding run', 'exit code 1', 'run'), runUrl: 'https://op.example/run-log?task=529&job=7' };
  const withLog = investigationBrief(task, project, onMachine, 'FAIL src/a.test.ts > adds');
  assert.match(withLog, /## End of the run log[\s\S]*FAIL src\/a\.test\.ts > adds/);
  assert.doesNotMatch(withLog, /gh run view/);
  assert.match(investigationBrief(task, project, onMachine, ''), /cut off before it logged anything/);
});

test('the test reporter\'s recap line is a cause that names the test', () => {
  assert.equal(
    knownCause(fail('npm test', 'FAIL apps/api/src/foo.test.ts > adds up: Expected 1 to equal 2 (apps/api/src/foo.test.ts:12)')),
    'The test "adds up" in apps/api/src/foo.test.ts failed: Expected 1 to equal 2.',
  );
  assert.equal(knownCause(fail('npm test', 'FAIL apps/api/src/foo.test.ts > boom')), 'The test "boom" in apps/api/src/foo.test.ts failed.');
});

test('the recap line wins over other error lines as the key error', async () => {
  const { keyError, tailLog } = await import('./details.js');
  const log = ['AssertionError [ERR_ASSERTION]: one is not two', 'TypeError: x is not a function', 'FAIL apps/api/src/foo.test.ts > adds up: one is not two (apps/api/src/foo.test.ts:12)', '1 test failed:', 'Process completed with exit code 1.'].join('\n');
  assert.match(keyError(tailLog(log).errors), /^FAIL apps\/api\/src\/foo\.test\.ts > adds up/);
});
