import './testrefs.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { featureVerdicts, warningLine, type FeatureFiles } from './conflictengine.js';

const f = (o: Partial<FeatureFiles> & { id: number }): FeatureFiles => ({ ref: `OP-F${o.id}`, state: 'open', files: [], ...o });

test('a feature that shares nothing with main or another feature is free', () => {
  const v = featureVerdicts([f({ id: 1, files: ['a.ts'] }), f({ id: 2, files: ['b.ts'] })], new Map([[1, ['x.ts']], [2, []]]));
  assert.equal(v.get(1)!.kind, 'free');
  assert.equal(v.get(2)!.kind, 'free');
});

test('main changed a file the feature also changes: merge main first, with the files named', () => {
  const v = featureVerdicts([f({ id: 1, files: ['a.ts', 'b.ts'] })], new Map([[1, ['b.ts', 'c.ts']]]));
  const x = v.get(1)!;
  assert.equal(x.kind, 'merge_first');
  assert.ok(x.kind === 'merge_first' && x.target === 'main' && x.files.join() === 'b.ts');
  assert.match(x.reason!, /Main changed b\.ts/);
});

test('unknown main files never ask for a merge', () => {
  assert.equal(featureVerdicts([f({ id: 1, files: ['a.ts'] })], new Map([[1, null]])).get(1)!.kind, 'free');
  assert.equal(featureVerdicts([f({ id: 1, files: ['a.ts'] })], new Map()).get(1)!.kind, 'free');
});

test('two features still being built only warn, first come first served', () => {
  const v = featureVerdicts([f({ id: 1, files: ['a.ts'] }), f({ id: 2, files: ['a.ts', 'z.ts'] })], new Map());
  for (const id of [1, 2]) assert.equal(v.get(id)!.kind, 'free');
  assert.equal(warningLine(v.get(2)!.warnings), 'Shares a.ts with OP-F1.');
});

test('a feature that is going out is merged into the other one; the going-out one itself has nothing to do', () => {
  const v = featureVerdicts([f({ id: 1, state: 'going_out', files: ['a.ts'] }), f({ id: 2, files: ['a.ts'] })], new Map());
  const x = v.get(2)!;
  assert.ok(x.kind === 'merge_first' && typeof x.target === 'object' && x.target.ref === 'OP-F1');
  assert.equal(v.get(1)!.kind, 'free');
});

test('a conflict with main comes first, live features have no verdict, folders and lockfiles never count', () => {
  const v = featureVerdicts([f({ id: 1, files: ['a.ts'], conflictsWithMain: true }), f({ id: 2, state: 'live', files: ['a.ts'] }), f({ id: 3, files: ['dir/'] })], new Map([[1, ['a.ts']], [3, ['dir/']]]));
  assert.equal(v.get(1)!.kind, 'conflict');
  assert.equal(v.has(2), false);
  assert.equal(v.get(3)!.kind, 'free');
});

test('features of different projects are never mixed: the caller passes one project, ids are the only key', () => {
  const v = featureVerdicts([f({ id: 1, files: ['a.ts'] })], new Map([[99, ['a.ts']]]));
  assert.equal(v.get(1)!.kind, 'free');
});
