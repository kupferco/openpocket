import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cannotGoLiveWith, checkGoesLive } from './goeslive.js';
import { taskStatus } from './status.js';

test('is live when the fix is live', () => {
    assert.equal(checkGoesLive(5, { id: 5, state: 'merged', prodState: 'live' }).kind, 'live');
});
test('waits while the fix is open or deploying', () => {
    assert.equal(checkGoesLive(5, { id: 5, state: 'pr_open' }).kind, 'waiting');
    assert.equal(checkGoesLive(5, { id: 5, state: 'merged', prodState: 'deploying' }).kind, 'waiting');
});
test('drops the link when the fix fails, is closed or archived', () => {
    assert.equal(checkGoesLive(5, { id: 5, state: 'merged', prodState: 'failed' }).kind, 'dropped');
    assert.equal(checkGoesLive(5, { id: 5, state: 'closed' }).kind, 'dropped');
    assert.equal(checkGoesLive(5, { id: 5, state: 'pr_open', archived: true }).kind, 'dropped');
    assert.equal(checkGoesLive(5, null).kind, 'dropped');
});
test('only links a failed prod deploy in the same project', () => {
    const t = { id: 1, state: 'merged', prodState: 'failed', projectId: 1 };
    assert.equal(cannotGoLiveWith(t, { id: 2, projectId: 1 }, 2), null);
    assert.match(cannotGoLiveWith(t, { id: 2, projectId: 2 }, 2) ?? '', /another project/);
    assert.match(cannotGoLiveWith({ ...t, prodState: 'live' }, { id: 2, projectId: 1 }, 2) ?? '', /failed/);
});
test('shows as Awaiting, not Needs action', () => {
    const s = taskStatus({ state: 'merged', prodState: 'failed', goesLiveWith: 5 } as never);
    assert.equal(s.key, 'awaiting');
    assert.equal(s.reason, 'Goes live with #5');
});
