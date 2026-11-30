import { cleanProjectCode, codeClashMessage } from './orgrules.js';
import { ensureOrg } from './repos/orgs.js';
import { onboard, ensureWorkflow } from './onboard.js';
import { storeContract } from './contractwire.js';
import { parseExtraSecrets } from './extrasecrets.js';
import * as github from './github.js';
import { createProject, projectCodeTaken, findProject, getProject, findProjectByRepo, listProjects, updateProject, type PreviewKind, type ProdApproval, type Project } from './repos/projects.js';
import { listTasks } from './repos/tasks.js';
import { backfillPullTitles, slugify, startTask } from './service.js';
import { announce } from './activity.js';
import { PROD_ENV_VARIABLE, approvalChangeNote, prodEnvironmentFor } from './prodenv.js';
import { autopilotSentence, autopilotWarnings, mergeAutopilot, type AutopilotSettings } from './autopilot.js';
import { getTemplate } from './repos/autopilot.js';
import { enforceProject } from './userlimitsdb.js';
import { rolloutBrief } from './testuser.js';
import { SCREENSHOTS_TITLE, screenshotsBrief } from './screenshots.js';

export interface AddProjectInput {
  repo: string; // owner/name
  name?: string;
  slug?: string;
  stagingUrl?: string | null;
  prodApproval?: ProdApproval;
  extraSecrets?: string[];
  // The task code (2 to 8 letters or digits, like OP); without one it is made from the name.
  code?: string;
  // Start from this autopilot template (id); without one autopilot is off.
  autopilotTemplateId?: number;
}

const titleCase = (s: string) =>
  s
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((w) => w[0]!.toUpperCase() + w.slice(1))
    .join(' ');

// Prepares the repo (secrets, workflow, CLAUDE.md), then registers it. If
// the repo step fails, nothing is registered, so a retry starts clean.
export async function addProject(input: AddProjectInput, userId = 1, orgId?: number): Promise<{ project: Project; steps: string[] }> {
  await enforceProject(userId);
  const [owner, name] = input.repo.split('/') as [string, string];
  // Checked first, so a clash or a bad code does nothing to the repo.
  let code: string | null = null;
  if (input.code?.trim()) {
    code = cleanProjectCode(input.code);
    if (await projectCodeTaken(orgId ?? (await ensureOrg(userId)), code)) throw new Error(codeClashMessage(code));
  }
  const existing = await findProjectByRepo(owner, name, userId);
  if (existing) throw new Error(`${existing.name} is already in OpenPocket.`);
  const { defaultBranch, steps, contract, workflowNames, webhookId } = await onboard({ owner, name }, input.extraSecrets ? parseExtraSecrets(input.extraSecrets) : []);
  const template = input.autopilotTemplateId !== undefined ? await getTemplate(input.autopilotTemplateId) : null;
  if (input.autopilotTemplateId !== undefined && !template) throw new Error('That autopilot template does not exist.');
  const project = await createProject({
    repoOwner: owner,
    repoName: name,
    name: input.name ?? titleCase(name),
    slug: input.slug ?? slugify(name),
    defaultBranch,
    stagingUrl: input.stagingUrl ?? null,
    prodApproval: input.prodApproval,
    autopilot: template?.settings,
    code,
  }, userId, orgId);
  await storeContract(project, { contract, names: workflowNames, webhookId }).catch((err) => console.error('store contract failed', err));
  // OP #661: a new project says which environment its prod job uses; existing projects are never touched here.
  await github.setVariable({ owner, name }, PROD_ENV_VARIABLE, prodEnvironmentFor(project.prodApproval)).catch((err) => steps.push(`Checklist: could not set the repo variable ${PROD_ENV_VARIABLE} (${(err as Error).message})`));
  if (input.extraSecrets?.length) return { project: (await updateProject(project.id, { extraSecrets: parseExtraSecrets(input.extraSecrets) })) ?? project, steps };
  return { project, steps };
}

export const ROLLOUT_TITLE = 'Preview test login';

// OpenPocket's own repo gets the login in its own code (apps/api, apps/web), not
// through a task.
const isOpenPocket = (p: Project) => ['openpocket', 'viber'].includes(p.repoName);

