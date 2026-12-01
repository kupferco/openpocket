import { pool } from '../db.js';
import { normalizeAutopilot, type AutopilotSettings } from '../autopilot.js';

export type PreviewKind = 'cloudrun' | 'firebase' | 'static' | 'cad' | 'vercel';
export const PREVIEW_KINDS: PreviewKind[] = ['cloudrun', 'firebase', 'static', 'cad', 'vercel'];

export type ProdApproval = 'github_approval' | 'voice_confirm';

export interface Project {
  id: number;
  /** The task code (OP, PFM): every task of the project is shown as CODE-n (OP #665). */
  code: string;
  slug: string;
  name: string;
  repoOwner: string;
  repoName: string;
  // OP #652: repositories the project lived in before it was moved ('owner/name', oldest first).
  previousRepos: string[];
  defaultBranch: string;
  stagingUrl: string | null;
  enabled: boolean;
  hasPreview: boolean;
  previewKind: PreviewKind;
  // Paths (folders or globs) that are the app even when they look like docs.
  appPaths: string[];
  // Sketch kinds (cad, ui, copy) offered for this project.
  sketchKinds: string[];
  // Secret names passed to task sessions; names only.
  extraSecrets: string[];
  // Env names the last re-sync removed from the workflow on main.
  workflowDropped: string[];
  webSearch: boolean;
  prodApproval: ProdApproval;
  enhancedSecurity: boolean;
  // Merge and deploy to prod by itself once the run succeeded and checks pass. Off by default.
  autoDeploy: boolean;
  // What the autopilot may do for the owner on this project (off by default); see autopilot.ts.
  autopilot: AutopilotSettings;
  // Seconds to wait for more prod deploy requests on this project before merging a batch.
  prodWindowSeconds: number;
  // The prod train runs from database rows and jobs instead of this process's memory (plan #368 part 4).
  // Copilot projects: also run the checks in GitHub Actions (copilotchecks.ts); default off, the Vercel build is the check.
  copilotActionsChecks: boolean;
  // Longest a train waits for approved tasks' checks, in seconds; 0 switches the smart wait off.
  trainMaxWaitSeconds: number;
  // Longest a prod deploy may go without a report, in seconds, before its batch stalls.
  trainDeployDeadlineSeconds: number;
  // Which coding engine its tasks use (engine.ts); null = the instance default.
  engine: string | null;
  // The declared production (and staging) deploy workflow and job (OP #612). Unset until onboarding or re-sync records it.
  contract?: import('../contract.js').Contract;
  webhookId?: number | null;
  onboardedAt: string | null;
  createdAt: string;
  userId: number;
}

interface Row {
  id: string;
  code: string | null;
  slug: string;
  name: string;
  repo_owner: string;
  repo_name: string;
  previous_repos: string[] | null;
  default_branch: string;
  staging_url: string | null;
  enabled: boolean;
  has_preview: boolean;
  preview_kind: string | null;
  app_paths: string[] | null;
  sketch_kinds: string[] | null;
  extra_secrets: string[] | null;
  workflow_dropped: string[] | null;
  web_search: boolean;
  prod_approval: string;
  enhanced_security: boolean;
  auto_deploy: boolean;
  autopilot: unknown;
  prod_window_seconds: number;
  copilot_actions_checks: boolean | null;
  train_max_wait_seconds: number | null;
  train_deploy_deadline_seconds: number | null;
  engine: string | null;
  prod_deploy_workflow: string | null;
  prod_deploy_job: string | null;
  staging_deploy_workflow: string | null;
  staging_deploy_job: string | null;
  webhook_id: string | null;
  onboarded_at: Date | null;
  created_at: Date;
  user_id: string;
}

const columns =
  'id, code, slug, name, repo_owner, repo_name, previous_repos, default_branch, staging_url, enabled, has_preview, preview_kind, app_paths, sketch_kinds, extra_secrets, workflow_dropped, web_search, prod_approval, enhanced_security, auto_deploy, autopilot, prod_window_seconds, copilot_actions_checks, train_max_wait_seconds, train_deploy_deadline_seconds, engine, prod_deploy_workflow, prod_deploy_job, staging_deploy_workflow, staging_deploy_job, webhook_id, onboarded_at, created_at, user_id';

