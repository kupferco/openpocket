import test from 'node:test';
import assert from 'node:assert/strict';
import { POLL_BUSY_MS, POLL_MS, isBusy, pollInterval, updatedAgo, upsertTask } from './live.ts';
import type { Task } from './api.ts';

const t = (o: Record<string, unknown>) => ({ state: 'pr_open', runActive: false, status: { key: 'ready' }, ...o }) as never;

test('a running task makes the board poll fast, an idle one slowly', () => {
  assert.equal(pollInterval(null), POLL_MS);
  assert.equal(pollInterval([t({})]), POLL_MS);
  assert.equal(pollInterval([t({}), t({ runActive: true })]), POLL_BUSY_MS);
  assert.equal(pollInterval([t({ state: 'queued' })]), POLL_BUSY_MS);
  assert.equal(pollInterval([t({ status: { key: 'checking' } })]), POLL_BUSY_MS);
  assert.ok(POLL_BUSY_MS <= 10_000);
});

test('isBusy is false once the run ended', () => {
  assert.equal(isBusy(t({ state: 'preview_ready' })), false);
});

test('"Updated" text stays honest', () => {
  assert.equal(updatedAgo(null, 0), 'Not updated yet');
  assert.equal(updatedAgo(0, 30_000), 'Updated 30s ago');
});

test('a pushed task replaces its row', () => {
  const list = [{ id: 1, state: 'queued', runsOn: 'Mac' }, { id: 2 }] as unknown as Task[];
  const out = upsertTask(list, { id: 1, state: 'working' } as unknown as Task);
  assert.equal(out[0]!.state, 'working');
  assert.equal((out[0] as { runsOn?: string }).runsOn, 'Mac');
});
