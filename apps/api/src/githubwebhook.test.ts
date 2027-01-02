import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import express from 'express';
import { handleGithubDelivery, type AppHookActions, type AppHookStore, type HookDeps } from './githubwebhook.js';
import type { TaskEvent } from './events.js';

function memory() {
  const seen = new Set<string>();
  const installs = new Map<number, { userId: number; orgId: number | null; account: string; suspended: boolean }>();
  const connections = new Map<number, string>([[1, 'active'], [2, 'active']]);
  const github = new Map<number, number>([[501, 1], [502, 2]]);
  // projects: installation + repo -> project (users 1 and 2 each have their own)
  const projects = [
    { id: 10, inst: 11, repo: 'acme/shop', orgId: 100, userId: 1 },
    { id: 20, inst: 22, repo: 'beta/site', orgId: 200, userId: 2 },
  ];
  installs.set(11, { userId: 1, orgId: 100, account: 'acme', suspended: false });
  installs.set(22, { userId: 2, orgId: 200, account: 'beta', suspended: false });
  const store: AppHookStore = {
    async claimDelivery(id) { if (seen.has(id)) return false; seen.add(id); return true; },
    async releaseDelivery(id) { seen.delete(id); },
    async findInstallation(id) { const i = installs.get(id); return i ? { installationId: id, userId: i.userId, orgId: i.orgId } : null; },
    async userByGithubId(g) { return github.get(g) ?? null; },
    async orgOf(u) { return 1000 + u; },
    async upsertInstallation(i) { installs.set(i.installationId, { userId: i.userId, orgId: i.orgId, account: i.accountLogin, suspended: i.suspended }); },
    async setSuspended(id, s) { installs.get(id)!.suspended = s; },
    async deleteInstallation(id) { installs.delete(id); },
    async revokeConnection(u) { const was = connections.get(u) === 'active'; connections.set(u, 'revoked'); return was; },
    async projectByRepo(inst, o, n) { const p = projects.find((x) => x.inst === inst && x.repo.toLowerCase() === `${o}/${n}`.toLowerCase()); return p ? { id: p.id, orgId: p.orgId, userId: p.userId } : null; },
    async projectByRepoOnly(o, n) { const p = projects.find((x) => x.repo.toLowerCase() === `${o}/${n}`.toLowerCase()); return p ? { id: p.id, orgId: p.orgId, userId: p.userId } : null; },
    async taskByPr(pid, pr) { return pid === 10 && pr === 7 ? 70 : null; },
    async taskByIssue(pid, n) { return pid === 10 && n === 12 ? 70 : null; },
  };
  const log = { events: [] as TaskEvent[], refreshed: [] as number[], linked: [] as { id: number; branch: string; draft: boolean }[], quota: [] as number[], notes: [] as { userId: number; title: string; body: string }[], pokes: 0 };
  const actions: AppHookActions = {
    async record(ev) { log.events.push(ev); return { result: `recorded ${ev.type}` }; },
    async refresh(id) { log.refreshed.push(id); },
    async linkCopilotPr(id, p) { log.linked.push({ id, branch: p.branch, draft: p.draft }); },
    async copilotQuota(id) { log.quota.push(id); },
    async accountNotice(userId, title, body) { log.notes.push({ userId, title, body }); },
    async poke() { await new Promise((r) => setTimeout(r, 5)); log.pokes += 1; },
  };
  const deps: HookDeps = { store, actions, multi: true, now: () => '2026-01-01T00:00:00Z' };
  return { deps, log, installs, connections };
}

const pr = (inst: number, repo: string) => ({ action: 'opened', installation: { id: inst }, repository: { full_name: repo, default_branch: 'main' }, pull_request: { number: 7, head: { ref: 'feat/x', sha: 'abc' }, updated_at: 't' } });

test('a duplicate delivery runs once', async () => {
  const m = memory();
  const a = await handleGithubDelivery('pull_request', 'd1', pr(11, 'acme/shop'), m.deps);
  const b = await handleGithubDelivery('pull_request', 'd1', pr(11, 'acme/shop'), m.deps);
  assert.equal(a.status, 200);
  assert.equal(b.result, 'duplicate');
  assert.equal(m.log.events.length, 1);
});

