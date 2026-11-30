// The project contract (OP #612). Every onboarded project, whatever its own workflow, produces the same universal events
// and says which workflow and job is its production deploy (and staging, if it has one). OpenPocket records that at set-up
// instead of guessing from file names like deploy.yml. A task is Live only when the declared production run for its merge
// commit finished successfully. Pure: detection and the check; the doing is in contractwire.ts.
import { parse } from 'yaml';

/** The events every project must produce, however its own workflow looks. Docs and the check read this list. */
export const UNIVERSAL_EVENTS = [
  'push', 'merge', 'pull_request.opened_or_updated', 'checks.started', 'checks.finished',
  'deploy.started.staging', 'deploy.finished.staging', 'deploy.failed.staging',
  'deploy.started.prod', 'deploy.finished.prod', 'deploy.failed.prod',
] as const;

export interface Contract {
  /** Workflow file name, e.g. "control-ui.yml". */
  prodWorkflow: string | null;
  /** The job inside it that deploys; null = the whole workflow run is the deploy. */
  prodJob: string | null;
  stagingWorkflow: string | null;
  stagingJob: string | null;
}
export const EMPTY_CONTRACT: Contract = { prodWorkflow: null, prodJob: null, stagingWorkflow: null, stagingJob: null };

export interface WorkflowFile { path: string; text: string }

import { LEGACY_WORKFLOW_FILE } from './legacy.js';
const base = (p: string) => p.split('/').pop() ?? p;
// Workflows that only check or build previews are never a deploy.
// The coding workflow (openpocket.yml, and its old name) is never a deploy.
const NOT_DEPLOY = /(^|[._-])(test|tests|ci|check|checks|lint|preview|pr|codeql|label|stale|openpocket|cleanup)([._-]|\.ya?ml$)/i;
const DEPLOY_WORDS = /deploy|release|publish|hosting|ship|rollout|production|prod\b|firebase|vercel|cloud ?run|pages/i;
const STAGING_WORDS = /staging/i;

interface Parsed { file: string; name: string; branches: string[] | 'any'; pushes: boolean; jobs: { id: string; name: string }[] }

function parseWorkflow(f: WorkflowFile): Parsed | null {
  let doc: unknown;
  try { doc = parse(f.text); } catch { return null; }
  if (!doc || typeof doc !== 'object') return null;
  const d = doc as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  // YAML 1.1 reads a bare `on` as true; `yaml` keeps the string, but be safe.
  const on = d.on ?? d[true as unknown as string];
  let pushes = false;
  let branches: string[] | 'any' = 'any';
  if (typeof on === 'string') pushes = on === 'push';
  else if (Array.isArray(on)) pushes = on.includes('push');
  else if (on && typeof on === 'object' && 'push' in on) {
    pushes = true;
    const b = (on as Record<string, any>).push?.branches; // eslint-disable-line @typescript-eslint/no-explicit-any
    if (Array.isArray(b)) branches = b.map(String);
    else if (typeof b === 'string') branches = [b];
  }
  const jobs = Object.entries((d.jobs ?? {}) as Record<string, any>).map(([id, j]) => ({ id, name: String(j?.name ?? id) })); // eslint-disable-line @typescript-eslint/no-explicit-any
  return { file: base(f.path), name: String(d.name ?? ''), branches, pushes, jobs };
}

const runsOn = (p: Parsed, branch: string) => p.pushes && (p.branches === 'any' || p.branches.some((b) => b === branch || (b.endsWith('*') && branch.startsWith(b.slice(0, -1)))));

function score(p: Parsed, branch: string): number {
  let s = 0;
  if (p.file === LEGACY_WORKFLOW_FILE) return -1;
  if (NOT_DEPLOY.test(p.file) && !DEPLOY_WORDS.test(p.file)) return -1;
  if (DEPLOY_WORDS.test(p.file)) s += 3;
  if (DEPLOY_WORDS.test(p.name)) s += 2;
  if (p.jobs.some((j) => DEPLOY_WORDS.test(j.id) || DEPLOY_WORDS.test(j.name))) s += 2;
  if (p.branches !== 'any' && p.branches.includes(branch)) s += 1;
  return s;
}

