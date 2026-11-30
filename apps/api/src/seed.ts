// Fake data for a preview, so there is something to judge. Clearly fake:
// made-up apps in a made-up GitHub account, example.com links, no tokens.
// Rebuilt from scratch every time (the preview's database is its own and
// throwaway), so running it again is safe and gives the same result.

import { describeBrief, summarizeBrief } from './request.js';
import type { Pool } from 'pg';
import { buildManual } from './manual.js';
import { taskStatus, type StatusKey } from './status.js';
import { makeFailure, type Failure } from './failure.js';
import type { RoundFile, RoundKind, RoundOutcome } from './repos/rounds.js';

const DAY = 86_400_000;
const HOUR = 3_600_000;

export interface SeedProject { slug: string; name: string; repo: string; hasPreview: boolean; stagingFirst?: boolean }
export interface SeedTask {
  project: string; // slug
  title: string;
  state: string;
  runActive?: boolean;
  /** A task the stuck safety net caught (stuck.ts): shows in Needs action as "Stuck: ..." with Retry. */
  stuck?: string;
  /** OP #532: the stuck run was lost with its machine, so the card's button is "Run again". */
  stuckRunAgain?: boolean;
  prNumber?: number;
  preview?: boolean;
  note?: string;
  summary?: string;
  checks?: 'passed' | 'failed' | 'running';
  checksDetail?: string;
  conflicts?: boolean;
  previewDeploy?: string;
  // Merged tasks are Live unless the production deploy is still going: approval | schema | failed | deploying.
  prodState?: string;
  codeChanged?: boolean;
  followups?: number;
  waitsFor?: { title: string; criterion: 'after_ready' | 'after_live' }; // awaiting this seed task
  waitReason?: string; // plain reason for an automatic wait, {dep} is the task it waits for
  depBlock?: string; // why it can't go on
  plan?: { answered: number; total: number }; // a planning task: questions answered of total
  diagnosis?: { confidence: 'confirmed' | 'likely' | 'guess'; fixes: number }; // a diagnosis task: findings ready
  prodFailure?: string; // a merged task whose production deploy failed for a known reason outside the task's code
  checksFailure?: { step: string; error: string }; // failing checks whose log names the cause (#527: shown once, Send back to fix)
  manual?: string; // reason a deploy needs the owner on a computer
  computer?: boolean; // built on the owner's computer: waits for the push (awaiting_push) with the Claude Code prompt
  rounds?: SeedRound[]; // when the default (start, follow-ups, deploy) isn't the story
  ageHours: number; // since created
  quietHours: number; // since last update
}

// One round of work on a task. `atHours` is since the task was created.
export interface SeedRound {
  kind: RoundKind;
  brief: string;
  summary?: string | null;
  outcome: RoundOutcome;
  detail?: string;
  checks?: 'passed' | 'failed' | 'running';
  files?: RoundFile[];
  atHours: number;
  minutes?: number;
}

const FILES: RoundFile[] = [
  { path: 'src/menu.tsx', add: 24, del: 3 },
  { path: 'src/menu.test.tsx', add: 31, del: 0 },
  { path: 'src/styles.css', add: 6, del: 2 },
];

export const PROJECTS: SeedProject[] = [
  { slug: 'bakery', name: 'Demo Bakery', repo: 'demo-bakery', hasPreview: true },
  { slug: 'trails', name: 'Demo Trails', repo: 'demo-trails', hasPreview: true },
  { slug: 'ledger', name: 'Demo Ledger', repo: 'demo-ledger', hasPreview: true, stagingFirst: true },
];

// A sample findings document for a demo diagnosis task (fake data, same format as diagnosis.ts reads).
export function demoFindings(title: string, confidence: string, fixes: number): string {
  const all = ['Add an index on the invoice date (size: small, risk: low, kind: database): the export scans the whole table', 'Stream the export in pages (size: medium, risk: low, kind: preview): it builds the whole file in memory first', 'Raise the request timeout (size: small, risk: medium, kind: workflow): hides the problem, does not remove it'];
  return ['# Diagnosis: ' + title, '', '- Task: demo', '', '## Summary', 'Exports are slow because the query scans every invoice. This is sample data, not a real finding.', '', '## Timeline', '- Day 1: the export is added.', '- Day 9: accounts with many invoices start to time out.', '', '## Root cause', 'The export query has no index on the date it filters by.', `Confidence: ${confidence}`, '', '## Could not confirm', 'No production log access is set up, so run times are estimated from the code.', '', '## Suggested fixes', ...all.slice(0, fixes).map((f, i) => `${i + 1}. ${f}`), '', '## Ruled out', '- The network and the file size are fine.'].join('\n');
}

// A sample plan document for a demo planning task: the first `answered` questions are answered.
export function demoPlan(title: string, answered: number, total: number): string {
  const topics = ['Which currencies to support first', 'Where exchange rates come from', 'How often rates refresh', 'Rounding rules', 'Show original and converted amounts', 'Historic rates for old entries', 'Who can change the base currency', 'What to do when a rate is missing', 'Export format', 'Report totals', 'Display symbols', 'Offline use', 'Rollout order', 'Testing with real data', 'Fallback currency'];
  const qs = Array.from({ length: total }, (_, i) => {
    const done = i < answered;
    return [`### Q${i + 1}. ${topics[i % topics.length]}?`, `Context: sample question ${i + 1} for the demo.`, `Assumed: Keep it simple: option ${i + 1}A`, `Answer: ${done ? `Use option ${i + 1}A` : '_open_'}`, ''].join('\n');
  });
  return [`# ${title}`, '', 'Sample plan. This is fake data.', '', '## Suggested tasks', '1. Build the first part', '2. Build the second part (after 1)', '', '## Open questions', '', ...qs].join('\n');
}