test('a failing handler frees the delivery so the redelivery runs again', async () => {
  const m = memory();
  let fail = true;
  const real = m.deps.actions.record;
  m.deps.actions.record = async (ev) => { if (fail) throw new Error('boom'); return real(ev); };
  await assert.rejects(handleGithubDelivery('pull_request', 'd2', pr(11, 'acme/shop'), m.deps));
  fail = false;
  assert.equal((await handleGithubDelivery('pull_request', 'd2', pr(11, 'acme/shop'), m.deps)).status, 200);
  assert.equal(m.log.events.length, 1);
});

test('pull_request, check_suite and workflow_run reach the intake for a project of the installation', async () => {
  const m = memory();
  await handleGithubDelivery('pull_request', 'a', pr(11, 'acme/shop'), m.deps);
  await handleGithubDelivery('check_suite', 'b', { installation: { id: 11 }, repository: { full_name: 'acme/shop', default_branch: 'main' }, check_suite: { head_branch: 'feat/x', head_sha: 's', status: 'completed', conclusion: 'success' } }, m.deps);
  await handleGithubDelivery('workflow_run', 'c', { installation: { id: 11 }, repository: { full_name: 'acme/shop', default_branch: 'main' }, workflow_run: { id: 5, head_branch: 'feat/x', head_sha: 's', status: 'queued', path: '.github/workflows/deploy.yml' } }, m.deps);
  assert.deepEqual(m.log.events.map((e) => e.type), ['pr.changed', 'checks.changed', 'checks.changed']);
  assert.ok(m.log.pokes >= 3);
});

test("a PR event only reaches the project of its own installation", async () => {
  const m = memory();
  // Installation 22 (user 2) claims a repo that is user 1's project.
  const r = await handleGithubDelivery('pull_request', 'x', pr(22, 'acme/shop'), m.deps);
  assert.match(r.result, /not a project/);
  await assert.rejects(handleGithubDelivery('pull_request', 'y', { ...pr(11, 'acme/shop'), installation: undefined }, m.deps), /no installation/);
  assert.equal(m.log.events.length, 0);
});

test('multi mode: a repo-hook delivery without installation reaches the intake', async () => {
  const m = memory();
  m.deps.viaRepoHook = true;
  const r = await handleGithubDelivery('pull_request', 'rh1', { ...pr(11, 'acme/shop'), installation: undefined }, m.deps);
  assert.equal(r.status, 200);
  assert.equal(m.log.events.length, 1);
});

test('multi mode: a delivery without installation that is not from a repo hook fails loudly, and so does an unknown repo', async () => {
  const m = memory();
  await assert.rejects(handleGithubDelivery('pull_request', 'rh2', { ...pr(11, 'acme/shop'), installation: undefined }, m.deps), /no installation/);
  m.deps.viaRepoHook = true;
  await assert.rejects(handleGithubDelivery('pull_request', 'rh3', { ...pr(11, 'nobody/else'), installation: undefined }, m.deps), /not a project/);
  assert.equal(m.log.events.length, 0);
});

test('single mode keeps the old path: no installation needed', async () => {
  const m = memory();
  m.deps.multi = false;
  await handleGithubDelivery('pull_request', 'z', { ...pr(11, 'acme/shop'), installation: undefined }, m.deps);
  assert.equal(m.log.events.length, 1);
});

test('issue_comment on a task PR refreshes that task only', async () => {
  const m = memory();
  const body = (n: number) => ({ installation: { id: 11 }, repository: { full_name: 'acme/shop' }, issue: { number: n, pull_request: {} } });
  await handleGithubDelivery('issue_comment', 'c1', body(7), m.deps);
  assert.deepEqual(m.log.refreshed, [70]);
  assert.match((await handleGithubDelivery('issue_comment', 'c2', body(8), m.deps)).result, /no task/);
  assert.match((await handleGithubDelivery('issue_comment', 'c3', { installation: { id: 11 }, repository: { full_name: 'acme/shop' }, issue: { number: 7 } }, m.deps)).result, /ignored/);
});

