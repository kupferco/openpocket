import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checksLinkOf, checksRunOf, statusLink, type RunLike, type StatusLinkContext } from './statuslink.js';

const run = (o: Partial<RunLike>): RunLike => ({ name: 'OpenPocket #1: x', path: '.github/workflows/deploy.yml', status: 'completed', conclusion: 'success', url: 'https://github.com/o/r/actions/runs/1', createdAt: '2026-12-11T10:00:00Z', ...o });
const PR = 'https://github.com/o/r/pull/9';

test('checks run: a newer skipped Cleanup run is never the checks link, the older checks run is', () => {
  const checks = run({ url: 'https://github.com/o/r/actions/runs/10', createdAt: '2026-12-11T10:00:00Z' });
  const cleanup = run({ name: 'Cleanup · OpenPocket #1: x', path: '.github/workflows/deploy.yml', conclusion: 'skipped', url: 'https://github.com/o/r/actions/runs/11', createdAt: '2026-12-11T10:05:00Z' });
  assert.equal(checksRunOf([cleanup, checks])?.url, checks.url);
  assert.equal(checksLinkOf([checks, cleanup], PR), checks.url);
});
test('checks run: a cleanup that did not skip, a preview-cleanup workflow and other skipped runs are ignored', () => {
  const real = run({ url: 'u-real', createdAt: '2026-12-11T09:00:00Z' });
  const runs = [
    run({ name: 'Cleanup · x', conclusion: 'success', url: 'u-clean', createdAt: '2026-12-11T10:00:00Z' }),
    run({ path: '.github/workflows/preview-cleanup.yml', url: 'u-pc', createdAt: '2026-12-11T10:01:00Z' }),
    run({ conclusion: 'skipped', url: 'u-skip', createdAt: '2026-12-11T10:02:00Z' }),
    real,
  ];
  assert.equal(checksRunOf(runs)?.url, 'u-real');
});
test('checks run: the newest checks run wins; none falls back to the PR Checks tab', () => {
  assert.equal(checksRunOf([run({ url: 'old', createdAt: '2026-12-11T09:00:00Z' }), run({ url: 'new', status: 'in_progress', conclusion: null, createdAt: '2026-12-11T10:00:00Z' })])?.url, 'new');
  assert.equal(checksLinkOf([], PR), `${PR}/checks`);
  assert.equal(checksLinkOf([run({ conclusion: 'skipped' })], `${PR}/`), `${PR}/checks`);
  assert.equal(checksLinkOf([], null), null);
});

const ctx: StatusLinkContext = {
  checksUrl: 'https://github.com/o/r/actions/runs/10', deployUrl: 'https://github.com/o/r/actions/runs/20',
  tasks: {
    'OP-765': { href: '/?task=OP-765', runUrl: 'https://github.com/o/r/actions/runs/765', prUrl: `${PR}` },
    'OP-751': { href: '/?task=OP-751', runUrl: '/run-log?task=OP-751&job=2', prUrl: null },
    'OP-754': { href: '/?task=OP-754', runUrl: null, prUrl: null },
    'OP-760': { href: '/?task=OP-760', runUrl: null, prUrl: PR },
  },
};
test('status link: one function for every status', () => {
  assert.equal(statusLink({ kind: 'checks' }, ctx), ctx.checksUrl);
  assert.equal(statusLink({ kind: 'checks', ref: 'OP-765' }, ctx), 'https://github.com/o/r/actions/runs/765');
  assert.equal(statusLink({ kind: 'checks', ref: 'OP-760' }, ctx), `${PR}/checks`);
  assert.equal(statusLink({ kind: 'coding', ref: 'OP-751' }, ctx), '/run-log?task=OP-751&job=2');
  assert.equal(statusLink({ kind: 'coding', ref: 'OP-754' }, ctx), '/?task=OP-754');
  assert.equal(statusLink({ kind: 'deploy' }, ctx), ctx.deployUrl);
  assert.equal(statusLink({ kind: 'task', ref: 'OP-754' }, ctx), '/?task=OP-754');
});
test('status link: plain text when nothing is known', () => {
  assert.equal(statusLink(undefined, ctx), null);
  assert.equal(statusLink({ kind: 'none' }, ctx), null);
  assert.equal(statusLink({ kind: 'task', ref: 'OP-1' }, ctx), null);
  assert.equal(statusLink({ kind: 'deploy' }, { ...ctx, deployUrl: null }), null);
});
