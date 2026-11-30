import test from 'node:test';
import assert from 'node:assert/strict';
import { cheapSteps, effectiveChecks, fastHostVariable, fullRunRequired, needsOfflineAnswer, offlineDecision, testsFor, waitingTaskReady, autopilotMayApprove, OFFLINE_PROMPT } from './fastmode.js';

const base = { project: 'cheap' as const, choice: null, kind: 'preview', hostServed: true };

test('the project mode applies, a task choice beats it, none shows a chip', () => {
  assert.deepEqual(effectiveChecks(base), { mode: 'cheap', note: null, chip: 'cheap checks' });
  assert.equal(effectiveChecks({ ...base, choice: 'none' }).chip, 'no checks');
  assert.equal(effectiveChecks({ ...base, project: 'full' }).chip, null);
  assert.equal(effectiveChecks({ ...base, project: 'full', choice: 'cheap' }).mode, 'cheap');
});

test('database and workflow tasks ignore fast mode, also as a lesser kind', () => {
  for (const kind of ['database', 'workflow']) {
    const e = effectiveChecks({ ...base, kind, choice: 'none' });
    assert.equal(e.mode, 'full');
    assert.match(e.note!, /always runs the full checks/);
  }
  assert.equal(effectiveChecks({ ...base, kind: 'preview', also: ['database'] }).mode, 'full');
});

test('an org lock stops a task from loosening the mode, not from tightening it', () => {
  const e = effectiveChecks({ ...base, project: 'cheap', choice: 'none', locked: true });
  assert.equal(e.mode, 'cheap');
  assert.match(e.note!, /organisation/);
  assert.equal(effectiveChecks({ ...base, project: 'cheap', choice: 'full', locked: true }).mode, 'full');
});

test('fast mode needs a machine that serves the project', () => {
  const e = effectiveChecks({ ...base, hostServed: false });
  assert.equal(e.mode, 'full');
  assert.match(e.note!, /preview machine/);
});

test('the full run before staging or prod is never optional', () => {
  for (const m of ['full', 'cheap', 'none'] as const) for (const env of ['staging', 'prod'] as const) assert.equal(fullRunRequired(env, m), true);
  assert.equal(autopilotMayApprove('none'), false);
  assert.equal(autopilotMayApprove('cheap'), true);
});

test('cheap steps come from the repo scripts and the changed files, never the whole suite', () => {
  const steps = cheapSteps({ scripts: { typecheck: 'tsc', lint: 'eslint .', test: 'node --test', build: 'vite build' }, changed: ['src/a.ts', 'README.md', 'src/b.test.ts'] });
  assert.deepEqual(steps.map((s) => s.name), ['typecheck', 'lint', 'tests']);
  assert.match(steps[2]!.command, /'src\/a\.test\.ts' 'src\/b\.test\.ts'/);
  assert.ok(!steps.some((s) => s.command.includes('build')));
  assert.deepEqual(cheapSteps({ scripts: {}, changed: ['src/a.ts'] }), []);
  assert.deepEqual(cheapSteps({ scripts: { test: 't' }, changed: ['README.md'] }), []);
  assert.deepEqual(testsFor(['a.ts', 'a.ts', 'x.css']), ['a.test.ts']);
});

test('a quote in a file name cannot break out of the test command', () => {
  const [s] = cheapSteps({ scripts: { test: 't' }, changed: ["src/it's.ts"] });
  assert.match(s!.command, /'src\/it'\\''s\.test\.ts'/);
});

test('offline in fast mode asks, never decides silently', () => {
  assert.equal(offlineDecision({ fast: true, hostOnline: true, choice: null }).action, 'proceed');
  assert.equal(offlineDecision({ fast: false, hostOnline: false, choice: null }).action, 'proceed');
  const ask = offlineDecision({ fast: true, hostOnline: false, choice: null });
  assert.equal(ask.action, 'ask');
  if (ask.action === 'ask') { assert.equal(ask.prompt, OFFLINE_PROMPT); assert.deepEqual(ask.options.map((o) => o.label), ['Use GitHub now', 'Wait for the machine']); }
  assert.equal(offlineDecision({ fast: true, hostOnline: false, choice: 'github' }).action, 'github');
  assert.equal(offlineDecision({ fast: true, hostOnline: false, choice: 'wait' }).action, 'wait');
});

test('an answer is for one round; a waiting task goes on when the machine is back', () => {
  const v = { fast: true, hostOnline: false, choice: 'wait' as const };
  assert.equal(needsOfflineAnswer({ ...v, choiceRound: 1, round: 1 }), false);
  assert.equal(needsOfflineAnswer({ ...v, choiceRound: 1, round: 2 }), true);
  assert.equal(needsOfflineAnswer({ ...v, hostOnline: true, choiceRound: null, round: 2 }), false);
  assert.equal(waitingTaskReady({ choice: 'wait', hostOnline: false }), 'keep_waiting');
  assert.equal(waitingTaskReady({ choice: 'wait', hostOnline: true }), 'continue');
  assert.equal(waitingTaskReady({ choice: 'github', hostOnline: false }), 'github');
});

test('the repo variable holds off GitHub previews in fast mode until someone chooses GitHub', () => {
  assert.equal(fastHostVariable({ served: false, online: false, fastTasks: [] }), '0');
  assert.equal(fastHostVariable({ served: true, online: true, fastTasks: [] }), '1');
  assert.equal(fastHostVariable({ served: true, online: false, fastTasks: [] }), '0');
  assert.equal(fastHostVariable({ served: true, online: false, fastTasks: [{ choice: null }, { choice: 'wait' }] }), '1');
  assert.equal(fastHostVariable({ served: true, online: false, fastTasks: [{ choice: 'wait' }, { choice: 'github' }] }), '0');
});

// ---- OP #596: a version that fails to start asks the person ----
import { startFailurePrompt, plainFailureReason, GITHUB_PREVIEW_LABEL } from './fastmode.js';
test('no address: the repo variable stays 0, GitHub keeps building', () => {
  assert.equal(fastHostVariable({ served: true, online: true, fastTasks: [], hasAddress: false }), '0');
  assert.equal(fastHostVariable({ served: true, online: true, fastTasks: [], hasAddress: true }), '1');
});
test('a failed version asks; nothing moves without a yes', () => {
  const base = { slot: 'failed', reason: 'The dev server stopped.\nError: no dist', hostName: 'Mac', choice: null, choiceRound: null, round: 0 } as const;
  const p = startFailurePrompt(base);
  assert.ok(p);
  assert.equal(p.why, 'The dev server stopped.');
  assert.ok(p.options.some((o) => o.label === 'Build the preview on GitHub instead'));
  assert.equal(startFailurePrompt({ ...base, slot: 'warm' }), null);
  assert.equal(startFailurePrompt({ ...base, choice: 'github' }), null);
  assert.equal(startFailurePrompt({ ...base, choice: 'machine', choiceRound: 0 }), null);
  assert.ok(startFailurePrompt({ ...base, choice: 'machine', choiceRound: 0, round: 1 }), 'a new round asks again');
  assert.equal(plainFailureReason(null), 'The dev server did not start.');
  assert.equal(GITHUB_PREVIEW_LABEL, 'op-github-preview');
});
