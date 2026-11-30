import assert from 'node:assert/strict';
import { test } from 'node:test';
import { COPILOT_LOGIN, CopilotApi, CopilotError, NOT_ENABLED, issueBody, markerTaskId, taskMarker } from './copilot.js';
import { copilotEngine } from './copilotengine.js';
import type { Fetch } from './githubapp.js';
import type { Project } from './repos/projects.js';
import type { Task } from './repos/tasks.js';

interface Call { url: string; method: string; headers: Record<string, string>; body: any }

// A scripted GitHub GraphQL + REST.
export function mockGh(o: { enabled?: boolean; graphqlError?: string } = {}) {
  const calls: Call[] = [];
  const json = (st: number, b: unknown) => new Response(JSON.stringify(b), { status: st });
  const http: Fetch = async (url, init = {}) => {
    const headers = (init.headers ?? {}) as Record<string, string>;
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url, method: (init.method ?? 'GET').toUpperCase(), headers, body });
    if (url.endsWith('/graphql')) {
      if (o.graphqlError) return json(200, { errors: [{ message: o.graphqlError }] });
      if (body.query.includes('suggestedActors')) {
        return json(200, { data: { repository: { id: 'R_1', suggestedActors: { nodes: o.enabled === false ? [{ login: 'someone', id: 'U_1' }] : [{ login: COPILOT_LOGIN, id: 'BOT_1' }, { login: 'someone', id: 'U_1' }] } } } });
      }
      return json(200, { data: { updateIssue: { issue: { id: 'I_1', assignees: { nodes: [{ login: COPILOT_LOGIN }] } } } } });
    }
    if (url.endsWith('/issues') && init.method === 'POST') return json(201, { number: 12, node_id: 'I_1' });
    if (url.endsWith('/comments') && init.method === 'POST') return json(201, {});
    if (init.method === 'PATCH') return json(200, {});
    if (init.method === 'PUT') return json(202, {});
    return json(404, {});
  };
  return { http, calls };
}

const project = { repoOwner: 'acme', repoName: 'shop', defaultBranch: 'main' } as Project;
const task = { id: 5, number: 3, title: 'Add a footer', userId: 9 } as Task;

test('start: checks the actor, creates the labelled issue with the hidden task marker, assigns with baseRef and instructions', async () => {
  const gh = mockGh();
  const set: [number, number][] = [];
  const tokens: number[] = [];
  const engine = copilotEngine({ api: new CopilotApi(gh.http), userToken: async (u) => { tokens.push(u); return 'user-token'; }, setIssue: async (t, n) => { set.push([t, n]); } });
  await engine.start(project, task, { text: 'Add a footer with the year.' });
  assert.deepEqual(tokens, [9], 'the task owner\'s user token, not an installation token');
  assert.deepEqual(set, [[5, 12]]);
  const issue = gh.calls.find((c) => c.url.endsWith('/repos/acme/shop/issues'))!;
  assert.deepEqual(issue.body.labels, ['openpocket']);
  assert.equal(issue.body.title, 'Add a footer');
  assert.ok(issue.body.body.includes('Add a footer with the year.') && issue.body.body.includes(taskMarker(5)));
  assert.equal(markerTaskId(issue.body.body), 5);
  const assign = gh.calls.filter((c) => c.url.endsWith('/graphql')).pop()!;
  assert.equal(assign.headers['GraphQL-Features'], 'coding_agent_model_selection');
  assert.equal(assign.headers.Authorization, 'Bearer user-token');
  assert.deepEqual(assign.body.variables, { issue: 'I_1', bot: 'BOT_1', repo: 'R_1', base: 'main', instructions: assign.body.variables.instructions });
  assert.match(assign.body.variables.instructions, /Do not deploy/);
  assert.match(assign.body.query, /agentAssignment: \{ targetRepositoryId: \$repo, baseRef: \$base, customInstructions: \$instructions \}/);
});

test('Copilot not enabled: plain words with a link, and no issue is created', async () => {
  const gh = mockGh({ enabled: false });
  const engine = copilotEngine({ api: new CopilotApi(gh.http), userToken: async () => 't', setIssue: async () => { throw new Error('no'); } });
  await assert.rejects(engine.start(project, task, { text: 'x' }), (e: Error) => e instanceof CopilotError && e.code === 'not_enabled' && e.message === NOT_ENABLED && /https:\/\/docs\.github\.com/.test(e.message));
  assert.ok(!gh.calls.some((c) => c.url.endsWith('/issues')));
});

