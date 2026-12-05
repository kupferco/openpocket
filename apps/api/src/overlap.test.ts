import './testrefs.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { overlapNote } from './overlap.js';

test('no overlap gives no warning', () => {
  assert.equal(overlapNote(['a.ts'], [{ id: 2, files: ['b.ts'] }]), null);
  assert.equal(overlapNote([], [{ id: 2, files: ['b.ts'] }]), null);
});

test('names the other task and the shared file', () => {
  assert.equal(overlapNote(['a.ts', 'b.ts'], [{ id: 51, files: ['b.ts'] }]), 'Touches files that OP-51 is also changing (b.ts).');
});

test('several tasks and several files', () => {
  const n = overlapNote(['a.ts', 'b.ts'], [{ id: 52, files: ['a.ts', 'b.ts'] }, { id: 51, files: ['a.ts'] }])!;
  assert.match(n, /OP-51 and OP-52 are also changing \(a\.ts, b\.ts\)/);
});

import { WORKFLOW } from './onboard.js';
test('workflow merges the default branch before the session and tells it about conflicts', () => {
  assert.match(WORKFLOW, /Bring in the latest default branch/);
  assert.match(WORKFLOW, /steps\.merge\.outputs\.conflict/);
  assert.match(WORKFLOW, /steps\.merge\.outputs\.start/);
});

// A follow-up whose only change is the clean merge of main must still be pushed (task 428).
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const stepBody = (yml: string, name: string): string => {
  const i = yml.indexOf(`- name: ${name}`);
  assert.ok(i >= 0, name);
  const rest = yml.slice(i + 1);
  const j = rest.search(/\n {6}- /);
  return rest.slice(0, j < 0 ? undefined : j);
};
const runBlock = (step: string): string => {
  const m = step.match(/run: \|\n([\s\S]*)$/);
  assert.ok(m);
  return m[1]!.split('\n').map((l) => l.replace(/^ {10}/, '')).join('\n');
};

test('push step compares with the pre-merge head and reports merge-only runs', () => {
  const push = stepBody(WORKFLOW, 'Push the branch');
  assert.match(push, /steps\.branch\.outputs\.start/);
  assert.doesNotMatch(push.split('merge_only')[0] ?? '', /steps\.merge\.outputs\.start" \]; then/);
  assert.match(push, /merge_only=true/);
  assert.match(WORKFLOW, /SYNC_STATUS=updated/);
  assert.match(stepBody(WORKFLOW, 'Bring in the latest default branch'), /merged=\$MERGED/);
  // The sync step keeps the post-merge mark: a merge-only run is already current.
  assert.match(stepBody(WORKFLOW, 'Sync with main before Ready'), /steps\.merge\.outputs\.start/);
});

test('workflow shell: merge-only pushes, no change does not, conflict goes to the session', () => {
  const sh = (cwd: string, cmd: string) => execFileSync('bash', ['-ec', cmd], { cwd, encoding: 'utf8' }).trim();
  const setup = (mainChange: string | null, branchChange: string | null) => {
    const dir = mkdtempSync(join(tmpdir(), 'op-wf-'));
    sh(dir, 'git init -q -b main origin && git -C origin config user.name t && git -C origin config user.email t@t && echo a > origin/f && git -C origin add . && git -C origin commit -qm init');
    sh(dir, 'git clone -q origin w && git -C w config user.name t && git -C w config user.email t@t && git -C w checkout -qb feat/x');
    if (branchChange) sh(dir, `echo '${branchChange}' > w/f && git -C w commit -qam branch`);
    if (branchChange) sh(dir, 'git -C w push -q origin feat/x');
    if (mainChange) sh(dir, `echo '${mainChange}' > origin/g && git -C origin add . && git -C origin commit -qm main`);
    return join(dir, 'w');
  };
  const sub = (s: string) => s.replace(/\$\{\{ steps\.branch\.outputs\.start \}\}/g, '$BSTART').replace(/\$\{\{ steps\.merge\.outputs\.start \}\}/g, '$MSTART').replace(/\$\{\{ inputs\.task_id \}\}/g, '1');
  const mergeSh = sub(runBlock(stepBody(WORKFLOW, 'Bring in the latest default branch')));
  const run = (w: string) => {
    const out = join(w, '..', 'out');
    writeFileSync(out, '');
    const env = `BASE=main BRANCH=feat/x GITHUB_OUTPUT=${out} RUNNER_TEMP=${w}/.. BSTART=$(git rev-parse HEAD)`;
    sh(w, `${env}; export BASE BRANCH GITHUB_OUTPUT RUNNER_TEMP BSTART; ${mergeSh}`);
    const o = readFileSync(out, 'utf8');
    const MSTART = /start=(\w+)/.exec(o)![1]!;
    const head = sh(w, 'git rev-parse HEAD');
    return { o, wouldPush: head !== sh(w, 'git rev-parse origin/feat/x'), MSTART };
  };
  // Clean merge of main is the only change: the branch moved from where it started, so it is pushed.
  const a = setup('x', 'b');
  const ra = run(a);
  assert.match(ra.o, /merged=true/);
  assert.match(ra.o, /conflict=false/);
  assert.ok(ra.wouldPush);
  // No merge, no change: nothing to push.
  const b = setup(null, 'b');
  const rb = run(b);
  assert.match(rb.o, /merged=false/);
  assert.ok(!rb.wouldPush);
  // Conflict: left in the tree for the session.
  const c = setup('x', 'b');
  sh(c, 'echo m > ../origin/f && git -C ../origin commit -qam conflict');
  const rc = run(c);
  assert.match(rc.o, /conflict=true/);
});