// One task for every status the Tasks page can show.
const SHOWCASE: SeedTask[] = [
  { project: 'ledger', title: 'Plan multi-currency support', state: 'pr_open', prNumber: 112, checks: 'passed', plan: { answered: 4, total: 15 }, ageHours: 5, quietHours: 1 },
  { project: 'ledger', title: 'Find out why exports are slow', state: 'pr_open', prNumber: 121, checks: 'passed', diagnosis: { confidence: 'likely', fixes: 2 }, ageHours: 8, quietHours: 3 },
  { project: 'trails', title: 'Plan offline trail maps', state: 'pr_open', prNumber: 113, checks: 'passed', plan: { answered: 6, total: 6 }, ageHours: 12, quietHours: 6 },
  { project: 'bakery', title: 'Add a gluten-free filter to the menu', state: 'working', runActive: true, ageHours: 1, quietHours: 0.1 },
  { project: 'trails', title: 'Show elevation on the route card', state: 'queued', runActive: true, ageHours: 0.5, quietHours: 0.4 },
  { project: 'bakery', title: 'Order confirmation email wording', state: 'preview_ready', prNumber: 101, preview: true, checks: 'passed', previewDeploy: 'success', codeChanged: true, ageHours: 5, quietHours: 2 },
  { project: 'trails', title: 'Add the new trail photos', state: 'pr_open', prNumber: 111, checks: 'passed', codeChanged: true, ageHours: 6, quietHours: 2 },
  { project: 'ledger', title: 'Export invoices as CSV', state: 'pr_open', prNumber: 102, preview: true, checks: 'failed', checksDetail: 'Deploy', codeChanged: true, ageHours: 8, quietHours: 3,
    checksFailure: { step: 'npm test', error: 'FAIL src/csv.test.ts > the export has a due date column' },
    rounds: [
      { kind: 'start', brief: 'Add an "Export CSV" button to the invoice list.', summary: 'Added the button and a CSV writer for the invoice list.', outcome: 'done', checks: 'passed', files: FILES, atHours: 0, minutes: 14 },
      { kind: 'followup', brief: 'Include the due date column in the export.', summary: 'Added the due date column.', outcome: 'done', checks: 'failed', files: FILES.slice(0, 2), atHours: 5, minutes: 6 },
    ] },
  { project: 'trails', title: 'Fix the map zoom on phones', state: 'pr_open', prNumber: 103, preview: true, checks: 'passed', previewDeploy: 'cancelled', codeChanged: true, ageHours: 9, quietHours: 4 },
  { project: 'trails', title: 'Dark mode for the trail list', state: 'failed', note: 'The run stopped: tests failed and could not be fixed', ageHours: 20, quietHours: 18 },
  { project: 'ledger', title: 'Rename the "Paid" column', state: 'no_changes', summary: 'The column is already called "Settled"; nothing to rename.', ageHours: 26, quietHours: 25 },
  { project: 'bakery', title: 'Find where the opening hours are stored', state: 'pr_open', prNumber: 104, codeChanged: false, checks: 'passed', ageHours: 30, quietHours: 28 },
  { project: 'trails', title: 'Weekly digest email', state: 'on_staging', prNumber: 105, preview: true, checks: 'passed', previewDeploy: 'success', codeChanged: true, ageHours: 50, quietHours: 30,
    rounds: [
      { kind: 'start', brief: 'Send a weekly email with the five newest routes.', summary: 'Added a weekly job and an email template listing the newest routes.', outcome: 'done', checks: 'passed', files: FILES, atHours: 0, minutes: 18 },
      { kind: 'followup', brief: 'Use the same header colour as the website.', outcome: 'failed', detail: 'Tests failed: digest.test.ts', checks: 'failed', atHours: 6, minutes: 9 },
      { kind: 'followup', brief: 'Fix the failing digest test and keep the header colour.', summary: 'Fixed the date in the digest test; the header now uses the site colour.', outcome: 'done', checks: 'passed', files: FILES.slice(1), atHours: 8, minutes: 7 },
      { kind: 'staging', brief: 'Deploy to staging', outcome: 'deployed', atHours: 20 },
    ] },
  { project: 'bakery', title: 'Holiday banner on the home page', state: 'merged', prNumber: 106, preview: true, codeChanged: true, ageHours: 70, quietHours: 48,
    rounds: [
      { kind: 'start', brief: 'Add a holiday banner to the top of the home page.', summary: 'Added a dismissible banner with the opening hours.', outcome: 'done', checks: 'passed', files: FILES, atHours: 0, minutes: 12 },
      { kind: 'followup', brief: 'Make the banner snowflake icon smaller.', summary: 'Smaller icon.', outcome: 'done', checks: 'passed', files: FILES.slice(2), atHours: 3, minutes: 4 },
      { kind: 'followup', brief: 'Remember the dismissal for a week.', outcome: 'failed', detail: 'The coding run failed', atHours: 5, minutes: 3 },
      { kind: 'followup', brief: 'Try again: remember the dismissal for a week, in localStorage.', summary: 'The banner stays hidden for seven days after it is dismissed.', outcome: 'done', checks: 'passed', files: FILES.slice(0, 2), atHours: 7, minutes: 8 },
      { kind: 'steer', brief: 'Change of plan: show the banner only from December.', summary: 'The banner shows from 1 December to 6 January.', outcome: 'done', checks: 'passed', files: FILES, atHours: 12, minutes: 10 },
      { kind: 'staging', brief: 'Deploy to staging', outcome: 'deployed', atHours: 20 },
      { kind: 'prod', brief: 'Went live', outcome: 'deployed', atHours: 22 },
    ] },
  { project: 'ledger', title: 'Rebuild the bill reminders (on your computer)', state: 'awaiting_push', computer: true, note: 'Run the prompt on your computer, then push the branch', ageHours: 5, quietHours: 4 },
  { project: 'ledger', title: 'Add a cash-flow chart', state: 'prod_queued', prNumber: 113, preview: true, checks: 'passed', previewDeploy: 'success', codeChanged: true, ageHours: 6, quietHours: 0.05 },
  { project: 'bakery', title: 'Show allergens on each product', state: 'merged', prodState: 'deploying', prNumber: 114, preview: true, checks: 'passed', previewDeploy: 'success', codeChanged: true, ageHours: 9, quietHours: 0.2, note: 'Merged into main; production deploys once for the batch #34, #35' },
  { project: 'bakery', title: 'Order confirmation emails', state: 'merged', prodState: 'failed', prodFailure: 'Error: ETIMEDOUT while pushing the image to the registry', prNumber: 119, preview: true, checks: 'passed', previewDeploy: 'success', codeChanged: true, ageHours: 7, quietHours: 1, note: 'The shared production deploy pipeline failed; the task\'s own checks passed' },
  { project: 'ledger', title: 'Print-friendly invoices', state: 'merged', prodState: 'deploying', prNumber: 117, preview: true, checks: 'passed', previewDeploy: 'success', codeChanged: true, ageHours: 5, quietHours: 3, stuck: 'the production deploy never reported back' },
  { project: 'bakery', title: 'Add opening hours to the footer', state: 'working', prNumber: 120, codeChanged: true, ageHours: 2, quietHours: 0.5, stuck: 'Demo Mac restarted during the run', stuckRunAgain: true, note: 'Stuck: Demo Mac restarted during the run.',
    rounds: [
      { kind: 'start', brief: 'Show the opening hours in the footer of every page', outcome: 'failed', detail: 'Demo Mac restarted during the run', atHours: 2, minutes: 6 },
      { kind: 'machine', brief: 'Demo Mac restarted during the run', outcome: 'done', detail: 'Work was already pushed to the branch, so it was not run again by itself. Run again when you are ready.', atHours: 0.5 },
    ] },
  { project: 'ledger', title: 'Try a new chart library', state: 'stopped', prNumber: 115, codeChanged: true, note: 'Paused by you. Work so far is kept on the branch.', ageHours: 80, quietHours: 70 },
  { project: 'trails', title: 'Try a different map style', state: 'closed', prNumber: 116, codeChanged: true, note: 'Pull request closed without merging', ageHours: 60, quietHours: 50 },
  { project: 'bakery', title: 'Where does the staging address come from?', state: 'closed', prNumber: 107, codeChanged: false, note: 'Findings read; pull request closed without merging', ageHours: 100, quietHours: 90 },
  { project: 'trails', title: 'Old: add a rating to routes', state: 'merged', prNumber: 90, preview: true, codeChanged: true, ageHours: 24 * 20, quietHours: 24 * 14 },
  { project: 'ledger', title: 'Old: tidy the settings page', state: 'no_changes', summary: 'Already tidy.', ageHours: 24 * 25, quietHours: 24 * 20 },
  { project: 'ledger', title: 'Remind me before a bill is due', state: 'awaiting', waitsFor: { title: 'Add a due-date reminder', criterion: 'after_live' }, waitReason: 'Waits for #{dep} because it is a big rename running alone.', ageHours: 3, quietHours: 3 },
  { project: 'ledger', title: 'Dark mode for the charts', state: 'backlog', ageHours: 6, quietHours: 6 },
  { project: 'ledger', title: 'Export the summary as a PDF', state: 'awaiting', waitsFor: { title: 'Old: tidy the settings page', criterion: 'after_live' },
    depBlock: '#{dep} made no changes. Start anyway, re-link or close?', ageHours: 5, quietHours: 5 },
  { project: 'ledger', title: 'Add a due-date reminder', state: 'preview_ready', prNumber: 109, preview: true, checks: 'passed', previewDeploy: 'success', codeChanged: true, ageHours: 4, quietHours: 1 },
  { project: 'bakery', title: 'Switch the payment provider logo', state: 'pr_open', prNumber: 110, preview: true, checks: 'passed', previewDeploy: 'failed', codeChanged: true, ageHours: 7, quietHours: 5 },
  { project: 'ledger', title: 'Monthly summary page', state: 'on_staging', prNumber: 111, preview: true, checks: 'passed', previewDeploy: 'success', codeChanged: true, ageHours: 40, quietHours: 20 },
  { project: 'bakery', title: 'Fix a merge clash on the menu page', state: 'pr_open', prNumber: 108, preview: true, conflicts: true, codeChanged: true, followups: 1, ageHours: 12, quietHours: 6 },
  { project: 'ledger', title: 'Attach receipts to expenses', state: 'merged', prNumber: 112, preview: true, checks: 'passed', previewDeploy: 'success', codeChanged: true, ageHours: 30, quietHours: 3,
    manual: 'The deploy account lacks storage.buckets.create' },
  { project: 'bakery', title: 'Gift card option', state: 'merged', prNumber: 113, preview: true, checks: 'passed', previewDeploy: 'success', codeChanged: true, ageHours: 6, quietHours: 1, prodState: 'approval' },
];

