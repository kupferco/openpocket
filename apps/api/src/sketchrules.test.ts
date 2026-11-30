import { test } from 'node:test';
import assert from 'node:assert/strict';
import { draftNote, realBrief, realTitle, SOURCE_FILES, draftBranch, expiryAction, isKind, KEPT_TTL_MS, newSketchId, overCap, sketchLink, UNKEPT_TTL_MS, VERSION_SOFT_CAP } from './sketchrules.js';

const DAY = 86_400_000;

test('kinds', () => {
  assert.ok(isKind('cad') && isKind('ui') && isKind('copy'));
  assert.ok(!isKind('task'));
});

test('soft cap of 10 versions, past it only when confirmed', () => {
  assert.equal(VERSION_SOFT_CAP, 10);
  assert.equal(overCap(9, false), false);
  assert.equal(overCap(10, false), true);
  assert.equal(overCap(10, true), false);
});

test('unkept sketches expire 3 days after last activity', () => {
  const s = { state: 'open' as const, lastActivityAt: 0, keptAt: null, noticeAt: null };
  assert.equal(expiryAction(s, UNKEPT_TTL_MS - 1), 'none');
  assert.equal(expiryAction(s, UNKEPT_TTL_MS), 'delete');
});

test('kept sketches: notice 3 days before day 30, delete only after a notice', () => {
  const s = { state: 'kept' as const, lastActivityAt: 0, keptAt: 0, noticeAt: null as number | null };
  assert.equal(expiryAction(s, 20 * DAY), 'none');
  assert.equal(expiryAction(s, 27 * DAY), 'notice');
  assert.equal(expiryAction({ ...s, noticeAt: 27 * DAY }, 28 * DAY), 'none');
  assert.equal(expiryAction({ ...s, noticeAt: 27 * DAY }, KEPT_TTL_MS), 'delete_kept');
  assert.equal(expiryAction(s, KEPT_TTL_MS + DAY), 'notice'); // never deleted unannounced
});

test('made-real and discarded sketches never expire', () => {
  assert.equal(expiryAction({ state: 'made_real', lastActivityAt: 0, keptAt: 0, noticeAt: null }, 99 * DAY), 'none');
});

test('ids are unguessable, links and branches are tidy', () => {
  assert.notEqual(newSketchId(), newSketchId());
  assert.ok(newSketchId().length >= 12);
  assert.equal(sketchLink('https://x.app', 'abc', 2), 'https://x.app/sketch/abc/2');
  assert.equal(draftBranch('Ab-c_1', 'Longer handle, v2!'), 'drafts/abc1-longer-handle-v2');
  assert.equal(draftBranch('id', '???'), 'drafts/id-sketch');
});

test('draft note names the version, brief and files', () => {
  const n = draftNote({ title: 'Handle', kind: 'cad', brief: 'Longer handle', version: 3, instruction: 'make it 20mm longer', sourceFile: SOURCE_FILES.cad, files: ['sketch.py', 'iso.png', 'SKETCH.md'] });
  assert.match(n, /Kept version: 3/);
  assert.match(n, /Longer handle/);
  assert.match(n, /make it 20mm longer/);
  assert.match(n, /- sketch.py \(source\)/);
  assert.match(n, /standalone/);
});

test('realBrief: one sketch, with extra', () => {
  const b = realBrief([{ id: 'a', title: 'Handle', kind: 'cad', version: 3, branch: 'drafts/a-handle', note: '# Sketch: Handle' }], 'Make it longer');
  assert.match(b, /^Make it longer/);
  assert.match(b, /Make this kept sketch real/);
  assert.match(b, /drafts\/a-handle\//);
  assert.match(b, /kept version 3/);
  assert.match(b, /remove the drafts folder/);
});

test('realBrief: several sketches become one brief', () => {
  const s = (t: string) => ({ id: t, title: t, kind: 'ui' as const, version: 1, branch: `drafts/${t}`, note: `note ${t}` });
  const b = realBrief([s('one'), s('two')], '');
  assert.match(b, /Make these 2 kept sketches real, together/);
  assert.match(b, /## Sketch: one/);
  assert.match(b, /## Sketch: two/);
  assert.equal(realTitle([s('one'), s('two')]), 'one and 1 more');
  assert.equal(realTitle([s('one')]), 'one');
});
