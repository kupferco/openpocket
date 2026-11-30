import { test } from 'node:test';
import assert from 'node:assert/strict';
import { failureFromLog, logWindow, modelLabel, machineProgress, phaseLabel, runLogPath, runStatus } from './machinerun.js';
import { explainFailure } from './failure.js';

test('a machine run is queued until the machine takes it, then running (OP #528)', () => {
  assert.equal(runStatus('queued'), 'queued');
  assert.equal(runStatus('leased'), 'running');
  assert.equal(runStatus('lost'), 'lost');
  assert.equal(runLogPath(521, 77), '/run-log?task=521&job=77');
});

test('the progress bar of a machine run names the machine, the phase and when it started', () => {
  const now = Date.parse('2026-11-26T10:10:00Z');
  const waiting = machineProgress({ status: 'queued', phase: null, machineName: 'Demo Mac', startedAt: null }, null, now);
  assert.equal(waiting.step, 1);
  assert.match(waiting.text, /Wait for Demo Mac waiting for Demo Mac to pick it up/);
  assert.equal(waiting.indeterminate, false);

  const coding = machineProgress({ status: 'running', phase: 'session', machineName: 'Demo Mac', startedAt: '2026-11-26T10:00:00Z' }, 'edited src/a.ts', now);
  assert.equal(coding.label, 'Run Claude Code');
  assert.equal(coding.indeterminate, true);
  assert.equal(coding.latest, 'edited src/a.ts');
  assert.equal(coding.done, 3); // waited, got the code, installed
  assert.match(coding.text, /on Demo Mac, started 10 min ago/);
  assert.equal(coding.kind, 'coding');

  const pushing = machineProgress({ status: 'running', phase: 'push', machineName: 'M', startedAt: '2026-11-26T10:09:50Z' }, 'x', now);
  assert.equal(pushing.label, 'Push the branch');
  assert.equal(pushing.latest, null);
  assert.match(pushing.text, /started just now/);
  assert.equal(machineProgress({ status: 'running', phase: 'done', machineName: 'M', startedAt: null }, null, now).done, 6);
});

test('the reader of a live log gets only what is new, and is told when the start was cut', () => {
  // Stored: the last 5 of 12 characters ever sent.
  assert.deepEqual(logWindow('HIJKL', 12, null), { text: 'HIJKL', from: 7, to: 12, cut: true });
  assert.deepEqual(logWindow('HIJKL', 12, 10), { text: 'KL', from: 10, to: 12, cut: false });
  assert.deepEqual(logWindow('HIJKL', 12, 12), { text: '', from: 12, to: 12, cut: false });
  // Fell behind past what is kept: from the oldest kept character.
  assert.deepEqual(logWindow('HIJKL', 12, 3), { text: 'HIJKL', from: 7, to: 12, cut: true });
  assert.deepEqual(logWindow('abc', 3, null), { text: 'abc', from: 0, to: 3, cut: false });
});

test('a failed machine run says which phase failed and the key error line (Find out what failed)', () => {
  const log = [
    '10:00:01 == Get the code ==',
    '10:00:02 Fetching o/r',
    '10:00:09 == Run Claude Code ==',
    '10:01:00 $ npm test',
    '10:01:30 FAILED: Error: expected 2 to equal 3',
    '10:02:00 ERROR: the Claude Code session ended with error_max_turns, 300 turns',
  ].join('\n');
  const f = failureFromLog(log, 'session', 'Demo Mac');
  assert.equal(f.step, 'Run Claude Code (on Demo Mac)');
  assert.match(f.error, /error_max_turns/);
  const install = failureFromLog('10:00:01 == Install dependencies ==\n10:00:05 ERROR: Command failed: npm ci\nnpm ERR! code E401', 'install', 'M');
  assert.equal(install.step, 'Install dependencies (on M)');
  assert.match(install.error, /npm ci/);
  assert.equal(phaseLabel(null), 'Get the code');
  // The plain-words explanation still applies to what the machine reported.
  assert.ok(explainFailure({ step: 'Push the branch (on M)', error: 'ECONNRESET while pushing' })?.rerun);
});

test('the run log names the model, or nothing when unknown', () => {
  assert.equal(modelLabel('claude', 'claude-sonnet-5-5'), 'Claude (claude-sonnet-5-5)');
  assert.equal(modelLabel('claude', null), 'Claude');
  assert.equal(modelLabel(null, 'claude-sonnet-5-5'), 'Claude (claude-sonnet-5-5)');
  assert.equal(modelLabel(null, null), null);
});
