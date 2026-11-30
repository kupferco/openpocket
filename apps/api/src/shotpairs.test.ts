import test from 'node:test';
import assert from 'node:assert/strict';
import { pairShots, shown, label, pairKey } from './shotpairs.js';

const r = (name: string) => ({ name, url: `/x/${name}` });

test('pairs before and after by name', () => {
  const p = pairShots([r('tasks-collapsed-phone-light.png'), r('tasks-collapsed-phone-light-before.png')]);
  assert.equal(p.length, 1);
  const first = p[0]!;
  assert.equal(first.kind, 'changed');
  assert.equal(shown(first, 'before')?.name, 'tasks-collapsed-phone-light-before.png');
  assert.equal(shown(first, 'after')?.name, 'tasks-collapsed-phone-light.png');
});

test('a page missing on main is New, a vanished one Removed', () => {
  const p = pairShots([r('new-page-desktop-dark.png'), r('gone-desktop-dark-before.png')]);
  assert.deepEqual(p.map((x) => x.kind), ['removed', 'new']);
  const n = p.find((x) => x.kind === 'new')!;
  assert.equal(label(n), 'New');
  assert.equal(shown(n, 'before')?.name, 'new-page-desktop-dark.png');
  assert.equal(label(p.find((x) => x.kind === 'removed')!), 'Removed');
});

test('keys ignore case and the before suffix', () => {
  assert.equal(pairKey('A-b-phone-light-BEFORE.PNG'), 'a-b-phone-light');
});
