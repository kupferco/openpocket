import { idRef } from './taskref.js';
import { pool } from './db.js';
import { config } from './config.js';
import * as github from './github.js';
import { detectContract, contractIssues, EMPTY_CONTRACT, REQUIRED_HOOK_EVENTS, type Contract, type ContractIssue, type WorkflowFile } from './contract.js';
import { hookSecret, hookUrl, planWebhook, hookState } from './webhooksetup.js';
import { stageOfFinishedRun, typicalSeconds, KEEP_SAMPLES, type Stage } from './durations.js';
import { deliveryFacts } from './webhooklog.js';
import { announce } from './activity.js';
import { updateProject, listProjects, type Project } from './repos/projects.js';

// OP #612 wiring: the contract, the per-repo webhook, the webhook log and the learned durations.

const repoOf = (p: Project) => ({ owner: p.repoOwner, name: p.repoName });

/** Creates or repairs the repo's webhook (same four events, OpenPocket's URL, the per-project secret). Returns a step line. */
export async function ensureWebhook(repo: github.Repo): Promise<{ id: number | null; step: string }> {
  const url = hookUrl(config.publicUrl);
  const secret = hookSecret(config.encryptionKey, repo);
  try {
    const plan = planWebhook(await github.listHooks(repo), url);
    if (plan.action === 'ok') return { id: plan.id, step: 'GitHub webhook is in place' };
    if (plan.action === 'update') {
      await github.updateHook(repo, plan.id, url, secret, REQUIRED_HOOK_EVENTS);
      return { id: plan.id, step: `Repaired the GitHub webhook (${plan.why})` };
    }
    const id = await github.createHook(repo, url, secret, REQUIRED_HOOK_EVENTS);
    return { id, step: 'Created the GitHub webhook (check suites, deployment statuses, pull requests, workflow runs)' };
  } catch (err) {
    return { id: null, step: `Checklist: could not set up the GitHub webhook (${(err as Error).message})` };
  }
}

/** Keeps a stored contract while its workflow file still exists (the owner may have chosen it); else the detected one. */
export function mergeContract(existing: Contract | undefined, detected: Contract, files: string[]): Contract {
  const has = (f: string | null) => !!f && files.includes(f);
  return {
    prodWorkflow: has(existing?.prodWorkflow ?? null) ? existing!.prodWorkflow : detected.prodWorkflow,
    prodJob: has(existing?.prodWorkflow ?? null) ? existing!.prodJob : detected.prodJob,
    stagingWorkflow: has(existing?.stagingWorkflow ?? null) ? existing!.stagingWorkflow : detected.stagingWorkflow,
    stagingJob: has(existing?.stagingWorkflow ?? null) ? existing!.stagingJob : detected.stagingJob,
  };
}

export async function detectFor(repo: github.Repo, branch: string, files?: WorkflowFile[]): Promise<{ contract: Contract; names: string[] }> {
  let list = files;
  if (!list) {
    list = [];
    for (const path of await github.listWorkflowFiles(repo, branch).catch(() => [] as string[])) {
      const f = await github.getFile(repo, path, branch).catch(() => null);
      if (f) list.push({ path, text: f.text });
    }
  }
  return { contract: detectContract(list, branch), names: list.map((f) => f.path.split('/').pop()!) };
}

/** After onboarding: store the declared deploys and the webhook id on the project (by repo, so the project may be new). */
export async function storeContract(p: Project, r: { contract: Contract; names: string[]; webhookId: number | null }): Promise<void> {
  const c = mergeContract(p.contract, r.contract, r.names);
  await updateProject(p.id, {
    prodDeployWorkflow: c.prodWorkflow, prodDeployJob: c.prodJob, stagingDeployWorkflow: c.stagingWorkflow, stagingDeployJob: c.stagingJob,
    ...(r.webhookId ? { webhookId: r.webhookId } : {}), webhookCheckedAt: new Date(),
  });
}

