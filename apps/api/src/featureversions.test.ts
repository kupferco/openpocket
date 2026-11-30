import test from 'node:test';
import assert from 'node:assert/strict';
import { FEATURE_NUMBER_BASE, featureNumberOf, featureSlotId, featureVersion, featureVersions, isFeatureSlotId, releaseIdOfSlot, versionLabel, type FeatureForHost } from './featureversions.js';
import { dropdown, listedVersions, planHost, wantedWarm, type VersionTask } from './previewhost.js';
import { parseHost, versionHost } from './previewaddress.js';

const f = (o: Partial<FeatureForHost> = {}): FeatureForHost => ({ id: 7, number: 3, title: 'Checkout', branch: 'release/3-checkout', headSha: 'abc1234', state: 'open', solo: false, mergedTasks: 2, needsPreview: true, hasBranch: true, ...o });
const task = (id: number, o: Partial<VersionTask> = {}): VersionTask => ({ taskId: id, number: id, title: `T${id}`, branch: `feat/t${id}`, headSha: 'aaa1111', needsPreview: true, stage: 'ready', ended: false, hasBranch: true, ...o });

test('slot ids and numbers of features never clash with a task', () => {
  assert.equal(releaseIdOfSlot(featureSlotId(7)), 7);
  assert.equal(releaseIdOfSlot(123456), null);
  assert.ok(isFeatureSlotId(featureSlotId(1)));
  assert.equal(featureNumberOf(FEATURE_NUMBER_BASE + 3), 3);
  assert.equal(featureNumberOf(3), null);
});

test('a feature is a version once a task is merged; a solo feature and an empty one are not', () => {
  assert.ok(featureVersion(f()));
  assert.equal(featureVersion(f({ solo: true })), null);
  assert.equal(featureVersion(f({ mergedTasks: 0 })), null);
  assert.equal(featureVersions([f(), f({ id: 8, solo: true })]).length, 1);
});

test('the dropdown lists the whole feature first, then tasks', () => {
  const v = [task(5), task(9), featureVersion(f())!];
  const d = dropdown(v);
  assert.deepEqual(d.map((x) => x.kind), ['main', 'feature', 'task', 'task']);
  assert.equal(d[1]!.label, 'Whole feature #3 Checkout');
  assert.equal(listedVersions(v)[0]!.feature, true);
});

test('warmed from the second merged task, still openable with one, gone when live', () => {
  assert.equal(wantedWarm([featureVersion(f({ mergedTasks: 1 }))!], 3).length, 0);
  assert.equal(listedVersions([featureVersion(f({ mergedTasks: 1 }))!]).length, 1);
  assert.equal(wantedWarm([featureVersion(f())!, task(5)], 3)[0]!.feature, true);
  const live = featureVersion(f({ state: 'live' }))!;
  assert.equal(live.ended, true);
  assert.equal(listedVersions([live]).length, 0);
});

test('the host plan starts the feature version and stops it when the feature is live', () => {
  const start = planHost({ tasks: [featureVersion(f())!], slots: [], projectWarm: 3, hostMax: 8, usedByOtherProjects: 0, asked: [], now: Date.now() });
  assert.equal(start.start[0]!.taskId, featureSlotId(7));
  const slot = { taskId: featureSlotId(7), state: 'warm' as const, lastRequestAt: Date.now(), openedAt: null, sha: 'abc1234' };
  const stop = planHost({ tasks: [featureVersion(f({ state: 'live' }))!], slots: [slot], projectWarm: 3, hostMax: 8, usedByOtherProjects: 0, asked: [], now: Date.now() });
  assert.deepEqual(stop.stop.map((e) => e.why), ['ended']);
  assert.deepEqual(stop.remove, [featureSlotId(7)]);
  const moved = planHost({ tasks: [featureVersion(f({ headSha: 'def5678' }))!], slots: [slot], projectWarm: 3, hostMax: 8, usedByOtherProjects: 0, asked: [], now: Date.now() });
  assert.deepEqual(moved.follow, [{ taskId: featureSlotId(7), sha: 'def5678' }]);
});

test('a feature has its own address, f<n>, and it parses back', () => {
  const n = FEATURE_NUMBER_BASE + 3;
  assert.equal(versionHost('vib', n, 'preview.example.com'), 'f3--vib.preview.example.com');
  assert.equal(versionHost('vib', 12, 'preview.example.com'), 't12--vib.preview.example.com');
  assert.deepEqual(parseHost('f3--vib.preview.example.com', 'preview.example.com'), { kind: 'version', label: 'vib', number: n });
  assert.deepEqual(parseHost('t12--vib.preview.example.com', 'preview.example.com'), { kind: 'version', label: 'vib', number: 12 });
});

test('labels', () => {
  assert.equal(versionLabel({ feature: true, number: FEATURE_NUMBER_BASE + 3, title: 'Checkout' }), 'Whole feature #3 Checkout');
  assert.equal(versionLabel({ number: 12, title: 'Fix' }), '#12 Fix');
});
