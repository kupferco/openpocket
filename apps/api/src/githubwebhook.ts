// GitHub App webhook receiver logic (OP T12, plan 4.1 events and section 9). Pure over an
// injected store and actions, so tests run without Postgres or GitHub. Rules:
//  - the route has already verified the HMAC; here a delivery id is claimed once (replay protection),
//  - events about repos find their project by (installation_id, repo) and from it the org, never by user,
//  - revocation (`github_app_authorization`, `installation` deleted) marks the connection revoked and
//    asks the person to reconnect; no secret appears in any result string.
import { copilotPr, isCopilotAuthor, isQuotaRefusal, type CopilotPr } from './copilot.js';
import { normaliseGithub, type TaskEvent } from './events.js';

type Payload = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

export interface HookProject { id: number; orgId: number | null; userId: number }
export interface HookInstallation { installationId: number; userId: number; orgId: number | null }

export interface AppHookStore {
  /** True the first time a delivery id is seen; false for a replay. */
  claimDelivery(id: string): Promise<boolean>;
  /** Frees a delivery id after a failed handler so GitHub's redelivery runs it again. */
  releaseDelivery(id: string): Promise<void>;
  findInstallation(installationId: number): Promise<HookInstallation | null>;
  userByGithubId(githubId: number): Promise<number | null>;
  /** The org a user's installation belongs to (created for the user when they have none). */
  orgOf(userId: number): Promise<number>;
  upsertInstallation(i: { installationId: number; userId: number; orgId: number; accountLogin: string; repositorySelection: string | null; suspended: boolean }): Promise<void>;
  setSuspended(installationId: number, suspended: boolean): Promise<void>;
  deleteInstallation(installationId: number): Promise<void>;
  /** Marks the user's github connection revoked and deletes its tokens; pauses tasks that need it. Returns whether one was active. */
  revokeConnection(userId: number): Promise<boolean>;
  projectByRepo(installationId: number, owner: string, name: string): Promise<HookProject | null>;
  /** The project for a repo alone (no installation), for deliveries from the repo webhook OpenPocket made. */
  projectByRepoOnly(owner: string, name: string): Promise<HookProject | null>;
  taskByPr(projectId: number, prNumber: number): Promise<number | null>;
  /** The Copilot task whose issue is this number. */
  taskByIssue(projectId: number, issueNumber: number): Promise<number | null>;
}

export interface AppHookActions {
  /** The existing task event intake (`record`). */
  record(ev: TaskEvent): Promise<{ result: string }>;
  refresh(taskId: number): Promise<void>;
  /** Copilot's draft PR belongs to this task: store branch and PR, rename it `OpenPocket #n: title`. */
  linkCopilotPr(taskId: number, pr: CopilotPr): Promise<void>;
  /** Copilot said its plan ran out: pause the task with the plain sentence. */
  copilotQuota(taskId: number): Promise<void>;
  accountNotice(userId: number, title: string, body: string): Promise<void>;
  /** A PR was opened/reopened (make its preview database) or closed (remove it). Optional: apps without a database skip it. */
  previewDb?(action: 'open' | 'close', j: { projectId: number; pr: number; gitBranch: string; taskId: number | null }): Promise<void>;
  /** A pull request changed: re-read the repo's untracked ones (OP #582). Optional. */
  untracked?(owner: string, repo: string): Promise<void>;
  /** A pull request was merged into the default branch: main moved, the project memory may be due for a refresh (OP #722). Optional. */
  mainMerged?(owner: string, repo: string, prNumber: number): Promise<string>;
  /** Run the durable jobs the event made due, before the reply (nothing may run after the response). */
  poke(): Promise<void>;
}

export interface HookDeps { store: AppHookStore; actions: AppHookActions; multi: boolean; /** Signed with the repo webhook's per-project secret: it carries no installation, the repo names the project. */ viaRepoHook?: boolean; now?: () => string }

export type HookResult = { status: 200 | 500; result: string };

const RECONNECT = 'Reconnect GitHub';
const reconnectBody = 'OpenPocket lost its GitHub access, so tasks that need it are on hold. Open OpenPocket and sign in with GitHub again.';

