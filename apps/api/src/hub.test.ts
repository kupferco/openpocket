import { test } from 'node:test';
import assert from 'node:assert/strict';
import { frame, listenerCount, publish, subscribe, type LiveMessage } from './hub.js';

test('subscribers get published messages until they unsubscribe', () => {
  const got: LiveMessage[] = [];
  const off = subscribe((m) => got.push(m));
  publish({ type: 'activity', projectId: 1, taskId: 2 });
  off();
  publish({ type: 'activity', projectId: 1, taskId: 3 });
  assert.deepEqual(got, [{ type: 'activity', projectId: 1, taskId: 2 }]);
  assert.equal(listenerCount(), 0);
});

test('a failing subscriber does not stop the others', () => {
  const got: LiveMessage[] = [];
  const offBad = subscribe(() => { throw new Error('boom'); });
  const offGood = subscribe((m) => got.push(m));
  const log = console.error;
  console.error = () => {};
  try {
    publish({ type: 'task', task: { id: 1 } });
  } finally {
    console.error = log;
    offBad();
    offGood();
  }
  assert.equal(got.length, 1);
});

test('frame is a named SSE event with one JSON data line', () => {
  const f = frame({ type: 'task', task: { id: 4, title: 'a\nb' } });
  assert.match(f, /^event: task\ndata: \{.*\}\n\n$/);
  assert.equal(f.split('\n').length, 4);
  assert.deepEqual(JSON.parse(f.split('\n')[1]!.slice(6)), { type: 'task', task: { id: 4, title: 'a\nb' } });
});