const NOUNS = ['search box', 'login page', 'footer', 'price list', 'profile photo', 'settings tab', 'checkout', 'sitemap', 'cookie notice', 'help page'];
const VERBS = ['Tidy the', 'Speed up the', 'Rewrite the text on the', 'Add a test for the', 'Fix a typo in the'];

// Enough older tasks to exercise filters, sorting and paging.
function filler(count: number): SeedTask[] {
  const out: SeedTask[] = [];
  for (let i = 0; i < count; i++) {
    const merged = i % 3 !== 2;
    out.push({
      project: PROJECTS[i % PROJECTS.length]!.slug,
      title: `${VERBS[i % VERBS.length]} ${NOUNS[(i * 3) % NOUNS.length]} (#${i + 1})`,
      state: merged ? 'merged' : i % 2 ? 'stopped' : 'no_changes',
      prNumber: merged ? 200 + i : undefined,
      preview: merged,
      codeChanged: merged ? true : undefined,
      summary: merged || i % 2 ? undefined : 'Nothing needed changing.',
      ageHours: 24 * (3 + i) + 5,
      quietHours: 24 * (2 + i),
    });
  }
  return out;
}

// The rounds a task has unless it tells its own story: the start, queued
// follow-ups, and how it ended or where it was sent.
export function roundsFor(t: SeedTask): SeedRound[] {
  if (t.rounds) return t.rounds;
  const live = !!t.runActive;
  const out: SeedRound[] = [{
    kind: 'start', brief: `Demo task: ${t.title}. This is sample data.`,
    summary: t.summary ?? (live || t.state === 'stopped' || t.state === 'failed' ? null : `Sample summary for "${t.title}": two files changed and a test added.`),
    outcome: live ? 'running' : t.state === 'failed' ? 'failed' : t.state === 'stopped' ? 'stopped' : 'done',
    detail: t.state === 'failed' ? 'Tests failed and could not be fixed' : undefined,
    checks: t.checks, files: t.codeChanged || t.state === 'merged' ? FILES.slice(0, 2) : undefined, atHours: 0, minutes: 11,
  }];
  for (let i = 0; i < (t.followups ?? 0); i++) {
    out.push({ kind: 'followup', brief: 'Also keep the old layout on phones.', summary: 'Kept the old layout below 640px.', outcome: 'done', checks: t.checks, files: FILES.slice(2), atHours: Math.min(t.ageHours - t.quietHours, 3) + i, minutes: 5 });
  }
  const end = Math.max(t.ageHours - t.quietHours, 1);
  if (t.state === 'on_staging') out.push({ kind: 'staging', brief: 'Deploy to staging', outcome: 'deployed', atHours: end });
  if (t.state === 'merged') out.push({ kind: 'prod', brief: 'Went live', outcome: 'deployed', atHours: end });
  if (t.state === 'closed') out.push({ kind: 'close', brief: 'Closed without merging', outcome: 'stopped', detail: 'Findings read', atHours: end });
  return out;
}

