import test from 'node:test';
import assert from 'node:assert/strict';
import { isTransientApiError, retryDelayMs, shouldRetryRun, transientReason, MAX_TRANSIENT_RETRIES } from './transient.js';

{
  test('recognises overloaded and 5xx errors', () => {
    assert.equal(isTransientApiError('API Error: 529 Overloaded'), true);
    assert.equal(isTransientApiError('API Error: 500 Internal server error'), true);
    assert.equal(isTransientApiError('{"type":"overloaded_error"}'), true);
    assert.equal(isTransientApiError('read ECONNRESET'), true);
  });
  test('does not treat code problems as transient', () => {
    assert.equal(isTransientApiError('npm test failed: 3 tests', 'Error: cannot find module'), false);
    assert.equal(isTransientApiError(undefined, null), false);
  });
  test('names the reason', () => {
    assert.equal(transientReason('x API Error: 529 Overloaded\nmore'), 'API Error: 529 Overloaded');
  });
  test('backs off and stops after the limit', () => {
    assert.equal(retryDelayMs(1), 60_000);
    assert.equal(retryDelayMs(2), 300_000);
    assert.equal(retryDelayMs(MAX_TRANSIENT_RETRIES + 1), null);
  });
  test('retries only failed runs that pushed nothing', () => {
    const base = { outcome: 'failure', pushed: false, text: ['API Error: 529 Overloaded'] };
    assert.equal(shouldRetryRun(base, 0), true);
    assert.equal(shouldRetryRun(base, 2), false);
    assert.equal(shouldRetryRun({ ...base, pushed: true }, 0), false);
    assert.equal(shouldRetryRun({ ...base, outcome: 'cancelled' }, 0), false);
    assert.equal(shouldRetryRun({ ...base, outcome: 'success' }, 0), false);
  });
}