export async function handleGithubDelivery(name: string, delivery: string | null, p: Payload, deps: HookDeps): Promise<HookResult> {
  const { store } = deps;
  if (delivery && !(await store.claimDelivery(delivery))) return { status: 200, result: 'duplicate' };
  try {
    return { status: 200, result: await route(name, delivery, p, deps) };
  } catch (err) {
    if (delivery) await store.releaseDelivery(delivery).catch(() => undefined);
    throw err;
  }
}

/** Event names `route` handles; docs/github-app.md must list exactly the repo ones plus the App ones (a test compares). */
export const HANDLED_EVENTS = ['installation', 'installation_repositories', 'github_app_authorization', 'pull_request', 'issue_comment', 'check_suite', 'workflow_run', 'workflow_job', 'deployment_status'];

async function route(name: string, delivery: string | null, p: Payload, deps: HookDeps): Promise<string> {
  switch (name) {
    case 'installation': return onInstallation(p, deps);
    case 'installation_repositories': return onInstallationRepos(p, deps);
    case 'github_app_authorization': return onAuthorization(p, deps);
    case 'pull_request':
    case 'issue_comment':
    case 'check_suite':
    case 'workflow_run':
    case 'workflow_job':
    case 'deployment_status':
      return onRepoEvent(name, delivery, p, deps);
    default:
      return 'ignored';
  }
}

async function onInstallation(p: Payload, { store, actions }: HookDeps): Promise<string> {
  const id = Number(p.installation?.id);
  if (!Number.isInteger(id)) return 'ignored';
  const known = await store.findInstallation(id);
  switch (p.action) {
    case 'created': {
      const userId = known?.userId ?? (await store.userByGithubId(Number(p.sender?.id)));
      if (!userId) return 'ignored: unknown user'; // the sign-in return stores it when they come back
      await store.upsertInstallation({
        installationId: id, userId, orgId: known?.orgId ?? (await store.orgOf(userId)), accountLogin: String(p.installation.account?.login ?? ''),
        repositorySelection: p.installation.repository_selection ?? null, suspended: false,
      });
      await actions.poke();
      return 'installation stored';
    }
    case 'suspend':
    case 'unsuspend':
      if (!known) return 'ignored: unknown installation';
      await store.setSuspended(id, p.action === 'suspend');
      return `installation ${p.action}ed`;
    case 'deleted': {
      if (!known) return 'ignored: unknown installation';
      await store.deleteInstallation(id);
      // The person's connection is revoked with it: without the installation there is nothing to act on.
      if (await store.revokeConnection(known.userId)) await actions.accountNotice(known.userId, RECONNECT, reconnectBody);
      await actions.poke();
      return 'installation removed, connection revoked';
    }
    default:
      return 'ignored';
  }
}

async function onInstallationRepos(p: Payload, { store, actions }: HookDeps): Promise<string> {
  const known = await store.findInstallation(Number(p.installation?.id));
  if (!known) return 'ignored: unknown installation';
  const removed: Payload[] = Array.isArray(p.repositories_removed) ? p.repositories_removed : [];
  let lost = 0;
  for (const r of removed) {
    const [owner, repo] = String(r.full_name ?? '').split('/');
    if (owner && repo && (await store.projectByRepo(known.installationId, owner, repo))) {
      lost += 1;
      await actions.accountNotice(known.userId, 'OpenPocket lost a repo', `OpenPocket no longer has access to ${owner}/${repo}. Add it again in the GitHub App settings to keep working on it.`);
    }
  }
  if (p.repository_selection) {
    await store.upsertInstallation({
      installationId: known.installationId, userId: known.userId, orgId: known.orgId ?? (await store.orgOf(known.userId)),
      accountLogin: String(p.installation?.account?.login ?? ''), repositorySelection: String(p.repository_selection), suspended: false,
    });
  }
  return lost ? `${lost} project repo(s) lost` : 'repositories updated';
}