// The recorded failure of a seeded task, when the seed names one.
const seedFailure = (t: SeedTask): Failure | null =>
  t.prodFailure ? makeFailure({ step: 'Deploy to production', error: t.prodFailure, kind: 'deploy', conclusion: 'failure' }, null, '2026-01-01T00:00:00.000Z')
  : t.checksFailure ? makeFailure({ ...t.checksFailure, kind: 'checks', conclusion: 'failure' }, null, '2026-01-01T00:00:00.000Z') : null;

export const TASKS: SeedTask[] = [...SHOWCASE, ...filler(40)];

const repoOf = (p: SeedProject) => `https://github.com/openpocket-demo/${p.repo}`;

// The status labels the seed is meant to cover, for the test.
export function statusKeys(): Set<StatusKey> {
  return new Set(
    TASKS.map((t) =>
      taskStatus({
        state: t.state, runActive: !!t.runActive, lastNote: t.note ?? null, summary: t.summary ?? null,
        followups: t.followups ?? 0, previewUrl: t.preview ? 'https://example.com/preview' : null,
        checks: t.checks ?? null, checksDetail: t.checksDetail ?? null, conflicts: !!t.conflicts,
        previewDeploy: t.previewDeploy ?? null, codeChanged: t.codeChanged ?? null,
        stagingFirst: !!PROJECTS.find((p) => p.slug === t.project)?.stagingFirst, manual: t.manual ?? null,
        prodState: t.state === 'merged' ? t.prodState ?? 'live' : null, failure: seedFailure(t),
        taskType: t.plan ? 'planning' : t.diagnosis ? 'diagnosis' : 'change', diagnosisConfidence: t.diagnosis?.confidence ?? null, diagnosisFixes: t.diagnosis?.fixes ?? null, planAnswered: t.plan?.answered ?? null, planTotal: t.plan?.total ?? null,
        dependsOn: t.waitsFor ? [{ taskId: 0, criterion: t.waitsFor.criterion }] : [], depBlock: t.depBlock ?? null,
      }).key,
    ),
  );
}

