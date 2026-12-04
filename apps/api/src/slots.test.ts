import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  chooseSlotEvictions, checkSlotSettings, installCommandFor, needsInstall, parseWarmDeclaration, parseWarmReport, pickTaskSlot, slotSettings, warmState,
  DEFAULT_SLOT_SETTINGS, FRESH_MS, type ManagedSlot,
} from './slots.js';
// @ts-expect-error the agent is plain JavaScript in one file
import * as agent from '../../agent/openpocket-agent.mjs';

const NOW = 1_000_000_000_000;
const DAY = 86_400_000;
const GB = 1024 ** 3;
const slot = (o: Partial<ManagedSlot>): ManagedSlot => ({ kind: 'task', project: 'a/app', id: '1', busy: false, usedAt: NOW - 1000, bytes: GB, ...o });

describe('defaults and settings', () => {
  it('2 slots per project, 20 GB, 7 days idle', () => assert.deepEqual(DEFAULT_SLOT_SETTINGS, { perProject: 2, diskGb: 20, idleDays: 7 }));
  it('a missing or invalid value falls back to the default', () => {
    assert.deepEqual(slotSettings(null), DEFAULT_SLOT_SETTINGS);
    assert.deepEqual(slotSettings({ perProject: 0, diskGb: 'x', idleDays: 1000 }), DEFAULT_SLOT_SETTINGS);
    assert.deepEqual(slotSettings({ perProject: 3, diskGb: 50, idleDays: 14 }), { perProject: 3, diskGb: 50, idleDays: 14 });
  });
  it('an edit says what is wrong', () => {
    assert.equal(checkSlotSettings({ perProject: 3, diskGb: 40, idleDays: 7 }), null);
    assert.match(checkSlotSettings({ perProject: 0 })!, /slots/);
    assert.match(checkSlotSettings({ diskGb: 1.5 })!, /GB/);
    assert.match(checkSlotSettings({ idleDays: 0 })!, /days/);
  });
});

describe('warm state', () => {
  const r = { slots: 1, usedAt: NOW - 1000, depsOk: true, bytes: 1 };
  it('fresh: a slot used within a day with current dependencies', () => assert.equal(warmState(r, NOW), 'fresh'));
  it('stale: a slot exists but is old or its dependencies do not match', () => {
    assert.equal(warmState({ ...r, usedAt: NOW - FRESH_MS - 1 }, NOW), 'stale');
    assert.equal(warmState({ ...r, depsOk: false }, NOW), 'stale');
  });
  it('cold: nothing reported', () => {
    assert.equal(warmState(undefined, NOW), 'cold');
    assert.equal(warmState({ ...r, slots: 0 }, NOW), 'cold');
  });
  it('the report from the agent is parsed, and junk is dropped', () => {
    assert.deepEqual(parseWarmReport({ 'a/app': { slots: 2, usedAt: 5, depsOk: true, bytes: 10 }, 'bad name': { slots: 1 }, 'b/c': 'x' }), { 'a/app': { slots: 2, usedAt: 5, depsOk: true, bytes: 10 } });
    assert.deepEqual(parseWarmReport(null), {});
    assert.deepEqual(parseWarmReport([1]), {});
  });
});

describe('one eviction order for task and preview slots', () => {
  const s = DEFAULT_SLOT_SETTINGS;
  it('removes ended, then idle slots; never a busy one', () => {
    const out = chooseSlotEvictions([slot({ id: '1', ended: true }), slot({ id: '2', usedAt: NOW - 8 * DAY }), slot({ id: '3', usedAt: NOW - 9 * DAY, busy: true }), slot({ id: '4' })], s, NOW);
    assert.deepEqual(out.map((e) => [e.id, e.why]), [['1', 'ended'], ['2', 'idle']]);
  });
  it('drops the least recently used task slot over the project limit', () => {
    const out = chooseSlotEvictions([slot({ id: '1', usedAt: NOW - 3000 }), slot({ id: '2', usedAt: NOW - 1000 }), slot({ id: '3', usedAt: NOW - 2000 })], s, NOW);
    assert.deepEqual(out.map((e) => [e.id, e.why]), [['1', 'over_project_limit']]);
  });
  it('one disk budget for both kinds: least recently used goes until it fits', () => {
    const slots = [slot({ id: '1', bytes: 9 * GB, usedAt: NOW - 3000, project: 'a/x' }), slot({ kind: 'preview', id: '7', project: 'a/y', bytes: 9 * GB, usedAt: NOW - 2000 }), slot({ id: '2', bytes: 9 * GB, usedAt: NOW - 1000, project: 'a/z' })];
    const out = chooseSlotEvictions(slots, s, NOW);
    assert.deepEqual(out.map((e) => [e.kind, e.id, e.why]), [['task', '1', 'disk']]);
    assert.equal(chooseSlotEvictions(slots, { ...s, diskGb: 10 }, NOW).length, 2);
  });
  it('a busy slot is never evicted, even over budget', () => assert.deepEqual(chooseSlotEvictions([slot({ bytes: 50 * GB, busy: true })], s, NOW), []));
});

