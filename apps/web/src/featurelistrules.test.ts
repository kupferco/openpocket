import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  FEATURE_LIST_CHIPS, defaultFeatureChip, featureArchived, featureChipCounts, featureListStage, featureProgressLabel,
  featureRowsFor, featureScopeCounts, featureStatus, type FeatureStatusTask, featureInBacklog, featureIsIdle, featuresInScope, type FeatureListInput,
} from './featurelistrules.ts';

const NOW = Date.parse('2026-12-10T12:00:00Z');
const DAY = 86_400_000;
const ago = (d: number) => new Date(NOW - d * DAY).toISOString();
const f = (o: Partial<FeatureListInput> = {}): FeatureListInput => ({ state: 'open', stage: 'building', tasksTotal: 1, notStarted: 0, createdAt: ago(30), updatedAt: ago(1), ...o });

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
  assert.equal(featureArchived(f({ state: 'live', archiveOverride: 'archived' }), NOW), true);
  assert.equal(featureArchived(f({ state: 'live', updatedAt: ago(30), archiveOverride: 'active' }), NOW), false);
  assert.equal(featureListStage(f({ state: 'live', updatedAt: ago(30), archiveOverride: 'active' }), NOW), 'live');
});
test('feature list rules: scopes: Active, Backlog (tasks all not started), Archive', () => {
  const rows = [f(), f({ state: 'live', updatedAt: ago(9) }), f({ state: 'closed', updatedAt: ago(1) })];
  assert.equal(featuresInScope('active', rows, NOW).length, 1);
  assert.equal(featuresInScope('archive', rows, NOW).length, 2, 'a live one after 7 days and a closed one at once');
  assert.equal(featuresInScope('backlog', rows, NOW).length, 0);
  assert.deepEqual(featureScopeCounts(rows, NOW), { active: 1, backlog: 0, archive: 2 });
});
test('feature list rules: a feature whose tasks have all not started is Backlog, not Active; chips and counts follow', () => {
  const idle = f({ tasksTotal: 2, notStarted: 2 });
  const mixed = f({ tasksTotal: 2, notStarted: 1 });
  const empty = f({ tasksTotal: 0, notStarted: 0 });
  const rows = [idle, mixed, empty];
  assert.equal(featureInBacklog(idle), true);
  assert.equal(featureInBacklog(mixed), false);
  assert.equal(featureInBacklog(empty), false, 'empty is not Backlog by the task rule, but is idle');
  assert.deepEqual(featuresInScope('backlog', rows, NOW), [idle, empty]);
  assert.deepEqual(featuresInScope('active', rows, NOW), [mixed]);
  assert.deepEqual(featureScopeCounts(rows, NOW), { active: 1, backlog: 2, archive: 0 });
  assert.equal(featureChipCounts(rows, NOW).reduce((n, c) => n + c.count, 0), 1);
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

test('OP #742: Active holds only features with work; empty and not-started ones are idle (Backlog), Live ones are never idle', () => {
  const empty = f({ tasksTotal: 0, notStarted: 0 });
  const working = f({ tasksTotal: 2, notStarted: 1 });
  const live = f({ state: 'live', stage: 'live', tasksTotal: 0, notStarted: 0 });
  assert.equal(featureIsIdle(empty), true);
  assert.equal(featureIsIdle(working), false);
  assert.equal(featureIsIdle(live), false);
  assert.deepEqual(featuresInScope('active', [empty, working, live], NOW), [working, live]);
  assert.deepEqual(featuresInScope('backlog', [empty, working, live], NOW), [empty]);
});

test('OP #764: a feature closed without going live is in the Archive at once; a live one stays active until 7 days', () => {
  assert.equal(featureArchived(f({ state: 'closed', updatedAt: ago(0) }), NOW), true);
  assert.equal(featureArchived(f({ state: 'live', updatedAt: ago(1) }), NOW), false);
  assert.equal(featureArchived(f({ state: 'live', updatedAt: ago(8) }), NOW), true);
});

// OP #775: one truth for feature state.
test('feature list rules: an open feature is never in the Archive, even when archived by hand, and shows where not-started work belongs', () => {
  const open = f({ state: 'open', archiveOverride: 'archived', tasksTotal: 1, notStarted: 1 });
  assert.equal(featureArchived(open, NOW), false);
  assert.deepEqual(featuresInScope('archive', [open], NOW), []);
  assert.deepEqual(featuresInScope('backlog', [open], NOW), [open]);
  assert.equal(featureArchived(f({ state: 'closed' }), NOW), true);
  assert.equal(featureArchived(f({ state: 'live', archiveOverride: 'archived' }), NOW), true);
});

// OP #791: the Status column. One case per state, then the order.
const tk = (o: Partial<FeatureStatusTask> = {}): FeatureStatusTask => ({ ref: 'OP-12', place: 'in_feature', statusKey: 'done', activityKey: null, waiting: null, checks: 'passed', conflicts: false, ...o });
const fs = (o: Partial<Parameters<typeof featureStatus>[0]> = {}, tasks: FeatureStatusTask[] = [tk()]) => featureStatus({ ...f(), tasksTotal: tasks.length, statusTasks: tasks, ...o });

test('feature status: an agent is coding', () => {
  assert.deepEqual(fs({}, [tk({ statusKey: 'working', activityKey: 'agent' })]), { text: 'OP-12: Coding', tone: 'run', target: { kind: 'coding', ref: 'OP-12' } });
});
test('feature status: checks are running (the feature, or one task)', () => {
  assert.equal(fs({ checks: { state: 'running' } }).text, 'Checks running');
  assert.equal(fs({}, [tk({ statusKey: 'working', activityKey: 'checks' })]).text, 'OP-12: Checks running');
});
test('feature status: a task awaits approval; the feature is ready to approve', () => {
  assert.equal(fs({}, [tk({ place: 'waiting', statusKey: 'ready' })]).text, 'OP-12: awaiting approval');
  assert.deepEqual(fs({ checks: { state: 'passed' } }), { text: 'Ready to approve', tone: 'act' });
});
test('feature status: waiting on something (another task, a deploy turn)', () => {
  assert.equal(fs({}, [tk({ statusKey: 'awaiting', waiting: 'Waits for #5 to be live' })]).text, 'OP-12: Waits for #5 to be live');
  assert.equal(fs({ going: true, state: 'going_out' }, [tk({ activityKey: 'github' })]).text, 'Waiting for its turn to go out');
});
test('feature status: a clash with main and failed checks say so in words', () => {
  assert.equal(fs({}, [tk({ conflicts: true, statusKey: 'fixing' })]).text, 'OP-12: Fix merge conflict (clash with main)');
  assert.equal(fs({ checks: { state: 'failed', failedJob: 'browser: ui:check failed' } }).text, 'Checks failed: browser: ui:check failed');
  assert.equal(fs({}, [tk({ checks: 'failed', statusKey: 'fixing' })]).text, 'OP-12: checks failed');
});
test('feature status: deploying, failed deploy and live', () => {
  assert.deepEqual(fs({ state: 'going_out', going: true, prodState: 'deploying' }), { text: 'Deploying', tone: 'run', target: { kind: 'deploy' } });
  assert.equal(fs({ state: 'going_out', going: true, prodState: 'failed' }).tone, 'act');
  assert.deepEqual(fs({ state: 'live' }), { text: 'Live', tone: 'done' });
});
test('feature status: order, what the owner must act on beats what runs', () => {
  const coding = tk({ ref: 'OP-13', statusKey: 'working', activityKey: 'agent' });
  assert.equal(fs({ checks: { state: 'running' } }, [coding, tk({ conflicts: true })]).text, 'OP-12: Fix merge conflict (clash with main)');
  assert.equal(fs({ checks: { state: 'running' } }, [coding, tk({ place: 'waiting', statusKey: 'ready' })]).text, 'OP-12: awaiting approval');
  assert.equal(fs({ checks: { state: 'running' } }, [coding]).text, 'Checks running');
});
test('feature status: nothing started, no tasks', () => {
  assert.equal(featureStatus({ ...f({ tasksTotal: 0 }), statusTasks: [] }).text, 'No tasks yet');
  assert.equal(featureStatus({ ...f({ tasksTotal: 2, notStarted: 2 }), statusTasks: [] }).text, 'Not started');
});

test('featureClashNotice: merged-only feature shows none; a clashing task is named; nothing else is read (OP #785)', async () => {
  const { featureClashNotice } = await import('./featurelistrules.ts');
  const { taskInFeatureClash } = await import('../../api/src/taskrules.ts');
  // F81: its one task is merged into it, so it is not in a clash.
  const merged = [{ ref: 'OP-742', clash: taskInFeatureClash({ state: 'in_feature', conflicts: true, fixing: true }) }];
  assert.equal(featureClashNotice(merged), null);
  // A task in a clash right now: named.
  const clashing = [{ ref: 'OP-12', clash: taskInFeatureClash({ state: 'waiting', fixing: true }) }, { ref: 'OP-13', clash: false }];
  assert.match(featureClashNotice(clashing) ?? '', /^Not merged yet: OP-12 clashes with other work in the feature\./);
  // Another feature's clashing task is not in this feature's list, so nothing shows here.
  assert.equal(featureClashNotice([{ ref: 'OP-13', clash: false }]), null);
  assert.equal(featureClashNotice([]), null);
  assert.equal(taskInFeatureClash({ state: 'waiting' }), false);
  assert.equal(taskInFeatureClash({ state: 'waiting', conflicts: true }), true);
});

test('fixingFeatureClash: only a recent unresolved merge conflict on a running waiting task (OP #785)', async () => {
  const { fixingFeatureClash } = await import('../../api/src/taskrules.ts');
  const now = Date.parse('2026-12-09T12:00:00Z');
  const at = (id: number) => (id === 1 ? '2026-12-09T11:30:00Z' : '2026-12-09T09:00:00Z');
  assert.equal(fixingFeatureClash({ state: 'waiting', runActive: true, events: [{ id: 1, kind: 'merge_conflict' }], now, createdAt: at }), true);
  assert.equal(fixingFeatureClash({ state: 'waiting', runActive: true, events: [{ id: 1, kind: 'merge_conflict' }, { id: 2, kind: 'task_approved' }], now, createdAt: at }), false);
  assert.equal(fixingFeatureClash({ state: 'waiting', runActive: true, events: [{ id: 3, kind: 'merge_conflict' }], now, createdAt: at }), false);
  assert.equal(fixingFeatureClash({ state: 'in_feature', runActive: true, events: [{ id: 1, kind: 'merge_conflict' }], now, createdAt: at }), false);
});

test('OP #805: a move by hand puts the feature in that tab and back', async () => {
  const { featurePlace, featureMoves } = await import('./featurelistrules.ts');
  const backlog = f({ tasksTotal: 1, notStarted: 1 });
  assert.equal(featurePlace(backlog, NOW), 'backlog');
  assert.equal(featurePlace({ ...backlog, boardOverride: 'active' }, NOW), 'active');
  const work = f();
  assert.equal(featurePlace(work, NOW), 'active');
  assert.equal(featurePlace({ ...work, boardOverride: 'backlog' }, NOW), 'backlog');
  assert.equal(featurePlace({ ...work, boardOverride: 'archived' }, NOW), 'archive');
  assert.equal(featurePlace({ ...work, boardOverride: 'archived', state: 'going_out', going: true }, NOW), 'active');
  // Out of the Archive: a live feature moved to Active stays out, and it is counted once.
  const live = f({ state: 'live', updatedAt: ago(20), boardOverride: 'active' });
  assert.equal(featurePlace(live, NOW), 'active');
  assert.equal(featuresInScope('archive', [live], NOW).length, 0);
  assert.equal(featuresInScope('active', [live], NOW).length, 1);
  // The menu offers the right moves for where it is now.
  assert.deepEqual(featureMoves(backlog, NOW), ['active', 'archive']);
  assert.deepEqual(featureMoves(work, NOW), ['backlog', 'archive']);
  assert.deepEqual(featureMoves({ ...work, state: 'going_out', going: true }, NOW), []);
  assert.deepEqual(featureMoves({ ...work, statusTasks: [{ ref: 'OP-1', place: 'in_feature', statusKey: 'working', activityKey: 'agent', waiting: null, checks: null, conflicts: false }] }, NOW), []);
});

test('feature status: the target says where the text happens (OP #806)', () => {
  assert.deepEqual(fs({}, [tk({ statusKey: 'working', activityKey: 'checks' })]).target, { kind: 'checks', ref: 'OP-12' });
  assert.deepEqual(fs({ prodState: 'checking' }).target, { kind: 'checks' });
});