test('installation created stores it under the sender and their org; suspend and unsuspend', async () => {
  const m = memory();
  await handleGithubDelivery('installation', 'i1', { action: 'created', installation: { id: 33, account: { login: 'solo' }, repository_selection: 'selected' }, sender: { id: 501 } }, m.deps);
  assert.deepEqual(m.installs.get(33), { userId: 1, orgId: 1001, account: 'solo', suspended: false });
  await handleGithubDelivery('installation', 'i2', { action: 'suspend', installation: { id: 33 } }, m.deps);
  assert.equal(m.installs.get(33)!.suspended, true);
  await handleGithubDelivery('installation', 'i3', { action: 'unsuspend', installation: { id: 33 } }, m.deps);
  assert.equal(m.installs.get(33)!.suspended, false);
  assert.match((await handleGithubDelivery('installation', 'i4', { action: 'created', installation: { id: 44, account: { login: 'x' } }, sender: { id: 999 } }, m.deps)).result, /unknown user/);
});

test('installation deleted revokes that user only and says "Reconnect GitHub"', async () => {
  const m = memory();
  await handleGithubDelivery('installation', 'd', { action: 'deleted', installation: { id: 11 } }, m.deps);
  assert.equal(m.installs.has(11), false);
  assert.equal(m.connections.get(1), 'revoked');
  assert.equal(m.connections.get(2), 'active');
  assert.deepEqual(m.log.notes.map((n) => [n.userId, n.title]), [[1, 'Reconnect GitHub']]);
});

test('github_app_authorization revoked revokes the sender and notifies once', async () => {
  const m = memory();
  await handleGithubDelivery('github_app_authorization', 'r1', { action: 'revoked', sender: { id: 502 } }, m.deps);
  assert.equal(m.connections.get(2), 'revoked');
  assert.equal(m.connections.get(1), 'active');
  await handleGithubDelivery('github_app_authorization', 'r2', { action: 'revoked', sender: { id: 502 } }, m.deps);
  assert.equal(m.log.notes.length, 1, 'already revoked: no second notice');
});

test('installation_repositories: a removed project repo warns its owner', async () => {
  const m = memory();
  const r = await handleGithubDelivery('installation_repositories', 'ir', { action: 'removed', installation: { id: 11, account: { login: 'acme' } }, repository_selection: 'selected', repositories_removed: [{ full_name: 'acme/shop' }, { full_name: 'acme/other' }] }, m.deps);
  assert.equal(r.result, '1 project repo(s) lost');
  assert.equal(m.log.notes[0]!.userId, 1);
});

test('unknown events are ignored', async () => {
  assert.equal((await handleGithubDelivery('star', 's', {}, memory().deps)).result, 'ignored');
});

