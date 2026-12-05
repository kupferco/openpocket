import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { refOf, taskLabel, missingTask, showRefs, rememberRef, forgetRefs, idRef, DELETED_TASK } from './taskref.js';
import { waitsLine, waitsOf } from './waits.js';
import { conflictWithNote } from './conflicts.js';
import { overlapNote } from './overlap.js';
import { formatTitle } from './notify.js';

test('refOf names a task by ref, with its title when asked, and a missing one as a deleted task', () => {
  forgetRefs();
  assert.equal(refOf({ id: 742, ref: 'OP-704' }), 'OP-704');
  assert.equal(refOf({ id: 742, ref: 'OP-704', title: 'Legacy features show their true stage' }, { title: true }), 'OP-704 "Legacy features show their true stage"');
  assert.equal(refOf(null), DELETED_TASK);
  assert.equal(refOf(undefined), 'a deleted task');
  assert.equal(taskLabel(99), 'a deleted task');
  assert.equal(idRef(99), 'a deleted task');
  assert.equal(missingTask(99), 'That task was deleted.');
  rememberRef(742, 'OP-704');
  assert.equal(taskLabel(742, 'Legacy'), 'OP-704 "Legacy"');
  assert.equal(missingTask(742), "There's no task OP-704.");
  forgetRefs();
});

test('sentences about other tasks carry refs, never the internal id', () => {
  forgetRefs();
  rememberRef(742, 'OP-704'); rememberRef(720, 'OP-682'); rememberRef(732, 'OP-690');
  assert.match(conflictWithNote(['a.ts'], [{ id: 732, files: ['a.ts'], state: 'merged' }])!, /^Conflicts with OP-690 \(merged\)/);
  rememberRef(716, 'OP-700');
  assert.equal(overlapNote(['a.ts'], [{ id: 716, files: ['a.ts'] }]), 'Touches files that OP-700 is also changing (a.ts).');
  const w = waitsOf({ state: 'awaiting', dependsOn: [{ taskId: 742, criterion: 'after_live' }], waitReason: 'Waits for #742 because of a rename.' }, (id) => id === 742 ? { id, number: 704, ref: 'OP-704', title: 'Legacy', state: 'merged', stage: 'Going live' } : null);
  assert.equal(waitsLine(w), 'Waits for OP-704 Legacy, going live');
  assert.equal(w!.reason, 'Waits for OP-704 because of a rename.');
  assert.equal(formatTitle({ project: 'P', taskId: 720 }, 'Ready'), 'OP-682 P: Ready');
  assert.equal(formatTitle({ project: 'P', taskId: 5 }, 'Ready'), 'P — Ready');
  assert.equal(showRefs('Conflicts with #732 (merged), in a.ts.'), 'Conflicts with OP-690 (merged), in a.ts.');
  assert.equal(showRefs('Touches files that tasks 742 and 720 are also changing (a.ts).'), 'Touches files that OP-704 and OP-682 are also changing (a.ts).');
  forgetRefs();
});

test('no sentence template prints a task by its internal id', () => {
  const bad = /\b[Tt]ask #\$\{|There's no task #|Waits for #\$\{|Conflicts with #\$\{|waits for #\$\{|`#\$\{(task|t|lock|cur|dep|h|o)\.(task)?[iI]d\}/;
  const hits: string[] = [];
  for (const f of readdirSync(new URL('.', import.meta.url))) {
    if (!f.endsWith('.ts') || f.endsWith('.test.ts')) continue;
    readFileSync(new URL(f, import.meta.url), 'utf8').split('\n').forEach((l, i) => { if (bad.test(l) && !/console\./.test(l) && !/- Task: /.test(l)) hits.push(`${f}:${i + 1}`); });
  }
  assert.deepEqual(hits, []);
});