describe('taking a task slot', () => {
  it('the slot the task used last, else the least recently used free one, else a new one', () => {
    const slots = [{ n: 1, taskId: 5, busy: false, usedAt: 300 }, { n: 2, taskId: 6, busy: false, usedAt: 100 }];
    assert.deepEqual(pickTaskSlot(slots, 5), { n: 1, reuse: true });
    assert.deepEqual(pickTaskSlot(slots, 9), { n: 2, reuse: true });
    assert.deepEqual(pickTaskSlot(slots.map((x) => ({ ...x, busy: true })), 9), { n: 3, reuse: false });
    assert.deepEqual(pickTaskSlot([], 9), { n: 1, reuse: false });
  });
});

describe('dependencies for any stack', () => {
  it('reads the optional warm block, ignoring what is unsafe', () => {
    const d = parseWarmDeclaration({ warm: { install: 'uv sync', keyFiles: ['uv.lock', '../etc/passwd', '/abs', 'a/*'], keepPaths: ['.venv/', 'x\ny'] } });
    assert.deepEqual(d, { install: 'uv sync', keyFiles: ['uv.lock'], keepPaths: ['.venv'] });
    assert.deepEqual(parseWarmDeclaration(null), { install: null, keyFiles: [], keepPaths: [] });
    assert.equal(parseWarmDeclaration({ warm: { install: 'a\nb' } }).install, null);
  });
  it('npm, pnpm and yarn are automatic, anything else only when declared', () => {
    const none = parseWarmDeclaration(null);
    assert.equal(installCommandFor(none, 'package-lock.json'), 'npm ci --no-audit --no-fund');
    assert.equal(installCommandFor(none, 'pnpm-lock.yaml'), 'pnpm install --frozen-lockfile');
    assert.equal(installCommandFor(none, 'yarn.lock'), 'yarn install --frozen-lockfile');
    assert.equal(installCommandFor(none, 'uv.lock'), null);
    assert.equal(installCommandFor(none, null), null);
    assert.equal(installCommandFor(parseWarmDeclaration({ warm: { install: 'go mod download' } }), null), 'go mod download');
  });
  it('installs again only when the hash changed', () => {
    assert.equal(needsInstall(null, 'a'), true);
    assert.equal(needsInstall('a', 'a'), false);
    assert.equal(needsInstall('a', 'b'), true);
    assert.equal(needsInstall('a', null), false);
  });
});

// The agent is one file and cannot import these rules, so it carries copies. They must answer the same.
describe('the agent and the server apply the same rules', () => {
  it('settings, slot choice, eviction and the warm block', () => {
    for (const raw of [null, { perProject: 3 }, { diskGb: 0 }, { idleDays: 90, perProject: 16, diskGb: 2000 }]) assert.deepEqual(agent.slotSettings(raw), slotSettings(raw));
    const slots = [{ n: 1, taskId: 5, busy: false, usedAt: 300 }, { n: 2, taskId: 6, busy: true, usedAt: 100 }, { n: 3, taskId: null, busy: false, usedAt: 50 }];
    for (const t of [5, 6, 9]) assert.deepEqual(agent.pickTaskSlot(slots, t), pickTaskSlot(slots, t));
    const managed = [slot({ id: '1', ended: true }), slot({ id: '2', usedAt: NOW - 8 * DAY }), slot({ id: '3', bytes: 30 * GB }), slot({ id: '4' }), slot({ id: '5', usedAt: NOW - 2 }), slot({ kind: 'preview', id: '9', busy: true, bytes: 5 * GB })];
    for (const s of [DEFAULT_SLOT_SETTINGS, { perProject: 1, diskGb: 5, idleDays: 1 }]) assert.deepEqual(agent.chooseSlotEvictions(managed, s, NOW), chooseSlotEvictions(managed, s, NOW));
    for (const j of [null, { warm: { install: 'uv sync', keyFiles: ['uv.lock', '../x', 'a/*'], keepPaths: ['.venv/'] } }, { warm: [] }]) assert.deepEqual(agent.parseWarmDeclaration(j), parseWarmDeclaration(j));
    for (const l of [null, 'package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'Cargo.lock']) assert.equal(agent.installCommandFor(parseWarmDeclaration(null), l), installCommandFor(parseWarmDeclaration(null), l));
  });
});
