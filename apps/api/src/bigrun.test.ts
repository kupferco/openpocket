import './testrefs.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { afterBigRun, applyRunAnswer, capReached, initialProgress, nextStep, parseProgress, renderProgress, shouldHandOver, withProgress } from './bigrun.js';
import { computerPrompt, computerPrBody, hasPushedWork, stepSummaries, switchReplacedDeps } from './computertask.js';
import { actualEffort, addEffort, measureRun } from './effort.js';
import { ASK_ROWS, STATE_INFO, nextStates } from './lifecycle.js';
import { needsGroup } from './taskrules.js';

const steps = [1, 2, 3].map((n) => ({ n, title: `Feature ${n}` }));

test('progress round-trips through the PR note and replaces its block', () => {
  const p = initialProgress(steps);
  const text = withProgress('Summary of the change.', p);
  assert.deepEqual(parseProgress(text), p);
  const { progress } = applyRunAnswer(p, 'done\nOpenPocket-Step-Done: 1/3', { 1: 'abc1234' });
  const again = withProgress(text, progress);
  assert.equal(again.split('openpocket-big-progress').length, 3, 'one block, replaced not added');
  assert.equal(parseProgress(again)!.steps[0]!.commit, 'abc1234');
  assert.equal(nextStep(parseProgress(again)!), 2);
  assert.match(renderProgress(progress), /1 of 3 steps/);
  assert.equal(parseProgress('no block here'), null);
});

test('a failing step is sent back twice, then asks the owner naming the step, then continues from it', () => {
  const p = applyRunAnswer(initialProgress(steps), 'OpenPocket-Step-Done: 1/3\nOpenPocket-Step-Failed: 2: typecheck fails').progress;
  const run = { failedStep: 2, failedWhy: 'typecheck fails', stoppedBy: 'failed' as const };
  assert.deepEqual(afterBigRun(p, run, () => 0), { kind: 'send_back', step: 2, attempt: 1 });
  assert.deepEqual(afterBigRun(p, run, () => 1), { kind: 'send_back', step: 2, attempt: 2 });
  assert.deepEqual(afterBigRun(p, run, () => 2), { kind: 'needs_owner', step: 2, why: 'typecheck fails' });
  // Other steps' send-backs do not count for step 2.
  assert.equal(afterBigRun(p, run, (n) => (n === 1 ? 2 : 0)).kind, 'send_back');
  // After the owner continues and step 2 passes, the runner goes on with step 3.
  const fixed = applyRunAnswer(p, 'OpenPocket-Step-Done: 2/3').progress;
  assert.deepEqual(afterBigRun(fixed, { failedStep: null, failedWhy: null, stoppedBy: 'cap' }, () => 0), { kind: 'continue', fromStep: 3, why: 'cap' });
});

test('finished, hand over and cap decisions', () => {
  const done = applyRunAnswer(initialProgress(steps), 'OpenPocket-Step-Done: 1/3 OpenPocket-Step-Done: 2/3 OpenPocket-Step-Done: 3/3').progress;
  assert.equal(afterBigRun(done, { failedStep: null, failedWhy: null, stoppedBy: 'finished' }, () => 0).kind, 'finished');
  assert.equal(shouldHandOver(0.5), false);
  assert.equal(shouldHandOver(0.85), true);
  assert.equal(capReached(269, 300), false);
  assert.equal(capReached(270, 300), true);
});

test('the computer prompt names the branch, the steps and the push; the PR gets one line per step', () => {
  const prompt = computerPrompt({ taskId: 7, title: 'Big', branch: 'feat/big', defaultBranch: 'main', planPath: 'docs/plans/x.md', steps: [{ n: 1, title: 'A', brief: 'do a' }, { n: 2, title: 'B', brief: 'do b' }] });
  assert.match(prompt, /git push -u origin feat\/big/);
  assert.match(prompt, /OpenPocket #7: step <n>/);
  assert.match(prompt, /2\. B/);
  const lines = stepSummaries(['OpenPocket #7: step 1: add a'], [{ n: 1, title: 'A' }, { n: 2, title: 'B' }]);
  assert.equal(lines[0], '- Step 1: A (add a)');
  assert.equal(lines[1], '- Step 2: B');
  assert.match(computerPrBody(7, 5, lines), /plan OP-5/);
  assert.equal(hasPushedWork(0), false);
  assert.equal(hasPushedWork(3), true);
});

test('replaced after_ready dependents switch to after_live on the computer task', () => {
  const r = switchReplacedDeps([{ taskId: 4, criterion: 'after_ready' }, { taskId: 9, criterion: 'after_live' }], [4], 20);
  assert.equal(r.changed, true);
  assert.deepEqual(r.deps, [{ taskId: 20, criterion: 'after_live' }, { taskId: 9, criterion: 'after_live' }]);
  assert.equal(switchReplacedDeps([{ taskId: 9, criterion: 'after_ready' }], [4], 20).changed, false);
});

test('actual effort is measured per run and adds up over rounds', () => {
  assert.equal(measureRun({}), null);
  const a = measureRun({ files: 5, lines: 250, minutes: 20, tokens: 200000 })!;
  assert.deepEqual(a, actualEffort({ files: 5, lines: 250, minutes: 20, tokens: 200000 }));
  const sum = addEffort(a, measureRun({ files: 6, lines: 300, minutes: 10, tokens: 100000 })!);
  assert.equal(sum.minutes, 30);
  assert.equal(sum.tokens, 300000);
  assert.equal(sum.files, 6, 'files and lines are the PR as it is now, not summed');
});

test('lifecycle: computer and big-task rows, A1b and A2b', () => {
  assert.deepEqual(nextStates('change', 'awaiting_push', 'branch.pushed'), ['pr_open']);
  assert.ok(nextStates('change', 'awaiting_push', 'owner.close').includes('closed'));
  assert.deepEqual(nextStates('change', 'queued', 'owner.choose_computer'), ['awaiting_push']);
  assert.deepEqual(nextStates('change', 'awaiting_push', 'agent.finished'), [], 'no run for a computer task');
  assert.ok(nextStates('change', 'working', 'big.step_failed').includes('failed'));
  assert.ok(nextStates('change', 'working', 'big.continue').includes('queued'));
  assert.equal(STATE_INFO.awaiting_push.ask, 'computer');
  assert.deepEqual(STATE_INFO.awaiting_push.deadlines, [], 'never reminded, never cancelled');
  assert.deepEqual(ASK_ROWS.map((r) => r.id), ['A1b', 'A2b']);
  assert.equal(needsGroup({ kind: null, statusKey: 'push' }), 'computer');
});
