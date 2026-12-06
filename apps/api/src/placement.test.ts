import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { defaultToPlacement, effectiveMachine, machineStatus, machineWaitText, place, projectDefault, presetList, WAKE_WAIT_MS, type Machine, type PlaceInput } from './placement.js';

const NOW = 1_000_000_000;
const gh: Machine = { id: 1, name: 'GitHub Actions', kind: 'github_actions', disabled: false, capacity: 99, allowedProjects: [], lastSeenAt: null, running: 0 };
const mac = (o: Partial<Machine> = {}): Machine => ({ id: 2, name: 'Mac mini', kind: 'local_agent', disabled: false, capacity: 2, allowedProjects: [7], lastSeenAt: NOW - 5000, running: 0, ...o });
const base = (o: Partial<PlaceInput>): PlaceInput => ({ machines: [gh, mac()], projectId: 7, preset: 'cheapest_first', list: null, asleep: 'wait_then_fall', waitingSince: null, now: NOW, ...o });
const id = (p: ReturnType<typeof place>) => (p.kind === 'machine' ? p.machine.id : p.kind);

describe('machineStatus', () => {
  it('derives from heartbeat, capacity and the disabled flag', () => {
    assert.equal(machineStatus(mac(), NOW), 'online');
    assert.equal(machineStatus(mac({ running: 2 }), NOW), 'busy');
    assert.equal(machineStatus(mac({ lastSeenAt: NOW - 90_000 }), NOW), 'asleep');
    assert.equal(machineStatus(mac({ lastSeenAt: NOW - 3_600_000 }), NOW), 'offline');
    assert.equal(machineStatus(mac({ lastSeenAt: null }), NOW), 'offline');
    assert.equal(machineStatus(mac({ disabled: true }), NOW), 'disabled');
    assert.equal(machineStatus(gh, NOW), 'online');
  });
});

describe('place', () => {
  it('Always GitHub never picks a local machine', () => assert.equal(id(place(base({ preset: 'always_github' }))), 1));
  it('Cheapest first takes the free machine', () => assert.equal(id(place(base({}))), 2));
  it('a busy machine falls through to GitHub', () => assert.equal(id(place(base({ machines: [gh, mac({ running: 2 })] }))), 1));
  it('a disabled machine is skipped', () => assert.equal(id(place(base({ machines: [gh, mac({ disabled: true })] }))), 1));
  it('a machine not allowed for the project is skipped, an empty list means none', () => {
    assert.equal(id(place(base({ machines: [gh, mac({ allowedProjects: [9] })] }))), 1);
    assert.equal(id(place(base({ machines: [gh, mac({ allowedProjects: [] })], list: [2] }))), 'none');
  });
  it('an asleep machine makes the task wait for up to a minute, then falls through', () => {
    const asleep = [gh, mac({ lastSeenAt: NOW - 120_000 })];
    const first = place(base({ machines: asleep }));
    assert.equal(first.kind, 'wait');
    assert.equal((first as { reason: string }).reason, 'Waiting for Mac mini to wake up');
    assert.equal(id(place(base({ machines: asleep, waitingSince: NOW - 30_000 }))), 'wait');
    assert.equal(id(place(base({ machines: asleep, waitingSince: NOW - WAKE_WAIT_MS - 1 }))), 1);
  });
  it('"wait for it" waits as long as it takes; "fall through" never waits', () => {
    const asleep = [gh, mac({ lastSeenAt: NOW - 120_000 })];
    assert.equal(id(place(base({ machines: asleep, asleep: 'wait', waitingSince: NOW - 9e6 }))), 'wait');
    assert.equal(id(place(base({ machines: asleep, asleep: 'fall_through' }))), 1);
  });
  it('a machine already tried is excluded (lost lease goes to the next)', () => assert.equal(id(place(base({ exclude: [2] }))), 1));
  it('nothing available says why', () => {
    const p = place(base({ machines: [mac({ running: 2 })], list: [2] }));
    assert.equal(p.kind, 'none');
  });
  it('a hand-edited list wins over the preset', () => assert.equal(id(place(base({ preset: 'always_github', list: [2, 1] }))), 2));
});

