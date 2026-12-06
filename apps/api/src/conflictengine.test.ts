import './testrefs.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { featureVerdicts, warningLine, type FeatureFiles, notReportedText, overlapsOf, pathsOverlap, scopeKey, taskVerdict, type TaskFiles } from './conflictengine.js';

const S = { orgId: 1, projectId: 10 };
const t = (id: number, files: string[], o: Partial<TaskFiles> = {}): TaskFiles => ({ ...S, id, featureId: 7, files, active: true, codeTask: true, ...o });

test('same file only, folders never overlap', () => {
  assert.equal(pathsOverlap('a.ts', 'a.ts'), true);
  assert.equal(pathsOverlap('apps/', 'apps/a.ts'), false);
  assert.deepEqual(overlapsOf(['a.ts'], [{ id: 2, files: ['a.ts'] }]), [{ taskId: 2, shared: ['a.ts'] }]);
});

test('the later task is held while an earlier active task of the same feature changes the same file', () => {
  const v = taskVerdict(t(9, ['a.ts', 'b.ts']), [t(5, ['b.ts']), t(6, ['z.ts'])]);
  assert.equal(v.kind, 'hold');
  if (v.kind === 'hold') {
    assert.deepEqual(v.until, [5]);
    assert.deepEqual(v.files, ['b.ts']);
    assert.match(v.reason, /OP-5 is changing the same file \(b\.ts\).*approved into the feature/);
  }
});

test('no hold for: another feature, a later task, an inactive task, a task without files, another scope, non-code tasks', () => {
  const me = t(9, ['a.ts']);
  assert.equal(taskVerdict(me, [t(5, ['a.ts'], { featureId: 8 })]).kind, 'free');
  assert.equal(taskVerdict(me, [t(12, ['a.ts'])]).kind, 'free');
  assert.equal(taskVerdict(me, [t(5, ['a.ts'], { active: false })]).kind, 'free');
  assert.equal(taskVerdict(t(9, []), [t(5, ['a.ts'])]).kind, 'free');
  assert.equal(taskVerdict(me, [t(5, ['a.ts'], { orgId: 2 })]).kind, 'free');
  assert.equal(taskVerdict(me, [t(5, ['a.ts'], { projectId: 11 })]).kind, 'free');
  assert.equal(taskVerdict(me, [t(5, ['a.ts'], { codeTask: false })]).kind, 'free');
  assert.equal(taskVerdict(t(9, ['a.ts'], { codeTask: false }), [t(5, ['a.ts'])]).kind, 'free');
  assert.equal(taskVerdict(t(9, ['a.ts'], { featureId: null }), [t(5, ['a.ts'], { featureId: null })]).kind, 'free');
});

test('unknown never holds; it says files are not reported', () => {
  const v = taskVerdict(t(9, ['a.ts']), [t(5, [])]);
  assert.equal(v.kind, 'free');
  assert.equal(notReportedText(v), 'Files not reported by OP-5, so nothing waits for it.');
  assert.equal(notReportedText(taskVerdict(t(9, ['a.ts']), [])), null);
});

test('at most three holds, lowest numbers first', () => {
  const v = taskVerdict(t(9, ['a.ts']), [t(4, ['a.ts']), t(3, ['a.ts']), t(2, ['a.ts']), t(1, ['a.ts'])]);
  assert.equal(v.kind === 'hold' && v.until.join(), '1,2,3');
});

test('scope key is org and project', () => {
  assert.equal(scopeKey(S), '1:10');
});

// Guard: nothing outside the engine decides whether two files overlap.
test('the file-overlap rule lives only in conflictengine.ts', () => {
  const dir = fileURLToPath(new URL('./', import.meta.url));
  const bad: string[] = [];
  for (const f of readdirSync(dir).filter((n) => n.endsWith('.ts') && !n.endsWith('.test.ts') && n !== 'conflictengine.ts')) {
    const text = readFileSync(dir + f, 'utf8');
    if (/function (pathsOverlap|overlapsOf)\b/.test(text)) bad.push(`${f}: defines the overlap rule`);
    for (const m of text.matchAll(/import\s*\{([^}]*)\}\s*from\s*'\.\/filetrack\.js'/g)) if (/\b(pathsOverlap|overlapsOf)\b/.test(m[1]!)) bad.push(`${f}: imports the overlap rule from filetrack`);
  }
  assert.deepEqual(bad, []);
});

// Guard: every read of file rows in the engine's wire goes through a scope.
test('the wire reads by scope', () => {
  const wire = readFileSync(fileURLToPath(new URL('./repos/taskfiles.ts', import.meta.url)), 'utf8');
  assert.match(wire, /WHERE org_id = \$1 AND project_id = \$2/);
});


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
