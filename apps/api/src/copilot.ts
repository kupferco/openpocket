import { idRef } from './taskref.js';
// The Copilot engine (OP T20 start, T21 lifecycle). GitHub's cloud agent does the work: OpenPocket creates an
// issue in the user's repo, assigns it to `copilot-swe-agent` with the GraphQL agent-assignment API, and later
// links the draft PR it opens. Everything runs with the user-to-server token (installation tokens are refused
// by this API); see docs/spikes/copilot.md for the verified shapes. Plain HTTP with an injectable fetch.
import { GithubAppError, type Fetch } from './githubapp.js';
import { stackRules } from './stackrules.js';

export const COPILOT_LOGIN = 'copilot-swe-agent';
export const LABEL = 'openpocket';
export const COPILOT_DOCS = 'https://docs.github.com/en/copilot/concepts/agents/coding-agent/about-coding-agent';
export const taskMarker = (taskId: number): string => `<!-- openpocket-task:${taskId} -->`;
export const markerTaskId = (text: string | null | undefined): number | null => {
  const m = /<!--\s*openpocket-task:(\d+)\s*-->/.exec(text ?? '');
  return m ? Number(m[1]) : null;
};

export class CopilotError extends Error {
  constructor(public code: 'not_enabled' | 'quota' | 'bad_credentials' | 'github', message: string) {
    super(message);
    this.name = 'CopilotError';
  }
}

export const NOT_ENABLED = `Copilot is not enabled for this repo, so OpenPocket cannot hand it the task. Turn on Copilot coding agent for the repo (${COPILOT_DOCS}) or add a Claude API key instead.`;
export const QUOTA = 'Your Copilot plan has run out for now. Upgrade to Copilot Pro, or add a Claude API key.';

const API = 'https://api.github.com';

// Copilot (or GitHub) saying the plan's premium requests / quota are used up.
export const isQuotaRefusal = (text: string): boolean => /(premium requests?|monthly (limit|quota)|quota|usage limit|rate limit|out of (requests|credits)|no (more )?(requests|credits) (left|remaining))/i.test(text);

const isCopilotLogin = (login: string | undefined | null): boolean => /^copilot(-swe-agent)?(\[bot\])?$/i.test(login ?? '');
export const isCopilotAuthor = (user: { login?: string } | null | undefined): boolean => isCopilotLogin(user?.login);

export interface CopilotPr { prNumber: number; branch: string; draft: boolean; title: string; issueNumber: number | null; taskId: number | null }

// A pull_request payload that is Copilot's draft PR for one of our issues (author Copilot, body names the issue), or null.
export function copilotPr(p: { pull_request?: { number?: number; draft?: boolean; title?: string; body?: string | null; user?: { login?: string }; head?: { ref?: string } } }): CopilotPr | null {
  const pr = p.pull_request;
  if (!pr?.number || !pr.head?.ref || !isCopilotAuthor(pr.user)) return null;
  const body = pr.body ?? '';
  const issue = /#(\d+)/.exec(body);
  return { prNumber: pr.number, branch: pr.head.ref, draft: pr.draft === true, title: pr.title ?? '', issueNumber: issue ? Number(issue[1]) : null, taskId: markerTaskId(body) };
}

export class CopilotApi {
  constructor(public http: Fetch) {}

  private headers(token: string, extra: Record<string, string> = {}): Record<string, string> {
    return { Accept: 'application/vnd.github+json', Authorization: `Bearer ${token}`, 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'openpocket', 'Content-Type': 'application/json', ...extra };
  }

