import test from 'node:test';
import assert from 'node:assert/strict';
import { doctorFailed, formatDoctor, runDoctor, type DoctorPorts } from './doctor.js';
import { stagingDomain } from './environments.js';

const project = { name: 'Shop', repo: 'me/shop', vercelProjectId: 'prj_1', vercelConnectionId: 1 };
const healthy = (): DoctorPorts => ({
  pingDb: async () => {},
  ownerCount: async () => 1,
  githubUser: async () => ({ login: 'me' }),
  githubRepoAccess: async () => ({ repo: true, secrets: true }),
  githubBranch: async () => ({ exists: true, protected: true }),
  vercelWhoami: async () => ({ name: 'me' }),
  vercelProject: async () => ({ productionBranch: 'production', domains: [{ name: stagingDomain('Shop'), gitBranch: 'main' }], envs: [{ key: 'DATABASE_URL', target: ['production'], gitBranch: null }] }),
  neonWhoami: async () => ({ name: 'me' }),
  ntfyTest: async () => {},
  projects: async () => [project],
});
const env: Record<string, string | undefined> = { CLAUDE_OAUTH_TOKEN: 'x', GITHUB_TOKEN: 'x' };
const opts = { mode: 'single' as const, env, ntfyConfigured: true, stagingDomain };
const run = (over: Partial<DoctorPorts> = {}, o = opts) => runDoctor({ ...healthy(), ...over }, o);
const find = (cs: Awaited<ReturnType<typeof run>>, id: string) => cs.find((c) => c.id === id)!;

test('a healthy setup passes with no warnings', async () => {
  const cs = await run();
  assert.equal(doctorFailed(cs), false);
  assert.ok(cs.every((c) => c.level === 'ok'), JSON.stringify(cs.filter((c) => c.level !== 'ok')));
  assert.match(formatDoctor(cs), /All good\./);
});

test('each fault fails with a plain fix', async () => {
  const cases: Array<[string, Partial<DoctorPorts>, string]> = [
    ['database', { pingDb: async () => { throw new Error('boom'); } }, 'DATABASE_URL'],
    ['owner', { ownerCount: async () => 0 }, 'ADMIN_PASSWORD'],
    ['github', { githubUser: async () => ({ status: 401 }) }, 'GITHUB_TOKEN'],
    ['repo:me/shop', { githubRepoAccess: async () => ({ repo: true, secrets: false }) }, 'Secrets'],
    ['repo:me/shop', { githubRepoAccess: async () => ({ repo: false, secrets: false }) }, 'me/shop'],
    ['ntfy', { ntfyTest: async () => { throw new Error('403'); } }, 'NTFY_TOPIC'],
    ['vercel', { vercelWhoami: async () => ({ status: 403 }) }, 'token'],
    ['neon', { neonWhoami: async () => ({ status: 401 }) }, 'API key'],
    ['env:me/shop', { vercelProject: async () => ({ productionBranch: 'main', domains: [], envs: [] }) }, 'three'],
    ['env:me/shop', { githubBranch: async () => ({ exists: false, protected: false }) }, 'three'],
    ['leak:me/shop', { vercelProject: async () => ({ productionBranch: 'production', domains: [{ name: stagingDomain('Shop'), gitBranch: 'main' }], envs: [{ key: 'DATABASE_URL', target: ['production', 'preview'], gitBranch: null }] }) }, 'Preview'],
  ];
  for (const [id, over, word] of cases) {
    const c = find(await run(over), id);
    assert.equal(c.level, 'fail', id);
    assert.match(c.fix ?? '', new RegExp(word), id);
  }
});

test('no engine fails; subscription token carries the personal-use notice', async () => {
  const none = find(await run({}, { ...opts, env: {} }), 'engine');
  assert.equal(none.level, 'fail');
  const sub = find(await run(), 'engine');
  assert.match(sub.detail, /personal use/);
});

test('missing protection and missing ntfy are warnings, not failures', async () => {
  const cs = await run({ githubBranch: async () => ({ exists: true, protected: false }) }, { ...opts, ntfyConfigured: false });
  assert.equal(find(cs, 'protect:me/shop').level, 'warn');
  assert.equal(find(cs, 'ntfy').level, 'warn');
  assert.equal(doctorFailed(cs), false);
});

test('unconnected Vercel and Neon, and an unlinked project, warn', async () => {
  const cs = await run({ vercelWhoami: async () => null, neonWhoami: async () => null, projects: async () => [{ ...project, vercelProjectId: null }] });
  assert.equal(find(cs, 'vercel').level, 'warn');
  assert.equal(find(cs, 'neon').level, 'warn');
  assert.equal(find(cs, 'env:me/shop').level, 'warn');
});