// The route: signature check, before anything else.
test('the route refuses a bad signature and accepts a signed ping', async () => {
  process.env.GITHUB_WEBHOOK_SECRET = 'whsec';
  const { githubHook } = await import('./routes/githubhook.js');
  const { config } = await import('./config.js');
  config.githubWebhookSecret = 'whsec';
  const app = express();
  app.use('/hooks/github', express.raw({ type: '*/*' }), githubHook);
  const server = createServer(app).listen(0);
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/hooks/github`;
  try {
    const body = JSON.stringify({ zen: 'x' });
    const bad = await fetch(url, { method: 'POST', body, headers: { 'x-github-event': 'ping', 'x-hub-signature-256': 'sha256=00' } });
    assert.equal(bad.status, 401);
    const sig = `sha256=${createHmac('sha256', 'whsec').update(body).digest('hex')}`;
    const ok = await fetch(url, { method: 'POST', body, headers: { 'x-github-event': 'ping', 'x-hub-signature-256': sig } });
    assert.equal(ok.status, 200);
  } finally {
    server.close();
  }
});

const copilotPrPayload = (o: { user?: string; body?: string; draft?: boolean; inst?: number } = {}) => ({
  action: 'opened', installation: { id: o.inst ?? 11 }, repository: { full_name: 'acme/shop', default_branch: 'main' },
  pull_request: { number: 30, draft: o.draft ?? true, title: '[WIP] x', body: o.body ?? 'Fixes #12', user: { login: o.user ?? 'Copilot' }, head: { ref: 'copilot/add-footer', sha: 'c1' }, updated_at: 't' },
});

test("Copilot's draft PR is linked to the task named by its issue, then flows through the normal intake", async () => {
  const m = memory();
  await handleGithubDelivery('pull_request', 'cp1', copilotPrPayload(), m.deps);
  assert.deepEqual(m.log.linked, [{ id: 70, branch: 'copilot/add-footer', draft: true }]);
  assert.equal(m.log.events[0]!.branch, 'copilot/add-footer');
});

test('the hidden task marker links a PR too; a human PR, another installation or an unknown issue link nothing', async () => {
  const m = memory();
  await handleGithubDelivery('pull_request', 'cp2', copilotPrPayload({ body: 'no number <!-- openpocket-task:70 -->' }), m.deps);
  assert.equal(m.log.linked.length, 1);
  await handleGithubDelivery('pull_request', 'cp3', copilotPrPayload({ user: 'a-person' }), m.deps);
  await handleGithubDelivery('pull_request', 'cp4', copilotPrPayload({ body: 'Fixes #99' }), m.deps);
  await handleGithubDelivery('pull_request', 'cp5', copilotPrPayload({ inst: 22 }), m.deps);
  assert.equal(m.log.linked.length, 1);
});

test("a quota message from Copilot pauses its task; the same words from a person do not", async () => {
  const m = memory();
  const comment = (login: string, body: string, pr: boolean) => ({ installation: { id: 11 }, repository: { full_name: 'acme/shop' }, issue: { number: pr ? 7 : 12, ...(pr ? { pull_request: {} } : {}) }, comment: { user: { login }, body } });
  await handleGithubDelivery('issue_comment', 'q1', comment('Copilot', 'You have used all your premium requests this month.', true), m.deps);
  await handleGithubDelivery('issue_comment', 'q2', comment('copilot-swe-agent[bot]', 'Monthly quota reached', false), m.deps);
  await handleGithubDelivery('issue_comment', 'q3', comment('someone', 'we are over quota', true), m.deps);
  assert.deepEqual(m.log.quota, [70, 70]);
  assert.deepEqual(m.log.refreshed, [70], 'the person\'s comment is just read');
});

test('pull_request opened/closed asks for a preview database on open and each push (once per delivery), closed removes it', async () => {
  const m = memory();
  const calls: string[] = [];
  m.deps.actions.previewDb = async (a, j) => { calls.push(`${a} ${j.projectId} #${j.pr} ${j.gitBranch} task ${j.taskId}`); };
  await handleGithubDelivery('pull_request', 'p1', pr(11, 'acme/shop'), m.deps);
  await handleGithubDelivery('pull_request', 'p1', pr(11, 'acme/shop'), m.deps); // replay
  await handleGithubDelivery('pull_request', 'p2', { ...pr(11, 'acme/shop'), action: 'closed' }, m.deps);
  await handleGithubDelivery('pull_request', 'p3', { ...pr(11, 'acme/shop'), action: 'synchronize' }, m.deps);
  await handleGithubDelivery('pull_request', 'p4', pr(11, 'other/repo'), m.deps);
  assert.deepEqual(calls, ['open 10 #7 feat/x task 70', 'close 10 #7 feat/x task 70', 'open 10 #7 feat/x task 70']);
});

test('all the work of a delivery is done when it returns: nothing runs after the reply', async () => {
  const m = memory();
  const out = await handleGithubDelivery('pull_request', 'done1', pr(11, 'acme/shop'), m.deps);
  assert.equal(out.status, 200);
  // The state change and the job poke have both finished by the time the handler resolves (the route replies after this).
  assert.equal(m.log.events.length, 1);
  assert.equal(m.log.pokes, 1);
});

test('docs/github-app.md lists exactly the events the receiver handles', async () => {
  const { readFileSync } = await import('node:fs');
  const { HANDLED_EVENTS } = await import('./githubwebhook.js');
  const doc = readFileSync(new URL('../../../docs/github-app.md', import.meta.url), 'utf8');
  const line = doc.slice(doc.indexOf('Subscribed events'), doc.indexOf('## Secrets'));
  const listed = [...line.matchAll(/`([a-z_]+)`/g)].map((m) => m[1] ?? '').filter((n) => n && !['POST', 'githubwebhook'].includes(n));
  assert.deepEqual([...new Set(listed)].sort(), [...HANDLED_EVENTS].sort());
});
