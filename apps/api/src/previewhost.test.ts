import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chooseEvictions, clampHostSlots, clampWarm, dropdown, isServed, listedVersions, parseSlotReport, planHost, previewLink, warmCount, wantedWarm, IDLE_MS, RECENT_MS, type Slot, type VersionTask } from './previewhost.js';
import { SETTING_DEFS, defaultSettings } from './settings.js';

const NOW = 1_000_000_000_000;
const task = (id: number, p: Partial<VersionTask> = {}): VersionTask => ({ taskId: id, number: id, title: `T${id}`, branch: `feat/t${id}`, headSha: 'a'.repeat(40), needsPreview: true, stage: 'ready', ended: false, hasBranch: true, ...p });
const slot = (id: number, p: Partial<Slot> = {}): Slot => ({ taskId: id, state: 'warm', lastRequestAt: NOW - 1000, openedAt: null, sha: 'a'.repeat(40), ...p });

test('listed versions: open tasks that need a preview, newest first, main on top', () => {
  const tasks = [task(1), task(3), task(2, { needsPreview: false }), task(4, { ended: true }), task(5, { hasBranch: false }), task(6, { planning: true })];
  assert.deepEqual(listedVersions(tasks).map((t) => t.taskId), [3, 1]);
  assert.deepEqual(dropdown(tasks).map((v) => v.label), ['main (live code)', '#3 T3', '#1 T1']);
});

test('warm count: the project limit and the host cap both apply', () => {
  assert.equal(warmCount(3, 8, 0), 3);
  assert.equal(warmCount(3, 8, 6), 2);
  assert.equal(warmCount(5, 4, 4), 0);
  assert.equal(warmCount(3, 2, 0), 2);
  assert.equal(clampWarm(undefined), 3);
  assert.equal(clampWarm(99), 3);
  assert.equal(clampHostSlots(null), 4);
  assert.equal(clampHostSlots(8), 8);
});

test('what to warm: ready and needs-action first, then in progress, newest first, up to the count', () => {
  const tasks = [task(1, { stage: 'in_progress' }), task(2, { stage: 'ready' }), task(3, { stage: 'in_progress' }), task(4, { stage: 'other' }), task(5, { stage: 'ready' })];
  assert.deepEqual(wantedWarm(tasks, 3).map((t) => t.taskId), [5, 2, 3]);
  assert.deepEqual(wantedWarm(tasks, 0), []);
});

test('eviction: ended first, then idle, then least recently used only for a version someone asked for', () => {
  const tasks = [task(1), task(2), task(3), task(4, { ended: true })];
  const slots = [slot(1, { lastRequestAt: NOW - 5000 }), slot(2, { lastRequestAt: NOW - IDLE_MS - 10 }), slot(3, { lastRequestAt: NOW - 60_000 }), slot(4, { lastRequestAt: NOW - 100 })];
  assert.deepEqual(chooseEvictions(slots, tasks, { need: 0, forAsked: false, now: NOW }), [{ taskId: 4, why: 'ended' }, { taskId: 2, why: 'idle' }]);
  // A pre-warm never evicts a live version to make room.
  assert.deepEqual(chooseEvictions(slots, tasks, { need: 3, forAsked: false, now: NOW }).map((e) => e.why), ['ended', 'idle']);
  // A version someone asked for may push out the least recently used one (3, then 1 by age), never more than needed.
  assert.deepEqual(chooseEvictions(slots, tasks, { need: 3, forAsked: true, now: NOW }), [{ taskId: 4, why: 'ended' }, { taskId: 2, why: 'idle' }, { taskId: 3, why: 'room' }]);
});

test('a version opened in the last 10 minutes is never evicted', () => {
  const tasks = [task(1), task(2)];
  const slots = [slot(1, { lastRequestAt: NOW - IDLE_MS - 1, openedAt: NOW - RECENT_MS + 1000 }), slot(2, { lastRequestAt: NOW - IDLE_MS - 1, openedAt: null })];
  assert.deepEqual(chooseEvictions(slots, tasks, { need: 2, forAsked: true, now: NOW }).map((e) => e.taskId), [2]);
});