function map(r: Row): Project {
  return {
    id: Number(r.id),
    slug: r.slug,
    name: r.name,
    code: r.code ?? 'PRJ',
    repoOwner: r.repo_owner,
    repoName: r.repo_name,
    previousRepos: r.previous_repos ?? [],
    defaultBranch: r.default_branch,
    stagingUrl: r.staging_url,
    enabled: r.enabled,
    hasPreview: r.has_preview,
    previewKind: PREVIEW_KINDS.includes(r.preview_kind as PreviewKind) ? (r.preview_kind as PreviewKind) : 'cloudrun',
    appPaths: r.app_paths ?? [],
    sketchKinds: r.sketch_kinds ?? ['cad', 'ui', 'copy'],
    extraSecrets: r.extra_secrets ?? [],
    workflowDropped: r.workflow_dropped ?? [],
    webSearch: r.web_search,
    prodApproval: r.prod_approval === 'voice_confirm' ? 'voice_confirm' : 'github_approval',
    enhancedSecurity: r.enhanced_security,
    autoDeploy: !!r.auto_deploy,
    autopilot: normalizeAutopilot(r.autopilot),
    prodWindowSeconds: r.prod_window_seconds ?? 10,
    copilotActionsChecks: !!r.copilot_actions_checks,
    trainMaxWaitSeconds: r.train_max_wait_seconds ?? 300,
    trainDeployDeadlineSeconds: r.train_deploy_deadline_seconds ?? 1200,
    engine: r.engine ?? null,
    contract: { prodWorkflow: r.prod_deploy_workflow, prodJob: r.prod_deploy_job, stagingWorkflow: r.staging_deploy_workflow, stagingJob: r.staging_deploy_job },
    webhookId: r.webhook_id ? Number(r.webhook_id) : null,
    onboardedAt: r.onboarded_at?.toISOString() ?? null,
    createdAt: r.created_at.toISOString(),
    userId: Number(r.user_id),
  };
}

// With an org (the selected current org), a user sees the org's projects they own, all of them as org owner or
// admin, and the ones they were added to (guests). Without one, only their own projects (hooks, background work).
export const visibleProjects = (user: string, org: string, alias = 'projects') =>
  `(${user}::bigint IS NULL OR (${org}::bigint IS NULL AND ${alias}.user_id = ${user}) OR (${org}::bigint IS NOT NULL AND ${alias}.org_id = ${org} AND (
     ${alias}.user_id = ${user}
     OR EXISTS (SELECT 1 FROM org_members m WHERE m.org_id = ${alias}.org_id AND m.user_id = ${user} AND m.status = 'active' AND m.role IN ('owner','admin'))
     OR EXISTS (SELECT 1 FROM project_members pm WHERE pm.project_id = ${alias}.id AND pm.user_id = ${user}))))`;

export async function listProjects(userId?: number, orgId?: number): Promise<Project[]> {
  const { rows } = await pool.query<Row>(`SELECT ${columns} FROM projects WHERE ${visibleProjects('$1', '$2')} ORDER BY name`, [userId ?? null, orgId ?? null]);
  return rows.map(map);
}

export async function getProject(id: number, userId?: number, orgId?: number): Promise<Project | null> {
  const { rows } = await pool.query<Row>(`SELECT ${columns} FROM projects WHERE id = $1 AND ${visibleProjects('$2', '$3')}`, [id, userId ?? null, orgId ?? null]);
  return rows[0] ? map(rows[0]) : null;
}

export async function findProjectByRepo(owner: string, name: string, userId?: number): Promise<Project | null> {
  const { rows } = await pool.query<Row>(
    `SELECT ${columns} FROM projects WHERE lower(repo_owner) = lower($1) AND lower(repo_name) = lower($2) AND ($3::bigint IS NULL OR user_id = $3)`,
    [owner, name, userId ?? null],
  );
  return rows[0] ? map(rows[0]) : null;
}

const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

// Voice gives "demo-ledger", "demo ledger", "the Demo Ledger app".
export async function findProject(spoken: string, userId?: number, orgId?: number): Promise<Project | null> {
  const key = squash(spoken.replace(/\bthe\b|\bapp\b/gi, ''));
  const all = await listProjects(userId, orgId);
  return (
    all.find((p) => squash(p.slug) === key) ??
    all.find((p) => squash(p.name) === key) ??
    all.find((p) => squash(p.repoName) === key) ??
    all.find((p) => key.length >= 3 && squash(p.slug).startsWith(key)) ??
    null
  );
}

export interface NewProject {
  slug: string;
  name: string;
  repoOwner: string;
  repoName: string;
  defaultBranch: string;
  stagingUrl: string | null;
  prodApproval?: ProdApproval;
  autopilot?: AutopilotSettings;
  /** The task code; without one it is made from the name. */
  code?: string | null;
}

