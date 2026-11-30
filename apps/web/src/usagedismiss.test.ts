import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bannerLevel, dismissToken, isDismissed } from './usagedismiss';

const money = (level: 'ok' | 'warn80' | 'over') => ({ usedUsd: 1, limitUsd: 2, percent: 50, level });

test('banner level: warn, pause kind, nothing', () => {
  assert.equal(bannerLevel(null), null);
  assert.equal(bannerLevel({ pause: null, money: money('ok') }), null);
  assert.equal(bannerLevel({ pause: null, money: money('warn80') }), 'warn80');
  assert.equal(bannerLevel({ pause: { kind: 'actions', text: '', hint: '' }, money: money('ok') }), 'pause:actions');
});

test('a dismissed warning stays hidden, but the pause at 100% shows again', () => {
  const stored = dismissToken('warn80', '2026-11');
  assert.equal(isDismissed(stored, 'warn80', '2026-11'), true);
  assert.equal(isDismissed(stored, 'pause:monthly', '2026-11'), false);
});

test('a dismissal does not carry into the next month, and nothing shown is never dismissed', () => {
  const stored = dismissToken('pause:actions', '2026-11');
  assert.equal(isDismissed(stored, 'pause:actions', '2026-12'), false);
  assert.equal(isDismissed(stored, null, '2026-11'), false);
  assert.equal(isDismissed(null, 'warn80', '2026-11'), false);
});
