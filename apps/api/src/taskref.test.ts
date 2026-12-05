import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TASK_ID_KEYS, cleanCodeInput, codePreview, formatRef, idRef, parseTaskRef, rememberRef, forgetRefs, resolveTaskArg, resolveTaskArgs, taskCodeProblem, type RefLookup } from './taskref.js';
import { formatTitle } from './notify.js';
import { codeSwitchNote } from './codeswitch.js';

test('refs parse in every spoken or typed form', () => {
  for (const s of ['OP-12', 'op12', 'op 12', 'OP-012', 'Op-12', ' op - 12 ', 'o p 12']) assert.deepEqual(parseTaskRef(s), { kind: 'ref', code: 'OP', number: 12 }, s);
  assert.deepEqual(parseTaskRef('PFM-1'), { kind: 'ref', code: 'PFM', number: 1 });
  assert.deepEqual(parseTaskRef('12'), { kind: 'id', id: 12 });
  assert.deepEqual(parseTaskRef('#12'), { kind: 'id', id: 12 });
  assert.deepEqual(parseTaskRef(663), { kind: 'id', id: 663 });
  for (const s of ['', 'nope', 'OP-', '0', 'X-1', 'TOOLONGCODE-1', 12.5]) assert.equal(parseTaskRef(s), null, String(s));
});

const tasks = [
  { id: 663, code: 'OP', n: 625 },
  { id: 12, code: 'OP', n: 12 },
  { id: 700, code: 'PFM', n: 12 }, // another project with number 12
  { id: 625, code: 'PD', n: 20 },
];
const lookup: RefLookup = {
  byRef: async (code, n) => tasks.filter((t) => t.code === code && t.n === n).map((t) => ({ id: t.id, ref: formatRef(t.code, t.n) })),
  byNumber: async (n) => tasks.filter((t) => t.n === n).map((t) => ({ id: t.id, ref: formatRef(t.code, t.n) })),
  byId: async (id) => { const t = tasks.find((x) => x.id === id); return t ? { id: t.id, ref: formatRef(t.code, t.n) } : null; },
};

test('a ref resolves to the global id, a number stays the global id', async () => {
  assert.deepEqual(await resolveTaskArg('OP-625', lookup), { ok: true, id: 663 });
  assert.deepEqual(await resolveTaskArg('op 625', lookup), { ok: true, id: 663 });
  assert.deepEqual(await resolveTaskArg(663, lookup), { ok: true, id: 663 });
  assert.deepEqual(await resolveTaskArg('PFM-12', lookup), { ok: true, id: 700 });
  const none = await resolveTaskArg('OP-9999', lookup);
  assert.ok(!none.ok && /no task OP-9999/.test(none.message));
  const junk = await resolveTaskArg('hello', lookup);
  assert.ok(!junk.ok && /OP-12/.test(junk.message));
});

test('the old VIB code does not resolve (no alias)', async () => {
  const r = await resolveTaskArg('VIB-625', lookup);
  assert.ok(!r.ok && /no task VIB-625/.test(r.message));
});

test('a bare number in a string that two projects share asks which one, naming them', async () => {
  const r = await resolveTaskArg('12', lookup);
  assert.ok(!r.ok);
  assert.match(r.message, /OP-12/);
  assert.match(r.message, /PFM-12/);
  // The same value as a JSON number is the global id, never guessed.
  assert.deepEqual(await resolveTaskArg(12, lookup), { ok: true, id: 12 });
  // A bare number that is one task (the same task by id and by number) is that task.
  assert.deepEqual(await resolveTaskArg('663', lookup), { ok: true, id: 663 });
});

test('tool arguments: refs in task keys become ids, other fields are left alone', async () => {
  const r = await resolveTaskArgs({ task_id: 'OP-625', title: 'OP-625 is a title', after: ['PFM-12', 12], depends_on: [{ task_id: 'op 12', criterion: 'after_live' }], project: 'PFM-12' }, lookup);
  assert.ok(r.ok);
  assert.deepEqual(r.args, { task_id: 663, title: 'OP-625 is a title', after: [700, 12], depends_on: [{ task_id: 12, criterion: 'after_live' }], project: 'PFM-12' });
  const bad = await resolveTaskArgs({ task_id: 'ZZ-1' }, lookup);
  assert.ok(!bad.ok && /ZZ-1/.test(bad.message));
  assert.ok(TASK_ID_KEYS.includes('task_id'));
});

test('ids with a known ref are said as the ref, others as a deleted task', () => {
  forgetRefs();
  assert.equal(idRef(663), 'a deleted task');
  rememberRef(663, 'OP-625');
  assert.equal(idRef(663), 'OP-625');
  forgetRefs();
});

test('notification titles lead with the ref, never #n when the ref is known', () => {
  assert.equal(formatTitle({ project: 'OpenPocket', taskId: 663, ref: 'OP-625' }, 'Preview ready'), 'OP-625 OpenPocket: Preview ready');
  assert.equal(formatTitle({ project: 'OpenPocket', taskId: 663 }, 'Preview ready'), 'OpenPocket — Preview ready');
  assert.equal(formatTitle({ project: 'OpenPocket' }, 'Backlog'), 'OpenPocket — Backlog');
});

test('task code field: cleaning, problems and the live preview', () => {
  assert.equal(cleanCodeInput('o-p 2!'), 'OP2');
  assert.equal(taskCodeProblem('OP'), null);
  assert.equal(taskCodeProblem('PFM2'), null);
  assert.equal(taskCodeProblem('MYPROJECT'), 'A task code is 2 to 8 letters or digits and starts with a letter, like OP.');
  assert.ok(taskCodeProblem('O'));
  assert.ok(taskCodeProblem('1AB'));
  assert.equal(codePreview('op'), 'OP-1, OP-2...');
  assert.equal(codePreview(''), 'CODE-1, CODE-2...');
});

test('the code switch says what happened and that no alias is kept', () => {
  assert.match(codeSwitchNote(625), /VIB to OP/);
  assert.match(codeSwitchNote(625), /no alias/);
});