describe('presetList', () => {
  const busy = mac({ running: 2 });
  it('cheapest: machines then GitHub', () => assert.deepEqual(presetList('cheapest_first', [gh, mac()], 7, NOW), [2, 1]));
  it('fastest: GitHub before a busy machine', () => assert.deepEqual(presetList('fastest_finish', [gh, busy], 7, NOW), [1, 2]));
  it('fastest: a free machine first', () => assert.deepEqual(presetList('fastest_finish', [gh, mac()], 7, NOW), [2, 1]));
  it('always GitHub is only GitHub', () => assert.deepEqual(presetList('always_github', [gh, mac()], 7, NOW), [1]));
});

describe('warm slots', () => {
  const a = mac({ id: 2, name: 'A' }), b = mac({ id: 3, name: 'B', warm: 'fresh' });
  it('fastest finish ranks a machine with a fresh slot first', () => {
    assert.equal(id(place(base({ machines: [gh, a, b], preset: 'fastest_finish' }))), 3);
    assert.deepEqual(presetList('fastest_finish', [gh, a, b], 7, NOW), [3, 2, 1]);
  });
  it('a stale or cold slot does not change the order, and a busy fresh machine does not jump the queue', () => {
    assert.deepEqual(presetList('fastest_finish', [gh, a, mac({ id: 3, warm: 'stale' })], 7, NOW), [2, 3, 1]);
    assert.deepEqual(presetList('fastest_finish', [gh, a, mac({ id: 3, warm: 'fresh', running: 2 })], 7, NOW), [2, 1, 3]);
  });
  it('cheapest first keeps its list order', () => assert.deepEqual(presetList('cheapest_first', [gh, a, b], 7, NOW), [2, 3, 1]));
});

describe('project default machine (OP #774)', () => {
  const def = (o: Partial<Parameters<typeof projectDefault>[0]> = {}) => projectDefault({ preset: 'cheapest_first', list: null, machines: [gh, mac()], projectId: 7, now: NOW, ...o });
  it('is the first own machine the preset would try, else GitHub', () => {
    assert.deepEqual(def(), { machineId: 2, key: 'machine:2', fallback: true });
    assert.deepEqual(def({ preset: 'always_github' }), { machineId: null, key: 'github', fallback: true });
    assert.equal(def({ machines: [gh, mac({ allowedProjects: [] })] }).key, 'github');
    assert.deepEqual(def({ list: [2] }), { machineId: 2, key: 'machine:2', fallback: false });
  });
  it('maps the choice onto the existing preset and list', () => {
    assert.deepEqual(defaultToPlacement(null, true, 1), { preset: 'always_github' });
    assert.deepEqual(defaultToPlacement(2, true, 1), { preset: 'cheapest_first', list: [2, 1] });
    assert.deepEqual(defaultToPlacement(2, false, 1), { preset: 'cheapest_first', list: [2] });
    // what it writes reads back as the same default
    const p = defaultToPlacement(2, false, 1);
    assert.deepEqual(def({ preset: p.preset!, list: p.list ?? null }), { machineId: 2, key: 'machine:2', fallback: false });
  });
  it('a feature with no choice of its own shows the project default; its own choice wins and changes nothing else', () => {
    const d = def();
    assert.deepEqual(effectiveMachine(null, d), { key: 'machine:2', inherited: true });
    assert.deepEqual(effectiveMachine(undefined, d), { key: 'machine:2', inherited: true });
    assert.deepEqual(effectiveMachine('github', d), { key: 'github', inherited: false });
    // a new feature (no own choice) follows a changed default
    assert.equal(effectiveMachine(null, def({ preset: 'always_github' })).key, 'github');
  });
  it('new features are created without a machine of their own, so they inherit', () => {
    const src = readFileSync(new URL('./repos/releases.ts', import.meta.url), 'utf8');
    assert.doesNotMatch(src.slice(src.indexOf('export async function createRelease'), src.indexOf('export async function createRelease') + 900), /runs_machine/);
  });
  it('says so when the machine of a run is offline, asleep or disabled', () => {
    assert.equal(machineWaitText('Demo Mac', 'offline'), 'Waiting: Demo Mac offline');
    assert.equal(machineWaitText('Demo Mac', 'asleep'), 'Waiting: Demo Mac asleep');
    assert.equal(machineWaitText('Demo Mac', 'online'), null);
    assert.equal(machineWaitText('Demo Mac', 'busy'), null);
  });
});