  async rest<T>(token: string, method: string, path: string, body?: unknown): Promise<{ status: number; body: T }> {
    const res = await this.http(`${API}${path}`, { method, headers: this.headers(token), ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    if (res.status === 401) throw new CopilotError('bad_credentials', 'GitHub no longer accepts this sign-in. Sign in with GitHub again.');
    const text = await res.text();
    return { status: res.status, body: (text ? JSON.parse(text) : null) as T };
  }

  async graphql<T>(token: string, query: string, variables: Record<string, unknown>): Promise<T> {
    const res = await this.http(`${API}/graphql`, {
      method: 'POST',
      headers: this.headers(token, { 'GraphQL-Features': 'coding_agent_model_selection' }),
      body: JSON.stringify({ query, variables }),
    });
    if (res.status === 401) throw new CopilotError('bad_credentials', 'GitHub no longer accepts this sign-in. Sign in with GitHub again.');
    const out = (await res.json().catch(() => ({}))) as { data?: T; errors?: { message?: string; type?: string }[] };
    if (!res.ok || out.errors?.length || !out.data) {
      // Only GitHub's own error text, never the request (it carries no secret, but the token is in the header, not here).
      const msg = out.errors?.[0]?.message ?? `http ${res.status}`;
      if (isQuotaRefusal(msg) || res.status === 402) throw new CopilotError('quota', QUOTA);
      throw new CopilotError('github', `GitHub could not do that: ${msg}`.slice(0, 300));
    }
    return out.data;
  }

  // Is the cloud agent assignable on this repo? (The first suggested actor is copilot-swe-agent when it is enabled.)
  async findCopilot(token: string, owner: string, name: string): Promise<{ repoId: string; botId: string } | null> {
    const d = await this.graphql<{ repository: { id: string; suggestedActors: { nodes: { login: string; id?: string }[] } } | null }>(
      token,
      `query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { id suggestedActors(capabilities: [CAN_BE_ASSIGNED], first: 100) { nodes { login __typename ... on Bot { id } ... on User { id } } } } }`,
      { owner, name },
    );
    const bot = d.repository?.suggestedActors.nodes.find((n) => n.login === COPILOT_LOGIN);
    return d.repository && bot?.id ? { repoId: d.repository.id, botId: bot.id } : null;
  }

  async createIssue(token: string, owner: string, name: string, i: { title: string; body: string }): Promise<{ number: number; nodeId: string }> {
    const r = await this.rest<{ number?: number; node_id?: string }>(token, 'POST', `/repos/${owner}/${name}/issues`, { title: i.title, body: i.body, labels: [LABEL] });
    if (r.status !== 201 || !r.body?.number || !r.body.node_id) throw new CopilotError('github', `GitHub could not create the issue (http ${r.status}).`);
    return { number: r.body.number, nodeId: r.body.node_id };
  }

  async assign(token: string, a: { issueNodeId: string; botId: string; repoId: string; baseRef: string; instructions: string }): Promise<void> {
    await this.graphql(
      token,
      `mutation($issue: ID!, $bot: ID!, $repo: ID!, $base: String!, $instructions: String!) { updateIssue(input: { id: $issue, assigneeIds: [$bot], agentAssignment: { targetRepositoryId: $repo, baseRef: $base, customInstructions: $instructions } }) { issue { id assignees(first: 10) { nodes { login } } } } }`,
      { issue: a.issueNodeId, bot: a.botId, repo: a.repoId, base: a.baseRef, instructions: a.instructions },
    );
  }
}

// ---- Lifecycle calls (T21), all with the user token ----

export class CopilotLifecycle {
  constructor(public api: CopilotApi) {}

  // Follow-up: Copilot reacts to @copilot comments from users with write access.
  async comment(token: string, o: { owner: string; name: string }, number: number, text: string): Promise<void> {
    const r = await this.api.rest(token, 'POST', `/repos/${o.owner}/${o.name}/issues/${number}/comments`, { body: text });
    if (r.status !== 201) throw new CopilotError('github', `GitHub could not post the comment (http ${r.status}).`);
  }

  async closePr(token: string, o: { owner: string; name: string }, number: number): Promise<void> {
    const r = await this.api.rest(token, 'PATCH', `/repos/${o.owner}/${o.name}/pulls/${number}`, { state: 'closed' });
    if (r.status !== 200) throw new CopilotError('github', `GitHub could not close the pull request (http ${r.status}).`);
  }

  async renamePr(token: string, o: { owner: string; name: string }, number: number, title: string): Promise<void> {
    await this.api.rest(token, 'PATCH', `/repos/${o.owner}/${o.name}/pulls/${number}`, { title });
  }

  // Unassign Copilot from the issue (no assignees left).
  async unassign(token: string, o: { owner: string; name: string }, issueNumber: number): Promise<void> {
    await this.api.rest(token, 'PATCH', `/repos/${o.owner}/${o.name}/issues/${issueNumber}`, { assignees: [] });
  }

  // GitHub's update-branch API: merges the base into the PR branch. 202 = updated, 422 says conflict or already current.
  async updateBranch(token: string, o: { owner: string; name: string }, number: number): Promise<'updated' | 'current' | 'conflict' | 'error'> {
    const r = await this.api.rest<{ message?: string }>(token, 'PUT', `/repos/${o.owner}/${o.name}/pulls/${number}/update-branch`, {});
    if (r.status === 202) return 'updated';
    if (r.status === 422) return /conflict/i.test(r.body?.message ?? '') ? 'conflict' : 'current';
    return 'error';
  }
}

export interface CopilotTarget { owner: string; name: string; defaultBranch: string }
export interface CopilotTaskInfo { id: number; number: number; title: string }

export function issueBody(task: CopilotTaskInfo, brief: string): string {
  return `${brief.trim()}\n\n---\nStarted by OpenPocket task ${idRef(task.id)}.\n${taskMarker(task.id)}`;
}

// OpenPocket's rules for the agent: the stack rules (the same text written into the repo's instruction files) and the no-deploy rule.
export function agentInstructions(): string {
  return `${stackRules()}\n\nDo not deploy and do not change production. Open a draft pull request; OpenPocket reviews it.`;
}

// Steps 1 and 2 of the flow: check the actor, create the issue, assign it. Returns the issue number.
export async function startCopilotTask(api: CopilotApi, token: string, repo: CopilotTarget, task: CopilotTaskInfo, brief: string): Promise<number> {
  const found = await api.findCopilot(token, repo.owner, repo.name);
  if (!found) throw new CopilotError('not_enabled', NOT_ENABLED);
  const issue = await api.createIssue(token, repo.owner, repo.name, { title: task.title, body: issueBody(task, brief) });
  await api.assign(token, { issueNodeId: issue.nodeId, botId: found.botId, repoId: found.repoId, baseRef: repo.defaultBranch || 'main', instructions: agentInstructions() });
  return issue.number;
}

export { GithubAppError };
