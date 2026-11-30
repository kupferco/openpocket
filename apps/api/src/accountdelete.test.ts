import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import express from 'express';
import type { AccountStore } from './account.js';
import { assetLinks, deletionBlockers, runAccountDeletion, type DeleteDeps, type DeleteStore, type OrgMembership } from './accountdelete.js';
import { sign } from './crypto.js';
import { packSession } from './githubapp.js';
import { accountRoutes } from './routes/account.js';

// A small in-memory database: rows per table with user ids, org memberships, and a tombstone list.
function world() {
  const db = {
    users: new Map<number, { githubId: number; login: string; status: string }>([[1, { githubId: 501, login: 'alex', status: 'active' }], [2, { githubId: 502, login: 'sam', status: 'active' }], [3, { githubId: 503, login: 'kim', status: 'active' }]]),
    projects: [{ id: 1, userId: 1, orgId: 10, repo: 'alex/app' }, { id: 2, userId: 2, orgId: 20, repo: 'sam/site' }, { id: 3, userId: 1, orgId: 30, repo: 'team/shared' }],
    tasks: [{ id: 1, userId: 1 }, { id: 2, userId: 1 }, { id: 3, userId: 2 }],
    rounds: [{ id: 1, userId: 1 }, { id: 2, userId: 2 }],
    connections: [{ userId: 1, status: 'active' }, { userId: 2, status: 'active' }],
    members: [
      { orgId: 10, userId: 1, role: 'owner', status: 'active' },
      { orgId: 20, userId: 2, role: 'owner', status: 'active' },
      { orgId: 30, userId: 1, role: 'owner', status: 'active' }, { orgId: 30, userId: 3, role: 'owner', status: 'active' },
    ],
    orgs: new Map<number, string>([[10, 'alex-org'], [20, 'sam-org'], [30, 'team']]),
    tombstones: [] as string[],
    confirmations: [] as number[],
    revoked: [] as number[],
    stopped: [] as number[],
  };
  const crash = { at: null as string | null };
  const maybe = (step: string) => { if (crash.at === step) { crash.at = null; throw new Error(`crash at ${step}`); } };
  const del: DeleteStore = {
    async begin(u) { const x = db.users.get(u); if (!x) return null; x.status = 'deleting'; return { githubId: x.githubId, login: x.login }; },
    async tombstone(h) { if (!db.tombstones.includes(h)) db.tombstones.push(h); },
    async memberships(u): Promise<OrgMembership[]> {
      return db.members.filter((m) => m.userId === u && m.status === 'active').map((m) => {
        const others = db.members.filter((x) => x.orgId === m.orgId && x.userId !== u && x.status === 'active');
        return { orgId: m.orgId, name: db.orgs.get(m.orgId)!, role: m.role, otherMembers: others.length, otherOwners: others.filter((x) => x.role === 'owner').length };
      });
    },
    async stopWork(u) { maybe('stop'); db.stopped.push(u); },
    async confirmOnce(u) { if (!db.confirmations.includes(u)) db.confirmations.push(u); },
    async leaveOrg(u, o) { for (const m of db.members) if (m.orgId === o && m.userId === u) m.status = 'removed'; },
    async deleteOrg(o) { maybe('org'); db.projects = db.projects.filter((p) => p.orgId !== o); db.orgs.delete(o); db.members = db.members.filter((m) => m.orgId !== o); },
    async assets(u) { return db.projects.filter((p) => p.userId === u).map((p) => ({ repoOwner: p.repo.split('/')[0]!, repoName: p.repo.split('/')[1]!, vercelProjectId: null, neonProjectId: null })); },
    async deleteRows(u) {
      maybe('rows');
      db.rounds = db.rounds.filter((r) => r.userId !== u);
      db.projects = db.projects.filter((p) => p.userId !== u);
      db.tasks = db.tasks.filter((t) => t.userId !== u);
      db.connections = db.connections.filter((c) => c.userId !== u);
      db.members = db.members.filter((m) => m.userId !== u);
      db.users.delete(u);
    },
  };
  const account = {
    async connections(u: number) { return db.connections.filter((c) => c.userId === u).map((c, i) => ({ id: u * 10 + i, provider: 'github', status: c.status, createdAt: '2026-01-01T00:00:00Z', revokedAt: null })); },
    async activeConnectionIds(u: number) { return db.connections.filter((c) => c.userId === u && c.status === 'active').map((_c, i) => u * 10 + i); },
    async accessToken() { return 'tok'; },
    async revoke(u: number) { const c = db.connections.find((x) => x.userId === u && x.status === 'active'); if (!c) return false; c.status = 'revoked'; db.revoked.push(u); return true; },
    async hold() { return 0; },
    async revokeClientTokens() {},
    async audit() {},
    async profile(u: number) { const x = db.users.get(u); return x ? { login: x.login, name: null, email: null, engineDefault: null } : null; },
    async apiKey() { return { last4: null }; },
    async resume() { return 0; },
    async recentAudit() { return []; },
  } as unknown as AccountStore;
  const deps: DeleteDeps = { del, account, providerRevoke: async () => {}, hash: (g) => `h${g}` };
  return { db, crash, deps, del, account };
}