// Is this task code used by another project of the org (OP #665)?
export async function projectCodeTaken(orgId: number | null | undefined, code: string, exceptProjectId?: number): Promise<boolean> {
  const { rowCount } = await pool.query('SELECT 1 FROM projects WHERE org_id IS NOT DISTINCT FROM $1 AND code = $2 AND id <> $3', [orgId ?? null, code, exceptProjectId ?? 0]);
  return !!rowCount;
}

export async function createProject(p: NewProject, userId = 1, orgId?: number): Promise<Project> {
  const { rows } = await pool.query<Row>(
    `INSERT INTO projects (slug, name, repo_owner, repo_name, default_branch, staging_url, prod_approval, autopilot, onboarded_at, user_id, org_id, code)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, now(), $9, $10, $11) RETURNING ${columns}`,
    [p.slug, p.name, p.repoOwner, p.repoName, p.defaultBranch, p.stagingUrl, p.prodApproval ?? 'voice_confirm', p.autopilot ? JSON.stringify(p.autopilot) : null, userId, orgId ?? null, p.code ?? null],
  );
  return map(rows[0]!);
}

export interface ProjectPatch {
  name?: string;
  repoOwner?: string;
  repoName?: string;
  previousRepos?: string[];
  enabled?: boolean;
  stagingUrl?: string | null;
  defaultBranch?: string;
  hasPreview?: boolean;
  previewKind?: PreviewKind;
  appPaths?: string[];
  sketchKinds?: string[];
  extraSecrets?: string[];
  workflowDropped?: string[];
  webSearch?: boolean;
  prodApproval?: ProdApproval;
  enhancedSecurity?: boolean;
  autoDeploy?: boolean;
  autopilot?: AutopilotSettings;
  prodWindowSeconds?: number;
  trainMaxWaitSeconds?: number;
  trainDeployDeadlineSeconds?: number;
  engine?: string | null;
  prodDeployWorkflow?: string | null;
  prodDeployJob?: string | null;
  stagingDeployWorkflow?: string | null;
  stagingDeployJob?: string | null;
  webhookId?: number | null;
  webhookCheckedAt?: Date;
  onboardedAt?: Date;
}

export async function updateProject(id: number, patch: ProjectPatch): Promise<Project | null> {
  const cols: Record<keyof ProjectPatch, string> = {
    name: 'name',
    repoOwner: 'repo_owner',
    repoName: 'repo_name',
    previousRepos: 'previous_repos',
    enabled: 'enabled',
    stagingUrl: 'staging_url',
    defaultBranch: 'default_branch',
    hasPreview: 'has_preview',
    previewKind: 'preview_kind',
    appPaths: 'app_paths',
    sketchKinds: 'sketch_kinds',
    extraSecrets: 'extra_secrets',
    workflowDropped: 'workflow_dropped',
    webSearch: 'web_search',
    prodApproval: 'prod_approval',
    enhancedSecurity: 'enhanced_security',
    autoDeploy: 'auto_deploy',
    autopilot: 'autopilot',
    prodWindowSeconds: 'prod_window_seconds',
    trainMaxWaitSeconds: 'train_max_wait_seconds',
    trainDeployDeadlineSeconds: 'train_deploy_deadline_seconds',
    engine: 'engine',
    prodDeployWorkflow: 'prod_deploy_workflow',
    prodDeployJob: 'prod_deploy_job',
    stagingDeployWorkflow: 'staging_deploy_workflow',
    stagingDeployJob: 'staging_deploy_job',
    webhookId: 'webhook_id',
    webhookCheckedAt: 'webhook_checked_at',
    onboardedAt: 'onboarded_at',
  };
  const sets: string[] = [];
  const values: unknown[] = [];
  for (const [k, col] of Object.entries(cols) as [keyof ProjectPatch, string][]) {
    if (patch[k] !== undefined) {
      values.push(k === 'autopilot' ? JSON.stringify(patch[k]) : patch[k]);
      sets.push(`${col} = $${values.length}${k === 'autopilot' ? '::jsonb' : ''}`);
    }
  }
  if (sets.length === 0) return getProject(id);
  values.push(id);
  const { rows } = await pool.query<Row>(
    `UPDATE projects SET ${sets.join(', ')} WHERE id = $${values.length} RETURNING ${columns}`,
    values,
  );
  return rows[0] ? map(rows[0]) : null;
}

export async function deleteProject(id: number): Promise<boolean> {
  const { rowCount } = await pool.query('DELETE FROM projects WHERE id = $1', [id]);
  return (rowCount ?? 0) > 0;
}
