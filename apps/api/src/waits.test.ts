import './testrefs.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { waitsOf, waitsLine, type WaitTarget } from './waits.js';

const T = (id: number, title: string, stage: string, live = false): WaitTarget => ({ id, number: id, title, state: live ? 'merged' : 'working', prodState: live ? 'live' : null, stage });
const world = new Map([T(500, 'Rename', 'Live', true), T(501, 'Guides', 'Needs you'), T(502, 'Other', 'Awaiting'), T(535, 'Grok as coding agent', 'Awaiting'), T(555, 'Features engine', 'Going live'), T(560, 'Deep', 'In progress')].map((t) => [t.id, t]));
const find = (id: number) => world.get(id);
const dep = (...ids: number[]) => ids.map((taskId) => ({ taskId, criterion: 'after_live' as const }));

test('never names a live task and drops its reason', () => {
  const w = waitsOf({ state: 'awaiting', dependsOn: dep(500, 501), waitReason: 'Waits for #500 because it is a big rename or move running alone.' }, find)!;
  assert.deepEqual(w.items.map((i) => i.id), [501]);
  assert.equal(w.reason, null);
  assert.equal(waitsLine(w), 'Waits for OP-501 Guides, needs you');
});
test('keeps the reason while the named task is not live', () => {
  const w = waitsOf({ state: 'awaiting', dependsOn: dep(555), waitReason: 'Waits for #555 because it is a big rename or move running alone.' }, find)!;
  assert.equal(waitsLine(w), 'Waits for OP-555 Features engine, going live');
  assert.match(w.reason!, /big rename/);
});
test('approved deploy after', () => {
  assert.equal(waitsLine(waitsOf({ state: 'awaiting', dependsOn: [], deployAfter: [535] }, find)), 'Approved, deploys after OP-535 Grok as coding agent, awaiting');
});
test('several waits: closest to done first, then +n more', () => {
  const w = waitsOf({ state: 'awaiting', dependsOn: dep(535, 560, 501, 555) }, find)!;
  assert.equal(waitsLine(w), 'Waits for OP-555 Features engine, going live; OP-501 Guides, needs you +2 more');
});
test('nothing left, or not awaiting', () => {
  assert.equal(waitsLine(waitsOf({ state: 'awaiting', dependsOn: dep(500) }, find)), null);
  assert.equal(waitsOf({ state: 'working', dependsOn: dep(501) }, find), null);
});

test('a merged-only wait ends at merge and reads "to be merged"', () => {
  const merged = { ...T(570, 'Merged not live', 'Going live'), state: 'merged', prodState: 'deploying' };
  const w2 = new Map([[570, merged], [501, world.get(501)!]]);
  const f = (id: number) => w2.get(id);
  assert.equal(waitsOf({ state: 'awaiting', dependsOn: [{ taskId: 570, criterion: 'after_merged' }] }, f)!.items.length, 0);
  // after_live still waits for it
  assert.equal(waitsOf({ state: 'awaiting', dependsOn: dep(570) }, f)!.items.length, 1);
  const w = waitsOf({ state: 'awaiting', dependsOn: [{ taskId: 501, criterion: 'after_merged' }] }, f)!;
  assert.equal(waitsLine(w), 'Waits for OP-501 Guides, needs you to be merged');
  assert.equal(waitsLine(waitsOf({ state: 'awaiting', dependsOn: [], deployAfter: [501], afterMerged: true }, f)), 'Approved, deploys after OP-501 Guides, needs you to be merged');
});

test('a wait for the feature merge says so', () => {
  const t = (stage: string): WaitTarget => ({ id: 7, number: 7, ref: 'OP-7', title: 'First', state: 'preview_ready', stage }) as WaitTarget;
  const w = waitsOf({ state: 'awaiting', dependsOn: [{ taskId: 7, criterion: 'after_in_feature' }] }, () => t('Review'));
  assert.equal(waitsLine(w), 'Waits for OP-7 First, review to be merged into the feature');
});