// Rolls the preview test login out to projects added before it existed: re-runs
// onboarding (sets PREVIEW_TEST_PASSWORD, rewrites the CLAUDE.md rules) and
// starts one task per repo to add the login to that app's own login screen.
// Safe to repeat: a project that already has such a task is left alone.
export async function enablePreviewLogin(only?: string, userId?: number): Promise<string[]> {
  let targets: Project[];
  if (only) {
    const p = await findProject(only, userId);
    if (!p) throw new Error(`I don't know a project called "${only}".`);
    targets = [p];
  } else {
    targets = (await listProjects(userId)).filter((p) => p.enabled && !isOpenPocket(p));
  }
  const lines: string[] = [];
  for (const p of targets) {
    try {
      const { defaultBranch, dropped, contract, workflowNames, webhookId } = await onboard({ owner: p.repoOwner, name: p.repoName }, p.extraSecrets);
      await storeContract(p, { contract, names: workflowNames, webhookId }).catch(() => undefined);
      await updateProject(p.id, { defaultBranch, onboardedAt: new Date(), ...(dropped.length ? { workflowDropped: [...new Set([...p.workflowDropped, ...dropped])] } : {}) });
      await backfillPullTitles(p).catch(() => 0);
      const existing = (await listTasks({ projectId: p.id, limit: 100 })).find(
        (t) => t.title === ROLLOUT_TITLE && !['failed', 'closed', 'no_changes'].includes(t.state),
      );
      if (existing) {
        lines.push(`${p.name}: secret and rules updated; task ${existing.ref} already exists.`);
        continue;
      }
      const task = await startTask(p, ROLLOUT_TITLE, rolloutBrief(p.name));
      lines.push(`${p.name}: secret and rules set, task ${task.ref} started.`);
    } catch (err) {
      lines.push(`${p.name}: failed, ${(err as Error).message}`);
    }
  }
  return lines;
}

// Starts one "Set up screenshots" task per project (all but OpenPocket, which has
// its own script), or one project. Safe to repeat: a project that already has such
// a task is left alone.
export async function enableScreenshots(only?: string, userId?: number): Promise<string[]> {
  let targets: Project[];
  if (only) {
    const p = await findProject(only, userId);
    if (!p) throw new Error(`I don't know a project called "${only}".`);
    targets = [p];
  } else {
    targets = (await listProjects(userId)).filter((p) => p.enabled && !isOpenPocket(p));
  }
  const lines: string[] = [];
  for (const p of targets) {
    try {
      const existing = (await listTasks({ projectId: p.id, limit: 100 })).find(
        (t) => t.title === SCREENSHOTS_TITLE && !['failed', 'closed', 'no_changes'].includes(t.state),
      );
      if (existing) {
        lines.push(`${p.name}: task ${existing.ref} already exists.`);
        continue;
      }
      const task = await startTask(p, SCREENSHOTS_TITLE, screenshotsBrief(p.name));
      lines.push(`${p.name}: task ${task.ref} started.`);
    } catch (err) {
      lines.push(`${p.name}: failed, ${(err as Error).message}`);
    }
  }
  return lines;
}

// Enhanced security: deploy codes go only to the owner's phone. Turning it ON
// is allowed from anywhere; turning it OFF only from the web app (where the
// owner confirms), never from an MCP tool, so an assistant can't downgrade it.
export type ToggleSource = 'web' | 'mcp';

export function canSetEnhancedSecurity(on: boolean, via: ToggleSource): string | null {
  return !on && via !== 'web' ? 'Enhanced security can only be switched off in the OpenPocket web app, by the owner.' : null;
}

export async function setAutoDeploy(projectId: number, on: boolean, via: ToggleSource, userId?: number): Promise<Project | null> {
  const before = await getProject(projectId, userId);
  if (!before) return null;
  if (before.autoDeploy === on) return before;
  const after = await updateProject(projectId, { autoDeploy: on });
  await announce({
    projectId,
    kind: 'info',
    title: `${before.name}: auto-deploy switched ${on ? 'on' : 'off'}`,
    body: `Auto-deploy was switched ${on ? 'on' : 'off'} ${via === 'web' ? 'in the web app' : 'through MCP'}.${on ? ' Finished tasks now go live when their checks pass, without review.' : ''}`,
  });
  return after;
}

// Change a project's autopilot settings (only the fields given). Recorded in the activity feed, no push.
export async function setAutopilot(projectId: number, patch: unknown, via: ToggleSource, source?: string, userId?: number): Promise<Project | null> {
  const before = await getProject(projectId, userId);
  if (!before) return null;
  const next = mergeAutopilot(before.autopilot, patch);
  if (JSON.stringify(next) === JSON.stringify(before.autopilot)) return before;
  const after = await updateProject(projectId, { autopilot: next });
  await announce({
    projectId,
    kind: 'info',
    title: `${before.name}: autopilot settings changed`,
    body: `Autopilot is now ${autopilotSentence(next)}. Changed ${source ?? (via === 'web' ? 'in the web app' : 'through MCP')}.${autopilotWarnings(next).length ? ` ${autopilotWarnings(next).join(' ')}` : ''}`,
  });
  return after;
}