async function onAuthorization(p: Payload, { store, actions }: HookDeps): Promise<string> {
  if (p.action !== 'revoked') return 'ignored';
  const userId = await store.userByGithubId(Number(p.sender?.id));
  if (!userId) return 'ignored: unknown user';
  if (await store.revokeConnection(userId)) await actions.accountNotice(userId, RECONNECT, reconnectBody);
  return 'connection revoked';
}

async function onRepoEvent(name: string, delivery: string | null, p: Payload, deps: HookDeps): Promise<string> {
  const { store, actions } = deps;
  const full = String(p.repository?.full_name ?? '');
  const [owner, repo] = full.split('/');
  if (!owner || !repo) return 'ignored';
  const installationId = Number(p.installation?.id);
  const findProject = () => (Number.isInteger(installationId) ? store.projectByRepo(installationId, owner, repo) : store.projectByRepoOnly(owner, repo));
  // Hosted: only a repo that is a project of that installation counts; the project names the org and the user.
  if (deps.multi) {
    if (!Number.isInteger(installationId)) {
      // The repo webhook OpenPocket made sends no installation: the per-project signature already proved the repo, so the repo names the project.
      if (!deps.viaRepoHook) throw new Error('webhook delivery has no installation and was not signed by a repo webhook');
      if (!(await store.projectByRepoOnly(owner, repo))) throw new Error(`webhook for ${owner}/${repo}: not a project of this instance`);
    } else if (!(await store.projectByRepo(installationId, owner, repo))) return 'ignored: not a project of this installation';
  }
  if (name === 'pull_request' && deps.multi) {
    // Copilot's draft PR: link it to its task (by the issue it names, or the hidden marker) before anything reads the branch.
    const cp = copilotPr(p);
    const project = cp ? await findProject() : null;
    if (cp && project) {
      const taskId = cp.taskId ?? (cp.issueNumber ? await store.taskByIssue(project.id, cp.issueNumber) : null);
      if (taskId) await actions.linkCopilotPr(taskId, cp);
    }
  }
  if (name === 'issue_comment') {
    const isPr = Boolean(p.issue?.pull_request);
    const num = Number(p.issue?.number);
    if (!Number.isInteger(num)) return 'ignored';
    const project = deps.multi ? await findProject() : null;
    const taskId = project ? (isPr ? await store.taskByPr(project.id, num) : await store.taskByIssue(project.id, num)) : null;
    if (taskId && isCopilotAuthor(p.comment?.user) && isQuotaRefusal(String(p.comment?.body ?? ''))) {
      await actions.copilotQuota(taskId);
      await actions.poke();
      return `task ${taskId} paused: Copilot quota`;
    }
    if (!isPr) return 'ignored';
    if (!taskId) return 'ignored: no task for this pull request';
    await actions.refresh(taskId);
    await actions.poke();
    return `comment on task ${taskId} read`;
  }
  if (name === 'pull_request' && deps.multi && actions.previewDb && ['opened', 'reopened', 'synchronize', 'closed'].includes(p.action)) {
    const project = await findProject();
    const pr = Number(p.pull_request?.number);
    const gitBranch = String(p.pull_request?.head?.ref ?? '');
    if (project && Number.isInteger(pr) && gitBranch) {
      await actions.previewDb(p.action === 'closed' ? 'close' : 'open', { projectId: project.id, pr, gitBranch, taskId: await store.taskByPr(project.id, pr) });
    }
  }
  if (name === 'pull_request' && actions.untracked) await actions.untracked(owner, repo).catch((err) => console.error('untracked sync failed', err));
  if (name === 'pull_request' && actions.mainMerged && p.action === 'closed' && p.pull_request?.merged === true
    && p.pull_request?.base?.ref && p.pull_request.base.ref === p.repository?.default_branch && Number.isInteger(Number(p.pull_request?.number))) {
    await actions.mainMerged(owner, repo, Number(p.pull_request.number)).catch((err) => console.error('memory refresh check failed', err));
  }
  const ev = normaliseGithub(name, p, delivery, (deps.now ?? (() => new Date().toISOString()))());
  if (!ev) return 'ignored';
  const out = await actions.record(ev);
  await actions.poke();
  return out.result;
}