test('a GraphQL error is reported with GitHub\'s words, a 401 asks to sign in again', async () => {
  await assert.rejects(copilotEngine({ api: new CopilotApi(mockGh({ graphqlError: 'Field is bad' }).http), userToken: async () => 't', setIssue: async () => {} }).start(project, task, { text: 'x' }), /Field is bad/);
  const http: Fetch = async () => new Response('{}', { status: 401 });
  await assert.rejects(copilotEngine({ api: new CopilotApi(http), userToken: async () => 't', setIssue: async () => {} }).start(project, task, { text: 'x' }), { code: 'bad_credentials' });
});

test('the token never appears in what is thrown or in the issue body', async () => {
  const gh = mockGh({ graphqlError: 'nope' });
  try { await copilotEngine({ api: new CopilotApi(gh.http), userToken: async () => 'ghu_SECRET', setIssue: async () => {} }).start(project, task, { text: 'x' }); } catch (e) { assert.ok(!String((e as Error).message).includes('ghu_SECRET')); }
  assert.ok(!issueBody({ id: 1, number: 1, title: 't' }, 'b').includes('ghu_'));
});

import { CopilotLifecycle, copilotPr, isQuotaRefusal, QUOTA } from './copilot.js';

const engineWith = (gh: ReturnType<typeof mockGh>) => copilotEngine({ api: new CopilotApi(gh.http), userToken: async () => 'user-token', setIssue: async () => {} });
const withPr = { ...task, prNumber: 30, issueNumber: 12 } as Task;

test('continue: an @copilot comment on the PR with the user token', async () => {
  const gh = mockGh();
  await engineWith(gh).continue(project, withPr, { text: ' make it blue ' });
  const c = gh.calls[0]!;
  assert.equal(c.url, 'https://api.github.com/repos/acme/shop/issues/30/comments');
  assert.deepEqual(c.body, { body: '@copilot make it blue' });
  assert.equal(c.headers.Authorization, 'Bearer user-token');
  await assert.rejects(engineWith(mockGh()).continue(project, task, { text: 'x' }), /not opened a pull request/);
});

test('stop: says stop, closes the PR, unassigns, and answers stopped even when a call fails', async () => {
  const gh = mockGh();
  assert.deepEqual(await engineWith(gh).stop(project, withPr), { outcome: 'stopped' });
  assert.deepEqual(gh.calls.map((c) => `${c.method} ${c.url.replace('https://api.github.com', '')}`), ['POST /repos/acme/shop/issues/30/comments', 'PATCH /repos/acme/shop/pulls/30', 'PATCH /repos/acme/shop/issues/12']);
  assert.equal(gh.calls[0]!.body.body, 'stop');
  assert.deepEqual(gh.calls[1]!.body, { state: 'closed' });
  const failing: Fetch = async () => new Response('{}', { status: 500 });
  assert.deepEqual(await copilotEngine({ api: new CopilotApi(failing), userToken: async () => 't', setIssue: async () => {} }).stop(project, withPr), { outcome: 'stopped' });
});

test('quota: words are recognised, and a quota refusal while assigning is a quota error with the plain sentence', async () => {
  assert.ok(isQuotaRefusal('You have used all of your premium requests'));
  assert.ok(!isQuotaRefusal('Looks good, merging'));
  await assert.rejects(engineWith(mockGh({ graphqlError: 'Monthly premium request quota exceeded' })).start(project, task, { text: 'x' }), (e: Error) => (e as CopilotError).code === 'quota' && e.message === QUOTA);
  assert.match(QUOTA, /Upgrade to Copilot Pro, or add a Claude API key/);
});

test('sync: update-branch API, mapping updated, current and conflict', async () => {
  const run = async (status: number, message?: string) => {
    const http: Fetch = async () => new Response(JSON.stringify({ message }), { status });
    return new CopilotLifecycle(new CopilotApi(http)).updateBranch('t', { owner: 'a', name: 'b' }, 1);
  };
  assert.equal(await run(202), 'updated');
  assert.equal(await run(422, 'merge conflict between base and head'), 'conflict');
  assert.equal(await run(422, 'There are no new commits on the base branch.'), 'current');
  assert.equal(await run(500), 'error');
  const gh = mockGh();
  const engine = engineWith(gh);
  await engine.syncBranch!(project, withPr);
  assert.equal(gh.calls[0]!.method, 'PUT');
  assert.ok(gh.calls[0]!.url.endsWith('/pulls/30/update-branch'));
});

test('a branch that is not feat/... is fine: the PR payload carries copilot/… and the engine keeps working from the PR number', () => {
  const cp = copilotPr({ pull_request: { number: 1, head: { ref: 'copilot/fix-123' }, user: { login: 'Copilot' }, body: 'Resolves #4' } });
  assert.deepEqual(cp, { prNumber: 1, branch: 'copilot/fix-123', draft: false, title: '', issueNumber: 4, taskId: null });
});
