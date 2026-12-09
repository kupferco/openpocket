import { mainMergeBlocker } from './mainlock.js';
import { firstChangedRange } from './deeplink.js';
import { config } from './config.js';
import { assertWriteAllowed, isWrite } from './writeguard.js';
import { prefixTitle, titleIsTask } from './tasktitle.js';
import { runIsTaskRef } from './runnames.js';
import { idRef } from './taskref.js';
import { LEGACY_WORKFLOW_FILE } from './legacy.js';
import { workflowPathFilters as readWorkflowPathFilters } from './deployable.js';
import { collapseBySha, onProdBranch, type DeployRun } from './proddeploy.js';

// Everything OpenPocket knows about a task's progress comes from GitHub: the run,
// the branch, its commits, the PR and its checks.

const api = 'https://api.github.com';

async function gh<T>(path: string, init: RequestInit = {}): Promise<{ status: number; body: T }> {
  if (config.isPreview) throw new Error('This is a preview with fake data, which does not talk to GitHub.');
  if (init.method && init.method !== 'GET' && config.environment !== 'production') {
    throw new Error(`This is OpenPocket's ${config.environment} copy, which only reads from GitHub.`);
  }
  if (isWrite(init.method)) {
    assertWriteAllowed(init.method, path, {
      tokenUser: await tokenUser(),
      allowedOwners: config.allowedOwners,
      upstreamRepo: config.upstreamRepo,
      allowUpstream: config.allowUpstream,
    });
  }
  return rawGh<T>(path, init);
}

// The user the token belongs to, read once. Null if GitHub won't say (then only ALLOWED_OWNERS count).
let cachedUser: Promise<string | null> | null = null;
function tokenUser(): Promise<string | null> {
  cachedUser ??= rawGh<{ login?: string }>('/user')
    .then((r) => (r.status === 200 && r.body?.login ? r.body.login : null))
    .catch(() => null);
  return cachedUser.then((u) => { if (!u) cachedUser = null; return u; });
}

