import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { BackfillInput, KindState } from './kind.js';
import { applyDetected, applyPreviewReported, backfillKind, kindSentence, kindTag, kindsFromChange, parseKinds, riskier } from './kind.js';

test('change types map to kinds, riskiest wins', () => {
  assert.deepEqual(kindsFromChange({ type: 'app', also: ['repo'] }), { kind: 'preview', also: ['review'] });
  assert.deepEqual(kindsFromChange({ type: 'database', also: ['app', 'pipeline'] }), { kind: 'database', also: ['workflow', 'preview'] });
  assert.deepEqual(kindsFromChange({ type: 'repo', also: [] }), { kind: 'review', also: [] });
});
test('workflow beats preview as a kind', () => assert.equal(kindsFromChange({ type: 'app', also: ['pipeline'] }).kind, 'workflow'));
test('risk order', () => { assert.ok(riskier('database', 'workflow')); assert.ok(riskier('workflow', 'preview')); assert.ok(!riskier('review', 'preview')); });

const none: KindState = { kind: null, source: null, also: [] };
test('nothing known: detected', () => {
  const u = applyDetected(none, { kind: 'preview', also: ['review'] });
  assert.equal(u.kind, 'preview'); assert.equal(u.source, 'detected'); assert.deepEqual(u.also, ['review']); assert.equal(u.event, null);
});
test('detected beats predicted and records the change', () => {
  const u = applyDetected({ kind: 'preview', source: 'predicted', also: [] }, { kind: 'review', also: [] });
  assert.equal(u.kind, 'review'); assert.equal(u.changedFrom, 'preview'); assert.match(u.event!, /Changed from Preview to Review/); assert.equal(u.riskier, false);
});
test('chosen yields to a riskier detection', () => {
  const u = applyDetected({ kind: 'review', source: 'chosen', also: [] }, { kind: 'database', also: [] });
  assert.equal(u.kind, 'database'); assert.equal(u.source, 'detected'); assert.equal(u.changedFrom, 'review'); assert.equal(u.riskier, true);
  assert.match(u.event!, /Changed from Review to Database: the PR changes a migration/);
});
test('chosen stays against a less risky detection, which shows as also', () => {
  const u = applyDetected({ kind: 'database', source: 'chosen', also: [] }, { kind: 'review', also: [] });
  assert.equal(u.kind, 'database'); assert.equal(u.source, 'chosen'); assert.deepEqual(u.also, ['review']); assert.equal(u.event, null);
});
test('chosen with the same kind keeps it and takes the lesser ones', () => {
  const u = applyDetected({ kind: 'preview', source: 'chosen', also: [] }, { kind: 'preview', also: ['review'] });
  assert.equal(u.source, 'chosen'); assert.deepEqual(u.also, ['review']);
});
test('detected never downgrades away from database or workflow', () => {
  for (const k of ['database', 'workflow'] as const) {
    const u = applyDetected({ kind: k, source: 'detected', also: [] }, { kind: 'review', also: [] });
    assert.equal(u.kind, k); assert.equal(u.event, null);
  }
});
test('detected can move between preview and review', () => {
  const u = applyDetected({ kind: 'review', source: 'detected', also: [] }, { kind: 'preview', also: [] });
  assert.equal(u.kind, 'preview'); assert.equal(u.riskier, true);
});
test('planning is exclusive and flagged when code changes', () => {
  const ok = applyDetected({ kind: 'planning', source: 'detected', also: [] }, { kind: 'review', also: [] });
  assert.equal(ok.kind, 'planning'); assert.equal(ok.planningMistake, false);
  const bad = applyDetected({ kind: 'planning', source: 'chosen', also: [] }, { kind: 'preview', also: [] });
  assert.equal(bad.kind, 'planning'); assert.equal(bad.planningMistake, true); assert.deepEqual(bad.also, []);
});
test('no files, nothing changes', () => {
  const cur: KindState = { kind: 'review', source: 'predicted', also: [] };
  assert.deepEqual(applyDetected(cur, null).kind, 'review');
});
test('a reported preview turns a predicted review into preview', () => {
  assert.equal(applyPreviewReported({ kind: 'review', source: 'predicted', also: [] }).kind, 'preview');
  assert.equal(applyPreviewReported({ kind: 'review', source: 'chosen', also: [] }).kind, 'review');
});
test('backfill', () => {
  const b: BackfillInput = { taskType: 'change', changeType: null, changeAlso: [], hasPreview: true };
  assert.deepEqual(backfillKind({ ...b, taskType: 'planning', changeType: 'app' }), { kind: 'planning', source: 'detected', also: [] });
  assert.deepEqual(backfillKind({ ...b, changeType: 'pipeline', changeAlso: ['repo'] }), { kind: 'workflow', source: 'detected', also: ['review'] });
  assert.deepEqual(backfillKind({ ...b, changeType: 'repo' }), { kind: 'review', source: 'detected', also: [] });
  assert.deepEqual(backfillKind(b), { kind: 'preview', source: 'predicted', also: [] });
  assert.deepEqual(backfillKind({ ...b, hasPreview: false }), { kind: 'review', source: 'predicted', also: [] });
});

import { autoDeployBlock, bulkBlock, kindAction } from './kind.js';
test('autoDeployBlock: only preview and review without heavy kinds', () => {
  assert.equal(autoDeployBlock({ kind: 'preview', kindAlso: ['review'] }), null);
  assert.notEqual(autoDeployBlock({ kind: 'review', kindAlso: ['database'] }), null);
  assert.notEqual(autoDeployBlock({ kind: 'workflow', kindAlso: [] }), null);
  assert.notEqual(autoDeployBlock({ kind: null, kindAlso: [] }), null);
  assert.match(bulkBlock({ kind: 'database', kindAlso: [] })!, /one by one/);
  assert.equal(bulkBlock({ kind: 'review', kindAlso: [] }), null);
  assert.match(kindAction('database', ''), /approve/i);
});

test('kind tag and sentence read well', () => {
  const t = { kind: 'database' as const, kindSource: 'predicted' as const, kindAlso: ['workflow' as const] };
  assert.equal(kindTag(t), 'database (guessed), also workflow');
  assert.equal(kindSentence(t), 'This is a database change, as far as I can tell, also workflow change.');
  assert.equal(kindSentence({ kind: null, kindSource: null, kindAlso: [] }), '');
});

test('parseKinds reads lists and rejects typos', () => {
  assert.deepEqual(parseKinds('database, Review'), ['database', 'review']);
  assert.deepEqual(parseKinds(undefined), []);
  assert.throws(() => parseKinds('db'), /Unknown kind "db"/);
});
