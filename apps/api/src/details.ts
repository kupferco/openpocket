import { refOrId } from './taskref.js';
import { ownerCommands } from './manual.js';
import { config } from './config.js';
import { WORKFLOW_FILE } from './onboard.js';
import { LEGACY_WORKFLOW_FILE } from './legacy.js';
import { titleIsTask } from './tasktitle.js';
import { runIsTaskRef } from './runnames.js';
import { idRef } from './taskref.js';
import { SPECIFIC_ERROR } from './failure.js';

// Everything behind `task_details`: the PR, the Actions runs with their steps,
// and the log tail of what failed. Self-contained on purpose: it only reads
// GitHub and shares nothing with the status/progress code.

const api = 'https://api.github.com';
const LOG_LINES = 200;
const LOG_CHARS = 8000;
const BODY_CHARS = 1500;
const COMMENT_CHARS = 400;
const FULL_COMMENTS = 5;
const FULL_COMMENT_CHARS = 4000;
const MAX_FILES = 30;
const MAX_COMMENTS = 20;
const MAX_RUNS = 4;

export type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;

export interface DetailsRepo {
  owner: string;
  name: string;
}

export interface DetailsTask {
  id: number;
  title: string;
  branch: string;
  prNumber: number | null;
}

export interface Step {
  name: string;
  status: string;
  conclusion: string | null;
  seconds: number | null;
}
export interface Job {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
  seconds: number | null;
  steps: Step[];
}

const clip = (s: string | null | undefined, n: number) => {
  const t = (s ?? '').trim();
  return t.length > n ? t.slice(0, n) + '…' : t;
};

const indent = (s: string) => s.split('\n').map((l) => `    ${l}`).join('\n');

export const secondsBetween = (a: string | null | undefined, b: string | null | undefined): number | null => {
  if (!a || !b) return null;
  const s = (Date.parse(b) - Date.parse(a)) / 1000;
  return Number.isFinite(s) && s >= 0 ? Math.round(s) : null;
};

const dur = (s: number | null) => (s === null ? '' : s < 60 ? `${s}s` : `${Math.floor(s / 60)}m${String(s % 60).padStart(2, '0')}s`);
const failedConclusions = new Set(['failure', 'timed_out', 'cancelled', 'action_required', 'startup_failure']);
export const isFailed = (conclusion: string | null) => conclusion !== null && failedConclusions.has(conclusion);

// A step's state in words: done / running / failed / skipped / to come.
export function stepState(s: { status: string; conclusion: string | null }): string {
  if (s.status === 'completed') {
    if (s.conclusion === 'skipped') return 'skipped';
    return isFailed(s.conclusion) ? 'failed' : 'done';
  }
  return s.status === 'in_progress' ? 'running' : 'to come';
}