async function rawGh<T>(path: string, init: RequestInit = {}): Promise<{ status: number; body: T }> {
  // A call that never answers must not freeze the sweep (it re-queues itself only when it ends).
  const res = await fetch(api + path, {
    signal: AbortSignal.timeout(30_000),
    ...init,
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${config.githubToken}`,
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'openpocket',
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      ...init.headers,
    },
  });
  const text = await res.text();
  if (res.status >= 400 && res.status !== 404) {
    const h = res.headers;
    console.warn(`GitHub ${res.status} ${init.method ?? 'GET'} ${path.split('?')[0]} (rate limit remaining ${h.get('x-ratelimit-remaining') ?? '?'}, resource ${h.get('x-ratelimit-resource') ?? '?'}, retry-after ${h.get('retry-after') ?? '-'})`);
  }
  return { status: res.status, body: (text ? JSON.parse(text) : null) as T };
}

export interface Repo {
  owner: string;
  name: string;
}

export async function getRepo(repo: Repo): Promise<{ defaultBranch: string; private: boolean } | null> {
  const { status, body } = await gh<{ default_branch: string; private: boolean }>(`/repos/${repo.owner}/${repo.name}`);
  return status === 200 ? { defaultBranch: body.default_branch, private: body.private } : null;
}

export async function branchExists(repo: Repo, branch: string): Promise<boolean> {
  const { status } = await gh(`/repos/${repo.owner}/${repo.name}/branches/${encodeURIComponent(branch)}`);
  return status === 200;
}

export interface BranchProgress {
  exists: boolean;
  aheadBy: number;
  lastCommitMessage: string | null;
  lastCommitAt: string | null;
  subjects?: string[];
}

export async function branchProgress(repo: Repo, base: string, branch: string): Promise<BranchProgress> {
  const { status, body } = await gh<{
    ahead_by: number;
    commits: { commit: { message: string; committer: { date: string } } }[];
  }>(`/repos/${repo.owner}/${repo.name}/compare/${encodeURIComponent(base)}...${encodeURIComponent(branch)}`);
  if (status !== 200) return { exists: false, aheadBy: 0, lastCommitMessage: null, lastCommitAt: null };
  const last = body.commits.at(-1);
  return {
    exists: true,
    aheadBy: body.ahead_by,
    lastCommitMessage: last?.commit.message.split('\n')[0] ?? null,
    lastCommitAt: last?.commit.committer.date ?? null,
    subjects: body.commits.map((c) => c.commit.message.split('\n')[0]!),
  };
}

/** Paths changed on `base` since `branch` split off (what main did that the branch has not seen). Null when GitHub can't say. */
export async function changedOnBase(repo: Repo, base: string, branch: string): Promise<string[] | null> {
  const { status, body } = await gh<{ files?: { filename: string }[] }>(`/repos/${repo.owner}/${repo.name}/compare/${encodeURIComponent(branch)}...${encodeURIComponent(base)}`);
  if (status !== 200) return null;
  return (body.files ?? []).map((f) => f.filename);
}

export interface PullRequest {
  number: number;
  url: string;
  state: 'open' | 'closed';
  merged: boolean;
  draft: boolean;
  headSha: string;
  title: string;
  mergeSha: string | null;
  // The branch it merges (or merged) into; a feature's release branch is not the default branch (OP #730).
  base?: string;
}

export async function findPull(repo: Repo, branch: string, strict = false): Promise<PullRequest | null> {
  const { status, body } = await gh<
    { number: number; html_url: string; state: 'open' | 'closed'; merged_at: string | null; merge_commit_sha?: string | null; draft: boolean; title: string; head: { sha: string }; base?: { ref: string } }[]
  >(`/repos/${repo.owner}/${repo.name}/pulls?state=all&head=${repo.owner}:${encodeURIComponent(branch)}&per_page=1`);
  if (strict && status !== 200 && status !== 404) throw new Error(`GitHub answered ${status} when looking up the pull request for ${branch}`);
  const pr = status === 200 ? body[0] : undefined;
  if (!pr) return null;
  return {
    number: pr.number,
    url: pr.html_url,
    state: pr.state,
    merged: pr.merged_at !== null,
    draft: pr.draft,
    headSha: pr.head.sha,
    title: pr.title,
    mergeSha: pr.merged_at ? pr.merge_commit_sha ?? null : null,
    ...(pr.base?.ref ? { base: pr.base.ref } : {}),
  };
}

export interface PullInfo { number: number; url: string; state: 'open' | 'closed'; merged: boolean; base: string; mergeSha: string | null; mergedAt: string | null }

/** Every pull request (open, closed or merged) whose head is `branch`, with its base branch. Null when GitHub did not answer. */
export async function pullsFromBranch(repo: Repo, branch: string): Promise<PullInfo[] | null> {
  const { status, body } = await gh<{ number: number; html_url: string; state: 'open' | 'closed'; merged_at: string | null; merge_commit_sha?: string | null; base: { ref: string } }[]>(
    `/repos/${repo.owner}/${repo.name}/pulls?state=all&head=${repo.owner}:${encodeURIComponent(branch)}&per_page=30`,
  );
  if (status !== 200) return null;
  return body.map((p) => ({ number: p.number, url: p.html_url, state: p.state, merged: p.merged_at !== null, base: p.base.ref, mergeSha: p.merged_at ? p.merge_commit_sha ?? null : null, mergedAt: p.merged_at }));
}

// The pull request of a task: by head branch first, then by the stored PR number
// (the head can differ in owner/case, or GitHub's list can miss it). A GitHub error
// is thrown with its status, never read as "there is no pull request".
export async function findTaskPull(repo: Repo, branch: string, prNumber: number | null): Promise<PullRequest | null> {
  const byHead = await findPull(repo, branch, true);
  if (byHead || !prNumber) return byHead;
  const { status, body } = await gh<{ number: number; html_url: string; state: 'open' | 'closed'; merged_at: string | null; merge_commit_sha?: string | null; draft: boolean; title: string; head: { sha: string }; base?: { ref: string } }>(
    `/repos/${repo.owner}/${repo.name}/pulls/${prNumber}`,
  );
  if (status === 404) return null;
  if (status !== 200) throw new Error(`GitHub answered ${status} when looking up pull request #${prNumber}`);
  return { number: body.number, url: body.html_url, state: body.state, merged: body.merged_at !== null, draft: body.draft, headSha: body.head.sha, title: body.title, mergeSha: body.merged_at ? body.merge_commit_sha ?? null : null, ...(body.base?.ref ? { base: body.base.ref } : {}) };
}

// True when the pull request can't be merged because of conflicts. GitHub
// works this out lazily, so null (unknown yet) is treated as no conflicts.
export async function hasConflicts(repo: Repo, number: number): Promise<boolean | null> {
  const { status, body } = await gh<{ mergeable: boolean | null; mergeable_state?: string }>(
    `/repos/${repo.owner}/${repo.name}/pulls/${number}`,
  );
  if (status !== 200) return null; // unknown: callers keep what they had
  return body.mergeable === false || body.mergeable_state === 'dirty';
}

export interface ChecksSummary {
  total: number;
  passed: number;
  failed: string[];
  pending: string[];
  // The preview deploy for this commit: success | failed | cancelled | running.
  // null when no Deploy run has been seen for it.
  deploy: string | null;
  // The cancelled Deploy run to re-run when deploy is 'cancelled'.
  cancelledRunId: number | null;
  // The failed Deploy run to re-run when deploy is 'failed' (cancelled or failed: the run a rebuild starts from).
  failedRunId: number | null;
}

interface RawCheckRun {
  id?: number;
  name: string;
  event?: string;
  path?: string;
  workflow_id?: number;
  status: string;
  conclusion: string | null;
  created_at?: string;
  // A re-run keeps id and created_at; these show the latest attempt.
  run_started_at?: string | null;
  run_attempt?: number;
  // OP #759: the job that failed when GitHub called the run cancelled (a failed check stopped the others); named on the board.
  failedJob?: string;
}

// When the newest attempt of a run began. A re-run moves this, created_at stays.
export const runLatestStart = (r: Pick<RawCheckRun, 'created_at' | 'run_started_at'>): number => Date.parse(r.run_started_at ?? r.created_at ?? '') || 0;

// The task workflow itself (openpocket.yml and its legacy name) is not a check, and a run
// named after its file path is GitHub's "Invalid workflow file" run (no jobs). Neither
// says anything about the code, so neither counts when deciding a task's check state.
export function isNonCheckRun(r: { name: string; path?: string }): boolean {
  // ".github/workflows/x.yml@refs/heads/b": cut the ref first, or the last segment is the branch name.
  const file = (s: string) => (s.split('@')[0] ?? '').split('/').pop() ?? '';
  const task = (s: string | undefined) => !!s && ['openpocket.yml', LEGACY_WORKFLOW_FILE].includes(file(s));
  return task(r.path) || task(r.name) || /^\.github\/workflows\/.+\.ya?ml/.test(r.name);
}

// OP #693 A: which workflow a run belongs to. Never the run's name: it can carry the pull request title, and the title changes
// once a task is in a feature, so runs of one workflow on one commit would otherwise look like different workflows.
export function workflowKey(r: { name: string; path?: string; workflow_id?: number; workflowId?: number }): string {
  const id = r.workflow_id ?? r.workflowId;
  if (id) return `id:${id}`;
  const file = ((r.path ?? '').split('@')[0] ?? '').split('/').pop() ?? '';
  return file ? `file:${file}` : `name:${r.name}`;
}

// The run that speaks for one workflow and event on one commit: the newest one still going, else the newest
// complete one that was not cancelled. A cancelled run (a duplicate GitHub cancelled, a newer push, concurrency)
// says nothing about the code while a sibling run of the same workflow on the same commit finished; only when every
// run of the workflow was cancelled does the newest cancelled one stand.
export function pickLatestRuns<T extends RawCheckRun>(raw: T[]): T[] {
  const groups = new Map<string, T[]>();
  for (const r of raw.filter((x) => !isNonCheckRun(x))) {
    const key = `${workflowKey(r)}|${r.event ?? ''}`;
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  const newest = (xs: T[]) => xs.reduce((a, b) => (runLatestStart(b) > runLatestStart(a) ? b : a));
  return [...groups.values()].map((xs) => {
    const live = xs.filter((r) => r.status !== 'completed');
    if (live.length) return newest(live);
    const real = xs.filter((r) => r.conclusion !== 'cancelled');
    return newest(real.length ? real : xs);
  });
}

// Pure, so it can be tested. Only the newest run of each workflow and event
// counts: an older run that was cancelled or failed, followed by a newer one
// that passed, is not a problem any more.
export function summarizeRuns(raw: RawCheckRun[]): ChecksSummary {
  const latest = pickLatestRuns(raw);
  // OP #693 A: one push starts the same workflow for the push and the pull request, and they cancel each other whatever the order
  // they were created in. A cancelled run is dropped whenever another run of the same workflow on this commit was not cancelled
  // (passed, failed or still going); only a cancelled run with nothing beside it counts.
  const dupe = (r: RawCheckRun) => r.conclusion === 'cancelled' && latest.some((o) => o !== r && workflowKey(o) === workflowKey(r) && o.conclusion !== 'cancelled');
  const runs = latest.filter((r) => !dupe(r));
  const ok = new Set(['success', 'neutral', 'skipped']);
  const done = (r: RawCheckRun) => r.status === 'completed';
  // The Deploy workflow's run is the preview deploy (its check job is part of it).
  const isDeploy = (r: RawCheckRun) => r.name === 'Deploy' || /(^|\/)deploy\.ya?ml(@|$)/.test(r.path ?? '');
  const deploys = runs.filter(isDeploy);
  // A cancelled run is not a problem when a newer Deploy run replaced it
  // (a newer push to the same branch); only one with no replacement counts.
  const at = (r: RawCheckRun) => Date.parse(r.created_at ?? '') || 0;
  const replaced = (r: RawCheckRun) =>
    r.conclusion === 'cancelled' && deploys.some((o) => o !== r && at(o) >= at(r) && o.conclusion !== 'cancelled');
  const bad = deploys.find((r) => done(r) && !ok.has(r.conclusion ?? '') && !replaced(r));
  const deploy = bad
    ? bad.conclusion === 'cancelled'
      ? 'cancelled'
      : 'failed'
    : deploys.some((r) => !done(r))
      ? 'running'
      : deploys.length
        ? 'success'
        : null;
  return {
    total: runs.length,
    passed: runs.filter((r) => done(r) && ok.has(r.conclusion ?? '')).length,
    failed: runs.filter((r) => done(r) && !ok.has(r.conclusion ?? '') && !(isDeploy(r) && replaced(r))).map((r) => r.failedJob ?? r.name),
    pending: runs.filter((r) => !done(r)).map((r) => r.name),
    deploy,
    cancelledRunId: deploy === 'cancelled' ? (bad?.id ?? null) : null,
    failedRunId: deploy === 'failed' ? (bad?.id ?? null) : null,
  };
}

// OP #759: a check job that fails cancels the other check jobs of its run (`Stop the other checks` step), and GitHub then
// calls the whole run "cancelled". That run failed: a job really failed in it. Pure: the conclusion to use for a run.
export const failedJobName = (jobs: { name?: string; conclusion: string | null }[]): string | undefined =>
  jobs.find((j) => j.conclusion === 'failure' || j.conclusion === 'timed_out')?.name;

export function conclusionFromJobs(conclusion: string | null, jobs: { conclusion: string | null }[]): string | null {
  return conclusion === 'cancelled' && jobs.some((j) => j.conclusion === 'failure' || j.conclusion === 'timed_out') ? 'failure' : conclusion;
}

// Reads the jobs of every finished run that GitHub calls cancelled and turns the ones with a failed job into failures.
// A cancelled run with no failed job (a duplicate, a newer push) is left alone, as before. A failed read changes nothing.
export async function settleCancelledRuns<T extends { id?: number; status: string; conclusion: string | null }>(repo: Repo, runs: T[]): Promise<T[]> {
  return Promise.all(runs.map(async (r) => {
    if (r.status !== 'completed' || r.conclusion !== 'cancelled' || typeof r.id !== 'number') return r;
    const { status, body } = await gh<{ jobs: { name?: string; conclusion: string | null }[] }>(`/repos/${repo.owner}/${repo.name}/actions/runs/${r.id}/jobs?per_page=100`);
    if (status !== 200) return r;
    const conclusion = conclusionFromJobs(r.conclusion, body?.jobs ?? []);
    const failedJob = conclusion === 'failure' ? failedJobName(body?.jobs ?? []) : undefined;
    return failedJob ? { ...r, conclusion, failedJob } : { ...r, conclusion };
  }));
}

// Pure: ids of the newest run of each workflow and event that finished badly
// (failed, timed out or cancelled), the ones worth re-running.
export function failedRunIds(raw: RawCheckRun[]): number[] {
  const ok = new Set(['success', 'neutral', 'skipped']);
  return pickLatestRuns(raw).filter((r) => r.status === 'completed' && !ok.has(r.conclusion ?? '') && typeof r.id === 'number').map((r) => r.id as number);
}

export async function failedRuns(repo: Repo, sha: string): Promise<number[] | null> {
  const { status, body } = await gh<{ workflow_runs: RawCheckRun[] }>(`/repos/${repo.owner}/${repo.name}/actions/runs?head_sha=${sha}&per_page=100`);
  return status === 200 ? failedRunIds(await settleCancelledRuns(repo, body?.workflow_runs ?? [])) : null;
}

// Pushes an empty commit on `branch` (same tree as its head) so CI runs again.
// Done with OpenPocket's token, so the push starts the workflows.
export async function pushEmptyCommit(repo: Repo, branch: string, message: string): Promise<string | null> {
  const base = `/repos/${repo.owner}/${repo.name}/git`;
  const head = await headSha(repo, branch);
  if (!head) return null;
  const commit = await gh<{ tree?: { sha: string } }>(`${base}/commits/${head}`);
  if (commit.status !== 200 || !commit.body?.tree) return null;
  const made = await gh<{ sha?: string }>(`${base}/commits`, { method: 'POST', body: JSON.stringify({ message, tree: commit.body.tree.sha, parents: [head] }) });
  if (made.status !== 201 || !made.body?.sha) return null;
  const moved = await gh<unknown>(`${base}/refs/heads/${encodeURIComponent(branch)}`, { method: 'PATCH', body: JSON.stringify({ sha: made.body.sha }) });
  return moved.status === 200 ? made.body.sha : null;
}

// Fine-grained tokens can't be given the Checks permission (GitHub Apps only),
// so CI is read from Actions workflow runs, which need just Actions: read.
export async function checks(repo: Repo, sha: string): Promise<ChecksSummary> {
  return (await readChecks(repo, sha)) ?? summarizeRuns([]);
}

// Like checks, but null when GitHub failed to answer (rate limit, hiccup), so a
// failed read is not mistaken for "no checks" and the stored status stands.
export async function readChecks(repo: Repo, sha: string): Promise<ChecksSummary | null> {
  const { status, body } = await gh<{ workflow_runs: RawCheckRun[] }>(
    `/repos/${repo.owner}/${repo.name}/actions/runs?head_sha=${sha}&per_page=100`,
  );
  return status === 200 ? summarizeRuns(await settleCancelledRuns(repo, body?.workflow_runs ?? [])) : null;
}

// True when the pull request changes app code: anything beyond notes and
// docs (markdown or text files, a docs/ folder). A PR with no files at all
// changes nothing. null when GitHub can't say.
const NOTES = /(\.(md|mdx|txt|rst)$)|(^|\/)(docs?|notes?)\//i;
export function changesCode(files: string[]): boolean {
  return files.some((f) => !NOTES.test(f));
}
export async function pullFiles(repo: Repo, number: number): Promise<{ path: string; add: number; del: number; line: number | null; end: number | null; status?: string }[] | null> {
  const { status, body } = await gh<{ filename: string; additions: number; deletions: number; patch?: string; status?: string }[]>(
    `/repos/${repo.owner}/${repo.name}/pulls/${number}/files?per_page=100`,
  );
  return status === 200 && Array.isArray(body) ? body.map((f) => { const r = firstChangedRange(f.patch); return { path: f.filename, add: f.additions, del: f.deletions, line: r?.[0] ?? null, end: r?.[1] ?? null, status: f.status }; }) : null;
}
// Path filters of the repo's workflows that run on push / pull_request.
export async function workflowPathFilters(repo: Repo, ref: string): Promise<string[]> {
  const out: string[] = [];
  for (const path of await listWorkflowFiles(repo, ref)) {
    const f = await getFile(repo, path, ref);
    if (f) out.push(...readWorkflowPathFilters(f.text));
  }
  return out;
}

// Open pull requests of a repo with their description and head (OP #582: the ones OpenPocket did not open).
// `fork` is true when the head lives in another repo: those can't be adopted, a branch of ours is needed.
export interface OpenPull { number: number; url: string; title: string; body: string; branch: string; headSha: string; draft: boolean; author: string; createdAt: string; fork: boolean }
export async function listOpenPulls(repo: Repo): Promise<OpenPull[] | null> {
  type Raw = { number: number; html_url: string; title: string; body: string | null; draft: boolean; created_at: string; user: { login: string } | null; head: { ref: string; sha: string; repo: { full_name: string } | null } };
  const out: OpenPull[] = [];
  for (let page = 1; page <= 5; page++) {
    const { status, body } = await gh<Raw[]>(`/repos/${repo.owner}/${repo.name}/pulls?state=open&per_page=100&page=${page}`);
    if (status !== 200) return page === 1 ? null : out;
    for (const p of body) {
      out.push({
        number: p.number, url: p.html_url, title: p.title, body: p.body ?? '', branch: p.head.ref, headSha: p.head.sha, draft: p.draft, author: p.user?.login ?? '',
        createdAt: p.created_at, fork: (p.head.repo?.full_name ?? '').toLowerCase() !== `${repo.owner}/${repo.name}`.toLowerCase(),
      });
    }
    if (body.length < 100) break;
  }
  return out;
}

// What the list does not say: size and mergeability of one pull request.
export async function pullDetail(repo: Repo, number: number): Promise<{ files: number; conflicts: boolean | null; body: string } | null> {
  const { status, body } = await gh<{ changed_files: number; mergeable: boolean | null; mergeable_state?: string; body: string | null }>(`/repos/${repo.owner}/${repo.name}/pulls/${number}`);
  if (status !== 200) return null;
  return { files: body.changed_files ?? 0, conflicts: body.mergeable === false || body.mergeable_state === 'dirty' ? true : body.mergeable === true ? false : null, body: body.body ?? '' };
}

// Changes a pull request's title. False when GitHub refused.
export async function setPullTitle(repo: Repo, number: number, title: string): Promise<boolean> {
  const { status } = await gh(`/repos/${repo.owner}/${repo.name}/pulls/${number}`, {
    method: 'PATCH',
    body: JSON.stringify({ title }),
  });
  return status === 200;
}

// Replaces a pull request's description (the big-task progress block lives there). False when GitHub refused.
export async function setPullBody(repo: Repo, number: number, body: string): Promise<boolean> {
  const { status } = await gh(`/repos/${repo.owner}/${repo.name}/pulls/${number}`, { method: 'PATCH', body: JSON.stringify({ body }) });
  return status === 200;
}

export async function getPullTitle(repo: Repo, number: number): Promise<{ title: string; open: boolean } | null> {
  const { status, body } = await gh<{ title: string; state: string }>(`/repos/${repo.owner}/${repo.name}/pulls/${number}`);
  return status === 200 ? { title: body.title, open: body.state === 'open' } : null;
}

// Pull request labels (OP #479: `op-light` marks an in-between round for the pipeline).
export async function pullLabels(repo: Repo, number: number): Promise<string[] | null> {
  const { status, body } = await gh<{ name: string }[]>(`/repos/${repo.owner}/${repo.name}/issues/${number}/labels?per_page=100`);
  return status === 200 ? body.map((l) => l.name) : null;
}
export async function addPullLabel(repo: Repo, number: number, label: string): Promise<boolean> {
  const { status } = await gh(`/repos/${repo.owner}/${repo.name}/issues/${number}/labels`, { method: 'POST', body: JSON.stringify({ labels: [label] }) });
  return status === 200;
}
export async function removePullLabel(repo: Repo, number: number, label: string): Promise<boolean> {
  const { status } = await gh(`/repos/${repo.owner}/${repo.name}/issues/${number}/labels/${encodeURIComponent(label)}`, { method: 'DELETE' });
  return status === 200 || status === 404;
}

// Closes a pull request without merging it.
export async function closePull(repo: Repo, number: number): Promise<boolean> {
  const { status } = await gh(`/repos/${repo.owner}/${repo.name}/pulls/${number}`, {
    method: 'PATCH',
    body: JSON.stringify({ state: 'closed' }),
  });
  return status === 200;
}

export function hasRequiredReviewers(rules: { type: string; reviewers?: unknown[] }[] | undefined): boolean {
  return (rules ?? []).some((r) => r.type === 'required_reviewers' && (r.reviewers?.length ?? 0) > 0);
}

// Whether the repo's "production" environment really holds deploys for a
// reviewer. null when it can't be read (no such environment, no access).
export async function productionNeedsApproval(repo: Repo): Promise<boolean | null> {
  const { status, body } = await gh<{ protection_rules?: { type: string; reviewers?: unknown[] }[] }>(
    `/repos/${repo.owner}/${repo.name}/environments/production`,
  );
  if (status === 404) return false; // no environment, nothing holds the deploy
  if (status !== 200) return null;
  return hasRequiredReviewers(body?.protection_rules);
}

// A merge commit, not a squash: the same commits may already be on the
// staging branch, and keeping them lets main merge back into staging cleanly.
export async function mergePull(
  repo: Repo,
  number: number,
  commitTitle: string,
  commitBody?: string,
): Promise<{ ok: boolean; message: string; sha?: string; conflict?: boolean }> {
  // OP #714: the main lock. A pull request into the default branch merges only from a feature's release branch.
  const pr = await gh<{ base?: { ref?: string; repo?: { default_branch?: string } }; head?: { ref?: string } }>(`/repos/${repo.owner}/${repo.name}/pulls/${number}`);
  const def = pr.body?.base?.repo?.default_branch;
  if (pr.status === 200 && def && pr.body.base?.ref && pr.body.head?.ref) {
    const blocked = mainMergeBlocker({ base: pr.body.base.ref, head: pr.body.head.ref }, def);
    if (blocked) return { ok: false, message: blocked };
  }
  const { status, body } = await gh<{ message?: string; sha?: string }>(`/repos/${repo.owner}/${repo.name}/pulls/${number}/merge`, {
    method: 'PUT',
    body: JSON.stringify({ merge_method: 'merge', commit_title: commitTitle, ...(commitBody ? { commit_message: commitBody } : {}) }),
  });
  const message = body?.message ?? `GitHub answered ${status}`;
  // 405/409 with "not mergeable" / "conflict": the branch clashes with main.
  const conflict = (status === 405 || status === 409) && /conflict|not mergeable/i.test(message);
  return { ok: status === 200, message, sha: body?.sha, conflict };
}

export async function headSha(repo: Repo, branch: string): Promise<string | null> {
  const { status, body } = await gh<{ object: { sha: string } }>(
    `/repos/${repo.owner}/${repo.name}/git/ref/heads/${encodeURIComponent(branch)}`,
  );
  return status === 200 ? body.object.sha : null;
}

// Creates `branch` from `from` when it doesn't exist yet.
export async function ensureBranch(repo: Repo, branch: string, from: string): Promise<void> {
  if (await branchExists(repo, branch)) return;
  const sha = await headSha(repo, from);
  if (!sha) throw new Error(`There is no ${from} branch to start ${branch} from.`);
  const { status, body } = await gh<{ message?: string }>(`/repos/${repo.owner}/${repo.name}/git/refs`, {
    method: 'POST',
    body: JSON.stringify({ ref: `refs/heads/${branch}`, sha }),
  });
  if (status !== 201) throw new Error(`Couldn't create ${branch}: ${body?.message ?? status}`);
}

// Merges head into base on GitHub. Done with OpenPocket's token, so the push
// starts base's deploy pipeline (a GITHUB_TOKEN push would not).
export async function mergeBranch(
  repo: Repo,
  base: string,
  head: string,
  message: string,
): Promise<{ result: 'merged' | 'nothing' | 'conflict' | 'error'; sha?: string; message?: string }> {
  const { status, body } = await gh<{ message?: string; sha?: string }>(`/repos/${repo.owner}/${repo.name}/merges`, {
    method: 'POST',
    body: JSON.stringify({ base, head, commit_message: message }),
  });
  if (status === 201) return { result: 'merged', sha: body.sha };
  if (status === 204) return { result: 'nothing' };
  if (status === 409) return { result: 'conflict' };
  return { result: 'error', message: body?.message ?? `GitHub answered ${status}` };
}

// Branch protection (OP T26): only the OpenPocket App may push to `branch`. 'unavailable' means the plan
// or account type doesn't allow it (private repo on a free plan, app restrictions on a personal repo, or no Administration permission).
export async function protectBranchForApp(repo: Repo, branch: string, appSlug: string): Promise<'protected' | 'unavailable'> {
  const { status } = await gh<unknown>(`/repos/${repo.owner}/${repo.name}/branches/${encodeURIComponent(branch)}/protection`, {
    method: 'PUT',
    body: JSON.stringify({
      required_status_checks: null,
      enforce_admins: true,
      required_pull_request_reviews: null,
      restrictions: { users: [], teams: [], apps: [appSlug] },
      allow_force_pushes: false,
      allow_deletions: false,
    }),
  });
  if (status === 200) return 'protected';
  if (status === 403 || status === 404 || status === 422) return 'unavailable';
  throw new Error(`GitHub answered ${status} when protecting ${branch}`);
}

export async function branchIsProtected(repo: Repo, branch: string): Promise<boolean> {
  const { status } = await gh<unknown>(`/repos/${repo.owner}/${repo.name}/branches/${encodeURIComponent(branch)}/protection`);
  return status === 200;
}

export async function deleteBranch(repo: Repo, branch: string): Promise<void> {
  await gh(`/repos/${repo.owner}/${repo.name}/git/refs/heads/${encodeURIComponent(branch)}`, { method: 'DELETE' });
}

// --- Onboarding: files and secrets -----------------------------------------

export async function getFile(repo: Repo, path: string, ref: string): Promise<{ text: string; sha: string } | null> {
  const { status, body } = await gh<{ content: string; sha: string }>(
    `/repos/${repo.owner}/${repo.name}/contents/${path}?ref=${encodeURIComponent(ref)}`,
  );
  if (status !== 200) return null;
  return { text: Buffer.from(body.content, 'base64').toString('utf8'), sha: body.sha };
}

// When a path last changed on a ref (project memory age, OP #722). Null if GitHub does not say or nothing touched it.
export async function lastCommitDate(repo: Repo, path: string, ref: string): Promise<string | null> {
  const { status, body } = await gh<{ commit: { committer: { date: string } } }[]>(
    `/repos/${repo.owner}/${repo.name}/commits?path=${encodeURIComponent(path)}&sha=${encodeURIComponent(ref)}&per_page=1`,
  );
  return status === 200 && Array.isArray(body) ? body[0]?.commit.committer.date ?? null : null;
}

// A file's bytes at a ref, for reading. A folder comes back as 'dir'.
export async function readFileBytes(repo: Repo, path: string, ref: string): Promise<{ kind: 'file' | 'dir' | 'missing'; buffer?: Buffer }> {
  const { status, body } = await gh<{ content?: string; encoding?: string; type?: string; size?: number; download_url?: string | null } | unknown[]>(
    `/repos/${repo.owner}/${repo.name}/contents/${path.split('/').map(encodeURIComponent).join('/')}?ref=${encodeURIComponent(ref)}`,
  );
  if (status !== 200 || !body) return { kind: 'missing' };
  if (Array.isArray(body)) return { kind: 'dir' };
  const f = body as { content?: string; encoding?: string; type?: string };
  if (f.type && f.type !== 'file') return { kind: 'missing' };
  if (f.encoding === 'base64' && typeof f.content === 'string') return { kind: 'file', buffer: Buffer.from(f.content, 'base64') };
  // Files over 1 MB come without content: read the raw bytes.
  const raw = await fetch(`${api}/repos/${repo.owner}/${repo.name}/contents/${path.split('/').map(encodeURIComponent).join('/')}?ref=${encodeURIComponent(ref)}`, {
    headers: { Accept: 'application/vnd.github.raw+json', Authorization: `Bearer ${config.githubToken}`, 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'openpocket' },
  });
  return raw.status === 200 ? { kind: 'file', buffer: Buffer.from(await raw.arrayBuffer()) } : { kind: 'missing' };
}

export async function listWorkflowFiles(repo: Repo, ref: string): Promise<string[]> {
  const { status, body } = await gh<{ name: string; type: string }[]>(
    `/repos/${repo.owner}/${repo.name}/contents/.github/workflows?ref=${encodeURIComponent(ref)}`,
  );
  if (status !== 200 || !Array.isArray(body)) return [];
  return body.filter((f) => f.type === 'file' && /\.ya?ml$/.test(f.name)).map((f) => `.github/workflows/${f.name}`);
}

// Creates or updates one file with one commit. Returns false if unchanged.
export async function putFile(repo: Repo, path: string, branch: string, text: string, message: string): Promise<boolean> {
  return putFileBytes(repo, path, branch, Buffer.from(text, 'utf8'), message);
}

export async function putFileBytes(repo: Repo, path: string, branch: string, data: Buffer, message: string): Promise<boolean> {
  const url = `/repos/${repo.owner}/${repo.name}/contents/${path.split('/').map(encodeURIComponent).join('/')}`;
  const { status: cs, body: cb } = await gh<{ content?: string; sha?: string }>(`${url}?ref=${encodeURIComponent(branch)}`);
  const current = cs === 200 && cb?.sha ? cb : null;
  if (current?.content && Buffer.from(current.content, 'base64').equals(data)) return false;
  const { status, body } = await gh<{ message?: string }>(url, {
    method: 'PUT',
    body: JSON.stringify({
      message,
      branch,
      content: data.toString('base64'),
      ...(current ? { sha: current.sha } : {}),
    }),
  });
  if (status !== 200 && status !== 201) {
    throw new Error(`Couldn't write ${path} to ${repo.owner}/${repo.name}: ${body?.message ?? status}`);
  }
  return true;
}

// Actions secrets must be sealed with the repo's public key before upload.
export async function setSecret(repo: Repo, name: string, value: string): Promise<void> {
  const sodium = (await import('libsodium-wrappers')).default;
  await sodium.ready;
  const { status, body: key } = await gh<{ key_id: string; key: string; message?: string }>(
    `/repos/${repo.owner}/${repo.name}/actions/secrets/public-key`,
  );
  if (status !== 200) throw new Error(`Couldn't read the secrets key of ${repo.owner}/${repo.name}: ${key?.message ?? status}`);
  const sealed = sodium.crypto_box_seal(sodium.from_string(value), sodium.from_base64(key.key, sodium.base64_variants.ORIGINAL));
  const res = await gh<{ message?: string }>(`/repos/${repo.owner}/${repo.name}/actions/secrets/${name}`, {
    method: 'PUT',
    body: JSON.stringify({ encrypted_value: sodium.to_base64(sealed, sodium.base64_variants.ORIGINAL), key_id: key.key_id }),
  });
  if (res.status !== 201 && res.status !== 204) {
    throw new Error(`Couldn't set ${name} on ${repo.owner}/${repo.name}: ${res.body?.message ?? res.status}`);
  }
}

// Names of the repo's Actions secrets, or null when the token may not read them.
export async function listSecretNames(repo: Repo): Promise<string[] | null> {
  const names: string[] = [];
  for (let page = 1; page <= 10; page++) {
    const { status, body } = await gh<{ secrets?: { name: string }[] }>(`/repos/${repo.owner}/${repo.name}/actions/secrets?per_page=100&page=${page}`);
    if (status !== 200) return null;
    const got = body.secrets ?? [];
    names.push(...got.map((x) => x.name));
    if (got.length < 100) break;
  }
  return names;
}

// A repo Actions variable (plain text, readable by workflows as `vars.NAME`). Null when it is not set; undefined when
// GitHub won't say (the token lacks the Variables permission, or the repo can't be read).
export async function getVariable(repo: Repo, name: string): Promise<string | null | undefined> {
  const { status, body } = await gh<{ value?: string }>(`/repos/${repo.owner}/${repo.name}/actions/variables/${name}`);
  if (status === 200) return body?.value ?? '';
  if (status === 404) return null;
  return undefined;
}

// Creates or updates a repo Actions variable. Needs the token's "Variables: read and write" permission.
export async function setVariable(repo: Repo, name: string, value: string): Promise<void> {
  const path = `/repos/${repo.owner}/${repo.name}/actions/variables`;
  const upd = await gh<{ message?: string }>(`${path}/${name}`, { method: 'PATCH', body: JSON.stringify({ name, value }) });
  if (upd.status === 204) return;
  if (upd.status === 404) {
    const add = await gh<{ message?: string }>(path, { method: 'POST', body: JSON.stringify({ name, value }) });
    if (add.status === 201) return;
    throw new Error(`Couldn't set ${name} on ${repo.owner}/${repo.name}: ${add.body?.message ?? add.status}. Give OpenPocket's GitHub token "Variables: read and write" on this repo.`);
  }
  throw new Error(`Couldn't set ${name} on ${repo.owner}/${repo.name}: ${upd.body?.message ?? upd.status}. Give OpenPocket's GitHub token "Variables: read and write" on this repo.`);
}

// --- Running a task ---------------------------------------------------------

// Which coding workflow file each repo has: apps onboarded before the rename
// still only have the old one. Remembered so the fallback costs one call, once.
const workflowNames = new Map<string, string>();
const repoKey = (repo: Repo, workflow: string) => `${repo.owner}/${repo.name}/${workflow}`;

export function resetWorkflowNames(): void {
  workflowNames.clear();
}

async function dispatchFile(repo: Repo, workflow: string, ref: string, inputs: Record<string, string>) {
  return gh<{ message?: string }>(`/repos/${repo.owner}/${repo.name}/actions/workflows/${workflow}/dispatches`, {
    method: 'POST',
    body: JSON.stringify({ ref, inputs }),
  });
}

export async function dispatch(repo: Repo, workflow: string, ref: string, inputs: Record<string, string>): Promise<void> {
  const key = repoKey(repo, workflow);
  const hasLegacy = workflow === 'openpocket.yml';
  const first = hasLegacy ? (workflowNames.get(key) ?? workflow) : workflow;
  let { status, body } = await dispatchFile(repo, first, ref, inputs);
  if (status === 404 && hasLegacy) {
    // No openpocket.yml in that repo yet: try the pre-rename file (or, if the cache said legacy, the new one).
    const other = first === workflow ? LEGACY_WORKFLOW_FILE : workflow;
    const retry = await dispatchFile(repo, other, ref, inputs);
    if (retry.status === 204 || retry.status === 200) workflowNames.set(key, other);
    if (retry.status !== 404) ({ status, body } = retry);
    else {
      workflowNames.delete(key);
      throw new Error(
        `${repo.owner}/${repo.name} has no ${workflow} or ${LEGACY_WORKFLOW_FILE} workflow. Re-sync the project so OpenPocket can add it.`,
      );
    }
  }
  if (status !== 204 && status !== 200) {
    throw new Error(`GitHub wouldn't start the workflow: ${body?.message ?? status}`);
  }
}

export interface Run {
  id: number;
  url: string;
  status: string; // queued | in_progress | completed
  conclusion: string | null;
  startedAt: string;
  createdAt: string;
}

// Dispatch doesn't return the run, so the workflow names itself after the
// task ("OpenPocket #12: …") and is found by that.
export async function findRun(repo: Repo, workflow: string, taskId: number, since?: string | null): Promise<Run | null> {
  const sinceMs = since ? new Date(since).getTime() - 5000 : 0;
  // Newest first. A run from before the dispatch (`since`) is a different run.
  const look = async (file: string) => (await listRuns(repo, file, '')).find((r) => (titleIsTask(r.title, taskId) || runIsTaskRef(r.title, idRef(taskId))) && new Date(r.run.createdAt).getTime() >= sinceMs)?.run ?? null;
  // A run started under the old workflow file (before the rename) is still found.
  return (await look(workflow)) ?? (workflow === 'openpocket.yml' ? await look(LEGACY_WORKFLOW_FILE) : null);
}

// The newest manually started run of a workflow (on a branch) created at or after `since`.
export async function findRunSince(repo: Repo, workflow: string, branch: string, since: string): Promise<Run | null> {
  const sinceMs = new Date(since).getTime() - 5000;
  const runs = await listRuns(repo, workflow, `&branch=${encodeURIComponent(branch)}`);
  if (!runs.length && workflow === 'openpocket.yml') runs.push(...(await listRuns(repo, LEGACY_WORKFLOW_FILE, `&branch=${encodeURIComponent(branch)}`)));
  return runs.find((r) => new Date(r.run.createdAt).getTime() >= sinceMs)?.run ?? null;
}

async function listRuns(repo: Repo, workflow: string, extra: string): Promise<{ title: string; run: Run }[]> {
  const { status, body } = await gh<{
    workflow_runs: { id: number; html_url: string; status: string; conclusion: string | null; display_title: string; run_started_at: string; created_at: string }[];
  }>(`/repos/${repo.owner}/${repo.name}/actions/workflows/${workflow}/runs?event=workflow_dispatch&per_page=30${extra}`);
  if (status !== 200) return [];
  return body.workflow_runs.map((r) => ({
    title: r.display_title,
    run: { id: r.id, url: r.html_url, status: r.status, conclusion: r.conclusion, startedAt: r.run_started_at, createdAt: r.created_at ?? r.run_started_at },
  }));
}

export async function createPull(
  repo: Repo,
  head: string,
  base: string,
  title: string,
  body: string,
  taskId: number,
): Promise<{ number: number; url: string }> {
  const res = await gh<{ number: number; html_url: string; message?: string; errors?: { message?: string }[] }>(
    `/repos/${repo.owner}/${repo.name}/pulls`,
    { method: 'POST', body: JSON.stringify({ head, base, title: prefixTitle(taskId, title), body }) },
  );
  if (res.status === 201) return { number: res.body.number, url: res.body.html_url };
  // Already open (a re-run of the same task): use that one.
  const existing = await findPull(repo, head);
  if (existing) return { number: existing.number, url: existing.url };
  throw new Error(`Couldn't open the pull request: ${res.body?.errors?.[0]?.message ?? res.body?.message ?? res.status}`);
}

// Points an open pull request at another base branch (OP #696: a task's PR targets its feature branch). The base GitHub
// answers with is returned, so the caller knows nothing was left on the wrong branch. Already there: no change.
export async function retargetPull(repo: Repo, number: number, base: string): Promise<{ ok: boolean; base: string | null; changed?: boolean; message?: string }> {
  const cur = await gh<{ base?: { ref?: string }; state?: string }>(`/repos/${repo.owner}/${repo.name}/pulls/${number}`);
  if (cur.status === 200 && cur.body.base?.ref === base) return { ok: true, base, changed: false };
  if (cur.status === 200 && cur.body.state && cur.body.state !== 'open') return { ok: false, base: cur.body.base?.ref ?? null, message: 'The pull request is not open.' };
  const { status, body } = await gh<{ base?: { ref?: string }; message?: string; errors?: { message?: string }[] }>(`/repos/${repo.owner}/${repo.name}/pulls/${number}`, {
    method: 'PATCH',
    body: JSON.stringify({ base }),
  });
  if (status !== 200) return { ok: false, base: null, message: body?.errors?.[0]?.message ?? body?.message ?? String(status) };
  return { ok: body.base?.ref === base, base: body.base?.ref ?? null, changed: true };
}

// A pull request that isn't a task's (onboarding rules): same branch -> reuse the open one.
export async function openPlainPull(repo: Repo, head: string, base: string, title: string, body: string): Promise<{ number: number; url: string }> {
  const existing = await findPull(repo, head);
  if (existing) return { number: existing.number, url: existing.url };
  const res = await gh<{ number: number; html_url: string; message?: string }>(`/repos/${repo.owner}/${repo.name}/pulls`, {
    method: 'POST',
    body: JSON.stringify({ head, base, title, body }),
  });
  if (res.status !== 201) throw new Error(`Couldn't open the pull request: ${res.body?.message ?? res.status}`);
  return { number: res.body.number, url: res.body.html_url };
}

export async function commentOnPull(repo: Repo, number: number, body: string): Promise<void> {
  await gh(`/repos/${repo.owner}/${repo.name}/issues/${number}/comments`, {
    method: 'POST',
    body: JSON.stringify({ body }),
  });
}

// Cancelling lets the workflow's always() steps run, so commits made so far
// are still pushed and reported. False if the run already finished.
export async function cancelRun(repo: Repo, runId: number): Promise<boolean> {
  const { status } = await gh(`/repos/${repo.owner}/${repo.name}/actions/runs/${runId}/cancel`, { method: 'POST' });
  return status === 202;
}

// Re-runs a finished workflow run (all jobs), for a cancelled preview deploy.
export async function rerunRun(repo: Repo, runId: number): Promise<boolean> {
  const { status } = await gh(`/repos/${repo.owner}/${repo.name}/actions/runs/${runId}/rerun`, { method: 'POST' });
  return status === 201;
}

export interface CheckRun { id: number; name: string; path?: string; workflowId?: number; status: string; conclusion: string | null; url: string; createdAt: string }

export type RerunPlan =
  | { action: 'rerun'; run: CheckRun }
  | { action: 'refuse'; reason: 'running' | 'passing' | 'none'; run?: CheckRun };

// Pure: what to re-run among a commit's workflow runs. Only the newest run of each
// workflow counts. Anything still running refuses; otherwise the newest failed or
// cancelled run is the one; none of those means the checks pass (or there are none).
export function planRerun(all: CheckRun[]): RerunPlan {
  const groups = new Map<string, CheckRun[]>();
  for (const r of all) { const k = workflowKey(r); groups.set(k, [...(groups.get(k) ?? []), r]); }
  const newest = (xs: CheckRun[]) => xs.reduce((a, b) => (Date.parse(b.createdAt) > Date.parse(a.createdAt) ? b : a));
  // Same rule as summarizeRuns: a cancelled duplicate never outranks a finished sibling of its workflow.
  const runs = [...groups.values()].map((xs) => {
    const live = xs.filter((r) => r.status !== 'completed');
    if (live.length) return newest(live);
    const real = xs.filter((r) => r.conclusion !== 'cancelled');
    return newest(real.length ? real : xs);
  });
  if (!runs.length) return { action: 'refuse', reason: 'none' };
  const running = runs.find((r) => r.status !== 'completed');
  if (running) return { action: 'refuse', reason: 'running', run: running };
  const ok = new Set(['success', 'neutral', 'skipped']);
  const bad = runs.filter((r) => !ok.has(r.conclusion ?? '')).sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  return bad[0] ? { action: 'rerun', run: bad[0] } : { action: 'refuse', reason: 'passing', run: runs[0] };
}

export async function runsForSha(repo: Repo, sha: string): Promise<CheckRun[] | null> {
  const { status, body } = await gh<{ workflow_runs: { id: number; name: string; path?: string; workflow_id?: number; status: string; conclusion: string | null; html_url: string; created_at?: string; run_started_at?: string }[] }>(
    `/repos/${repo.owner}/${repo.name}/actions/runs?head_sha=${sha}&per_page=100`,
  );
  if (status !== 200) return null;
  return (await settleCancelledRuns(repo, body?.workflow_runs ?? [])).map((r) => ({ id: r.id, name: r.name, path: r.path, workflowId: r.workflow_id, status: r.status, conclusion: r.conclusion, url: r.html_url, createdAt: r.run_started_at ?? r.created_at ?? '' }));
}

// True when no job of the run got as far as passing or failing (cancelled before it started).
export async function runNeverStarted(repo: Repo, runId: number): Promise<boolean> {
  const { status, body } = await gh<{ jobs: { conclusion: string | null }[] }>(`/repos/${repo.owner}/${repo.name}/actions/runs/${runId}/jobs?per_page=100`);
  if (status !== 200) return false;
  return !(body?.jobs ?? []).some((j) => j.conclusion === 'success' || j.conclusion === 'failure');
}

export async function rerunFailedJobs(repo: Repo, runId: number): Promise<boolean> {
  const { status } = await gh(`/repos/${repo.owner}/${repo.name}/actions/runs/${runId}/rerun-failed-jobs`, { method: 'POST' });
  return status === 201;
}

// True when `ancestor` is contained in `head` (head is the same commit or ahead of it).
// Moves `branch` to `sha` with force: false, so GitHub refuses anything but a fast-forward (OP T31).
export async function fastForwardBranch(repo: Repo, branch: string, sha: string): Promise<{ ok: true } | { ok: false; reason: 'not_ff' | 'error'; message?: string }> {
  const { status, body } = await gh<{ message?: string }>(`/repos/${repo.owner}/${repo.name}/git/refs/heads/${encodeURIComponent(branch)}`, {
    method: 'PATCH',
    body: JSON.stringify({ sha, force: false }),
  });
  if (status === 200) return { ok: true };
  if (status === 422) return { ok: false, reason: 'not_ff', message: body?.message };
  return { ok: false, reason: 'error', message: body?.message ?? `GitHub answered ${status}` };
}

export async function isAncestor(repo: Repo, ancestor: string, head: string): Promise<boolean> {
  if (ancestor === head) return true;
  const { status, body } = await gh<{ status?: string }>(`/repos/${repo.owner}/${repo.name}/compare/${ancestor}...${head}`);
  return status === 200 && (body?.status === 'ahead' || body?.status === 'identical');
}

export interface PushRun {
  id: number;
  sha: string;
  status: string;
}

// Runs of a workflow started by a push to `branch` that have not finished.
export async function unfinishedPushRuns(repo: Repo, workflow: string, branch: string): Promise<PushRun[]> {
  const out: PushRun[] = [];
  for (const status of ['queued', 'in_progress', 'waiting']) {
    const { status: code, body } = await gh<{ workflow_runs: { id: number; head_sha: string; status: string }[] }>(
      `/repos/${repo.owner}/${repo.name}/actions/workflows/${workflow}/runs?event=push&branch=${encodeURIComponent(branch)}&status=${status}&per_page=30`,
    );
    if (code === 200) out.push(...body.workflow_runs.map((r) => ({ id: r.id, sha: r.head_sha, status: r.status })));
  }
  return out;
}

// --- Production deploy runs --------------------------------------------------

type RawRun = { id: number; html_url: string; status: string; conclusion: string | null; head_sha: string; event: string; head_branch?: string | null; created_at: string; run_started_at?: string | null; run_attempt?: number; path?: string; failedJob?: string };
const toDeployRun = (r: RawRun): DeployRun => ({
  id: r.id, url: r.html_url, status: r.status, conclusion: r.conclusion, headSha: r.head_sha, event: r.event, headBranch: r.head_branch ?? null, createdAt: r.created_at, startedAt: r.run_started_at ?? r.created_at, attempt: r.run_attempt ?? 1, ...(r.failedJob ? { failedJob: r.failedJob } : {}),
});

export const isDeployWorkflowPath = (path: string | undefined): boolean => !path || !/(^|[\/_.-])(test|tests|ci|check|checks|lint|preview|pr|codeql|label|stale)([._-]|\.ya?ml$)/i.test(path.split('/').pop() ?? '');

// The app's deploy.yml runs that can carry a merge to production: the push
// to the default branch (matched by SHA) and later runs from that branch
// (a re-run by dispatch). A run waiting for Environment approval has the
// status "waiting"; its page is where the approval is given.
export async function prodRuns(repo: Repo, branch: string, sha: string, workflow = 'deploy.yml'): Promise<DeployRun[]> {
  const base = `/repos/${repo.owner}/${repo.name}/actions/workflows/${encodeURIComponent(workflow)}/runs`;
  const [exact, recent] = await Promise.all([
    gh<{ workflow_runs: RawRun[] }>(`${base}?head_sha=${sha}&per_page=30`),
    gh<{ workflow_runs: RawRun[] }>(`${base}?branch=${encodeURIComponent(branch)}&per_page=30`),
  ]);
  const all = new Map<number, DeployRun>();
  // OP #778: a run GitHub calls cancelled because one of its jobs failed (fail-fast) is a failed deploy, naming that job.
  const settled = await settleCancelledRuns(repo, [...(exact.body?.workflow_runs ?? []), ...(recent.body?.workflow_runs ?? [])]);
  for (const r of settled) {
    if (r.event === 'push' || r.event === 'workflow_dispatch') all.set(r.id, toDeployRun(r));
  }
  const mine = onProdBranch([...all.values()], branch);
  if (mine.length) return mine;
  // A declared production workflow (the project contract) is the only deploy: never guess among other workflows.
  if (workflow !== 'deploy.yml') return [];
  // No deploy.yml (Firebase Hosting and others keep the live step in another workflow):
  // the push-to-main runs of every workflow for the commit are the deploy.
  const any = `/repos/${repo.owner}/${repo.name}/actions/runs`;
  const [byExact, byBranch] = await Promise.all([
    gh<{ workflow_runs: RawRun[] }>(`${any}?head_sha=${sha}&event=push&per_page=50`),
    gh<{ workflow_runs: RawRun[] }>(`${any}?branch=${encodeURIComponent(branch)}&event=push&per_page=50`),
  ]);
  const seen = new Map<number, DeployRun>();
  // Only workflows that deploy: a failing test, lint or preview run on main is not a failed production deploy.
  for (const r of [...(byExact.body?.workflow_runs ?? []), ...(byBranch.body?.workflow_runs ?? [])]) if (isDeployWorkflowPath(r.path)) seen.set(r.id, toDeployRun(r));
  return collapseBySha(onProdBranch([...seen.values()], branch));
}

// True when `head` contains commit `base` (so a run of head also deployed base).
export async function contains(repo: Repo, base: string, head: string): Promise<boolean> {
  const { status, body } = await gh<{ status?: string }>(`/repos/${repo.owner}/${repo.name}/compare/${base}...${head}`);
  return status === 200 && (body?.status === 'ahead' || body?.status === 'identical');
}

// Bodies of a pull request's comments, oldest first (the preview action posts its link there).
export async function pullComments(repo: Repo, number: number): Promise<string[]> {
  const { status, body } = await gh<{ body?: string }[]>(`/repos/${repo.owner}/${repo.name}/issues/${number}/comments?per_page=100`);
  return status === 200 && Array.isArray(body) ? body.map((c) => c.body ?? '') : [];
}

// --- Run progress: jobs and steps of a run, for the progress bar and its estimate.
export interface RunJobs {
  jobs: import('./details.js').Job[];
  startedAt: Record<string, string | null>; // "job/step" -> start time
}
export interface RunInfo { id: number; name: string; title: string; status: string; conclusion: string | null; workflowPath: string; event: string; headSha: string }

type RawRunLite = { id: number; name: string; display_title: string; status: string; conclusion: string | null; path: string; event: string; head_sha: string };
const toInfo = (r: RawRunLite): RunInfo => ({ id: r.id, name: r.name, title: r.display_title, status: r.status, conclusion: r.conclusion, workflowPath: r.path ?? '', event: r.event, headSha: r.head_sha });
const secs = (a: string | null, b: string | null): number | null => {
  if (!a || !b) return null;
  const s = (Date.parse(b) - Date.parse(a)) / 1000;
  return Number.isFinite(s) && s >= 0 ? Math.round(s) : null;
};

export async function runJobs(repo: Repo, runId: number): Promise<RunJobs | null> {
  const { status, body } = await gh<{ jobs: { id: number; name: string; status: string; conclusion: string | null; started_at: string | null; completed_at: string | null; steps?: { name: string; status: string; conclusion: string | null; started_at: string | null; completed_at: string | null }[] }[] }>(
    `/repos/${repo.owner}/${repo.name}/actions/runs/${runId}/jobs?per_page=30`,
  );
  if (status !== 200) return null;
  const startedAt: Record<string, string | null> = {};
  const jobs = body.jobs.map((j) => ({
    id: j.id, name: j.name, status: j.status, conclusion: j.conclusion, seconds: secs(j.started_at, j.completed_at),
    steps: (j.steps ?? []).map((s) => {
      startedAt[`${j.name}/${s.name}`] = s.started_at;
      return { name: s.name, status: s.status, conclusion: s.conclusion, seconds: secs(s.started_at, s.completed_at) };
    }),
  }));
  return { jobs, startedAt };
}

// Runs on a branch that have not finished.
export async function unfinishedRuns(repo: Repo, branch: string): Promise<RunInfo[]> {
  const base = `/repos/${repo.owner}/${repo.name}/actions/runs?branch=${encodeURIComponent(branch)}&per_page=20`;
  const [a, b] = await Promise.all([gh<{ workflow_runs: RawRunLite[] }>(`${base}&status=in_progress`), gh<{ workflow_runs: RawRunLite[] }>(`${base}&status=queued`)]);
  return [...(a.body?.workflow_runs ?? []), ...(b.body?.workflow_runs ?? [])].map(toInfo);
}

export async function getRunInfo(repo: Repo, runId: number): Promise<RunInfo | null> {
  const { status, body } = await gh<RawRunLite>(`/repos/${repo.owner}/${repo.name}/actions/runs/${runId}`);
  return status === 200 ? toInfo(body) : null;
}

// The newest successful runs of one workflow file (by its path), newest first.
export async function successfulRuns(repo: Repo, workflowFile: string, limit: number): Promise<number[]> {
  const { status, body } = await gh<{ workflow_runs: { id: number }[] }>(
    `/repos/${repo.owner}/${repo.name}/actions/workflows/${encodeURIComponent(workflowFile)}/runs?status=success&per_page=${limit}`,
  );
  return status === 200 ? body.workflow_runs.map((r) => r.id) : [];
}

// GitHub deployments for a commit with their newest status (Vercel's preview shows up here).
export async function deploymentsForSha(repo: Repo, sha: string): Promise<import('./vercelpreview.js').Deployment[]> {
  const { status, body } = await gh<{ id: number; environment: string }[]>(`/repos/${repo.owner}/${repo.name}/deployments?sha=${encodeURIComponent(sha)}&per_page=10`);
  if (status !== 200 || !Array.isArray(body)) return [];
  const out: import('./vercelpreview.js').Deployment[] = [];
  for (const d of body.slice(0, 5)) {
    const r = await gh<{ state: string; environment_url?: string; target_url?: string; log_url?: string }[]>(`/repos/${repo.owner}/${repo.name}/deployments/${d.id}/statuses?per_page=1`);
    const s = r.status === 200 && Array.isArray(r.body) ? r.body[0] : undefined;
    out.push({ environment: d.environment, statuses: s ? [{ state: s.state, environmentUrl: s.environment_url || null, targetUrl: s.target_url || s.log_url || null }] : [] });
  }
  return out;
}

// --- Actions minutes and billing (actionsbilling.ts, plan #325 part 2). Read-only.
export interface RecentRun { id: number; name: string; title: string; path: string; event: string; status: string; conclusion: string | null; startedAt: string | null; branch?: string | null; attempt?: number | null; prNumber?: number | null }

// Finished runs created since `sinceIso`, newest first (one page of 100).
export async function completedRunsSince(repo: Repo, sinceIso: string): Promise<RecentRun[]> {
  const { status, body } = await gh<{ workflow_runs: (RawRunLite & { run_started_at: string | null; created_at: string; head_branch?: string | null; run_attempt?: number; pull_requests?: { number: number }[] })[] }>(
    `/repos/${repo.owner}/${repo.name}/actions/runs?status=completed&created=%3E%3D${encodeURIComponent(sinceIso.slice(0, 10))}&per_page=100`,
  );
  if (status !== 200) return [];
  return (body.workflow_runs ?? []).map((r) => ({ id: r.id, name: r.name, title: r.display_title, path: r.path ?? '', event: r.event, status: r.status, conclusion: r.conclusion, startedAt: r.run_started_at ?? r.created_at, branch: r.head_branch ?? null, attempt: r.run_attempt ?? 1, prNumber: r.pull_requests?.[0]?.number ?? null }));
}

// Every job of a run with its own start and end (the ledger bills per job, GitHub rounds each up to a minute).
export async function runJobsRaw(repo: Repo, runId: number): Promise<{ id: number; name: string; conclusion: string | null; started_at: string | null; completed_at: string | null; labels?: string[] }[] | null> {
  const { status, body } = await gh<{ jobs: { id: number; name: string; conclusion: string | null; started_at: string | null; completed_at: string | null; labels?: string[] }[] }>(`/repos/${repo.owner}/${repo.name}/actions/runs/${runId}/jobs?per_page=100&filter=all`);
  return status === 200 ? body.jobs ?? [] : null;
}

export async function runTiming(repo: Repo, runId: number): Promise<unknown | null> {
  const { status, body } = await gh<unknown>(`/repos/${repo.owner}/${repo.name}/actions/runs/${runId}/timing`);
  return status === 200 ? body : null;
}

export type BillingRead<T> = { ok: true; body: T } | { ok: false; reason: string };

// The owner's billing usage report for a month. Tries a user account, then an organisation. A token
// without billing access gets a plain reason, never an exception.
export async function billingUsage(owner: string, year: number, month: number): Promise<BillingRead<unknown>> {
  return billingGet(owner, `usage?year=${year}&month=${month}`);
}

// The owner's older Actions minutes report (already multiplied by runner type).
export async function billingActionsMinutes(owner: string): Promise<BillingRead<unknown>> {
  return billingGet(owner, 'actions');
}

// The owner's budgets (organisations; personal accounts may not have the endpoint).
export async function billingBudgets(owner: string): Promise<BillingRead<unknown>> {
  return billingGet(owner, 'budgets');
}

async function billingGet(owner: string, tail: string): Promise<BillingRead<unknown>> {
  let last = 'GitHub billing could not be read';
  for (const base of [`/users/${owner}/settings/billing`, `/organizations/${owner}/settings/billing`]) {
    try {
      const { status, body } = await gh<unknown>(`${base}/${tail}`);
      if (status === 200) return { ok: true, body };
      last = status === 403 || status === 401 ? 'the GitHub token cannot read billing (it needs billing read access)' : status === 404 ? 'GitHub billing was not found for this owner (or the token has no billing access)' : `GitHub billing answered ${status}`;
    } catch (err) {
      last = (err as Error).message;
    }
  }
  return { ok: false, reason: last };
}

export async function getPullBody(repo: Repo, number: number): Promise<string | null> {
  const { status, body } = await gh<{ body: string | null }>(`/repos/${repo.owner}/${repo.name}/pulls/${number}`);
  return status === 200 ? body.body ?? '' : null;
}

// `doctor` (OP T37): the token's user, or the status GitHub answered.
export async function whoamiToken(): Promise<{ login: string } | { status: number }> {
  const { status, body } = await gh<{ login?: string }>('/user');
  return status === 200 && body?.login ? { login: body.login } : { status };
}

// `doctor`: can the token see the repo, and read its Actions secrets (the Secrets permission)?
export async function repoAccess(repo: Repo): Promise<{ repo: boolean; secrets: boolean }> {
  if (!(await getRepo(repo))) return { repo: false, secrets: false };
  return { repo: true, secrets: (await listSecretNames(repo)) !== null };
}

// A pull request from `head` into `base` (a feature branch, plan #554), reusing an open one with the same two ends.
// Unlike openPlainPull this never reuses a task's own pull request into the default branch.
export async function openPullInto(repo: Repo, head: string, base: string, title: string, body: string): Promise<{ number: number; url: string }> {
  const open = await gh<{ number: number; html_url: string }[]>(
    `/repos/${repo.owner}/${repo.name}/pulls?state=open&head=${encodeURIComponent(`${repo.owner}:${head}`)}&base=${encodeURIComponent(base)}`,
  );
  if (open.status === 200 && Array.isArray(open.body) && open.body[0]) return { number: open.body[0].number, url: open.body[0].html_url };
  const res = await gh<{ number: number; html_url: string; message?: string }>(`/repos/${repo.owner}/${repo.name}/pulls`, {
    method: 'POST',
    body: JSON.stringify({ head, base, title, body }),
  });
  if (res.status !== 201) throw new Error(`Couldn't open the pull request: ${res.body?.message ?? res.status}`);
  return { number: res.body.number, url: res.body.html_url };
}

// Reverts a merge commit by adding a commit on `branch` (never rewriting history). Exact only when the merge is the
// branch's head: the new commit then has the tree of the merge's first parent. When something was merged after it,
// the undo is a real three-way merge, which this does not attempt: it answers 'conflict' and the caller hands it
// to the conflict resolver and then the owner.
export async function revertMergeCommit(repo: Repo, branch: string, mergeSha: string, message: string): Promise<{ result: 'reverted' | 'conflict' | 'error'; sha?: string; message?: string }> {
  const base = `/repos/${repo.owner}/${repo.name}`;
  const head = await headSha(repo, branch);
  if (!head) return { result: 'error', message: `There is no ${branch} branch.` };
  const merge = await gh<{ parents?: { sha: string }[]; message?: string }>(`${base}/git/commits/${mergeSha}`);
  if (merge.status !== 200 || !merge.body.parents?.length) return { result: 'error', message: merge.body?.message ?? `GitHub answered ${merge.status} for ${mergeSha}` };
  if (merge.body.parents.length < 2) return { result: 'error', message: `${mergeSha.slice(0, 7)} is not a merge commit.` };
  if (head !== mergeSha) return { result: 'conflict', message: `Something was merged into ${branch} after it.` };
  const parent = await gh<{ tree?: { sha: string }; message?: string }>(`${base}/git/commits/${merge.body.parents[0]!.sha}`);
  if (parent.status !== 200 || !parent.body.tree) return { result: 'error', message: parent.body?.message ?? `GitHub answered ${parent.status}` };
  const made = await gh<{ sha?: string; message?: string }>(`${base}/git/commits`, {
    method: 'POST',
    body: JSON.stringify({ message, tree: parent.body.tree.sha, parents: [head] }),
  });
  if (made.status !== 201 || !made.body.sha) return { result: 'error', message: made.body?.message ?? `GitHub answered ${made.status}` };
  const moved = await gh<{ message?: string }>(`${base}/git/refs/heads/${encodeURIComponent(branch)}`, { method: 'PATCH', body: JSON.stringify({ sha: made.body.sha, force: false }) });
  if (moved.status !== 200) return { result: 'error', message: moved.body?.message ?? `GitHub answered ${moved.status}` };
  return { result: 'reverted', sha: made.body.sha };
}

// --- Per-repo webhook (OP #612) -----------------------------------------------------------------------

export interface RepoHook { id: number; active: boolean; events: string[]; config: { url?: string } }

export async function listHooks(repo: Repo): Promise<RepoHook[]> {
  const { status, body } = await gh<RepoHook[] & { message?: string }>(`/repos/${repo.owner}/${repo.name}/hooks?per_page=100`);
  if (status !== 200) throw new Error(`Couldn't read the webhooks of ${repo.owner}/${repo.name} (${status}). The token needs admin access to the repo's webhooks.`);
  return body;
}

const hookBody = (url: string, secret: string, events: readonly string[]) => JSON.stringify({
  name: 'web', active: true, events, config: { url, content_type: 'json', secret, insecure_ssl: '0' },
});

export async function createHook(repo: Repo, url: string, secret: string, events: readonly string[]): Promise<number> {
  const { status, body } = await gh<{ id: number; message?: string }>(`/repos/${repo.owner}/${repo.name}/hooks`, { method: 'POST', body: hookBody(url, secret, events) });
  if (status !== 201) throw new Error(`Couldn't create the webhook on ${repo.owner}/${repo.name}: ${body?.message ?? status}`);
  return body.id;
}

export async function updateHook(repo: Repo, id: number, url: string, secret: string, events: readonly string[]): Promise<void> {
  const { status, body } = await gh<{ message?: string }>(`/repos/${repo.owner}/${repo.name}/hooks/${id}`, { method: 'PATCH', body: hookBody(url, secret, events) });
  if (status !== 200) throw new Error(`Couldn't update the webhook on ${repo.owner}/${repo.name}: ${body?.message ?? status}`);
}

export async function deleteHook(repo: Repo, id: number): Promise<void> {
  const { status } = await gh<unknown>(`/repos/${repo.owner}/${repo.name}/hooks/${id}`, { method: 'DELETE' });
  if (status !== 204 && status !== 404) throw new Error(`Couldn't remove the webhook on ${repo.owner}/${repo.name} (${status}).`);
}

/** The newest delivery of a hook (status text and HTTP code), or null when none yet. */
export async function latestHookDelivery(repo: Repo, id: number): Promise<{ status: string; code: number } | null> {
  const { status, body } = await gh<{ status: string; status_code: number }[]>(`/repos/${repo.owner}/${repo.name}/hooks/${id}/deliveries?per_page=1`);
  const d = status === 200 ? body[0] : null;
  return d ? { status: d.status, code: d.status_code } : null;
}

/** Runs of any workflow on a commit that have not finished: the test for "is anything still running on the merge commit". */
export async function activeRunsOnSha(repo: Repo, sha: string): Promise<RunInfo[]> {
  const { status, body } = await gh<{ workflow_runs: RawRunLite[] }>(`/repos/${repo.owner}/${repo.name}/actions/runs?head_sha=${sha}&per_page=50`);
  if (status !== 200) return [];
  return body.workflow_runs.filter((r) => r.status !== 'completed').map(toInfo);
}

/** The first failed job of a run with its failed step, "browser: ui:check failed" (OP #744). Null when GitHub can not be read. */
export async function failedJobLabel(repo: Repo, runId: number): Promise<string | null> {
  const { status, body } = await gh<{ jobs: { name: string; conclusion: string | null; steps?: { name: string; conclusion: string | null }[] }[] }>(`/repos/${repo.owner}/${repo.name}/actions/runs/${runId}/jobs?per_page=100`);
  if (status !== 200) return null;
  const job = (body?.jobs ?? []).find((j) => j.conclusion === 'failure') ?? (body?.jobs ?? []).find((j) => j.conclusion === 'cancelled' || j.conclusion === 'timed_out');
  if (!job) return null;
  const step = (job.steps ?? []).find((s) => s.conclusion === 'failure');
  return step ? `${job.name}: ${step.name} failed` : `${job.name} failed`;
}