export async function seed(pool: Pool, now = Date.now()): Promise<{ projects: number; tasks: number; activity: number }> {
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    await db.query('TRUNCATE projects RESTART IDENTITY CASCADE'); // tasks, activity, events, waits follow
    const ids = new Map<string, number>();
    for (const p of PROJECTS) {
      const { rows } = await db.query<{ id: string }>(
        `INSERT INTO projects (slug, name, repo_owner, repo_name, default_branch, staging_url, has_preview, web_search, prod_approval, staging_first, onboarded_at)
         VALUES ($1, $2, 'openpocket-demo', $3, 'main', $4, $5, TRUE, 'voice_confirm', $7, $6) RETURNING id`,
        [p.slug, p.name, p.repo, `https://example.com/${p.slug}-staging`, p.hasPreview, new Date(now - 30 * DAY), !!p.stagingFirst],
      );
      ids.set(p.slug, Number(rows[0]!.id));
    }

    let activity = 0;
    const act = async (projectId: number, taskId: number, kind: string, title: string, body: string, link: string | null, at: number, pushed = false) => {
      await db.query(
        `INSERT INTO activity (project_id, task_id, kind, title, body, link, pushed, at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [projectId, taskId, kind, title, body, link, pushed, new Date(at)],
      );
      activity++;
    };

    // Oldest first, so ids and the feed run in time order.
    const titleIds = new Map<string, number>();
    const ordered = [...TASKS].sort((a, b) => b.ageHours - a.ageHours);
    for (const [n, t] of ordered.entries()) {
      const p = PROJECTS.find((x) => x.slug === t.project)!;
      const projectId = ids.get(t.project)!;
      const created = now - t.ageHours * HOUR;
      const updated = now - t.quietHours * HOUR;
      const branch = `feat/demo-${n + 1}`;
      const prUrl = t.prNumber ? `${repoOf(p)}/pull/${t.prNumber}` : null;
      const previewUrl = t.preview ? `https://example.com/${p.slug}-preview-${n + 1}` : null;
      const runUrl = `${repoOf(p)}/actions/runs/${9000 + n}`;
      const followups = Array.from({ length: t.followups ?? 0 }, () => ({ text: 'Also keep the old layout on phones.', mode: 'after', at: new Date(updated).toISOString() }));
      const { rows } = await db.query<{ id: string }>(
        `INSERT INTO tasks (project_id, title, plan, branch, state, pr_number, pr_url, preview_url, last_note, summary, run_url,
                            run_active, followups, checks, checks_detail, conflicts, preview_deploy, code_changed, created_at, updated_at, manual, prod_state, prod_run_url)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23) RETURNING id`,
        [projectId, t.title, `Demo task: ${t.title}. This is sample data.`, branch, t.state, t.prNumber ?? null, prUrl, previewUrl,
          t.note ?? null, t.summary ?? null, runUrl, !!t.runActive, JSON.stringify(followups), t.checks ?? null,
          t.checksDetail ?? null, !!t.conflicts, t.previewDeploy ?? null, t.codeChanged ?? null, new Date(created), new Date(updated),
          t.manual ? JSON.stringify(buildManual({ reason: t.manual, action: 'Run the one-time setup as the project owner.', commands: ['npm run setup:evidence'], verify: 'The next deploy is green.' }, { env: 'prod', runUrl, log: 'ERROR: 403 storage.buckets.create denied' })) : null,
          t.state === 'merged' ? t.prodState ?? 'live' : null, t.state === 'merged' ? runUrl : null],
      );
      const taskId = Number(rows[0]!.id);
      const sf = seedFailure(t);
      if (sf) await db.query('UPDATE tasks SET failure = $2 WHERE id = $1', [taskId, JSON.stringify({ ...sf, runUrl })]);
      if (t.plan) await db.query(`UPDATE tasks SET task_type = 'planning', plan_path = $2, plan_answered = $3, plan_total = $4, plan_doc = $5 WHERE id = $1`, [taskId, `docs/plans/demo-${n + 1}.md`, t.plan.answered, t.plan.total, demoPlan(t.title, t.plan.answered, t.plan.total)]);
      if (t.diagnosis) await db.query(`UPDATE tasks SET task_type = 'diagnosis', kind = 'diagnosis', kind_source = 'chosen', plan_path = $2, plan_doc = $3, diagnosis_confidence = $4, diagnosis_fixes = $5 WHERE id = $1`, [taskId, `docs/diagnoses/${taskId}-demo/findings.md`, demoFindings(t.title, t.diagnosis.confidence, t.diagnosis.fixes), t.diagnosis.confidence, t.diagnosis.fixes]);
      if (t.computer) await db.query(`UPDATE tasks SET is_computer = true, plan = $2 WHERE id = $1`, [taskId, `Build these 3 steps of the plan, in order, on a new branch \`${branch}\` made from \`main\`.\nWork like this: finish one step at a time, run the checks, commit it with the subject "OpenPocket #${n + 1}: step <n>: <title>", then start the next.\nWhen all steps are done, push the branch with \`git push -u origin ${branch}\`.\n\n1. Add the reminder table\n2. Send the reminders\n3. Show them in the app`]);
      if (t.stuck) await db.query('UPDATE tasks SET stuck = $2::jsonb WHERE id = $1', [taskId, JSON.stringify({ what: t.stuck, missingEvent: t.stuckRunAgain ? 'machine.lost' : 'deploy.reported', state: t.state, since: new Date(updated).toISOString(), retriedAt: new Date(updated + 10 * 60_000).toISOString(), marked: true, button: t.stuckRunAgain ? 'Run again' : 'Retry' })]);
      titleIds.set(t.title, taskId);
      if (t.waitsFor) {
        const dep = titleIds.get(t.waitsFor.title)!;
        await db.query('UPDATE tasks SET depends_on = $2::jsonb, dep_block = $3, wait_reason = $4 WHERE id = $1', [
          taskId, JSON.stringify([{ taskId: dep, criterion: t.waitsFor.criterion, ...(t.waitReason ? { auto: true } : {}) }]), t.depBlock ? t.depBlock.replace('{dep}', `#${dep}`) : null, t.waitReason ? t.waitReason.replace('{dep}', String(dep)) : null,
        ]);
      }

      await act(projectId, taskId, 'started', `${p.name}: ${t.title} started`, 'The coding run was started.', runUrl, created);
      if (t.prNumber) await act(projectId, taskId, 'pr', `${p.name}: ${t.title}: pull request open`, '', prUrl, created + 20 * 60_000);
      if (previewUrl) await act(projectId, taskId, 'preview', `${p.name}: ${t.title} is ready`, 'Open the preview.', previewUrl, created + 30 * 60_000, true);
      if (t.state === 'on_staging') await act(projectId, taskId, 'staging', `${p.name}: ${t.title} is on staging`, '', `https://example.com/${p.slug}-staging`, updated, true);
      if (t.state === 'merged' && (t.prodState ?? 'live') === 'live') await act(projectId, taskId, 'live', `${p.name}: ${t.title} is live`, 'Merged into main.', prUrl, updated, true);
      if (t.state === 'failed') await act(projectId, taskId, 'failed', `${p.name}: ${t.title} failed`, t.note ?? '', runUrl, updated, true);
      if (t.followups) await act(projectId, taskId, 'followup', `${p.name}: ${t.title} follow-up sent`, 'Also keep the old layout on phones.', runUrl, updated);

      const seedRounds = roundsFor(t);
      const startBrief = seedRounds.find((r) => r.kind === 'start')?.brief ?? `Demo task: ${t.title}. This is sample data.`;
      await db.query('UPDATE tasks SET brief = $2, request_summary = $3, description = $4 WHERE id = $1', [taskId, startBrief, summarizeBrief(startBrief), describeBrief(startBrief)]);
      for (const r of seedRounds) {
        const start = created + r.atHours * HOUR;
        await db.query(
          `INSERT INTO task_rounds (task_id, n, kind, brief, summary, outcome, detail, checks, preview_url, files, run_url, started_at, ended_at)
           VALUES ($1, (SELECT COALESCE(MAX(n), 0) + 1 FROM task_rounds WHERE task_id = $1), $2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
          [taskId, r.kind, r.brief, r.summary ?? null, r.outcome, r.detail ?? null, r.checks ?? null,
            r.kind === 'start' || r.kind === 'followup' || r.kind === 'steer' ? previewUrl : null,
            r.files ? JSON.stringify(r.files) : null, ['start', 'followup', 'steer'].includes(r.kind) ? runUrl : null,
            new Date(start), r.outcome === 'running' ? null : new Date(start + (r.minutes ?? 0) * 60_000)],
        );
        if (r.kind === 'followup' || r.kind === 'steer') {
          await db.query(
            `INSERT INTO task_requests (task_id, kind, text, status, round_n, created_at, ran_at)
             VALUES ($1, $2, $3, 'ran', (SELECT MAX(n) FROM task_rounds WHERE task_id = $1), $4, $4)`,
            [taskId, r.kind, r.brief, new Date(start)],
          );
        }
      }

      if (t.runActive) {
        const steps: [string, string][] = [['Read', 'src/menu.tsx'], ['Grep', 'filter'], ['Edit', 'src/menu.tsx'], ['Bash', 'npm test']];
        await db.query(`INSERT INTO task_events (task_id, run_id, at, kind, tool, description) VALUES ($1, 'demo', $2, 'start', '', 'Session started')`, [taskId, new Date(created)]);
        for (const [i, [tool, description]] of steps.entries()) {
          await db.query(
            `INSERT INTO task_events (task_id, run_id, at, kind, tool, description, output) VALUES ($1, 'demo', $2, 'tool', $3, $4, 'ok (sample output)')`,
            [taskId, new Date(created + (i + 1) * 120_000), tool, description],
          );
        }
      }
    }
    // OP #528: one run on an own machine, mid-session with a sample log, so the "where it runs" chip, the live log
    // (/run-log) and the Machines page's current runs show. The other running task stays on GitHub.
    const onMac = titleIds.get('Add a gluten-free filter to the menu');
    const org = (await db.query<{ org_id: string | null }>('SELECT org_id FROM projects WHERE id = $1', [ids.get('bakery')!])).rows[0]?.org_id;
    if (onMac && org) {
      await db.query(`DELETE FROM runners WHERE kind = 'local_agent' AND name = 'Demo Mac'`);
      const { rows: [mac] } = await db.query<{ id: string }>(
        `INSERT INTO runners (org_id, name, kind, capacity, allowed_projects, credential_hash, last_seen_at, agent_version)
         VALUES ($1, 'Demo Mac', 'local_agent', 2, $2::bigint[], 'demo-not-a-credential', $3, '1.1.0') RETURNING id`,
        [org, [...ids.values()], new Date(now)],
      );
      const started = now - 8 * 60_000;
      const stamp = (min: number) => new Date(started + min * 60_000).toISOString().slice(11, 19);
      const log = [
        [0, `OpenPocket #${onMac}: Add a gluten-free filter to the menu`], [0, 'Run on Demo Mac, openpocket-demo/bakery, first run'],
        [0, '== Get the code =='], [0, 'Fetching openpocket-demo/bakery'], [0.2, 'Worktree ready; merging the latest main'],
        [0.3, '== Install dependencies =='], [0.3, 'Copying the warm node_modules of this project (lockfile unchanged)'],
        [1, '== Run Claude Code =='], [1, 'Claude Code session started (sample)'], [1.5, '> Read src/menu.tsx'],
        [2, 'claude: The menu filters live in src/menu.tsx; I will add a gluten-free toggle next to the vegan one.'],
        [3, '> Edit src/menu.tsx'], [5, '$ npm test'], [6, '  ✔ menu filters (12 tests, sample output)'], [7, '$ npm run build'], [7.5, '  built in 3.1s (sample output)'],
      ].map(([m, l]) => `${stamp(m as number)} ${l}`).join('\n') + '\n';
      const { rows: [job] } = await db.query<{ id: string }>(
        `INSERT INTO runner_jobs (runner_id, task_id, op, payload, status, lease_until, created_at, started_at, phase, log, log_bytes, log_at)
         VALUES ($1, $2, 'start', '{}', 'leased', $3, $4, $5, 'session', $6, length($6), $7) RETURNING id`,
        [mac!.id, onMac, new Date(now + 365 * DAY), new Date(started - 30_000), new Date(started), log, new Date(now)],
      );
      await db.query('UPDATE tasks SET machine_id = $2, run_url = $3 WHERE id = $1', [onMac, mac!.id, `/run-log?task=${onMac}&job=${job!.id}`]);
      // OP #553: the demo machine serves previews of the bakery, so the Machines page shows the slot list (sample rows, no real host).
      await db.query(`UPDATE runners SET serves_previews = true, preview_projects = $2::bigint[], preview_max_slots = 4 WHERE id = $1`, [mac!.id, [ids.get('bakery')!]]);
      const sample = [['Order confirmation email wording', 'warm'], ['Add a gluten-free filter to the menu', 'starting'], ['Switch the payment provider logo', 'warm']] as const;
      for (const [title, state] of sample) {
        const id = titleIds.get(title);
        if (id) await db.query(`INSERT INTO preview_slots (runner_id, project_id, task_id, state, head_sha, last_request_at) VALUES ($1,$2,$3,$4,'abc1234', $5) ON CONFLICT DO NOTHING`, [mac!.id, ids.get('bakery')!, id, state, new Date(now - 20 * 60_000)]);
      }
    }

    // OP #558: features on for the bakery, with one open feature holding a task waiting, one merged in and one rejected (greyed, Put back in).
    {
      const bakery = ids.get('bakery')!;
      await db.query(`DELETE FROM settings WHERE scope = 'project' AND scope_id = $1 AND key = 'features_enabled'`, [bakery]);
      await db.query(`INSERT INTO settings (project_id, scope, scope_id, key, value, locked, changed_by) VALUES ($1, 'project', $1, 'features_enabled', 'true'::jsonb, false, 'seed')`, [bakery]);
      await db.query(`DELETE FROM releases WHERE project_id = $1 AND NOT solo`, [bakery]);
      const { rows: [rel] } = await db.query<{ id: string }>(`INSERT INTO releases (project_id, number, title, branch, target_branch) VALUES ($1, 1, 'Opening hours and menu', 'release/1-opening-hours-and-menu', 'main') RETURNING id`, [bakery]);
      const { rows: mine } = await db.query<{ id: string }>(`SELECT id FROM tasks WHERE project_id = $1 AND state NOT IN ('closed','merged','backlog') ORDER BY id LIMIT 3`, [bakery]);
      const states = ['in_feature', 'waiting', 'rejected'];
      for (const [i, t] of mine.entries()) {
        await db.query(`DELETE FROM release_tasks WHERE task_id = $1`, [t.id]);
        await db.query(`INSERT INTO release_tasks (release_id, project_id, task_id, state, position, merge_sha, merged_at) VALUES ($1,$2,$3,$4,$5,$6,$7)`, [rel!.id, bakery, t.id, states[i], i + 1, i === 0 ? 'abc1234' : null, i === 0 ? new Date(now - 3_600_000) : null]);
        await db.query(`UPDATE tasks SET release_id = $2 WHERE id = $1`, [t.id, rel!.id]);
        if (i === 0) await db.query(`INSERT INTO release_events (release_id, project_id, kind, task_id, reason, created_at) VALUES ($1,$2,'task_approved',$3,'Looks right on the preview',$4)`, [rel!.id, bakery, t.id, new Date(now - 3_600_000)]);
        if (i === 2) await db.query(`INSERT INTO release_events (release_id, project_id, kind, task_id, reason, created_at) VALUES ($1,$2,'task_rejected',$3,'Not for this feature',$4)`, [rel!.id, bakery, t.id, new Date(now - 1_800_000)]);
      }
      await db.query(`INSERT INTO release_events (release_id, project_id, kind, body, created_at) VALUES ($1,$2,'comment','Can we ship the footer first?',$3)`, [rel!.id, bakery, new Date(now - 900_000)]);
    }

    // OP #536: the model of each work round ("Ran with Sonnet 5.5" in History) and sample usage per model for the Usage page.
    // Sonnet everywhere; one round picked Opus. Small sample numbers only.
    await db.query(`UPDATE task_rounds SET model = 'claude-sonnet-5-5' WHERE kind IN ('start','followup','steer')`);
    await db.query(`UPDATE task_rounds SET model = 'claude-opus-5-5' WHERE id = (SELECT id FROM task_rounds WHERE kind = 'followup' ORDER BY id LIMIT 1)`);
    await db.query(`DELETE FROM run_usage`);
    await db.query(
      `INSERT INTO run_usage (task_id, round_id, project_id, kind, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_usd, duration_ms, turns, model, billing, recorded_at)
       SELECT r.task_id, r.id, t.project_id, 'session', 4000 + (r.id % 7) * 900, 2500 + (r.id % 5) * 400, 120000, 9000,
              CASE WHEN r.model LIKE '%opus%' THEN 1.2 ELSE 0.3 END, 240000 + (r.id % 6) * 60000, 20, r.model, 'subscription', $1::timestamptz
       FROM task_rounds r JOIN tasks t ON t.id = r.task_id WHERE r.model IS NOT NULL`,
      [new Date(now - HOUR)],
    );

    // A project-level entry (no task), like a deploy waiting.
    await act(ids.get('ledger')!, null as unknown as number, 'waiting', 'Demo Ledger: a database change is waiting for you', 'Sample: adds one column.', 'https://example.com/ledger-plan', now - 2 * HOUR);
    // Sketches: two open or kept on the board, and one made real into a task ("From sketch" line).
    const sketches: [string, string, string, string, string, number, number | null][] = [
      ['demoskch01', 'ledger', 'ui', 'Longer swipe handle on the totals bar', 'open', 3, null],
      ['demoskch02', 'trails', 'cad', 'Trail marker post with a wider base', 'kept', 2, 2],
      ['demoskch03', 'ledger', 'copy', 'Friendlier empty-state text', 'open', 1, null],
      ['demoskch04', 'ledger', 'ui', 'Receipt screen with the total above the button', 'made_real', 2, 2],
    ];
    for (const [id, slug, kind, title, state, cur, kept] of sketches) {
      await db.query(
        `INSERT INTO sketches (id, project_id, kind, title, brief, state, current_version, kept_version, kept_at, draft_branch, last_activity_at)
         VALUES ($1, $2, $3, $4, 'Sample sketch.', $5, $6, $7, $8, $9, $10)`,
        [id, ids.get(slug)!, kind, title, state, cur, kept, kept ? new Date(now - 2 * HOUR) : null, kept ? `drafts/${id}-sample` : null, new Date(now - HOUR)],
      );
      for (let v = 1; v <= cur; v++) await db.query(`INSERT INTO sketch_versions (sketch_id, version, instruction, source) VALUES ($1, $2, 'Sample', '<p>Sample</p>')`, [id, v]);
    }
    await db.query(
      `UPDATE tasks SET sketch_id = 'demoskch04' WHERE id = (SELECT id FROM tasks WHERE state = 'pr_open' AND preview_url IS NOT NULL AND project_id = $1 ORDER BY id LIMIT 1)`,
      [ids.get('ledger')!],
    );
    await db.query(`UPDATE sketches SET task_id = (SELECT id FROM tasks WHERE sketch_id = 'demoskch04') WHERE id = 'demoskch04'`);
    // OP #534: tasks with a preview are guessed preview tasks, built from their latest commit; one has a preview from an
    // older commit (an in-between round pushed after it), so it shows "the preview shows an older version" and Re-run preview.
    await db.query(`UPDATE tasks SET needs_preview = true, preview_guess = true, head_sha = 'b534' || lpad(id::text, 36, '0'), preview_sha = 'b534' || lpad(id::text, 36, '0') WHERE preview_url IS NOT NULL AND task_type = 'change'`);
    await db.query(`UPDATE tasks SET preview_sha = 'a534' || lpad(id::text, 36, '0') WHERE title = 'Add a due-date reminder'`);
    // Two pull requests opened outside OpenPocket (OP #582), so Needs action shows the Untracked rows.
    const firstProject = ids.get(PROJECTS[0]!.slug)!;
    const firstRepo = repoOf(PROJECTS[0]!);
    for (const u of [
      { n: 901, title: 'Bump vite from 5.4.1 to 5.4.8', branch: 'dependabot/npm_and_yarn/vite-5.4.8', author: 'dependabot[bot]', files: 2, conflicts: false, checks: 'passing', ageHours: 20 },
      { n: 902, title: 'Rewrite the opening hours page', branch: 'sam/opening-hours', author: 'sam', files: 7, conflicts: true, checks: 'failing', ageHours: 52 },
    ]) {
      await db.query(
        `INSERT INTO untracked_prs (project_id, pr_number, title, branch, url, author, files, conflicts, checks, opened_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [firstProject, u.n, u.title, u.branch, `${firstRepo}/pull/${u.n}`, u.author, u.files, u.conflicts, u.checks, new Date(now - u.ageHours * HOUR)],
      );
    }
    await db.query('COMMIT');
    return { projects: PROJECTS.length, tasks: TASKS.length, activity };
  } catch (err) {
    await db.query('ROLLBACK');
    throw err;
  } finally {
    db.release();
  }
}

// Seeds when this revision hasn't been seeded yet, so a deploy resets the
// data and a cold start of the same deploy keeps what was tried out.
// force = true always reseeds (npm run seed).
export async function seedPreview(pool: Pool, rev: string, force = false): Promise<boolean> {
  await pool.query('CREATE TABLE IF NOT EXISTS preview_seed (rev TEXT NOT NULL)');
  const { rows } = await pool.query<{ rev: string }>('SELECT rev FROM preview_seed LIMIT 1');
  if (!force && rows[0]?.rev === rev) return false;
  await seed(pool);
  await pool.query('DELETE FROM preview_seed');
  await pool.query('INSERT INTO preview_seed (rev) VALUES ($1)', [rev]);
  return true;
}

// Every stage and waiting pill the seed shows, for the test.
export function pillCombos(): Set<string> {
  return new Set(
    TASKS.map((t) => {
      const st = taskStatus({
        state: t.state, runActive: !!t.runActive, lastNote: t.note ?? null, summary: t.summary ?? null,
        followups: t.followups ?? 0, previewUrl: t.preview ? 'https://example.com/preview' : null,
        checks: t.checks ?? null, checksDetail: t.checksDetail ?? null, conflicts: !!t.conflicts,
        previewDeploy: t.previewDeploy ?? null, codeChanged: t.codeChanged ?? null,
        stagingFirst: !!PROJECTS.find((p) => p.slug === t.project)?.stagingFirst, manual: t.manual ?? null,
        prodState: t.state === 'merged' ? t.prodState ?? 'live' : null, failure: seedFailure(t),
        dependsOn: t.waitsFor ? [{ taskId: 0, criterion: t.waitsFor.criterion }] : [], depBlock: t.depBlock ?? null,
      });
      return `${st.stage} | ${st.waiting?.replace(/: .*/, (m) => (st.key === 'fixing' ? ': fix' : st.key === 'manual' ? ': reason' : st.key === 'diagnose' || st.key === 'redeploy' ? '' : m)) ?? '-'}`;
    }),
  );
}