/** Contract check of one project, read from GitHub. */
export async function checkProject(p: Project): Promise<ContractIssue[]> {
  const repo = repoOf(p);
  const url = hookUrl(config.publicUrl);
  let hook = null;
  try {
    const hooks = await github.listHooks(repo);
    const mine = hooks.find((h) => h.config?.url === url);
    const last = mine ? await github.latestHookDelivery(repo, mine.id).catch(() => null) : null;
    hook = hookState(hooks, url, last);
  } catch { hook = null; /* unreadable counts as missing: the fix is a re-sync */ }
  const files = (await github.listWorkflowFiles(repo, p.defaultBranch).catch(() => null))?.map((f) => f.split('/').pop()!) ?? null;
  const { rows } = await pool.query<{ n: string }>(
    `SELECT count(*) AS n FROM tasks t WHERE t.project_id = $1 AND t.prod_state = 'live' AND t.state = 'merged' AND t.manual IS NULL
       AND NOT EXISTS (SELECT 1 FROM task_event_log e WHERE e.task_id = t.id AND e.type IN ('deploy.reported', 'deploy.observed'))
       AND t.updated_at > now() - interval '30 days'`, [p.id]).catch(() => ({ rows: [{ n: '0' }] }));
  return contractIssues({ name: p.name, contract: p.contract ?? EMPTY_CONTRACT, workflowFiles: files, hook, liveWithoutDeployEvent: Number(rows[0]?.n ?? 0) });
}

export interface ContractReport { projectId: number; project: string; ok: boolean; issues: ContractIssue[] }

export async function contractReport(projects: Project[]): Promise<ContractReport[]> {
  const out: ContractReport[] = [];
  for (const p of projects.filter((x) => x.enabled)) {
    try {
      const issues = await checkProject(p);
      out.push({ projectId: p.id, project: p.name, ok: issues.length === 0, issues });
    } catch (err) {
      out.push({ projectId: p.id, project: p.name, ok: false, issues: [{ code: 'no_webhook', text: `${p.name}: the check could not read GitHub (${(err as Error).message}).`, fix: 'Try again.' }] });
    }
  }
  return out;
}

/** Re-sync of the webhook and contract for one existing project (without the rest of onboarding). */
export async function resyncContract(p: Project): Promise<string[]> {
  const repo = repoOf(p);
  const hook = await ensureWebhook(repo);
  const d = await detectFor(repo, p.defaultBranch);
  await storeContract(p, { ...d, webhookId: hook.id });
  const c = mergeContract(p.contract, d.contract, d.names);
  return [hook.step, c.prodWorkflow ? `Production deploy: ${c.prodWorkflow}${c.prodJob ? ` (job ${c.prodJob})` : ''}` : 'Checklist: no production deploy workflow found, so tasks cannot be confirmed Live'];
}

// ---- Webhook log and learned durations ---------------------------------------------------------------

/** One row per delivery, whatever it normalised to. Never throws. */
export async function logDelivery(event: string, payload: Record<string, unknown>, delivery: string | null, result: string): Promise<void> {
  try {
    const f = deliveryFacts(event, payload);
    await pool.query('INSERT INTO webhook_log (event, action, repo, sha, run_id, delivery, result) VALUES ($1,$2,$3,$4,$5,$6,$7)', [f.event, f.action, f.repo, f.sha, f.runId, delivery, result.slice(0, 300)]);
    await pool.query(`DELETE FROM webhook_log WHERE received_at < now() - interval '30 days' AND random() < 0.01`);
  } catch (err) { console.error('webhook log failed', err); }
}