test('a task that is no longer listed (closed, no longer needs a preview) is evicted at once', () => {
  const slots = [slot(7)];
  assert.deepEqual(chooseEvictions(slots, [], { need: 0, forAsked: false, now: NOW }), [{ taskId: 7, why: 'ended' }]);
  assert.deepEqual(chooseEvictions(slots, [task(7, { needsPreview: false })], { need: 0, forAsked: false, now: NOW }), [{ taskId: 7, why: 'ended' }]);
});

test('the host pass: starts what is wanted, follows moved branches, removes ended worktrees', () => {
  const tasks = [task(1), task(2, { headSha: 'b'.repeat(40) }), task(3), task(4, { stage: 'in_progress' })];
  const slots = [slot(2), slot(9, { state: 'evicted', lastRequestAt: NOW - 8 * 24 * 3600_000 })];
  const plan = planHost({ tasks, slots, projectWarm: 3, hostMax: 8, usedByOtherProjects: 0, asked: [], now: NOW });
  assert.deepEqual(plan.start.map((t) => t.taskId).sort(), [1, 3]);
  assert.deepEqual(plan.stop, []);
  assert.deepEqual(plan.follow, [{ taskId: 2, sha: 'b'.repeat(40) }]);
  assert.deepEqual(plan.remove, [9]);
});

test('the host pass: the host cap holds, and an asked version makes room by evicting the least recently used', () => {
  const tasks = [task(1), task(2), task(3)];
  const slots = [slot(1, { lastRequestAt: NOW - 50_000 }), slot(2, { lastRequestAt: NOW - 10_000 })];
  // The host keeps 2 in all, one of them for another project: only one place here and it is taken. A pre-warm waits.
  const full = planHost({ tasks, slots: [slot(1)], projectWarm: 3, hostMax: 2, usedByOtherProjects: 1, asked: [], now: NOW });
  assert.deepEqual(full.start, []);
  // Someone opens #3 on a full host: the oldest is evicted for it.
  const asked = planHost({ tasks, slots, projectWarm: 2, hostMax: 8, usedByOtherProjects: 0, asked: [3], now: NOW });
  assert.deepEqual(asked.stop, [{ taskId: 1, why: 'room' }]);
  assert.deepEqual(asked.start.map((t) => t.taskId), [3]);
});

test('link: the host address with the task and path in the query, never v', () => {
  assert.equal(previewLink({ host: 'abc.trycloudflare.com', taskNumber: 475, path: '/settings' }), 'https://abc.trycloudflare.com/?task=475&path=%2Fsettings');
  assert.equal(previewLink({ host: 'https://abc.example.com/', taskNumber: 3 }), 'https://abc.example.com/?task=3');
  assert.equal(previewLink({ host: 'h.example.com', taskNumber: 3, path: '//evil.example' }), 'https://h.example.com/?task=3');
  assert.ok(!previewLink({ host: 'h.example.com', taskNumber: 1, path: '/x' }).includes('v='));
});

test('a machine serves a project only when it opted in, is enabled and lists the project', () => {
  assert.equal(isServed({ servesPreviews: true, previewProjects: [4] }, 4), true);
  assert.equal(isServed({ servesPreviews: true, previewProjects: [4] }, 5), false);
  assert.equal(isServed({ servesPreviews: false, previewProjects: [4] }, 4), false);
  assert.equal(isServed({ servesPreviews: true, previewProjects: [4], disabled: true }, 4), false);
  assert.equal(isServed({ servesPreviews: true, previewProjects: [] }, 4), false);
});

test('the agent report is parsed defensively', () => {
  const r = parseSlotReport({ '5': { state: 'warm', sha: 'abcdef1', port: 44005, lastRequestAt: 5, reason: 'x'.repeat(2000) }, '6': { state: 'bogus' }, x: { state: 'warm' }, '7': 'no' });
  assert.equal(r.length, 1);
  assert.equal(r[0]!.taskId, 5);
  assert.equal(r[0]!.reason!.length, 1200);
  assert.deepEqual(parseSlotReport(null), []);
  assert.equal(parseSlotReport({ '5': { state: 'warm', sha: 'not a sha' } })[0]!.sha, null);
});

test('preview_warm_slots is a setting that defaults to 3', () => {
  assert.equal(defaultSettings().preview_warm_slots, 3);
  assert.ok(SETTING_DEFS.some((d) => d.key === 'preview_warm_slots'));
});
