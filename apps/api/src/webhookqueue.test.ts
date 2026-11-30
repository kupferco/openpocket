import test from 'node:test';
import assert from 'node:assert/strict';
import { drain, runnable, serialDrainer, MAX_ATTEMPTS, CLAIM_TIMEOUT_MS, type QueueStore, type QueuedDelivery } from './webhookqueue.js';

// In-memory store with the same rules as the Postgres one (webhookqueuewire.ts).
function memStore(): QueueStore & { rows: QueuedDelivery[]; results: Map<number, string> } {
  const rows: QueuedDelivery[] = [];
  const results = new Map<number, string>();
  return {
    rows, results,
    async save(d) {
      const same = d.delivery ? rows.find((r) => r.delivery === d.delivery) : undefined;
      if (same) {
        if (same.status !== 'failed') return { id: 0, duplicate: true };
        Object.assign(same, { status: 'queued', attempts: 0, nextAt: null, claimedAt: null });
        return { id: same.id, duplicate: false };
      }
      rows.push({ id: rows.length + 1, ...d, status: 'queued', attempts: 0, nextAt: null, claimedAt: null });
      return { id: rows.length, duplicate: false };
    },
    async open() { return rows.filter((r) => ['queued', 'processing', 'retry'].includes(r.status)).map((r) => ({ ...r })); },
    async claim(id, now, stale) {
      const r = rows.find((x) => x.id === id)!;
      if (r.status === 'queued' || r.status === 'retry' || (r.status === 'processing' && r.claimedAt! <= stale)) { r.status = 'processing'; r.claimedAt = now; return true; }
      return false;
    },
    async done(id, result) { rows.find((x) => x.id === id)!.status = 'done'; results.set(id, result); },
    async retry(id, attempts, _e, nextAt) { Object.assign(rows.find((x) => x.id === id)!, { status: 'retry', attempts, nextAt, claimedAt: null }); },
    async fail(id, attempts) { Object.assign(rows.find((x) => x.id === id)!, { status: 'failed', attempts }); },
  };
}
const d = (delivery: string, repo = 'a/b', event = 'pull_request') => ({ event, delivery, repo, payload: {} });
const quiet = () => undefined;

test('the reply does not wait for processing: saving alone runs no handler', async () => {
  const s = memStore();
  let ran = 0;
  const saved = await s.save(d('1'));
  assert.deepEqual(saved, { id: 1, duplicate: false });
  assert.equal(ran, 0);
  await drain(s, async () => { ran++; return 'ok'; });
  assert.equal(ran, 1);
  assert.equal(s.results.get(1), 'ok');
});

test('deliveries of a repo run one at a time, in arrival order, even when the first is slow', async () => {
  const s = memStore();
  for (const id of ['1', '2', '3']) await s.save(d(id));
  const log: string[] = [];
  let active = 0;
  await drain(s, async (x) => {
    active++;
    assert.equal(active, 1);
    log.push(`start ${x.delivery}`);
    await new Promise((r) => setTimeout(r, x.delivery === '1' ? 30 : 1));
    log.push(`end ${x.delivery}`);
    active--;
    return 'ok';
  });
  assert.deepEqual(log, ['start 1', 'end 1', 'start 2', 'end 2', 'start 3', 'end 3']);
});

test('a redelivery with the same id is saved once and processed once', async () => {
  const s = memStore();
  await s.save(d('same'));
  assert.deepEqual(await s.save(d('same')), { id: 0, duplicate: true });
  let ran = 0;
  await drain(s, async () => { ran++; return 'ok'; });
  assert.deepEqual(await s.save(d('same')), { id: 0, duplicate: true }); // done ones stay duplicates
  await drain(s, async () => { ran++; return 'ok'; });
  assert.equal(ran, 1);
});

test('a delivery saved but never processed is picked up after a restart (also one abandoned mid-way)', async () => {
  const s = memStore();
  await s.save(d('queued-before-restart'));
  await s.save(d('half-done', 'c/d'));
  const t0 = 1_000_000;
  await s.claim(2, t0, 0); // an instance took it, then stopped
  assert.deepEqual(runnable(await s.open(), t0 + 1000).map((x) => x.delivery), ['queued-before-restart']);
  const seen: string[] = [];
  await drain(s, async (x) => { seen.push(x.delivery!); return 'ok'; }, () => t0 + CLAIM_TIMEOUT_MS + 1);
  assert.deepEqual(seen.sort(), ['half-done', 'queued-before-restart']);
  assert.ok(s.rows.every((r) => r.status === 'done'));
});

test('a failing handler is retried after a pause, holds back later deliveries of its repo, and is failed after the last attempt', async () => {
  const s = memStore();
  await s.save(d('bad'));
  await s.save(d('after', 'a/b'));
  await s.save(d('other-repo', 'x/y'));
  let clock = 0;
  const seen: string[] = [];
  const handler = async (x: QueuedDelivery) => { seen.push(x.delivery!); if (x.delivery === 'bad') throw new Error('boom'); return 'ok'; };
  await drain(s, handler, () => clock, quiet);
  assert.deepEqual(seen, ['bad', 'other-repo']); // 'after' waits for 'bad'
  assert.equal(s.rows[0]!.status, 'retry');
  assert.equal(s.rows[0]!.attempts, 1);
  await drain(s, handler, () => clock, quiet); // pause not over: nothing runs
  assert.equal(seen.length, 2);
  for (let i = 1; i < MAX_ATTEMPTS; i++) { clock += 10 * 60_000; await drain(s, handler, () => clock, quiet); }
  assert.equal(s.rows[0]!.status, 'failed');
  assert.equal(s.rows[0]!.attempts, MAX_ATTEMPTS);
  assert.equal(s.rows[1]!.status, 'done'); // released once the failed one gave up
  assert.deepEqual(seen.filter((x) => x === 'bad').length, MAX_ATTEMPTS);
});

test('a failed delivery redelivered by hand is queued again', async () => {
  const s = memStore();
  await s.save(d('x'));
  await drain(s, async () => { throw new Error('no'); }, () => 0, quiet);
  for (let i = 1; i < MAX_ATTEMPTS; i++) await drain(s, async () => { throw new Error('no'); }, () => i * 10 * 60_000, quiet);
  assert.equal(s.rows[0]!.status, 'failed');
  assert.deepEqual(await s.save(d('x')), { id: 1, duplicate: false });
  assert.equal(s.rows[0]!.status, 'queued');
});

test('serialDrainer never runs two drains at once and looks again when asked meanwhile', async () => {
  let active = 0; let runs = 0;
  const go = serialDrainer(async () => { active++; assert.equal(active, 1); runs++; await new Promise((r) => setTimeout(r, 10)); active--; return 0; });
  await Promise.all([go(), go(), go()]);
  assert.equal(runs, 2);
});
