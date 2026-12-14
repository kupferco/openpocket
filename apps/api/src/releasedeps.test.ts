import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { recordEvent, type EventStore, type IntakeDeps } from './eventintake.js';
import { handlers, type EventActions } from './eventhandlers.js';
import { shouldHaveStarted, waitsOn, type Dep, type Waiter } from './deps.js';
import { checkAll } from './deployafter.js';
import type { TaskEvent } from './events.js';

// A tiny world with the same rules as the service: a waiting task starts (one claim) only when all its waits are Live.
interface T extends Waiter { id: number; state: string; prodState: string | null }
const live = (id: number): T => ({ id, state: 'merged', prodState: 'live', dependsOn: [] });
const dep = (taskId: number): Dep => ({ taskId, criterion: 'after_live' });

function world(tasks: T[]) {
  const by = (id: number) => tasks.find((t) => t.id === id);
  const started: number[] = [];
  const log: string[] = [];
  const release = async (liveId: number): Promise<number> => {
    let n = 0;
    for (const t of tasks.filter((x) => x.state === 'awaiting' && waitsOn(x, liveId))) {
      const ok = t.deployAfter ? checkAll(t.deployAfter.ids, t.deployAfter.ids.map((i) => ({ id: i, state: by(i)!.state, prodState: by(i)!.prodState, statusKey: '' }))).kind === 'met' : shouldHaveStarted(t, by);
      if (!ok || t.state !== 'awaiting') continue;
      t.state = 'queued'; // the single-statement claim
      started.push(t.id); n++;
    }
    return n;
  };
  const actions = { chainTaskLive: async (id: number) => `released ${await release(id)}`, task: async () => null, awaitingProd: async () => [], refresh: async () => undefined, reconcileProd: async () => undefined } as unknown as EventActions;
  const rows: boolean[] = [];
  const store: EventStore = { insert: async () => { rows.push(false); return { id: rows.length - 1, dup: false }; }, markHandled: async () => undefined };
  const deps: IntakeDeps<EventActions> = { store, handlers, actions, resolveTask: async () => null };
  const goLive = (id: number, source: TaskEvent['source']) => {
    const t = by(id)!; t.state = 'merged'; t.prodState = 'live';
    log.push(`${source}:${id}`);
    return recordEvent({ type: 'task.live', source, at: '2026-11-20T10:00:00Z', repo: { owner: 'o', name: 'a' }, taskId: id }, deps);
  };
  return { started, log, goLive, by };
}
const base = (): T[] => [
  { id: 153, state: 'merged', prodState: 'deploying', dependsOn: [] },
  { id: 156, state: 'awaiting', prodState: null, dependsOn: [dep(153)] },
  { id: 157, state: 'awaiting', prodState: null, dependsOn: [dep(153)] },
  { id: 338, state: 'awaiting', prodState: null, dependsOn: [], deployAfter: { ids: [153] } },
  { id: 383, state: 'awaiting', prodState: null, dependsOn: [], deployAfter: { ids: [153, 338] } },
];

// Every path that makes a task Live is the same event; each one releases the dependents.
for (const source of ['openpocket', 'github-webhook', 'sweep', 'workflow-callback'] as const) {
  test(`going Live by ${source} releases Awaiting dependents and "after" deploys`, async () => {
    const w = world(base());
    const r = await w.goLive(153, source);
    assert.equal(r.result, 'released 3');
    assert.deepEqual(w.started.sort(), [156, 157, 338]);
    assert.equal(w.by(383)!.state, 'awaiting', '#383 also waits for #338, which is not Live');
  });
}

test('a task with two dependencies starts only when both are Live', async () => {
  const w = world([{ id: 1, state: 'merged', prodState: 'deploying', dependsOn: [] }, { id: 2, state: 'merged', prodState: 'deploying', dependsOn: [] }, { id: 3, state: 'awaiting', prodState: null, dependsOn: [dep(1), dep(2)] }]);
  assert.equal((await w.goLive(1, 'openpocket')).result, 'released 0');
  assert.deepEqual(w.started, []);
  assert.equal((await w.goLive(2, 'openpocket')).result, 'released 1');
  assert.deepEqual(w.started, [3]);
});

test('Live reported twice starts nothing twice', async () => {
  const w = world(base());
  await w.goLive(153, 'openpocket');
  const again = await w.goLive(153, 'github-webhook');
  assert.equal(again.result, 'released 0');
  assert.deepEqual(w.started.sort(), [156, 157, 338]);
});

test('the sweep net: all waits Live but still Awaiting is a miss; "ready" waits and open waits are not', () => {
  const by = (id: number) => (id === 1 || id === 2 ? live(id) : { state: 'pr_open', prodState: null });
  assert.equal(shouldHaveStarted({ dependsOn: [dep(1), dep(2)] }, by), true);
  assert.equal(shouldHaveStarted({ dependsOn: [dep(1), dep(9)] }, by), false);
  assert.equal(shouldHaveStarted({ dependsOn: [dep(1), { taskId: 2, criterion: 'after_ready' }] }, by), false);
  assert.equal(shouldHaveStarted({ dependsOn: [], deployAfter: { ids: [1, 2] } }, by), true);
  assert.equal(shouldHaveStarted({ dependsOn: [], sendAfter: { ids: [1, 9] } }, by), false);
  assert.equal(shouldHaveStarted({ dependsOn: [] }, by), false);
});

test('every place that sets prod Live also announces it', () => {
  const src = readFileSync(new URL('./service.ts', import.meta.url), 'utf8');
  assert.match(src, /if \(next === 'live'\) await announceLive\(project, task\.id\)/);
  assert.match(src, /if \(nowMerged && noPipeline\) await announceLive/);
  // no other writer of prodState: 'live' besides the no-pipeline merge
  assert.equal((src.match(/prodState: 'live'/g) ?? []).length, 1);
});
