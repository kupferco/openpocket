import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_LIMITS, RateWindow, checkBrief, checkProdDeploy, checkProject, checkRun, checkStart, cleanOverride, monthOf, monthlyHint, resolveLimits, type Counts,
} from './userlimits.js';

const zero: Counts = { projects: 0, runningRuns: 0, tasksPerDay: 0, tasksToday: 0, backlog: 0, openTasks: 0, prodDeploysLastHour: 0, monthlyTasks: 0 } as unknown as Counts;
const L = DEFAULT_LIMITS;

describe('defaults and overrides (config, not constants)', () => {
  it('has the specified defaults', () => {
    assert.deepEqual([L.projects, L.concurrentRuns, L.tasksPerDay, L.backlog, L.prodDeploysPerHour, L.mcpPerMinute, L.progressPerTask, L.progressKeepDays, L.monthlyTasks], [5, 2, 30, 50, 6, 60, 500, 14, 100]);
  });
  it('instance then user override, ignoring junk', () => {
    const l = resolveLimits({ projects: 8, bogus: 1, backlog: 0 }, { projects: 12, monthlyTasks: 250 });
    assert.equal(l.projects, 12);
    assert.equal(l.monthlyTasks, 250);
    assert.equal(l.backlog, 50);
    assert.deepEqual(cleanOverride({ projects: -1, tasksPerDay: 1.5, mcpPerMinute: '9' }), {});
  });
});

describe('each limit says plain words', () => {
  it('projects', () => {
    assert.equal(checkProject({ ...zero, projects: 4 }, L), null);
    assert.match(checkProject({ ...zero, projects: 5 }, L)!, /limit of 5 projects/);
  });
  it('concurrent runs', () => {
    assert.equal(checkRun({ ...zero, runningRuns: 1 }, L), null);
    assert.match(checkRun({ ...zero, runningRuns: 2 }, L)!, /limit is 2 at a time/);
    assert.equal(checkStart({ ...zero, runningRuns: 2 }, L, { backlog: false })!.name, 'concurrent_runs');
    assert.equal(checkStart({ ...zero, runningRuns: 2 }, L, { backlog: true }), null);
  });
  it('tasks per day', () => assert.equal(checkStart({ ...zero, tasksToday: 30 }, L, { backlog: false })!.name, 'tasks_per_day'));
  it('backlog', () => {
    assert.equal(checkStart({ ...zero, backlog: 49 }, L, { backlog: true }), null);
    assert.equal(checkStart({ ...zero, backlog: 50 }, L, { backlog: true })!.name, 'backlog');
  });
  it('open tasks', () => assert.match(checkStart({ ...zero, openTasks: 20 }, L, { backlog: false })!.message, /20 open tasks/));
  it('prod deploys per hour', () => {
    assert.equal(checkProdDeploy({ ...zero, prodDeploysLastHour: 5 }, L), null);
    assert.match(checkProdDeploy({ ...zero, prodDeploysLastHour: 6 }, L)!, /Nothing was deployed/);
  });
  it('brief length', () => {
    assert.equal(checkBrief('x'.repeat(20000), L), null);
    assert.match(checkBrief('x'.repeat(20001), L)!, /Nothing was started/);
  });
  it('MCP requests per minute, sliding window', () => {
    const w = new RateWindow();
    for (let i = 0; i < 60; i++) assert.equal(w.take(1, 60, 1000 + i), null);
    assert.ok((w.take(1, 60, 2000) ?? 0) > 0);
    assert.equal(w.take(2, 60, 2000), null); // other users unaffected
    assert.equal(w.take(1, 60, 1000 + 61_000), null); // window moved on
  });
});

describe('monthly free cap', () => {
  it('blocks at the cap, with the API-key words, and a raised cap lets it through', () => {
    const hit = checkStart({ ...zero, monthlyTasks: 100 }, L, { backlog: false })!;
    assert.equal(hit.name, 'monthly_cap');
    assert.match(hit.message, /Claude API key/);
    assert.equal(checkStart({ ...zero, monthlyTasks: 100 }, resolveLimits(null, { monthlyTasks: 150 }), { backlog: false }), null);
  });
  it('hints from 80%, not before and not at the cap', () => {
    assert.equal(monthlyHint(79, L), null);
    assert.match(monthlyHint(80, L)!, /optional/);
    assert.equal(monthlyHint(100, L), null);
  });
  it('rolls over: the count is per month key', () => {
    assert.equal(monthOf(new Date('2026-11-30T23:59:59Z')), '2026-11');
    assert.equal(monthOf(new Date('2026-12-01T00:00:00Z')), '2026-12');
    assert.equal(checkStart({ ...zero, monthlyTasks: 0 }, L, { backlog: false }), null);
  });
});

describe('single mode has no cap', () => {
  it('the database side skips every check outside multi mode', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync(new URL('./userlimitsdb.ts', import.meta.url), 'utf8');
    for (const fn of ['enforceProject', 'enforceStart', 'runBlocked', 'enforceProdDeploy', 'mcpBlocked', 'monthlyStatus'])
      assert.match(src.slice(src.indexOf(`function ${fn}`), src.indexOf(`function ${fn}`) + 160), /if \(!limited\(\)\)/, fn);
  });
});