/** A finished workflow run: remember how long its stage took (successful runs only). */
export async function recordRunDuration(payload: Record<string, any>): Promise<void> { // eslint-disable-line @typescript-eslint/no-explicit-any
  try {
    const r = payload.workflow_run;
    const full = String(payload.repository?.full_name ?? '');
    if (!r || r.status !== 'completed' || !full.includes('/')) return;
    const [owner, name] = full.split('/') as [string, string];
    const { rows } = await pool.query<{ id: string; prod: string | null }>(
      'SELECT id, prod_deploy_workflow AS prod FROM projects WHERE lower(repo_owner) = lower($1) AND lower(repo_name) = lower($2) LIMIT 1', [owner, name]);
    const project = rows[0];
    if (!project) return;
    const seen = stageOfFinishedRun({
      branch: String(r.head_branch ?? ''), defaultBranch: String(payload.repository?.default_branch ?? 'main'), path: String(r.path ?? ''), name: String(r.name ?? ''),
      event: String(r.event ?? ''), startedAt: String(r.run_started_at ?? r.created_at ?? ''), endedAt: String(r.updated_at ?? ''), conclusion: r.conclusion ?? null, prodWorkflow: project.prod,
    });
    if (!seen) return;
    await pool.query('INSERT INTO stage_durations (project_id, stage, seconds, run_id) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING', [Number(project.id), seen.stage, seen.seconds, Number(r.id)]);
  } catch (err) { console.error('record duration failed', err); }
}

export async function typicalFor(projectId: number, stage: Stage): Promise<number | null> {
  const { rows } = await pool.query<{ seconds: number }>('SELECT seconds FROM stage_durations WHERE project_id = $1 AND stage = $2 ORDER BY id DESC LIMIT $3', [projectId, stage, KEEP_SAMPLES]);
  return typicalSeconds(rows.map((x) => x.seconds));
}

export async function typicalAll(projectId: number): Promise<Record<string, number | null>> {
  const out: Record<string, number | null> = {};
  for (const s of ['checks', 'preview', 'deploy', 'staging', 'merge'] as Stage[]) out[s] = await typicalFor(projectId, s);
  return out;
}

/** The live read found something webhooks missed: say so in the log. */
export async function logMissed(repo: string, taskId: number, sha: string | null, what: string): Promise<void> {
  console.warn(`webhook missed: task #${taskId} ${what}`);
  await pool.query(`INSERT INTO webhook_log (event, action, repo, sha, result) VALUES ('live_read', 'missed', $1, $2, $3)`, [repo, sha, `task ${idRef(taskId)}: ${what}`.slice(0, 300)]).catch(() => undefined);
}

// ---- The sweep: repair the webhook by itself, say what still breaks the contract (once per change) -----------------

const told = new Map<number, string>();
const SELF_REPAIR = new Set(['no_webhook', 'webhook_inactive', 'webhook_events']);

export async function sweepContracts(): Promise<number> {
  if (config.isPreview || config.environment !== 'production' || !config.publicUrl) return 0;
  let bad = 0;
  for (const p of (await listProjects()).filter((x) => x.enabled)) {
    try {
      let issues = await checkProject(p);
      // A missing, inactive or incomplete webhook is repaired without anyone asking (the same step onboarding runs).
      if (issues.some((i) => SELF_REPAIR.has(i.code))) {
        const hook = await ensureWebhook(repoOf(p));
        console.warn(`contract: ${p.name}: ${hook.step}`);
        if (hook.id) await updateProject(p.id, { webhookId: hook.id, webhookCheckedAt: new Date() });
        issues = await checkProject(p);
      }
      // No declared production deploy yet: read the workflows once and declare it.
      if (issues.some((i) => i.code === 'no_prod_deploy' || i.code === 'prod_workflow_missing')) {
        const d = await detectFor(repoOf(p), p.defaultBranch);
        if (d.contract.prodWorkflow) { await storeContract(p, { ...d, webhookId: null }); issues = await checkProject({ ...p, contract: mergeContract(p.contract, d.contract, d.names) }); }
      }
      if (!issues.length) { told.delete(p.id); continue; }
      bad++;
      const key = issues.map((i) => i.code).join(',');
      if (told.get(p.id) === key) continue;
      told.set(p.id, key);
      const text = issues.map((i) => `${i.text} ${i.fix}`).join(' ');
      await announce({ projectId: p.id, kind: 'failed', status: 'Contract not met', title: `${p.name}: project contract not met`, summary: issues[0]!.text, action: 'Open Projects and re-sync it.', body: text }, true);
    } catch (err) {
      console.error(`contract check of ${p.name} failed`, err);
    }
  }
  return bad;
}
