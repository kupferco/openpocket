import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { GATES, isHeavy, autoDeployBlock, bulkBlock, isOpenState, isActiveState, inProdDeployState, canDeployAfterFrom } from './gates.js';
import { STATE_INFO, LIFECYCLE_STATES, checkMove } from './lifecycle.js';
import { isOpen, isActive, autoWait, type Peer } from './serial.js';
import { heavyDeployBlockers, inProdDeploy } from './deployafter.js';
import { bulkSkipReason } from './bulkdeploy.js';

const none = { kindAlso: [] as never[] };

test('heavy, auto-deploy and bulk follow the table', () => {
  assert.equal(isHeavy({ kind: 'database', ...none }), true);
  assert.equal(isHeavy({ kind: 'preview', kindAlso: ['workflow'] }), true);
  assert.equal(isHeavy({ kind: 'preview', ...none }), false);
  assert.equal(autoDeployBlock({ kind: 'review', ...none }), null);
  assert.notEqual(autoDeployBlock({ kind: 'planning', ...none }), null);
  assert.notEqual(autoDeployBlock({ kind: null, ...none }), null);
  assert.equal(autoDeployBlock({ kind: 'preview', kindAlso: ['database'] }), 'it is a database change and those always wait for you');
  assert.equal(bulkBlock({ kind: 'workflow', ...none }), 'needs you one by one (workflow change)');
  assert.equal(bulkBlock({ kind: 'review', ...none }), null);
});

test('changing the table changes the behaviour (no copy of the rule elsewhere)', () => {
  const heavy = GATES.heavyKinds as unknown as string[];
  heavy.push('review');
  try {
    assert.equal(isHeavy({ kind: 'review', ...none }), true);
    assert.notEqual(autoDeployBlock({ kind: 'review', ...none }), null);
    assert.equal(heavyDeployBlockers({ id: 1, kind: 'review', kindAlso: [] }, [{ id: 2, state: 'prod_queued', kind: 'review', kindAlso: [] }]).join(), '2');
  } finally { heavy.pop(); }
  assert.equal(isHeavy({ kind: 'review', ...none }), false);
});

test('open, active and deploying states come from the lifecycle table', () => {
  const peer = (state: string, prodState: string | null = null): Peer => ({ id: 1, state, prodState, kind: 'preview', kindAlso: [], exclusive: false });
  for (const s of LIFECYCLE_STATES) {
    assert.equal(isOpen(peer(s, s === 'merged' ? 'deploying' : null)), STATE_INFO[s].open, s);
    if (STATE_INFO[s].open) assert.equal(isActiveState(s), STATE_INFO[s].active);
  }
  assert.equal(isOpenState('merged', 'live'), false);
  assert.equal(isActive(peer('working')), true);
  assert.equal(isActive(peer('pr_open')), false);
  assert.equal(inProdDeploy(peer('merged', 'deploying')), true);
  assert.equal(inProdDeployState('merged', 'live'), false);
  assert.equal(inProdDeployState('prod_queued'), true);
  assert.equal(canDeployAfterFrom('on_staging'), true);
  assert.equal(canDeployAfterFrom('working'), false);
});

test('exclusive and heavy waits still work', () => {
  const w = autoWait({ id: 5, kind: 'database', kindAlso: [], exclusive: false }, [{ id: 4, state: 'working', kind: 'workflow', kindAlso: [], exclusive: false }]);
  assert.equal(w.deps.length, 1);
  assert.match(w.reason!, /run one at a time/);
});

test('bulk turns away what the table lists', () => {
  const c = { id: 1, title: 't', state: 'merged', runActive: false, kind: 'review', kindAlso: [], prNumber: 1, prOpen: true, checksFailed: [], checksPending: [] } as never;
  assert.equal(bulkSkipReason(c, false), 'already in production');
});

test('the budget gate hold is a move the lifecycle allows', () => {
  for (const from of ['queued', 'working', 'awaiting']) assert.equal(checkMove('change', from, GATES.budget.heldState, GATES.budget.event).ok, true, from);
});

// The no-hard-coding grep test: the rules live in gates.ts and lifecycle.ts, nowhere else.
test('no hard-coded gate rules outside the tables', () => {
  const dir = fileURLToPath(new URL('./', import.meta.url));
  const allowed = new Set(['gates.ts', 'lifecycle.ts', 'kind.ts', 'taskrules.ts', 'autopilot.ts', 'taskmachine.ts', 'plan.ts', 'kindpredict.ts']);
  const forbidden: [RegExp, string][] = [
    [/kind\s*===\s*'database'\s*\|\|\s*\w+\.?kind\s*===\s*'workflow'/, 'heavy check by kind name (use isHeavy)'],
    [/includes\('database'\)\s*\|\|[^\n]*includes\('workflow'\)/, 'heavy check by kind name (use isHeavy)'],
    [/\['queued', 'working', 'prod_queued', 'merged'\]/, 'active-state list (use isActiveState)'],
    [/\['closed', 'failed', 'no_changes', 'backlog'\]\.includes/, 'open-state list (use isOpenState)'],
    [/state === 'prod_queued' \|\| \(\w+\.state === 'merged'/, 'in-prod-deploy check (use inProdDeployState)'],
    [/const EXCLUSIVE_(?:FILE_LIMIT|WORDS)\s*=\s*(?:\d|\/)/, 'exclusive rule literal (use GATES.exclusive)'],
    [/\['pr_open', 'preview_ready', 'on_staging'\] as const/, 'deploy-after states (use GATES.deployAfterFrom)'],
  ];
  const bad: string[] = [];
  for (const f of readdirSync(dir).filter((n) => n.endsWith('.ts') && !n.endsWith('.test.ts') && !allowed.has(n))) {
    const text = readFileSync(dir + f, 'utf8');
    for (const [re, why] of forbidden) if (re.test(text)) bad.push(`${f}: ${why}`);
  }
  assert.deepEqual(bad, []);
});