// Apply a template's settings to the given projects, or to all of them.
export async function applyAutopilotTemplate(templateId: number, projectIds: number[] | 'all', via: ToggleSource, userId?: number): Promise<{ template: string; projects: string[] }> {
  const t = await getTemplate(templateId);
  if (!t) throw new Error('That autopilot template does not exist.');
  const all = await listProjects(userId);
  const targets = projectIds === 'all' ? all : all.filter((p) => projectIds.includes(p.id));
  const done: string[] = [];
  for (const p of targets) {
    await setAutopilot(p.id, t.settings satisfies AutopilotSettings, via, `from the template "${t.name}"`, userId);
    done.push(p.name);
  }
  return { template: t.name, projects: done };
}

export async function setPreviewKind(projectId: number, kind: PreviewKind, userId?: number): Promise<Project | null> {
  const before = await getProject(projectId, userId);
  if (!before) return null;
  if (before.previewKind === kind) return before;
  const after = await updateProject(projectId, { previewKind: kind });
  await announce({ projectId, kind: 'info', title: `${before.name}: preview type is now ${kind}`, body: `The preview type was changed from ${before.previewKind} to ${kind}.` });
  return after;
}

export async function setEnhancedSecurity(projectId: number, on: boolean, via: ToggleSource, userId?: number): Promise<Project | null> {
  const refused = canSetEnhancedSecurity(on, via);
  if (refused) throw new Error(refused);
  const before = await getProject(projectId, userId);
  if (!before) return null;
  if (before.enhancedSecurity === on) return before;
  const after = await updateProject(projectId, { enhancedSecurity: on });
  // Recorded in the history feed (not pushed).
  await announce({
    projectId,
    kind: 'info',
    title: `${before.name}: enhanced security switched ${on ? 'on' : 'off'}`,
    body: `Enhanced security was switched ${on ? 'on' : 'off'} ${via === 'web' ? 'in the web app' : 'through MCP'}.${on ? '' : ' Deploy codes now appear in the assistant\'s replies again.'}`,
  });
  return after;
}

// OP #661: the one place the final production approval changes. Points the workflow's environment at the right
// GitHub environment first (a failure changes nothing), stores the choice, and writes it to History.
export async function setProdApproval(projectId: number, to: ProdApproval, via: string, userId?: number): Promise<Project | null> {
  const before = await getProject(projectId, userId);
  if (!before) return null;
  const note = approvalChangeNote(before.prodApproval, to, via);
  if (!note) return before;
  await github.setVariable({ owner: before.repoOwner, name: before.repoName }, PROD_ENV_VARIABLE, prodEnvironmentFor(to));
  const after = await updateProject(projectId, { prodApproval: to });
  await announce({ projectId, kind: 'info', title: `${before.name}: final production approval changed`, body: note });
  return after;
}

// Saves the project's extra secret names and rewrites its workflow with them, so every later
// re-sync keeps them. Names only. Returns the saved project and whether the workflow changed.
export async function setExtraSecrets(projectId: number, names: string[]): Promise<{ project: Project; wrote: boolean }> {
  const p = await getProject(projectId);
  if (!p) throw new Error('Project not found.');
  const extraSecrets = parseExtraSecrets(names);
  const { wrote, dropped } = await ensureWorkflow({ owner: p.repoOwner, name: p.repoName }, p.defaultBranch, extraSecrets);
  // Names now listed are no longer "removed"; newly dropped lines are warned about.
  const workflowDropped = [...new Set([...p.workflowDropped, ...dropped])].filter((n) => !extraSecrets.includes(n));
  const project = (await updateProject(p.id, { extraSecrets, workflowDropped }))!;
  await announce({ projectId: p.id, kind: 'info', title: `${p.name}: extra secrets for sessions`, body: `Task sessions get: ${extraSecrets.join(', ') || 'no extra secrets'} (names only).` });
  return { project, wrote };
}

// Which listed secrets don't exist in the repo yet; null when GitHub won't say.
export async function missingSecrets(p: Project): Promise<string[] | null> {
  if (p.extraSecrets.length === 0) return [];
  const have = await github.listSecretNames({ owner: p.repoOwner, name: p.repoName }).catch(() => null);
  return have ? p.extraSecrets.filter((n) => !have.includes(n)) : null;
}

export async function dismissDropped(projectId: number): Promise<Project | null> {
  return updateProject(projectId, { workflowDropped: [] });
}