test('deletes a populated user: no rows remain but the tombstone, other users untouched', async () => {
  const w = world();
  await runAccountDeletion(2, w.deps);
  assert.equal(w.db.users.has(2), false);
  assert.deepEqual([w.db.projects, w.db.tasks, w.db.rounds, w.db.connections, w.db.members].map((t) => t.filter((r) => (r as { userId?: number }).userId === 2).length), [0, 0, 0, 0, 0]);
  assert.deepEqual(w.db.tombstones, ['h502'], 'only a hash of the GitHub id is kept');
  assert.equal(w.db.orgs.has(20), false, 'an org of one goes with its owner');
  assert.ok(w.db.users.has(1) && w.db.tasks.length === 2 && w.db.projects.some((p) => p.userId === 1));
  assert.deepEqual(w.db.confirmations, [2]);
});

test('a shared org stays: the user only leaves it, and their other org of one goes', async () => {
  const w = world();
  await runAccountDeletion(1, w.deps);
  assert.equal(w.db.orgs.has(30), true);
  assert.deepEqual(w.db.members.filter((m) => m.orgId === 30).map((m) => m.userId), [3]);
  assert.equal(w.db.orgs.has(10), false);
  assert.equal(w.db.users.has(3), true);
});

test('a crash midway resumes cleanly, at every step, with one confirmation and one tombstone', async () => {
  for (const at of ['stop', 'org', 'rows']) {
    const w = world();
    w.crash.at = at;
    await assert.rejects(runAccountDeletion(1, w.deps), new RegExp(`crash at ${at}`));
    assert.equal(w.db.users.get(1)?.status, 'deleting', 'sign-in is refused meanwhile');
    await runAccountDeletion(1, w.deps);
    assert.equal(w.db.users.has(1), false, at);
    assert.equal(w.db.tombstones.length, 1);
    assert.equal(w.db.confirmations.length, 1);
    assert.equal(w.db.tasks.filter((t) => t.userId === 1).length, 0);
    assert.equal((await runAccountDeletion(1, w.deps)).done, true, 'running again after it finished is a no-op');
  }
});

test('the last owner of an org that has other members is refused', async () => {
  const w = world();
  w.db.members.push({ orgId: 10, userId: 3, role: 'contributor', status: 'active' });
  assert.deepEqual(await deletionBlockers(w.del, 1), ['alex-org']);
  await assert.rejects(runAccountDeletion(1, w.deps), /last owner/);
  assert.equal(w.db.users.has(1), true);
  assert.equal(w.db.tasks.length, 3, 'nothing was deleted');
});

test('asset links name repos, Vercel projects and Neon databases without touching them', () => {
  const l = assetLinks([{ repoOwner: 'alex', repoName: 'app', vercelProjectId: 'prj_1', neonProjectId: 'floral-1' }]);
  assert.deepEqual(l.map((x) => x.kind), ['GitHub repo', 'Vercel project', 'Neon database']);
  assert.equal(l[0]!.url, 'https://github.com/alex/app');
});

test('the page: typed name and CSRF are required, the job is queued once, the session is cleared, links are listed', async () => {
  const w = world();
  const queued: number[] = [];
  const web = express();
  web.use(accountRoutes({ store: w.account, providerRevoke: async () => {}, del: w.del, enqueueDeletion: async (u) => { queued.push(u); } }));
  const server = createServer(web).listen(0);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const session = packSession(2);
  const cookie = `openpocket_gh_session=${encodeURIComponent(session)}`;
  const post = (body: Record<string, string>) => fetch(`${base}/account/delete`, { method: 'POST', headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body).toString() });
  try {
    assert.equal((await fetch(`${base}/account/delete`)).status, 401);
    const page = await fetch(`${base}/account/delete`, { headers: { cookie } });
    assert.equal(page.status, 200);
    assert.match(await page.text(), /github\.com\/sam\/site/);
    const csrf = sign(`ghcsrf:${session}`);
    assert.equal((await post({ csrf: 'bad', confirm: 'sam' })).status, 403);
    assert.equal((await post({ csrf, confirm: 'not-sam' })).status, 400);
    assert.deepEqual(queued, []);
    const ok = await post({ csrf, confirm: 'SAM' });
    assert.equal(ok.status, 202);
    assert.match(ok.headers.get('set-cookie') ?? '', /Max-Age=0/);
    assert.match(await ok.text(), /github\.com\/sam\/site/);
    assert.deepEqual(queued, [2]);
    // A blocked owner sees why and nothing is queued.
    w.db.members.push({ orgId: 20, userId: 3, role: 'contributor', status: 'active' });
    assert.equal((await post({ csrf, confirm: 'sam' })).status, 409);
    assert.deepEqual(queued, [2]);
  } finally {
    server.close();
  }
});