const ERROR_LINE = /(^|\W)(error|err!|fatal|failed|failure|exception|traceback|denied|cannot|can't|not found|exit code [1-9]|##\[error\]|timeout \d+ ?ms exceeded|waiting for (?:locator|selector|getBy)|resolved to hidden|FAIL\b)/i;
// Lines that look like errors but are routine: Postgres shutting down in the CI service container, Node
// deprecation/experimental warnings (DEP0169 url.parse, DEP0040 punycode, ...) and their "--trace-*" hints, npm warnings.
const NOISE = /logical replication launcher|background worker .* exited with exit code|database system is shut down|received fast shutdown request|checkpoint (starting|complete)|DeprecationWarning|ExperimentalWarning|\[DEP\d{4}\]|--trace-(?:deprecation|warnings)|^npm warn\b|^\(node:\d+\) (?:\[\w+\] )?Warning:/i;

// How telling an error line is: higher wins (the last entry of `errors`). The generic "exit code N" and
// "x failed (N)" summaries only say that it failed; Playwright, test and compiler lines say why.
const SUMMARY = /\bfailed \(\d+\)|\b\d+ (?:failing|failed)\b|^npm err!? (?:code|path|command|errno|lifecycle|a complete log)|^error: (?:process|command|lifecycle script) .*(?:failed|exited)|^error: script .* failed/i;
const SPECIFIC = SPECIFIC_ERROR;
// A line of the test reporter's recap (scripts/test-reporter.mjs): it names the file and the test, so it wins.
const TEST_RECAP = /^FAIL \S+\.test\.[cm]?[jt]sx?\s>\s/;
export function errorRank(line: string): number {
  if (GENERIC_EXIT.test(line)) return 0;
  if (SUMMARY.test(line)) return 1;
  if (TEST_RECAP.test(line)) return 4;
  if (SPECIFIC.test(line)) return 3;
  return 2;
}

// The error to report from a list of error lines (as `tailLog` returns them): the most telling one, with the
// Playwright context lines ("waiting for locator(...)", "resolved to hidden") after a browser timeout.
export function keyError(errors: string[]): string {
  const best = errors.at(-1) ?? '';
  if (!/waiting for|resolved to|timeout \d+ ?ms exceeded|\blocator\b/i.test(best)) return best;
  const pw = errors.filter((e) => /waiting for (?:locator|selector|getBy)|resolved to|timeout \d+ ?ms exceeded/i.test(e));
  const lines = [...new Set(pw.map((e) => e.replace(/^[-\s]+/, '')))];
  return lines.length > 1 ? lines.join(' … ') : best;
}
const TIMESTAMP = /^\d{4}-\d\d-\d\dT[\d:.]+Z ?/;

// GitHub prints the step's script in cyan (ESC[36;1m ...) before running it; the colour code may arrive
// with or without the escape character.
const SCRIPT_ECHO = /(?:\u001b)?\[36;1m/;
const GENERIC_EXIT = /^process completed with exit code \d+\.?$/i;

export function stripAnsi(s: string): string {
  return s.replace(/\u001b\[[0-9;?]*[ -\/]*[@-~]/g, '').replace(/\[(?:\d{1,3}(?:;\d{1,3})*)m/g, '');
}

// Last `lines` lines of a log, timestamps and colour codes stripped, error lines marked with
// ">>", capped in characters (keeping the end, where the failure is). Echoed script lines
// (the step's shell code, "Run ..." groups, shell:/env: blocks) are never errors. `errors` lists
// the real ones, the generic "exit code N" line first so the last entry is the most telling.
export function tailLog(raw: string, lines = LOG_LINES, chars = LOG_CHARS): { text: string; errors: string[] } {
  const all = raw.split(/\r?\n/).map((l) => l.replace(TIMESTAMP, '').trimEnd());
  while (all.length && all[all.length - 1] === '') all.pop();
  const tail = all.slice(-lines);
  let inEnv = false;
  const rows = tail.map((l) => {
    const echo = SCRIPT_ECHO.test(l) || /^##\[group\]Run\b/.test(l);
    const clean = stripAnsi(l);
    if (/^\s*env:\s*$/.test(clean)) inEnv = true;
    else if (inEnv && !/^\s+\S+:/.test(clean)) inEnv = false;
    const script = echo || inEnv || /^\s*shell:\s/.test(clean) || /^\s*env:\s*$/.test(clean);
    return { clean, isError: !script && ERROR_LINE.test(clean) && !NOISE.test(clean) };
  });
  const found = rows.filter((r) => r.isError).map((r) => r.clean.replace(/^##\[error\]/, '').trim()).filter(Boolean);
  // Least telling first, stable within a rank, so the last entry is the real cause.
  const errors = found.map((e, i) => ({ e, i, r: errorRank(e) })).sort((a, b) => a.r - b.r || a.i - b.i).map((x) => x.e);
  let out = rows.map((r) => (r.isError ? `>> ${r.clean}` : `   ${r.clean}`)).join('\n');
  if (out.length > chars) out = '…\n' + out.slice(out.length - chars).replace(/^[^\n]*\n/, '');
  return { text: out, errors };
}

// "Failed at 'Push the branch': …" / "Checks running: 3 of 5 steps done, now on 'Run tests'".
export function summarize(runs: { name: string; status: string; conclusion: string | null; jobs: Job[]; errorLine?: string }[]): string {
  if (runs.length === 0) return 'No Actions runs found for this task yet.';
  const failedRun = runs.find((r) => r.status === 'completed' && isFailed(r.conclusion));
  const running = runs.find((r) => r.status !== 'completed');
  const pick = running ?? failedRun ?? runs[0]!;
  const steps = pick.jobs.flatMap((j) => j.steps);
  const done = steps.filter((s) => s.status === 'completed').length;
  const failedStep = steps.find((s) => s.status === 'completed' && isFailed(s.conclusion));
  const failedJob = pick.jobs.find((j) => j.status === 'completed' && isFailed(j.conclusion));
  if (pick.status === 'completed' && isFailed(pick.conclusion)) {
    const where = failedStep?.name ?? failedJob?.name ?? pick.name;
    const err = pick.errorLine ? `: ${clip(pick.errorLine, 200)}` : '';
    return `Failed at '${where}'${err}`;
  }
  if (pick.status !== 'completed') {
    const now = steps.find((s) => s.status === 'in_progress');
    const label = pick.status === 'queued' ? 'queued, not started yet' : now ? `now on '${now.name}'` : 'between steps';
    return `${pick.name} running: ${done} of ${steps.length} steps done, ${label}` + (failedRun ? `. An earlier run failed: ${failedRun.name}` : '');
  }
  return `${pick.name} finished (${pick.conclusion ?? 'done'}): ${done} of ${steps.length} steps done.`;
}

interface RawJob {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
  started_at: string | null;
  completed_at: string | null;
  steps?: { name: string; status: string; conclusion: string | null; started_at: string | null; completed_at: string | null }[];
}
interface RawRun {
  id: number;
  name: string;
  display_title: string;
  html_url: string;
  status: string;
  conclusion: string | null;
  head_branch: string;
  head_sha?: string;
  event: string;
  run_started_at: string;
  updated_at: string;
}

export interface DetailsOptions {
  job?: string; // job id or part of a job or step name
  runId?: number; // read only this run (its latest attempt), e.g. a prod deploy on main
  fetcher?: Fetcher;
}

export async function taskDetails(repo: DetailsRepo, task: DetailsTask, opts: DetailsOptions = {}): Promise<string> {
  return (await taskDetailsFull(repo, task, opts)).text;
}

// The first failed step, its key error line and run, for the failure summary.
// A cancelled run (a duplicate GitHub cancelled, a newer run of the same workflow) is noise when a sibling run of the
// same workflow on the same commit completed without being cancelled: it is not read as the task's failure.
export function supersededCancel(r: Pick<RawRun, 'id' | 'name' | 'head_sha' | 'status' | 'conclusion'>, all: Pick<RawRun, 'id' | 'name' | 'head_sha' | 'status' | 'conclusion'>[]): boolean {
  return r.conclusion === 'cancelled' && all.some((o) => o.id !== r.id && (o.head_sha ?? '') === (r.head_sha ?? '') && o.name === r.name && o.status === 'completed' && o.conclusion !== 'cancelled');
}

export interface FailedStep { step: string; error: string; runUrl: string; cancelled: boolean; commands?: string[]; conclusion?: string | null; seconds?: number | null }

export async function taskDetailsFull(repo: DetailsRepo, task: DetailsTask, opts: DetailsOptions = {}): Promise<{ text: string; failed: FailedStep | null }> {
  const doFetch: Fetcher = opts.fetcher ?? ((u, i) => fetch(u, i));
  const headers = {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${config.githubToken}`,
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'openpocket',
  };
  const base = `${api}/repos/${repo.owner}/${repo.name}`;
  const getJson = async <T>(path: string): Promise<T | null> => {
    try {
      const res = await doFetch(base + path, { headers });
      return res.status === 200 ? ((await res.json()) as T) : null;
    } catch {
      return null;
    }
  };
  const getLog = async (jobId: number): Promise<string | null> => {
    try {
      const res = await doFetch(`${base}/actions/jobs/${jobId}/logs`, { headers, redirect: 'follow' });
      return res.status === 200 ? await res.text() : null;
    } catch {
      return null;
    }
  };

  // --- Runs: on the branch, plus the dispatched coding run named after the task.
  const dispatchedPath = (file: string) => `/actions/workflows/${file}/runs?event=workflow_dispatch&per_page=30`;
  const [branchRuns, dispatchedNew, dispatchedOld] = await Promise.all([
    getJson<{ workflow_runs: RawRun[] }>(`/actions/runs?branch=${encodeURIComponent(task.branch)}&per_page=15`),
    getJson<{ workflow_runs: RawRun[] }>(dispatchedPath(WORKFLOW_FILE)),
    getJson<{ workflow_runs: RawRun[] }>(dispatchedPath(LEGACY_WORKFLOW_FILE)),
  ]);
  const dispatched = { workflow_runs: [...(dispatchedNew?.workflow_runs ?? []), ...(dispatchedOld?.workflow_runs ?? [])] };
  const seen = new Set<number>();
  const one = opts.runId ? await getJson<RawRun>(`/actions/runs/${opts.runId}`) : null;
  const runs = one ? [one] : [
    ...(dispatched?.workflow_runs ?? []).filter((r) => titleIsTask(r.display_title, task.id) || runIsTaskRef(r.display_title, idRef(task.id))),
    ...(branchRuns?.workflow_runs ?? []),
  ]
    .filter((r) => !seen.has(r.id) && seen.add(r.id))
    .filter((r, _i, all) => !supersededCancel(r, all))
    .sort((a, b) => Date.parse(b.run_started_at) - Date.parse(a.run_started_at))
    .slice(0, MAX_RUNS);

  const runViews = await Promise.all(
    runs.map(async (run) => {
      const data = await getJson<{ jobs: RawJob[] }>(`/actions/runs/${run.id}/jobs?per_page=30`);
      const jobs: Job[] = (data?.jobs ?? []).map((j) => ({
        id: j.id,
        name: j.name,
        status: j.status,
        conclusion: j.conclusion,
        seconds: secondsBetween(j.started_at, j.completed_at),
        steps: (j.steps ?? []).map((s) => ({
          name: s.name,
          status: s.status,
          conclusion: s.conclusion,
          seconds: secondsBetween(s.started_at, s.completed_at),
        })),
      }));
      return { run, jobs, raw: data?.jobs ?? [] };
    }),
  );

  // --- Logs: failed jobs (or the one asked for).
  const wanted = opts.job?.trim().toLowerCase();
  const logs: { header: string; text: string }[] = [];
  let errorLine: string | undefined;
  let failed: FailedStep | null = null;
  const errorByRun = new Map<number, string>();
  let logBudget = wanted ? 1 : 3;
  for (const { run, jobs: runJobs } of runViews) {
    // OP #759: the job that failed comes before the ones cancelled because of it, whatever order GitHub lists them in.
    const jobs = [...runJobs].sort((a, b) => Number(b.conclusion === 'failure') - Number(a.conclusion === 'failure'));
    const hasFailure = runJobs.some((j) => j.conclusion === 'failure' || j.conclusion === 'timed_out');
    for (const job of jobs) {
      const matches = wanted
        ? String(job.id) === wanted || job.name.toLowerCase().includes(wanted) || job.steps.some((s) => s.name.toLowerCase().includes(wanted))
        : job.status === 'completed' && isFailed(job.conclusion);
      if (!matches || logBudget <= 0) continue;
      logBudget--;
      const raw = await getLog(job.id);
      const step = job.steps.find((s) => (wanted ? s.name.toLowerCase().includes(wanted) : s.status === 'completed' && isFailed(s.conclusion)));
      const header = `Log of job '${job.name}'${step ? `, step '${step.name}'` : ''} (run ${run.id}, ${stepState(job)})`;
      if (raw === null) {
        logs.push({ header, text: '(GitHub has no log for this job: it may still be running, or it expired.)' });
        continue;
      }
      const t = tailLog(raw);
      if (!errorByRun.has(run.id) && t.errors.length) errorByRun.set(run.id, keyError(t.errors));
      if (!errorLine && t.errors.length) errorLine = keyError(t.errors);
      if (!failed && !wanted) failed = { step: step?.name ?? job.name, error: keyError(t.errors), runUrl: run.html_url, cancelled: run.conclusion === 'cancelled' && !hasFailure, commands: ownerCommands(raw), conclusion: [step?.conclusion, job.conclusion, run.conclusion].find((c) => c === 'timed_out') ?? job.conclusion, seconds: job.seconds };
      logs.push({ header, text: t.text || '(empty log)' });
    }
  }

  // --- Pull request.
  const prNumber =
    task.prNumber ??
    (
      await getJson<{ number: number }[]>(`/pulls?state=all&head=${repo.owner}:${encodeURIComponent(task.branch)}&per_page=1`)
    )?.[0]?.number ??
    null;
  let prText = 'Pull request: none yet.';
  if (prNumber) {
    const [pr, files, review, issue] = await Promise.all([
      getJson<{ title: string; body: string | null; state: string; merged_at: string | null; draft: boolean; html_url: string; head: { ref: string }; base: { ref: string }; additions: number; deletions: number; changed_files: number }>(`/pulls/${prNumber}`),
      getJson<{ filename: string; additions: number; deletions: number; status: string }[]>(`/pulls/${prNumber}/files?per_page=100`),
      getJson<{ user: { login: string } | null; created_at: string; body: string; path: string }[]>(`/pulls/${prNumber}/comments?per_page=50`),
      getJson<{ user: { login: string } | null; created_at: string; body: string }[]>(`/issues/${prNumber}/comments?per_page=50`),
    ]);
    if (pr) {
      const state = pr.merged_at ? 'merged' : pr.state + (pr.draft ? ' (draft)' : '');
      const lines = [
        `Pull request #${prNumber}: ${pr.title}`,
        `State: ${state}. Branch: ${pr.head.ref} into ${pr.base.ref}. ${pr.html_url}`,
        `Changes: ${pr.changed_files} files, +${pr.additions} -${pr.deletions}`,
        `Description:\n${clip(pr.body, BODY_CHARS) || '(none)'}`,
      ];
      const fl = files ?? [];
      lines.push(
        `Files changed:\n` +
          (fl.slice(0, MAX_FILES).map((f) => `  ${f.filename} (+${f.additions} -${f.deletions})`).join('\n') || '  (none)') +
          (fl.length > MAX_FILES ? `\n  …and ${fl.length - MAX_FILES} more` : ''),
      );
      const comments = [
        ...(issue ?? []).map((c) => ({ ...c, where: 'comment' })),
        ...(review ?? []).map((c) => ({ ...c, where: `review on ${c.path}` })),
      ].sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));
      lines.push(
        `Comments:\n` +
          (comments
            .slice(-MAX_COMMENTS)
            .map((c, i, all) => {
              const head = `  ${c.created_at} ${c.user?.login ?? 'someone'} (${c.where}):`;
              // The last few in full (own lines, length-capped), older ones short.
              const full = clip(c.body, FULL_COMMENT_CHARS);
              return i >= all.length - FULL_COMMENTS
                ? full.includes('\n') ? `${head}\n${indent(full)}` : `${head} ${full}`
                : `${head} ${clip(c.body, COMMENT_CHARS).replace(/\s+/g, ' ')}`;
            })
            .join('\n') || '  (none)'),
      );
      prText = lines.join('\n');
    } else {
      prText = `Pull request #${prNumber}: couldn't be read from GitHub.`;
    }
  }

  // --- Assemble.
  const summary = summarize(
    runViews.map(({ run, jobs }) => ({ name: run.display_title || run.name, status: run.status, conclusion: run.conclusion, jobs, errorLine: errorByRun.get(run.id) })),
  );
  const runText = runViews.length
    ? runViews
        .map(({ run, jobs }) => {
          const head = `Run ${run.id} "${run.display_title}" (${run.event}, ${run.status}${run.conclusion ? `/${run.conclusion}` : ''}) ${run.html_url}`;
          const body = jobs
            .map(
              (j) =>
                `  Job ${j.id} '${j.name}': ${stepState(j)}${j.seconds !== null ? `, ${dur(j.seconds)}` : ''}\n` +
                j.steps.map((s) => `    - ${s.name}: ${stepState(s)}${s.seconds !== null ? ` (${dur(s.seconds)})` : ''}`).join('\n'),
            )
            .join('\n');
          return `${head}\n${body}`;
        })
        .join('\n\n')
    : 'No Actions runs found for this branch.';
  const logText = logs.length
    ? logs.map((l) => `${l.header}\n${l.text}`).join('\n\n')
    : wanted
      ? `No job or step matching "${opts.job}". Use a job id or part of a job or step name from the runs above.`
      : 'No failed jobs, so no logs to show. Pass `job` to read the log of a specific job or step.';

  const text = [
    `Task ${refOrId(task)}, ${task.title}: ${summary}`,
    '',
    prText,
    '',
    `Actions runs:\n${runText}`,
    '',
    `Logs (error lines marked >>):\n${logText}`,
  ].join('\n');
  return { text, failed };
}
