import { test } from 'node:test';
import assert from 'node:assert/strict';
import { movesFor, whyNotMove, overrideFor, parsePlace, moveLabel } from './featuremove.js';

test('a feature offers only the moves that make sense where it is (OP #805)', () => {
  assert.deepEqual(movesFor({ state: 'open', place: 'active' }), ['backlog', 'archive']);
  assert.deepEqual(movesFor({ state: 'open', place: 'backlog' }), ['active', 'archive']);
  assert.deepEqual(movesFor({ state: 'live', place: 'archive' }), ['active']);
  assert.deepEqual(movesFor({ state: 'live', place: 'active' }), ['archive']);
});

test('never Archive or Backlog for something running or going out', () => {
  for (const busy of [{ going: true }, { deploying: true }, { busy: true }, { state: 'going_out' }]) {
    assert.deepEqual(movesFor({ state: 'open', place: 'active', ...busy }), []);
  }
});

test('a closed feature stays in the Archive; the server checks the state without a place', () => {
  assert.deepEqual(movesFor({ state: 'closed', place: 'archive' }), []);
  assert.match(whyNotMove({ state: 'closed' }, 'active') ?? '', /Archive/);
  assert.equal(whyNotMove({ state: 'open' }, 'backlog'), null);
  assert.match(whyNotMove({ state: 'going_out' }, 'archive') ?? '', /going out/);
});

test('place, label and stored choice', () => {
  assert.equal(overrideFor('archive'), 'archived');
  assert.equal(overrideFor('backlog'), 'backlog');
  assert.equal(parsePlace('archived'), null);
  assert.equal(parsePlace('archive'), 'archive');
  assert.equal(moveLabel('active'), 'Move to Active');
});
