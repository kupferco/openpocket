import './testrefs.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { memoryPathAllowed, memoryPaths, memoryViolation, memoryInfo, memorySources, refreshDue, memoryNotes, memoryRules, MEMORY_MARKER, MEMORY_FILE, MEMORY_PROMPT_LINES } from './projectmemory.js';
import { handleGithubDelivery, type AppHookActions, type AppHookStore } from './githubwebhook.js';

const NOW = new Date('2026-12-06T12:00:00Z');
const text = '# Map\n- API: apps/api (source: apps/api/src/index.ts)\n- Web (source: apps/web/src/App.tsx)\n- Docs (source: docs/)\n- Rules (source: CLAUDE.md)\n- Agent (source: apps/agent/openpocket-agent.mjs)\n';

test('a memory task may write only the memory file and folder', () => {
  assert.ok(memoryPathAllowed('.openpocket/memory.md'));
  assert.ok(memoryPathAllowed('.openpocket/memory/api.md'));
  assert.ok(memoryPathAllowed('./.openpocket/memory/api.md'));
  for (const p of ['.openpocket/project.json', '.openpocket/memory/', '.openpocket/memory/../project.json', '/.openpocket/memory.md', 'src/a.ts', '.openpocket/memory.mdx', 'docs/memory.md']) assert.equal(memoryPathAllowed(p), false, p);
  assert.deepEqual(memoryPaths(['.openpocket/memory.md', 'a.ts', 'b.ts']), ['a.ts', 'b.ts']);
  assert.equal(memoryViolation(['.openpocket/memory.md']), null);
  assert.match(memoryViolation(['a.ts'])!, /^Memory task changed app files: a\.ts\./);
});

test('size and age', () => {
  const i = memoryInfo(text, '2026-12-01T12:00:00Z', NOW);
  assert.equal(i.exists, true);
  assert.equal(i.ageDays, 5);
  assert.equal(i.overBudget, false);
  assert.equal(memoryInfo('x'.repeat(17_000), null, NOW).overBudget, true);
  assert.deepEqual(memoryInfo(null, null, NOW), { exists: false, bytes: 0, tokens: 0, overBudget: false, ageDays: null, sources: [] });
  assert.deepEqual(memorySources(text), ['apps/api/src/index.ts', 'apps/web/src/App.tsx', 'docs/', 'CLAUDE.md', 'apps/agent/openpocket-agent.mjs']);
});

const base = { open: false, lastRefreshAt: null, now: NOW, info: memoryInfo(text, '2026-11-01T00:00:00Z', NOW) };

test('when main moving asks for a refresh', () => {
  assert.equal(refreshDue({ ...base, changed: ['.openpocket/memory.md'] }).due, false, 'the memory itself');
  assert.equal(refreshDue({ ...base, changed: ['x.ts'], info: memoryInfo(null, null, NOW) }).due, true, 'no memory yet');
  assert.equal(refreshDue({ ...base, changed: ['x.ts'] }).due, false, 'unrelated file');
  assert.equal(refreshDue({ ...base, changed: ['package.json'] }).due, true);
  assert.equal(refreshDue({ ...base, changed: ['.openpocket/project.json'] }).due, true);
  assert.equal(refreshDue({ ...base, changed: ['apps/api/src/index.ts'] }).due, true, '1 of 5 sources is 20 percent');
  assert.equal(refreshDue({ ...base, changed: ['docs/guides/a.md'] }).due, true, 'a folder source');
  assert.equal(refreshDue({ ...base, changed: ['package.json'], open: true }).due, false);
  assert.equal(refreshDue({ ...base, changed: ['package.json'], lastRefreshAt: '2026-12-06T00:00:00Z' }).due, false, 'once a day');
  assert.equal(refreshDue({ ...base, changed: ['package.json'], lastRefreshAt: '2026-12-04T00:00:00Z' }).due, true);
});

test('notes and the refresh brief', () => {
  assert.deepEqual(memoryNotes(['done\nOpenPocket-Memory: the API is in apps/api\nOpenPocket-Todo: x', 'OpenPocket-Memory: the API is in apps/api', null]), ['the API is in apps/api']);
  const r = memoryRules('package.json changed', ['a note']);
  assert.ok(r.split('\n').includes(MEMORY_MARKER));
  assert.match(r, /a note/);
  assert.match(r, new RegExp(MEMORY_FILE.replace('.', '\\.')));
});

test('both workflows and the agent carry the guard and the prompt lines', () => {
  const yml = readFileSync(new URL('../../../.github/workflows/openpocket.yml', import.meta.url), 'utf8');
  const agent = readFileSync(new URL('../../agent/openpocket-agent.mjs', import.meta.url), 'utf8');
  for (const w of [yml, readFileSync(new URL('./onboard.ts', import.meta.url), 'utf8')]) {
    assert.ok(w.includes('name: Memory task changed app files'));
    assert.ok(w.includes('Memory task changed app files: $LIST'));
    assert.ok(w.indexOf('name: Memory task changed app files') < w.indexOf('name: Push the branch'));
    assert.ok(w.includes('steps.memory.outputs.error'));
    assert.ok(w.includes('Read .openpocket/memory.md first if it exists'));
  }
  assert.ok(agent.includes('Read .openpocket/memory.md first if it exists'));
  assert.ok(MEMORY_PROMPT_LINES[0]!.startsWith('Read .openpocket/memory.md first'));
});

test('a pull request merged into the default branch asks the memory check; one into a feature branch does not', async () => {
  const calls: number[] = [];
  const actions = { async record() { return { result: 'recorded' }; }, async refresh() {}, async linkCopilotPr() {}, async copilotQuota() {}, async accountNotice() {}, async poke() {}, async mainMerged(_o: string, _r: string, n: number) { calls.push(n); return 'x'; } } as unknown as AppHookActions;
  const store = { async claimDelivery() { return true; }, async releaseDelivery() {}, async projectByRepo() { return { id: 1, orgId: 1, userId: 1 }; }, async taskByPr() { return null; } } as unknown as AppHookStore;
  const pr = (base: string, merged: boolean) => ({ action: 'closed', installation: { id: 1 }, repository: { full_name: 'a/b', default_branch: 'main' }, pull_request: { number: 9, merged, base: { ref: base }, head: { ref: 'feat/x', sha: 'abc' }, updated_at: 't' } });
  const deps = { store, actions, multi: true, now: () => 't' };
  await handleGithubDelivery('pull_request', 'm1', pr('main', true), deps);
  await handleGithubDelivery('pull_request', 'm2', pr('release/1-x', true), deps);
  await handleGithubDelivery('pull_request', 'm3', pr('main', false), deps);
  assert.deepEqual(calls, [9]);
});

test('memory text never carries the old product name, and the refresh brief says so', async () => {
  const { memoryLegacyNames, memoryRules } = await import('./projectmemory.js');
  const old = ['Vi', 'ber'].join('');
  assert.deepEqual(memoryLegacyNames([{ path: 'a.md', text: `${old} names` }, { path: 'b.md', text: 'OpenPocket' }]), ['a.md']);
  assert.match(memoryRules('x', []), /old name/);
});
