import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  FEATURE_LIST_CHIPS, defaultFeatureChip, featureArchived, featureChipCounts, featureListStage, featureProgressLabel,
  featureRowsFor, featureScopeCounts, featureInBacklog, featuresInScope, type FeatureListInput,
} from './featurelistrules.ts';

const NOW = Date.parse('2026-12-10T12:00:00Z');
const DAY = 86_400_000;
const ago = (d: number) => new Date(NOW - d * DAY).toISOString();
const f = (o: Partial<FeatureListInput> = {}): FeatureListInput => ({ state: 'open', stage: 'building', createdAt: ago(30), updatedAt: ago(1), ...o });

test('feature list rules: has the chips Building, Deploying, Live and no Needs action or Awaiting', () => {
  assert.deepEqual(FEATURE_LIST_CHIPS.map((c) => c.label), ['Building', 'Deploying', 'Live']);
});
test('feature list rules: puts an open building feature under Building, empty ones too', () => {
  assert.equal(featureListStage(f(), NOW), 'building');
});
test('feature list rules: puts going out, waiting for checks, staging and QA under Deploying', () => {
  assert.equal(featureListStage(f({ state: 'going_out' }), NOW), 'deploying');
  assert.equal(featureListStage(f({ going: true }), NOW), 'deploying');
  assert.equal(featureListStage(f({ prodState: 'checking' }), NOW), 'deploying');
  for (const stage of ['on_staging', 'ready_for_qa', 'qa_approved']) assert.equal(featureListStage(f({ stage }), NOW), 'deploying');
});
test('feature list rules: one going out and three waiting all show under Deploying', () => {
  const rows = [f({ state: 'going_out' }), f({ prodState: 'checking' }), f({ stage: 'on_staging' }), f({ stage: 'qa_approved' }), f()];
  assert.deepEqual(featureChipCounts(rows, NOW).map((c) => c.count), [1, 4, 0]);
});
test('feature list rules: puts live under Live and closed nowhere in Active', () => {
  assert.equal(featureListStage(f({ state: 'live', stage: 'live' }), NOW), 'live');
  assert.equal(featureListStage(f({ state: 'closed' }), NOW), null);
});
test('feature list rules: archives 7 days after Live or Closed, never an open one', () => {
  assert.equal(featureArchived(f({ state: 'live', updatedAt: ago(6) }), NOW), false);
  assert.equal(featureArchived(f({ state: 'live', updatedAt: ago(8) }), NOW), true);
  assert.equal(featureArchived(f({ state: 'closed', updatedAt: ago(8) }), NOW), true);
  assert.equal(featureArchived(f({ updatedAt: ago(100) }), NOW), false);
  assert.equal(featureListStage(f({ state: 'live', updatedAt: ago(8) }), NOW), null);
});
test('feature list rules: lets a hand choice win either way', () => {
  assert.equal(featureArchived(f({ archiveOverride: 'archived' }), NOW), true);
  assert.equal(featureArchived(f({ state: 'live', updatedAt: ago(30), archiveOverride: 'active' }), NOW), false);
  assert.equal(featureListStage(f({ state: 'live', updatedAt: ago(30), archiveOverride: 'active' }), NOW), 'live');
});
test('feature list rules: scopes: Active, Backlog (tasks all not started), Archive', () => {
  const rows = [f(), f({ state: 'live', updatedAt: ago(9) }), f({ state: 'closed', updatedAt: ago(1) })];
  assert.equal(featuresInScope('active', rows, NOW).length, 1);
  assert.equal(featuresInScope('archive', rows, NOW).length, 1);
  assert.equal(featuresInScope('backlog', rows, NOW).length, 0);
  assert.deepEqual(featureScopeCounts(rows, NOW), { active: 1, backlog: 0, archive: 1, stale: 0 });
});
test('feature list rules: a feature whose tasks have all not started is Backlog, not Active; chips and counts follow', () => {
  const idle = f({ tasksTotal: 2, notStarted: 2 });
  const mixed = f({ tasksTotal: 2, notStarted: 1 });
  const empty = f({ tasksTotal: 0, notStarted: 0 });
  const rows = [idle, mixed, empty];
  assert.equal(featureInBacklog(idle), true);
  assert.equal(featureInBacklog(mixed), false);
  assert.equal(featureInBacklog(empty), false, 'empty features are not Backlog');
  assert.deepEqual(featuresInScope('backlog', rows, NOW), [idle]);
  assert.deepEqual(featuresInScope('active', rows, NOW), [mixed, empty]);
  assert.deepEqual(featureScopeCounts(rows, NOW), { active: 2, backlog: 1, archive: 0, stale: 0 });
  assert.equal(featureChipCounts(rows, NOW).reduce((n, c) => n + c.count, 0), 2);
});
test('feature list rules: counts add up: every active feature is in exactly one chip', () => {
  const rows = [f(), f({ state: 'going_out' }), f({ state: 'live' }), f({ stage: 'ready_for_qa' })];
  const total = featureChipCounts(rows, NOW).reduce((n, c) => n + c.count, 0);
  assert.equal(total, featuresInScope('active', rows, NOW).length);
  assert.equal(featureRowsFor('deploying', rows, NOW).length, 2);
});
test('feature list rules: opens on the first chip with something in it', () => {
  assert.equal(defaultFeatureChip([f()], NOW), 'building');
  assert.equal(defaultFeatureChip([f({ state: 'going_out' }), f({ state: 'live' })], NOW), 'deploying');
  assert.equal(defaultFeatureChip([f({ state: 'live' })], NOW), 'live');
  assert.equal(defaultFeatureChip([], NOW), 'building');
});
test('feature list rules: says progress, "1 task" for a one-task feature', () => {
  assert.equal(featureProgressLabel(0, 0), 'No tasks yet');
  assert.equal(featureProgressLabel(1, 1), '1 task');
  assert.equal(featureProgressLabel(3, 4), '3 of 4 tasks');
});
test('feature list rules: never uses the word solo', () => {
  assert.doesNotMatch(readFileSync(new URL('./featurelistrules.ts', import.meta.url), 'utf8'), /\bsolo\b/i);
});
