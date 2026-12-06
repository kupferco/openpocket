// Warm slots on the machine (OP #720): a real git origin, a real mirror, no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const home = mkdtempSync(join(tmpdir(), 'op-slots-home-'));
process.env.OPENPOCKET_HOME = home;
const A = await import('../openpocket-agent.mjs');
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } }).trim();

const repo = 'acme/app';
function setup() {
  const origin = mkdtempSync(join(tmpdir(), 'op-slots-origin-'));
  git(origin, 'init', '-q', '-b', 'main');
  writeFileSync(join(origin, 'deps.txt'), 'one');
  writeFileSync(join(origin, '.gitignore'), 'dist/\ninstalls.log\n');
  mkdirSync(join(origin, '.openpocket'));
  writeFileSync(join(origin, '.openpocket', 'project.json'), JSON.stringify({ warm: { install: 'echo run >> installs.log', keyFiles: ['deps.txt'], keepPaths: ['installs.log'] } }));
  git(origin, 'add', '-A'); git(origin, 'commit', '-q', '-m', 'first');
  const mirror = A.mirrorDir(repo);
  rmSync(mirror, { recursive: true, force: true });
  mkdirSync(join(mirror, '..'), { recursive: true });
  git(origin, 'clone', '-q', '--bare', origin, mirror);
  git(mirror, 'config', 'remote.origin.fetch', '+refs/heads/*:refs/remotes/origin/*');
  git(mirror, 'fetch', '-q', 'origin');
  return origin;
}
const job = (taskId, branch) => ({ id: taskId, taskId, payload: { repo, branch, defaultBranch: 'main', brief: 'b', title: 't' } });
const agent = () => new A.Agent({ url: 'http://x', credential: 'opm_x', machineId: 1, name: 'm' });
const release = async (a, w) => { a.busySlots.delete(A.slotKey(w.slot.repo, w.slot.n)); await a.tidySlots(); };

test('a slot is reused and reset between tasks, and dependencies install only when the key files change', async () => {
  const origin = setup();
  const a = agent();
  const w1 = await a.prepareWorkspace(job(1, 'feat/one'), new AbortController().signal);
  assert.equal(w1.dir, A.slotDir(repo, 1));
  assert.equal(readFileSync(join(w1.dir, 'installs.log'), 'utf8').trim().split('\n').length, 1);
  // the session leaves a mess: build output, a changed tracked file and an unfinished merge state file
  mkdirSync(join(w1.dir, 'dist')); writeFileSync(join(w1.dir, 'dist', 'out.js'), 'x');
  writeFileSync(join(w1.dir, 'deps.txt'), 'edited');
  await release(a, w1);
  assert.ok(!existsSync(join(w1.dir, 'dist')), 'build output is cleaned');
  assert.ok(existsSync(join(w1.dir, 'installs.log')), 'declared keepPaths survive the clean');
  assert.equal(git(w1.dir, 'rev-parse', '--abbrev-ref', 'HEAD'), 'HEAD', 'detached, the branch is free');
  assert.match(git(A.mirrorDir(repo), 'log', '-1', '--format=%s', 'feat/one'), /uncommitted work/, 'uncommitted work was kept as a commit, not thrown away');

  const w2 = await a.prepareWorkspace(job(2, 'feat/two'), new AbortController().signal);
  assert.equal(w2.dir, w1.dir, 'the free slot is reused');
  assert.equal(readFileSync(join(w2.dir, 'installs.log'), 'utf8').trim().split('\n').length, 1, 'same key files: no second install');
  assert.equal(readFileSync(join(w2.dir, 'deps.txt'), 'utf8'), 'one', 'the tree is the base, not the last task');

  // a run while the slot is busy gets another one
  const w3 = await a.prepareWorkspace(job(3, 'feat/three'), new AbortController().signal);
  assert.notEqual(w3.dir, w2.dir);
  await release(a, w3);
  await release(a, w2);

  // the key file changes on main: the next run installs again
  writeFileSync(join(origin, 'deps.txt'), 'two'); git(origin, 'commit', '-qam', 'deps');
  const w4 = await a.prepareWorkspace(job(2, 'feat/two'), new AbortController().signal);
  assert.equal(w4.dir, w2.dir, 'the task gets the slot it used last');
  assert.equal(readFileSync(join(w4.dir, 'installs.log'), 'utf8').trim().split('\n').length, 2);
  await release(a, w4);
});

test('slots over the project limit are removed, least recently used first, and the report says what is held', async () => {
  setup();
  const a = agent();
  const slow = await a.prepareWorkspace(job(10, 'feat/a'), new AbortController().signal);
  const other = await a.prepareWorkspace(job(11, 'feat/b'), new AbortController().signal);
  const third = await a.prepareWorkspace(job(12, 'feat/c'), new AbortController().signal);
  for (const w of [slow, other, third]) a.busySlots.delete(A.slotKey(w.slot.repo, w.slot.n));
  const ms = A.readSlotMarkers(repo);
  // older use first: slot of task 10 is the oldest
  for (const m of ms) { m.usedAt = m.taskId === 10 ? 1 : Date.now(); A.writeSlotMarker(m); }
  a.slotSettings = A.slotSettings({ perProject: 2 });
  await a.tidySlots();
  const left = A.readSlotMarkers(repo);
  assert.equal(left.length, 2);
  assert.ok(!left.some((m) => m.taskId === 10), 'the least recently used slot went');
  assert.ok(!existsSync(slow.dir));
  const report = a.warmReport();
  assert.equal(report[repo].slots, 2);
  assert.equal(report[repo].depsOk, true);
});

test('old per-task folders are removed when nothing is lost, kept when work is not pushed', async () => {
  setup();
  const a = agent();
  const mirror = A.mirrorDir(repo);
  const clean = A.workDir(repo, 90), dirty = A.workDir(repo, 91);
  mkdirSync(join(clean, '..'), { recursive: true });
  git(mirror, 'worktree', 'add', '--no-track', '-B', 'feat/old1', clean, 'origin/main');
  git(mirror, 'worktree', 'add', '--no-track', '-B', 'feat/old2', dirty, 'origin/main');
  writeFileSync(join(dirty, 'wip.txt'), 'unsaved');
  await a.removeLegacyWorktrees();
  assert.ok(!existsSync(clean));
  assert.ok(existsSync(dirty));
});