function pick(files: Parsed[], branch: string, wantStaging: boolean): { file: string; job: string | null } | null {
  const cands = files
    .filter((p) => runsOn(p, branch) && (wantStaging ? true : !(p.branches !== 'any' && p.branches.length === 1 && STAGING_WORDS.test(p.branches[0]!))))
    .map((p) => ({ p, s: score(p, branch) }))
    .filter((c) => c.s > 0)
    .sort((a, b) => b.s - a.s || a.p.file.localeCompare(b.p.file));
  const best = cands[0]?.p;
  if (!best) return null;
  const jobs = best.jobs.filter((j) => DEPLOY_WORDS.test(j.id) || DEPLOY_WORDS.test(j.name));
  // Exactly one deploy-looking job is the declared job; several or none mean the whole run is the deploy.
  const prodJobs = wantStaging ? jobs.filter((j) => STAGING_WORDS.test(j.id) || STAGING_WORDS.test(j.name)) : jobs.filter((j) => !STAGING_WORDS.test(j.id) && !/sync/i.test(j.id));
  return { file: best.file, job: prodJobs.length === 1 ? prodJobs[0]!.id : null };
}

/** Best guess of the contract from the repo's workflow files. The owner can change it; it is stored, not re-guessed. */
export function detectContract(files: WorkflowFile[], defaultBranch: string, stagingBranch = 'staging'): Contract {
  const parsed = files.map(parseWorkflow).filter((p): p is Parsed => !!p);
  const prod = pick(parsed, defaultBranch, false);
  const stagingFiles = parsed.filter((p) => p.branches !== 'any' && p.branches.includes(stagingBranch));
  const staging = stagingFiles.length ? pick(stagingFiles, stagingBranch, true) : null;
  return {
    prodWorkflow: prod?.file ?? null, prodJob: prod?.job ?? null,
    stagingWorkflow: staging && staging.file !== prod?.file ? staging.file : null, stagingJob: staging && staging.file !== prod?.file ? staging.job : null,
  };
}

// ---- The contract check -------------------------------------------------------------------------------

export interface HookState {
  /** A webhook for OpenPocket's URL exists on the repo. */
  exists: boolean;
  active: boolean;
  events: string[];
  /** Status of the newest delivery ("OK", a code like 502) or null when none yet. */
  lastDelivery: string | null;
  lastDeliveryOk: boolean | null;
}

export interface ContractInput {
  name: string;
  contract: Contract;
  /** Workflow file names present on the default branch; null = not read. */
  workflowFiles: string[] | null;
  hook: HookState | null;
  /** Merged tasks Live without any deploy event ever logged; 0 when none. */
  liveWithoutDeployEvent?: number;
}

export interface ContractIssue { code: 'no_prod_deploy' | 'prod_workflow_missing' | 'no_webhook' | 'webhook_inactive' | 'webhook_events' | 'webhook_failing' | 'live_without_deploy'; text: string; fix: string }

export const REQUIRED_HOOK_EVENTS = ['check_suite', 'deployment_status', 'pull_request', 'workflow_run'] as const;

export function contractIssues(i: ContractInput): ContractIssue[] {
  const out: ContractIssue[] = [];
  const c = i.contract;
  if (!c.prodWorkflow) out.push({ code: 'no_prod_deploy', text: `${i.name} has no production deploy declared, so no task can be confirmed Live.`, fix: 'Re-sync the project, or name its production workflow and job.' });
  else if (i.workflowFiles && !i.workflowFiles.includes(c.prodWorkflow)) out.push({ code: 'prod_workflow_missing', text: `${i.name} declares ${c.prodWorkflow} as its production deploy, but that file is not on the default branch.`, fix: 'Re-sync the project to detect the workflow again.' });
  const h = i.hook;
  if (!h || !h.exists) out.push({ code: 'no_webhook', text: `${i.name} has no OpenPocket webhook on GitHub, so no merge, check or deploy event reaches OpenPocket.`, fix: 'Re-sync the project: OpenPocket creates the webhook.' });
  else {
    if (!h.active) out.push({ code: 'webhook_inactive', text: `${i.name}'s OpenPocket webhook is switched off on GitHub.`, fix: 'Re-sync the project to switch it on.' });
    const missing = REQUIRED_HOOK_EVENTS.filter((e) => !h.events.includes(e));
    if (missing.length) out.push({ code: 'webhook_events', text: `${i.name}'s webhook does not send ${missing.join(', ')}.`, fix: 'Re-sync the project to fix the event list.' });
    if (h.lastDeliveryOk === false) out.push({ code: 'webhook_failing', text: `${i.name}'s newest webhook delivery failed (${h.lastDelivery ?? 'no answer'}).`, fix: 'Check that OpenPocket is reachable, then re-sync the project.' });
  }
  if ((i.liveWithoutDeployEvent ?? 0) > 0) out.push({ code: 'live_without_deploy', text: `${i.liveWithoutDeployEvent} task(s) of ${i.name} turned Live with no deploy event.`, fix: 'Declare the production deploy and keep the webhook working.' });
  return out;
}

export const contractMet = (i: ContractInput): boolean => contractIssues(i).length === 0;
