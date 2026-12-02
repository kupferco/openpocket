// OP #686: one customer-facing id per kind of thing, and old internal-id links redirect to it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { canonicalSearch, featureHref, featureParam, featureRef, needsRedirect, parseFeatureRef, taskHref, taskParam } from './taskrules.js';
import { switcherUrl } from './previewaddress.js';
import { idParam, rememberRef } from './taskref.js';
import { runLogPath } from './machinerun.js';
import { planHeader } from './plan.js';

test('a task link carries the ref, never the internal id', () => {
  assert.equal(taskParam({ id: 682, ref: 'OP-644' }), 'OP-644');
  assert.equal(taskHref({ id: 682, ref: 'OP-644' }), '/?task=OP-644');
  assert.equal(taskHref({ id: 682 }), '/?task=682'); // no ref known yet: the id still opens it, then the address is rewritten
});

test('a feature is OP-F<number shown in the app>, not the release id', () => {
  assert.equal(featureRef('OP', 31), 'OP-F31');
  assert.equal(featureParam({ id: 56, ref: featureRef('OP', 31) }), 'OP-F31');
  assert.equal(featureHref({ id: 56, ref: 'OP-F31' }), '/?feature=OP-F31');
});

test('feature refs are read in the forms people type; a bare number is an old internal id', () => {
  for (const s of ['OP-F31', 'op-f31', 'OP-f-31', ' op-F031 ']) assert.deepEqual(parseFeatureRef(s), { kind: 'ref', code: 'OP', number: 31 }, s);
  assert.deepEqual(parseFeatureRef('56'), { kind: 'id', id: 56 });
  assert.deepEqual(parseFeatureRef(56), { kind: 'id', id: 56 });
  assert.equal(parseFeatureRef('OP-31'), null); // that is a task ref
  assert.equal(parseFeatureRef('nonsense'), null);
  assert.equal(parseFeatureRef(0), null);
});

test('an address with an internal id needs a redirect, one with a ref does not', () => {
  assert.equal(needsRedirect('?task=682'), true);
  assert.equal(needsRedirect('?feature=56'), true);
  assert.equal(needsRedirect('?task=OP-644'), false);
  assert.equal(needsRedirect('?feature=OP-F31&task=OP-644'), false);
  assert.equal(needsRedirect(''), false);
});

test('the redirect swaps only the internal ids and keeps the other parameters', () => {
  assert.equal(canonicalSearch('?task=682&job=7', { task: { ref: 'OP-644' } }), '?task=OP-644&job=7');
  assert.equal(canonicalSearch('?feature=56', { feature: { ref: 'OP-F31' } }), '?feature=OP-F31');
  assert.equal(canonicalSearch('?task=682&feature=56', { task: { ref: 'OP-644' }, feature: { ref: 'OP-F31' } }), '?task=OP-644&feature=OP-F31');
  assert.equal(canonicalSearch('?task=OP-644', { task: { ref: 'OP-644' } }), null); // already customer-facing
  assert.equal(canonicalSearch('?task=682', {}), null); // unresolved: leave the address alone
});

test('the preview link uses the ref in ?task= (the bug: it carried the internal id)', () => {
  const u = new URL(switcherUrl({ label: 'op', domain: 'p.example.com', taskNumber: 'OP-644', path: '/x' }));
  assert.equal(u.searchParams.get('task'), 'OP-644');
});

test('run log, plan header and other generated links name the task by its ref once it is known', () => {
  assert.equal(runLogPath(901, 5), '/run-log?task=901&job=5'); // not read yet: id
  rememberRef(901, 'OP-700');
  assert.equal(idParam(901), 'OP-700');
  assert.equal(runLogPath(901, 5), '/run-log?task=OP-700&job=5');
  const h = planHeader({ id: 901, ref: 'OP-700', title: 'A' }, taskHref({ id: 901, ref: 'OP-700' }), '2026-12-01');
  assert.match(h, /- Task: OP-700/);
  assert.match(h, /Link: \/\?task=OP-700/);
});
