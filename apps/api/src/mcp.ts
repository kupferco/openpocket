import { afterWord } from './deployafter.js';
import { toolAnnotations } from './mcptoolkinds.js';
import { idRef, missingTask, refOrId } from './taskref.js';
import { fileLines } from './filetrackwire.js';
import { TASK_GROUPS, GROUP_LABEL, PAGE_SIZE, UNFILTERED_LIMIT, groupOf, groupCounts, type TaskGroup } from './taskgroups.js';
import { cleanComment, commentsText } from './comments.js';
import { contractReport, resyncContract } from './contractwire.js';
import type { Request, Response } from 'express';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
import { taskIdArg, featureIdArg } from './mcptaskarg.js';
import { config } from './config.js';
import { possessive } from './owner.js';
import { rawLines, summarize } from './progress.js';
import { taskProgress } from './taskprogress.js';
import { CATEGORIES, CATEGORY_LABEL, autopilotSentence, autopilotWarnings, normalizeAutopilot, DEFAULT_AUTOPILOT, type AutopilotSettings } from './autopilot.js';
import { formatRequests } from './request.js';
import { answerDatabase, jitPrompt, type Moment } from './justintime.js';
import { taskDetails } from './details.js';
import { formatFinalAnswers, shortAnswer } from './finalanswer.js';
import { readProjectFile } from './readfile.js';
import { usageSentence, fmtUsd, fmtTokens, totalTokens, startOfDay, startOfWeek, startOfMonth } from './usagereport.js';
import * as github from './github.js';
import { detectPipeline } from './pipeline.js';
import { failureSpeech } from './failure.js';
import type { Task } from './repos/tasks.js';
import { NotFound, currentUserId, scope, type Scope } from './scope.js';
import type { ManualGuide } from './manual.js';
import { depsText } from './deps.js';
import { attachWaits, type WaitsInfo } from './waits.js';
import { mediaText } from './media.js';
import { shotsText } from './shots.js';
import { needsGroup, NEEDS_LABEL } from './taskrules.js';
import { boardGroup } from './status.js';
import { kindSentence, kindTag, parseKinds } from './kind.js';
import { DIAGNOSIS_STARTED, diagnosisSpoken } from './diagnosis.js';
import { untrackedLine } from './untracked.js';
import { SKETCH_KINDS, VERSION_SOFT_CAP } from './sketchrules.js';

// These tools are spoken to in voice mode, so every answer is a short
// sentence first, details after. Nothing here waits for the work itself.

const text = (s: string) => ({ content: [{ type: 'text' as const, text: s }] });

const line = (t: Task & { waits?: WaitsInfo | null; waitsLine?: string | null }) =>
  `${t.ref} (id ${t.id}) ${t.projectName}: "${t.title}"${t.kind ? ` [${kindTag(t)}]` : ''}${boardGroup(t.status, t) === 'Needs action' && (t.status.waiting !== null || ['ready', 'nopreview', 'manual', 'plan', 'diagnosis', 'fixing', 'diagnose', 'redeploy', 'findings'].includes(t.status.key)) ? ` {${NEEDS_LABEL[needsGroup({ kind: t.kind ?? null, kindAlso: t.kindAlso, changeType: t.changeType, schemaWait: t.schemaWait, statusKey: t.status.key, manual: t.manual, agentSteps: t.agentSteps, models: t.models, previewUrl: t.previewUrl, needsPreview: t.needsPreview })]}}` : ''}${t.requestSummary ? `, ${t.requestSummary}` : ''} [${boardGroup(t.status, t)}] (${t.status.label.replace('…', '')}${t.status.activity && t.status.activity.label !== t.status.label ? `, ${t.status.activity.label}` : ''}${t.status.reason ? `: ${t.status.reason}` : ''}. Next: ${t.status.next})` +
  `${t.failure && (['fixing', 'diagnose', 'redeploy', 'manual'].includes(t.status.key)) ? ` ${failureSpeech(t.failure)}` : ''}` +
  `${t.manualGuide ? ` ${t.manualGuide.summary} Prompt to paste into Claude Code:\n${t.manualGuide.prompt}\nDetails:\n${manualDetails(t.manualGuide, t.manual?.commands ?? [])}\n` : t.manual?.commands.length ? ` Commands to run:\n${t.manual.commands.join('\n')}\n` : ''}` +
  `${t.state === 'awaiting' ? ` ${t.waitsLine ? `${t.waitsLine}. ` : ''}${t.waits?.reason ? `Why: ${t.waits.reason} ` : ''}Awaiting ${depsText(t.dependsOn)}.${t.depBlock ? ` ${t.depBlock}` : ''}` : ''}` +
  `${t.archiveOverride === 'archived' && t.archiveReason ? `, archived: ${t.archiveReason}` : ''}` +
  `${t.followups.length ? `, ${t.followups.length} follow-up${t.followups.length === 1 ? '' : 's'} queued` : ''}` +
  `${!t.previewUrl && t.models.length && t.status.key === 'ready' ? ` Review the 3D model: ${t.models.map((m) => `${m.name} ${m.url}`).join('; ')}.` : ''}` +
  `${t.status.stage === 'Review' ? ` Ready to review, nothing to preview. Review the pull request, then approve it to go live: ${t.prUrl ?? t.reviewUrl ?? ''}` : t.previewUrl ? ` Preview: ${t.previewUrl}${t.previewShared ? ' (shared preview, may show another task\'s version)' : ''}` : t.status.key === 'nopreview' || t.status.key === 'ready' ? t.reviewUrl ? (t.changeType === 'repo' || t.changeType === 'pipeline' ? ` ${t.changeType === 'repo' ? 'Repo-only change' : 'Pipeline change, it changes how deploys run'}. Review the changes, then approve it to go live: ${t.reviewUrl}` : ` Nothing to preview. Read the changes: ${t.reviewUrl}`) : ` ${t.status.waiting ?? 'No preview yet'}.${t.prUrl ? ` Pull request: ${t.prUrl}` : ''}` : ''}`;

async function resolveTask(
  sc: Scope,
  taskId: number | undefined,
  project: string | undefined,
  keep: (t: Task) => boolean = () => true,
  none = 'No tasks in progress',
): Promise<Task | string> {
  if (taskId) return (await sc.tasks.get(taskId)) ?? missingTask(taskId);
  const p = project ? await sc.projects.find(project) : null;
  if (project && !p) return `I don't know a project called "${project}".`;
  const active = (await sc.tasks.list({ projectId: p?.id, activeOnly: true, limit: 1000 })).filter(keep);
  if (active.length === 1) return active[0]!;
  if (active.length === 0) return `${none}${p ? ` for ${p.name}` : ''}.`;
  return `There are ${active.length} matching tasks. Which one?\n${attachWaits(active, await sc.tasks.list({ limit: 1000 })).map(line).join('\n')}`;
}

const depsSchema = z
  .array(
    z.object({
      task_id: taskIdArg(),
      criterion: z.enum(['after_ready', 'after_merged', 'after_in_feature', 'after_live']).optional().describe('after_in_feature: once its pull request is merged into its feature branch; the task starts from the feature head. It is the default when both tasks are in the same feature. after_live (default across features): once merged and live in production. after_merged: once its pull request is merged into main, without waiting for the production deploy; the task starts from main, so it has that code. after_ready: once its preview is ready; builds on its branch.'),
    }),
  )
  .describe('Tasks to wait for, in any project');

// Just-in-time provider prompts (T35): the first one that is needed now, or '' (never asks earlier than needed).
async function jitText(sc: Scope, taskId: number, moments: Moment[]): Promise<string> {
  for (const m of moments) {
    try {
      const p = jitPrompt(await sc.jit.state(taskId, m));
      if (p) return `\n${p.text}`;
    } catch { /* a prompt is never worth failing the reply */ }
  }
  return '';
}

function build(sc: Scope): McpServer {
  const server = new McpServer({ name: 'openpocket', version: '0.1.0' });
  // Another user's task or project is "not found", the same words as one that does not exist.
  const register = server.registerTool.bind(server) as (name: string, cfg: unknown, cb: (...a: unknown[]) => Promise<unknown>) => unknown;
  (server as unknown as { registerTool: typeof register }).registerTool = (name, cfg, cb) =>
    register(name, { ...(cfg as object), annotations: toolAnnotations(name) }, async (...a) => {
      try {
        // A task given as a ref ("OP-12", "op 12") becomes the global id here, among the tasks this user may see.
        if (a[0] && typeof a[0] === 'object') {
          const r = await sc.tasks.resolveArgs(a[0]);
          if (!r.ok) return text(r.message);
          a[0] = r.args;
        }
        return await cb(...a);
      } catch (err) {
        if (err instanceof NotFound) return text(err.message);
        throw err;
      }
    });

  server.registerTool(
    'delete_my_account',
    {
      title: 'Delete my account',
      description: 'Deleting an account is confirmed in the web app, never by voice or chat. This only returns where to do it; nothing is deleted.',
      inputSchema: {},
    },
    async () => text(`To delete your account, open ${config.publicUrl ? `${config.publicUrl}/account/delete` : 'the OpenPocket web app, Account page, Delete my account'} and confirm there. Nothing has been deleted.`),
  );

  server.registerTool(
    'usage_summary',
    {
      title: 'Usage summary',
      description: 'What the coding agents used: runs, tokens, API-equivalent dollars, and GitHub Actions spend against its budget. Counts agent work only.',
      inputSchema: { period: z.enum(['today', 'week', 'month']).default('month'), project: z.string().optional().describe('Project name or slug') },
    },
    async ({ period, project }) => {
      const p = project ? await sc.projects.find(project) : null;
      if (project && !p) return text(`No project called ${project}.`);
      const now = new Date();
      const since = period === 'today' ? startOfDay(now) : period === 'week' ? startOfWeek(now) : startOfMonth(now);
      const u = await sc.usage.totals({ since, projectId: p?.id });
      const running = (await sc.tasks.list()).filter((t) => t.runActive && (!p || t.projectId === p.id)).length;
      const label = period === 'today' ? 'Today' : period === 'week' ? 'This week' : 'This month';
      const lines = [usageSentence(label, u, running)];
      if (!p) {
        const r = await sc.usage.report(now);
        lines.push(`Monthly limit ${fmtUsd(r.limit.usd)}, ${Math.round(r.limit.percent)}% used.`);
        if (r.actions) lines.push(`GitHub Actions: ${fmtUsd(r.actions.budget.usedUsd)} of ${fmtUsd(r.actions.budget.budgetUsd)} budget (${r.actions.source === 'github' ? 'from GitHub billing' : 'estimate'}).`);
        for (const x of r.projects.slice(0, 5)) lines.push(`${x.name}: ${fmtUsd(x.costUsd)}, ${fmtTokens(totalTokens(x))} tokens, ${x.runs} runs.`);
      }
      lines.push('Agent work only, not your own use of the membership.');
      return text(lines.join('\n'));
    },
  );

  server.registerTool(
    'list_machines',
    {
      title: 'List machines',
      description: 'The machines that run coding tasks: GitHub Actions and any of the owner\'s own computers, with status, capacity, which projects they may see, and each project\'s placement preset. Lead with one plain sentence.',
      inputSchema: {},
    },
    async () => {
      const ms = await sc.machines.list();
      const projects = await sc.projects.list();
      const lines = ms.map((m) => `${m.name}: ${m.status}${m.kind === 'local_agent' ? `, ${m.running} of ${m.capacity} runs, ${m.authMode === 'api_key' ? 'API key' : 'subscription'}, projects: ${m.allowedProjects.map((id) => projects.find((p) => p.id === id)?.name ?? `#${id}`).join(', ') || 'none'}${m.paired ? '' : ', not paired yet'}` : ''} (id ${m.id})`);
      const place = await Promise.all(projects.map(async (p) => `${p.name}: ${(await sc.machines.placement(p.id)).preset.replace(/_/g, ' ')}`));
      return text([`${ms.filter((m) => m.status === 'online' || m.status === 'busy').length} of ${ms.length} machines are available.`, ...lines, ...(place.length ? ['Placement: ' + place.join('; ')] : [])].join('\n'));
    },
  );

  server.registerTool(
    'add_machine',
    {
      title: 'Add a machine',
      description: 'Add one of the owner\'s own computers. Returns a one-time pairing code (15 minutes) and the one command to run on that machine; everything else is set from OpenPocket afterwards. Only an organisation owner or admin can add machines.',
      inputSchema: { name: z.string().describe('For example "Mac mini"') },
    },
    async ({ name }) => {
      const r = await sc.machines.add(name);
      return text(`Added ${r.machine.name}. On that machine run: ${r.command}\nThe pairing code ${r.code} works once and expires at ${r.expiresAt}. No project is allowed yet: use set_machine_projects.`);
    },
  );

  server.registerTool(
    'disable_machine',
    {
      title: 'Disable or enable a machine',
      description: 'Switch a machine off (it takes no new runs and stops its current ones) or back on. Never deletes it.',
      inputSchema: { machine_id: z.number().int(), disabled: z.boolean().default(true) },
    },
    async ({ machine_id, disabled }) => {
      const m = await sc.machines.update(machine_id, { disabled });
      return text(`${m.name} is ${disabled ? 'switched off' : 'switched on again'}.`);
    },
  );

  server.registerTool(
    'set_machine_projects',
    {
      title: 'Set the projects a machine may see',
      description: 'The projects a machine may run. An empty list means none. Adding a project sends its code and briefs to that machine, so confirm_sees_code must be true and the user must have said so.',
      inputSchema: { machine_id: z.number().int(), projects: z.array(z.string()).describe('Project names or slugs'), confirm_sees_code: z.boolean().default(false) },
    },
    async ({ machine_id, projects, confirm_sees_code }) => {
      const ids: number[] = [];
      for (const name of projects) {
        const p = await sc.projects.find(name);
        if (!p) return text(`No project called ${name}.`);
        ids.push(p.id);
      }
      const m = await sc.machines.update(machine_id, { allowedProjects: ids, confirmSeesCode: confirm_sees_code });
      return text(`${m.name} may now run ${ids.length ? projects.join(', ') : 'no projects'}.`);
    },
  );

  server.registerTool(
    'set_project_placement',
    {
      title: 'Choose where a project\'s tasks run',
      description: 'Preset: always_github (default), cheapest_first (own machines, then GitHub) or fastest_finish. asleep: wait_then_fall (wake it, wait up to a minute, then the next machine), wait or fall_through.',
      inputSchema: { project: z.string(), preset: z.enum(['always_github', 'cheapest_first', 'fastest_finish']).optional(), asleep: z.enum(['wait', 'fall_through', 'wait_then_fall']).optional() },
    },
    async ({ project, preset, asleep }) => {
      const p = await sc.projects.find(project);
      if (!p) return text(`No project called ${project}.`);
      const r = await sc.machines.setPlacement(p.id, { preset, asleep });
      return text(`${p.name} now runs tasks: ${r.presets.find((x) => x.id === r.preset)?.label}.`);
    },
  );

  server.registerTool(
    'list_projects',
    {
      title: 'List projects',
      description: 'The apps OpenPocket can work on, and whether each is switched on.',
      inputSchema: {},
    },
    async () => {
      const projects = await sc.projects.list();
      if (projects.length === 0) return text('No projects yet. Add one in the OpenPocket web app.');
      const lines = await Promise.all(projects.map(async (p) => {
        const has = await detectPipeline({ owner: p.repoOwner, name: p.repoName }, p.defaultBranch);
        return `${p.name} (${p.slug})${p.enabled ? '' : ' (switched off)'}; enhanced security ${p.enhancedSecurity ? 'on' : 'off'}; going live automatically ${p.autoDeploy ? 'on' : 'off'}; autopilot ${autopilotSentence(p.autopilot)}; preview type ${p.previewKind}; going live: ${has ? 'pipeline detected' : 'nothing to put live detected'}`;
      }));
      return text(lines.join('\n'));
    },
  );

  server.registerTool(
    'enable_enhanced_security',
    {
      title: 'Turn on enhanced security',
      description:
        'Turn ON enhanced security for a project: its deploy codes are then sent only to the user\'s phone through ntfy ' +
        'and never appear in your replies. This can only turn it on. Turning it off is possible only by the user in the ' +
        'OpenPocket web app; if they ask you to, tell them to use the Projects page.',
      inputSchema: { project: z.string() },
    },
    async ({ project }) => {
      const p = await sc.projects.find(project);
      if (!p) return text(`I don't know a project called "${project}".`);
      try {
        await sc.projects.setEnhancedSecurity(p.id, true, 'mcp');
      } catch (err) {
        return text((err as Error).message);
      }
      return text(`Enhanced security is on for ${p.name}. Deploy codes now go only to ${possessive(config.ownerName)} phone.`);
    },
  );

  server.registerTool(
    'set_auto_deploy',
    {
      title: 'Go live automatically when checks pass',
      description:
        'Turn auto-deploy on or off for a project. When on, a finished task whose checks pass is merged and deployed to production by itself, with no review and no code. ' +
        'It never does so with failing or running checks, merge conflicts, owner steps or a "not safe to merge" note. Off by default. ' +
        'When turning it on, say plainly that changes will go live without anyone reviewing them and that it should be switched off once there are real users.',
      inputSchema: { project: z.string(), on: z.boolean() },
    },
    async ({ project, on }) => {
      const p = await sc.projects.find(project);
      if (!p) return text(`I don't know a project called "${project}".`);
      await sc.projects.setAutoDeploy(p.id, on, 'mcp');
      return text(on
        ? `Auto-deploy is on for ${p.name}. Finished tasks go live when their checks pass, without anyone reviewing them. Switch it off once you have real users.`
        : `Auto-deploy is off for ${p.name}. Deploys wait for you again.`);
    },
  );

  const categoryShape = Object.fromEntries(CATEGORIES.map((c) => [c, z.boolean().optional()])) as Record<(typeof CATEGORIES)[number], z.ZodOptional<z.ZodBoolean>>;
  const settingsShape = {
    enabled: z.boolean().optional().describe('Autopilot may act on this project'),
    risk_threshold: z.number().min(0).max(1).optional().describe('Approve changes whose risk score is at or below this, 0 to 1. Money, payments, customer data, privacy and security score high (0.85)'),
    categories: z.object(categoryShape).optional().describe('Which jobs it may do: docs, plans (technical plan questions only; business questions always go to the user), review, tests, visual, database, workflow'),
    go_live: z.boolean().optional().describe('Approved low-risk docs, plans and review-only tasks go live by themselves, without a deploy approval. Off: it asks the user to review first'),
  };
  const toPatch = (a: { enabled?: boolean; risk_threshold?: number; categories?: Record<string, boolean | undefined>; go_live?: boolean }) => ({ enabled: a.enabled, riskThreshold: a.risk_threshold, categories: a.categories, goLive: a.go_live });
  const warn = (s: AutopilotSettings) => { const w = autopilotWarnings(s); return w.length ? ` Warning: ${w.join(' ')} Say this plainly to the user.` : ''; };

  server.registerTool(
    'get_autopilot',
    {
      title: 'Autopilot settings',
      description: 'Read the autopilot settings of one project, or of every project when none is named. Autopilot is the agent that does Needs action jobs in place of the user, within these settings.',
      inputSchema: { project: z.string().optional() },
    },
    async ({ project }) => {
      if (project) {
        const p = await sc.projects.find(project);
        if (!p) return text(`I don't know a project called "${project}".`);
        return text(`Autopilot for ${p.name} is ${autopilotSentence(p.autopilot)}.${warn(p.autopilot)}`);
      }
      const all = await sc.projects.list();
      return text(all.length ? all.map((p) => `${p.name}: ${autopilotSentence(p.autopilot)}`).join('\n') : 'There are no projects yet.');
    },
  );

  server.registerTool(
    'set_autopilot',
    {
      title: 'Change a project\'s autopilot settings',
      description:
        'Change autopilot for one project: on or off, the risk threshold and which job categories it may do. Only the fields given change. ' +
        'High-risk work and database or workflow changes are allowed but not recommended: say so plainly when turning them on. ' +
        'Defaults (when autopilot is first set up): off, threshold 0.35, docs, plans, review and tests allowed, visual, database and workflow not.',
      inputSchema: { project: z.string(), ...settingsShape },
    },
    async ({ project, ...rest }) => {
      const p = await sc.projects.find(project);
      if (!p) return text(`I don't know a project called "${project}".`);
      const after = await sc.projects.setAutopilot(p.id, toPatch(rest), 'mcp');
      return text(`Autopilot for ${p.name} is ${autopilotSentence(after?.autopilot ?? p.autopilot)}.${warn(after?.autopilot ?? p.autopilot)}`);
    },
  );

  server.registerTool(
    'list_autopilot_templates',
    {
      title: 'List autopilot templates',
      description: 'List the saved autopilot templates and what each one sets.',
      inputSchema: {},
    },
    async () => {
      const ts = await sc.autopilotTemplates.list();
      return text(ts.length ? ts.map((t) => `${t.name}: ${autopilotSentence({ ...t.settings, enabled: true })}`).join('\n') : 'There are no autopilot templates yet. Save one with save_autopilot_template.');
    },
  );

  server.registerTool(
    'save_autopilot_template',
    {
      title: 'Save an autopilot template',
      description:
        'Create an autopilot template once, or replace the one with that name. Fields not given start from the defaults (or, with from_project, from that project\'s current settings). ' +
        'Then apply it to any or all projects with apply_autopilot_template, or pick it when adding a project.',
      inputSchema: { name: z.string().min(1).max(60), from_project: z.string().optional(), ...settingsShape },
    },
    async ({ name, from_project, ...rest }) => {
      let base: AutopilotSettings = DEFAULT_AUTOPILOT;
      if (from_project) {
        const p = await sc.projects.find(from_project);
        if (!p) return text(`I don't know a project called "${from_project}".`);
        base = p.autopilot;
      }
      const settings = normalizeAutopilot(toPatch(rest), { ...base, enabled: rest.enabled ?? true });
      const t = await sc.autopilotTemplates.save(name, settings);
      return text(`Saved the template "${t.name}": ${autopilotSentence({ ...t.settings, enabled: true })}.${warn({ ...t.settings, enabled: true })}`);
    },
  );

  server.registerTool(
    'apply_autopilot_template',
    {
      title: 'Apply an autopilot template',
      description: 'Apply a saved autopilot template to the named projects, or to every project when projects is omitted. It replaces those projects\' autopilot settings.',
      inputSchema: { template: z.string(), projects: z.array(z.string()).optional() },
    },
    async ({ template, projects }) => {
      const t = await sc.autopilotTemplates.find(template);
      if (!t) return text(`I don't know an autopilot template called "${template}".`);
      const ids: number[] = [];
      for (const name of projects ?? []) {
        const p = await sc.projects.find(name);
        if (!p) return text(`I don't know a project called "${name}". Nothing was changed.`);
        ids.push(p.id);
      }
      const res = await sc.projects.applyAutopilotTemplate(t.id, projects?.length ? ids : 'all', 'mcp');
      return text(`Applied "${res.template}" to ${res.projects.length ? res.projects.join(', ') : 'no projects'}.${warn({ ...t.settings, enabled: true })}`);
    },
  );

  server.registerTool(
    'delete_autopilot_template',
    {
      title: 'Delete an autopilot template',
      description: 'Delete a saved template. Projects it was applied to keep their settings.',
      inputSchema: { template: z.string() },
    },
    async ({ template }) => {
      const t = await sc.autopilotTemplates.find(template);
      if (!t) return text(`I don't know an autopilot template called "${template}".`);
      await sc.autopilotTemplates.remove(t.id);
      return text(`Deleted the template "${t.name}". Projects keep their settings.`);
    },
  );

  server.registerTool(
    'set_extra_secrets',
    {
      title: 'Set a project\'s extra secrets',
      description:
        'Set which extra repo secrets (by name, never the value) task sessions of a project get as environment variables, ' +
        'for example a token for a spike. Names are A-Z, 0-9 and underscore; the standard ones are refused. The list replaces the old one, ' +
        'and the project\'s workflow is rewritten with it, so re-syncs keep it. Only list secrets meant for the coding agent. ' +
        'Omit names to just read the current list. The secret itself must already exist in the repo\'s Actions secrets.',
      inputSchema: { project: z.string(), names: z.array(z.string()).optional() },
    },
    async ({ project, names }) => {
      const p = await sc.projects.find(project);
      if (!p) return text(`I don't know a project called "${project}".`);
      if (!names) return text(`${p.name} passes ${p.extraSecrets.length ? p.extraSecrets.join(', ') : 'no extra secrets'} to task sessions.${p.workflowDropped.length ? ` The last re-sync removed these workflow env lines: ${p.workflowDropped.join(', ')}.` : ''}`);
      try {
        const { project: saved, wrote } = await sc.projects.setExtraSecrets(p.id, names);
        return text(`${p.name} now passes ${saved.extraSecrets.length ? saved.extraSecrets.join(', ') : 'no extra secrets'} to task sessions${wrote ? '; the workflow was updated' : '; the workflow was already up to date'}.`);
      } catch (err) {
        return text((err as Error).message);
      }
    },
  );

  server.registerTool(
    'set_preview_type',
    {
      title: 'Set a project\'s preview type',
      description:
        'Change how a project\'s tasks are previewed: cloudrun (the app reports a preview URL), firebase (URL read from the PR), static (published per PR) or cad (renders and a 3D viewer, never code). ' +
        'Projects set to cad still show a Firebase or app preview link when one exists.',
      inputSchema: { project: z.string(), type: z.enum(['cloudrun', 'firebase', 'static', 'cad']) },
    },
    async ({ project, type }) => {
      const p = await sc.projects.find(project);
      if (!p) return text(`I don't know a project called "${project}".`);
      await sc.projects.setPreviewKind(p.id, type);
      return text(`The preview type for ${p.name} is now ${type}.`);
    },
  );

  server.registerTool(
    'add_project',
    {
      title: 'Add a project',
      description:
        'Connect one of the user\'s GitHub repos to OpenPocket so tasks can run on it. OpenPocket sets the repo up itself ' +
        '(secrets, workflow, CLAUDE.md rules). The only prerequisite is that the repo is ticked on OpenPocket\'s GitHub ' +
        'token; if it is not, say so and point them to github.com/settings/personal-access-tokens.',
      inputSchema: {
        repo: z.string().describe('owner/name, e.g. "acme/demo-app"'),
        name: z.string().optional().describe('Display name, e.g. "Demo Ledger". Defaults from the repo name'),
        staging_url: z.string().optional().describe('Where merged work can be seen, if known'),
        autopilot_template: z.string().optional().describe('Name of an autopilot template to start the project from. Without one autopilot is off'),
        code: z.string().optional().describe('The task code, 2 to 8 letters or digits starting with a letter, like OP: tasks are then OP-1, OP-2. Defaults from the name. Must not be used by another project in the organisation'),
        prod_approval: z
          .enum(['github_approval', 'voice_confirm'])
          .optional()
          .describe(
            'One approval: OpenPocket\'s (Approve in the app, plus the code for database changes). Default voice_confirm. ' +
              'github_approval is an opt-in: the app\'s prod deploy also waits for approval on the GitHub Environment "production"; ' +
              'use it only when the user asks for it.',
          ),
      },
    },
    async ({ repo, name, staging_url, prod_approval, autopilot_template, code }) => {
      if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) return text('I need the repo as owner/name, like acme/demo-app.');
      try {
        let templateId: number | undefined;
        if (autopilot_template) {
          const t = await sc.autopilotTemplates.find(autopilot_template);
          if (!t) return text(`I don't know an autopilot template called "${autopilot_template}".`);
          templateId = t.id;
        }
        const { project } = await sc.projects.add({ repo, name, stagingUrl: staging_url ?? null, prodApproval: prod_approval, autopilotTemplateId: templateId, code });
        return text(`${project.name} is connected, its tasks are ${project.code}-1, ${project.code}-2 and so on. Say "${project.slug}" when you start a task on it.`);
      } catch (err) {
        return text(`Couldn't add it: ${(err as Error).message}`);
      }
    },
  );

  server.registerTool(
    'enable_preview_login',
    {
      title: 'Roll out the preview test login',
      description:
        'For projects added before the preview test login existed: sets each repo\'s PREVIEW_TEST_PASSWORD secret, ' +
        'updates its CLAUDE.md rules and starts one task that adds the one-tap test login to the app\'s login screen. ' +
        'Without a project it covers every project except OpenPocket itself. Safe to repeat.',
      inputSchema: { project: z.string().optional().describe('One project name or slug; omit for all') },
    },
    async ({ project }) => {
      try {
        const lines = await sc.projects.enablePreviewLogin(project);
        return text(`${lines.length === 1 ? 'Done for one project.' : `Done for ${lines.length} projects.`}\n${lines.join('\n')}`);
      } catch (err) {
        return text(`Couldn't do it: ${(err as Error).message}`);
      }
    },
  );

  server.registerTool(
    'enable_screenshots',
    {
      title: 'Set up screenshots in other projects',
      description:
        'Starts one "Set up screenshots" task per project: it adds .openpocket/screenshots.json (the page list and variants) ' +
        'and a Playwright capture script that runs on fake seeded data with the preview test login, never real data, never committing images. ' +
        'Without a project it covers every project except OpenPocket itself. Safe to repeat.',
      inputSchema: { project: z.string().optional().describe('One project name or slug; omit for all') },
    },
    async ({ project }) => {
      try {
        const lines = await sc.projects.enableScreenshots(project);
        return text(`${lines.length === 1 ? 'Done for one project.' : `Done for ${lines.length} projects.`}\n${lines.join('\n')}`);
      } catch (err) {
        return text(`Couldn't do it: ${(err as Error).message}`);
      }
    },
  );

  server.registerTool(
    'start_task',
    {
      title: 'Start a task',
      description:
        'Send an agreed change to a cloud coding session on the project repo. Call this only after the user has ' +
        'agreed the plan and said to go ahead. It returns immediately; the work takes minutes to an hour, and the ' +
        'user is notified with a preview link when it is ready. Write the plan as a complete, self-contained brief: ' +
        'what to change, what done looks like, and anything decided in the conversation. The session sees nothing else. ' +
        'To send it now but start only after other tasks, pass depends_on: it is created as Awaiting and starts by itself ' +
        '(each entry is a task_id and a criterion: after_live, the default, or after_merged or after_ready). ' +
        'To create it without starting, pass backlog: true; it is created not started, in Needs action inside its feature (depends_on kept), until start_backlog_task. ' +
        'Without either, it starts at once. Pass type: "planning" when the user wants a plan first: the session writes a plan document with open questions (answer them with answer_plan_question, then plan_to_tasks). Pass kind: "diagnosis" when something is broken and nobody knows why: the session only reads (code, GitHub runs, logs), changes nothing and writes findings; put what the user saw in symptom and when it began in since, and turn the findings into a fix with turn_diagnosis_into_task.',
      inputSchema: {
        project: z.string().describe('Project name or slug, e.g. "demo-ledger"'),
        title: z.string().describe('Short feature name, 3 to 6 words. Becomes the branch feat/<title>'),
        plan: z.string().describe('The full agreed brief for the coding session'),
        depends_on: depsSchema.optional(),
        backlog: z.boolean().optional().describe('true = create it not started (Needs action) instead of starting it'),
        feature_id: featureIdArg().optional().describe('Put the task in this feature, by its ref like OP-F31 (see list_features). Without it the task gets a feature named after it (every task lives in a feature).'),
        type: z.enum(['change', 'planning']).optional().describe('Old name for kind: planning. Prefer kind.'),
        symptom: z.string().optional().describe('Only for kind diagnosis: what the owner saw, in their words'),
        since: z.string().optional().describe('Only for kind diagnosis: when it started, e.g. "since yesterday\'s deploy"'),
        kind: z.enum(['planning', 'diagnosis', 'design', 'preview', 'review', 'database', 'workflow']).optional().describe('What the owner will be asked to do: planning (answer questions), diagnosis (read findings; nothing is changed), design (clickable mocks reviewed in rounds, with a preview and one consolidated brief), preview (try it), review (read the changes), database (approve a schema change), workflow (CI or deploy config). Leave out when the user did not say; the diff corrects it later.'),
      },
    },
    async ({ project, title, plan, depends_on, backlog, type, kind, feature_id, symptom, since }) => {
      const p = await sc.projects.find(project);
      if (!p) {
        const names = (await sc.projects.list()).map((x) => x.name).join(', ');
        return text(`I don't know a project called "${project}". Known projects: ${names || 'none yet'}.`);
      }
      try {
        const task = await sc.svc.startTask(p, title, plan, depends_on, backlog === true, type ?? 'change', kind, undefined, undefined, feature_id === undefined ? null : await sc.features.resolve(feature_id), { symptom, since });
        if (task.state === 'backlog') {
          return text(`Added task ${task.ref} on ${p.name}, not started (Needs action)${task.dependsOn.length ? `; when started it will wait for ${depsText(task.dependsOn)}` : ''}. Say "start task ${task.id}" to start it.`);
        }
        if (task.state === 'awaiting') {
          return text(`Created task ${task.ref} on ${p.name}. ${task.waitReason ? `${task.waitReason} ` : ''}It is Awaiting ${depsText(task.dependsOn)} and starts by itself. You'll be notified when it does.`);
        }
        if (task.taskType === 'diagnosis') {
          return text(`${DIAGNOSIS_STARTED} Task ${task.ref} on ${p.name}, branch ${task.branch}. You'll get a notification when the findings are ready.`);
        }
        return text(
          `Started task ${task.ref} on ${p.name}, branch ${task.branch}. ` +
            `${(task as { waitNotice?: string | null }).waitNotice ? `${(task as { waitNotice?: string | null }).waitNotice} ` : ''}` +
            `You'll get a notification with the link when it's ready.`,
        );
      } catch (err) {
        return text(`Couldn't start it: ${(err as Error).message}`);
      }
    },
  );

  server.registerTool(
    'turn_diagnosis_into_task',
    {
      title: 'Turn a diagnosis into a fix task',
      description:
        'When a diagnosis task has findings ready and the user says "fix it": makes one change task from the suggested fixes. ' +
        'fixes lists the numbers of the suggested fixes to do (see task_status); leave it out for all of them. The task is created not started (Needs action) so it can be edited first; ' +
        'pass start: true to start it now. Never call this on your own: the owner decides what gets built. Pass task_id, or a project for its one diagnosis.',
      inputSchema: {
        task_id: taskIdArg().optional(),
        project: z.string().optional(),
        fixes: z.array(z.number().int()).optional().describe('Numbers of the suggested fixes to do, e.g. [1, 2]'),
        start: z.boolean().optional().describe('true = start it now instead of leaving it not started'),
      },
    },
    async ({ task_id, project, fixes, start }) => {
      const found = await resolveTask(sc, task_id, project, (t) => t.taskType === 'diagnosis', 'No diagnosis to turn into a task');
      if (typeof found === 'string') return text(found);
      try {
        return text((await sc.svc.turnDiagnosisIntoTask(found.id, fixes ?? [], start === true)).text);
      } catch (err) {
        return text(`Couldn't do it: ${(err as Error).message}`);
      }
    },
  );

  server.registerTool(
    'set_task_kind',
    {
      title: 'Set the kind of a task',
      description:
        'Set what kind of task it is, when the user says e.g. "make task 12 a database task". Kinds: preview, review, database, workflow. ' +
        'This is the owner\'s choice and is kept; the diff can only make it riskier. A planning task cannot be changed, and a change task cannot become planning.',
      inputSchema: {
        task_id: taskIdArg(),
        kind: z.enum(['design', 'preview', 'review', 'database', 'workflow', 'planning']),
      },
    },
    async ({ task_id, kind }) => {
      try {
        return text(await sc.svc.setTaskKind(task_id, kind));
      } catch (err) {
        return text(`Couldn't change it: ${(err as Error).message}`);
      }
    },
  );

  server.registerTool(
    'start_backlog_task',
    {
      title: 'Start a not-started task',
      description:
        'Start a task that was created not started (it sits in Needs action). If it has depends_on it becomes Awaiting and starts by itself when they are met; otherwise it starts now. ' +
        'To change the brief, title, project or dependencies first, pass them: they replace the old ones (an empty depends_on removes them). Pass edit_only: true to change without starting.',
      inputSchema: {
        task_id: taskIdArg(),
        plan: z.string().optional(),
        title: z.string().optional(),
        project: z.string().optional(),
        depends_on: depsSchema.optional(),
        edit_only: z.boolean().optional(),
      },
    },
    async ({ task_id, plan, title, project, depends_on, edit_only }) => {
      try {
        const lines: string[] = [];
        if (plan !== undefined || title !== undefined || project !== undefined || depends_on !== undefined) {
          let projectId: number | undefined;
          if (project) {
            const p = await sc.projects.find(project);
            if (!p) return text(`I don't know a project called "${project}".`);
            projectId = p.id;
          }
          lines.push(await sc.svc.editBacklogTask(task_id, { plan, title, projectId, depends: depends_on }));
        }
        if (!edit_only) lines.push(await sc.svc.startBacklogTask(task_id));
        return text(lines.join(' '));
      } catch (err) {
        return text(`Couldn't do that: ${(err as Error).message}`);
      }
    },
  );

  server.registerTool(
    'set_auto_wait',
    {
      title: 'Mark a task as carrying on by itself',
      description:
        'Set and forget: when a task\'s next step is handled automatically (it waits for another task, also in another project, or for a fix that will re-run it), ' +
        'give a plain one-line reason, e.g. "Carries on by itself when Orchard #314 is live". The task then shows under Awaiting, never Needs action. Empty reason clears it.',
      inputSchema: { task_id: taskIdArg(), reason: z.string().optional() },
    },
    async ({ task_id, reason }) => {
      const t = await sc.tasks.get(task_id);
      if (!t) return text(missingTask(task_id));
      await sc.tasks.update(task_id, { autoWait: reason?.trim() || null });
      return text(reason?.trim() ? `${idRef(task_id)} is Awaiting: ${reason.trim()}` : `${idRef(task_id)} is back to its normal stage.`);
    },
  );

  server.registerTool(
    'move_project_to_repository',
    {
      title: 'Move a project to another repository',
      description:
        'Points a project at another GitHub repository (renamed, moved or re-created) and keeps its tasks, numbers, settings and history. ' +
        'It refuses while any task of the project is running, queued, awaiting, queued for prod or merged but not Live. It re-syncs the new repository (workflow, CLAUDE.md block, secrets, webhook), ' +
        'removes the old webhook when it can, remembers the old repository for old PR links, runs the contract check and records a History line. Only an owner or admin of the organisation may use it. ' +
        'Always ask the user to confirm first, then call with confirm true. Pass project (name or code) and repo as owner/name.',
      inputSchema: { project: z.string(), repo: z.string().describe('owner/name of the new repository'), confirm: z.boolean() },
    },
    async ({ project, repo, confirm }) => {
      try {
        const p = await sc.projects.find(project);
        if (!p) return text(`I couldn't find a project called "${project}".`);
        const r = await sc.projects.move(p.id, repo, confirm === true);
        return text([r.text, ...r.steps.map((s) => `- ${s}`)].join('\n'));
      } catch (err) {
        return text(`Couldn't move it: ${(err as Error).message}`);
      }
    },
  );

  server.registerTool(
    'release_prod_lock',
    {
      title: 'Release a stuck prod lock',
      description:
        'Frees the production deploy lock of a project when an earlier deploy (a batch, or a feature going out) never released it, so approved tasks wait for nothing. ' +
        'It first reads GitHub: it refuses while a production run is active, and does nothing when nothing holds the lock. Allowed for whoever can approve on the project. ' +
        'History records who released it. Ask the user to confirm before calling it. Pass project (name or code).',
      inputSchema: { project: z.string() },
    },
    async ({ project }) => {
      try {
        const p = await sc.projects.find(project);
        if (!p) return text(`I couldn't find a project called "${project}".`);
        return text(await sc.svc.releaseProdLock(p.id));
      } catch (err) {
        return text(`Couldn't release it: ${(err as Error).message}`);
      }
    },
  );

  server.registerTool(
    'set_task_exclusive',
    {
      title: 'Let a big rename or move run alongside other tasks, or make it run alone',
      description:
        'Big rename, move or reformat tasks (more than about 40 files, or the brief says so) are flagged exclusive and run alone: ' +
        'they wait for the other open tasks, and tasks started meanwhile wait for them. exclusive: false is the one-tap override ' +
        '(waiting tasks start); exclusive: true flags it again. Database and workflow tasks always run one at a time. Pass task_id.',
      inputSchema: { task_id: taskIdArg(), exclusive: z.boolean() },
    },
    async ({ task_id, exclusive }) => {
      try {
        return text(await sc.svc.setTaskExclusive(task_id, exclusive));
      } catch (err) {
        return text(`Couldn't do that: ${(err as Error).message}`);
      }
    },
  );

  server.registerTool(
    'start_awaiting_task',
    {
      title: 'Start an awaiting task now, or change what it waits for',
      description:
        'For a task in Awaiting or Needs attention (waiting on other tasks). With no depends_on: start it now, ' +
        'ignoring what it waits for. With depends_on: replace what it waits for (an empty list starts it). ' +
        'Close it with close_task. Pass task_id.',
      inputSchema: { task_id: taskIdArg(), depends_on: depsSchema.optional() },
    },
    async ({ task_id, depends_on }) => {
      try {
        return text(depends_on ? await sc.svc.setTaskDependencies(task_id, depends_on) : await sc.svc.startAwaitingNow(task_id));
      } catch (err) {
        return text(`Couldn't do that: ${(err as Error).message}`);
      }
    },
  );

  server.registerTool(
    'schedule_task',
    {
      title: 'Run existing tasks after other tasks',
      description:
        'Make an EXISTING task (Needs action, Ready, Failed, merge conflict or Paused, nothing running on it) wait for other tasks (any project), ' +
        'then fix itself with a follow-up when they are met. It moves to Awaiting. By default the follow-up merges the latest main, ' +
        'resolves conflicts keeping both sides, runs the checks and commits; pass instruction for something else. ' +
        'depends_on works as in start_task (after_live by default, or after_ready). ' +
        '"Run 125 after 124, then 120 after 125": call it twice, or pass chain: [124, 125, 120] to chain in that order. ' +
        'To remove a schedule pass task_id with remove: true: the task returns to its previous stage. Close it with close_task.',
      inputSchema: {
        task_id: taskIdArg().optional(),
        depends_on: depsSchema.optional(),
        chain: z.array(taskIdArg()).optional().describe('Task numbers in order; each waits for the one before'),
        instruction: z.string().optional().describe('Custom follow-up instead of merging main'),
        remove: z.boolean().optional(),
      },
    },
    async ({ task_id, depends_on, chain, instruction, remove }) => {
      try {
        if (chain?.length) return text(await sc.svc.chainTasks(chain, instruction));
        if (task_id === undefined) return text('Pass task_id (and depends_on), or chain.');
        if (remove) return text(await sc.svc.unscheduleTask(task_id));
        if (!depends_on?.length) return text('Say which tasks it should run after (depends_on).');
        return text(await sc.svc.scheduleTask(task_id, depends_on, instruction));
      } catch (err) {
        return text(`Couldn't do that: ${(err as Error).message}`);
      }
    },
  );

  server.registerTool(
    'continue_task',
    {
      title: 'Follow up on a task',
      description:
        'Send more instructions to an existing task: changes after reviewing the preview, a fix, or the next step. ' +
        'It runs on the same branch and updates the same pull request, so nothing is lost. Use this instead of ' +
        'start_task whenever the user is reacting to a task they already started. Pass task_id, or the project ' +
        'when it has one open task. Write the instructions as a self-contained brief; the session sees the ' +
        'original brief and the code, not this conversation. Returns immediately. ' +
        'If the task is still running, the instructions are QUEUED and start by themselves, in order, when the ' +
        'current run finishes: the running work is not disturbed. Use this for "and after that, also…". ' +
        'To change what the running session is doing right now use steer_task; to halt it use stop_task. ' +
        'A paused task (see stop_task) is picked up again with this tool.',
      inputSchema: {
        instructions: z.string().describe('What to change this round'),
        task_id: taskIdArg().optional(),
        project: z.string().optional(),
        after: z.array(taskIdArg()).optional().describe('Task ids, any project. The follow-up is stored and sent by itself when every one of them is Live in production (or merged, with after_criterion). If one fails or is closed it is not sent and the task goes to Needs action. Cancel with cancel_send_after.'),
        after_criterion: z.enum(['after_in_feature', 'after_merged', 'after_live']).optional().describe('after_in_feature: wait only until their pull requests are merged into the feature branch. after_live (default): wait until they are Live in production. after_merged: wait only until their pull requests are merged into main; the branch is updated from main before the follow-up runs.'),
      },
    },
    async ({ instructions, task_id, project, after, after_criterion }) => {
      const found = await resolveTask(sc, task_id, project, () => true, 'No open task to follow up on');
      if (typeof found === 'string') return text(found);
      try {
        const { task, queued, warning } = await sc.svc.continueTask(found.id, instructions, after ?? [], 'owner', after_criterion ?? 'after_live');
        if (after?.length) {
          return text(`Stored: the follow-up for task ${task.ref}, ${task.title}, is sent by itself when ${after.map((i) => `${idRef(i)}`).join(', ')} ${after.length === 1 ? 'is' : 'are'} ${afterWord(after_criterion)}. It waits in Awaiting; cancel_send_after cancels it.`);
        }
        const warn = warning ? ` Heads-up: ${warning} Use find-out-what-failed first if you have not.` : '';
        return text(
          (queued
            ? `Queued, not started yet: it is waiting for the current run to finish, then starts by itself. Task ${task.ref}, ${task.title}, now has ` +
                `${task.followups.length} follow-up${task.followups.length === 1 ? '' : 's'} waiting.`
            : `Sent the follow-up to task ${task.ref}, ${task.title}: the run is dispatched and should appear on GitHub within a minute. I'll tell you if it doesn't start, or when it's updated.`) + warn,
        );
      } catch (err) {
        return text(`Couldn't send it: ${(err as Error).message}`);
      }
    },
  );

  server.registerTool(
    'stop_task',
    {
      title: 'Pause a running task',
      description:
        'Stop (pause) a task that is running right now, for when the user says stop, cancel, or that it is going the wrong ' +
        'way and they want to pause. The coding session is cancelled cleanly; the branch and every commit made so ' +
        'far are kept (and a pull request is opened for them), and the task shows as Paused in the app. Follow-ups still ' +
        'waiting in the queue are dropped. Nothing is lost: continue_task picks a paused task up again. ' +
        'If the user wants to redirect the work rather than stop it, use steer_task instead. Pass task_id, or the ' +
        'project when it has one running task.',
      inputSchema: {
        task_id: taskIdArg().optional(),
        project: z.string().optional(),
      },
    },
    async ({ task_id, project }) => {
      const found = await resolveTask(sc, task_id, project, (t) => t.runActive && t.state !== 'stopped', 'Nothing is running');
      if (typeof found === 'string') return text(found);
      try {
        const { task, dropped } = await sc.svc.stopTask(found.id);
        return text(
          `Paused task ${task.ref}, ${task.title}. The branch ${task.branch} and the commits so far are kept.` +
            (dropped ? ` I dropped ${dropped} queued follow-up${dropped === 1 ? '' : 's'}.` : '') +
            ` Say continue when you want to carry on.`,
        );
      } catch (err) {
        return text(`Couldn't stop it: ${(err as Error).message}`);
      }
    },
  );

  server.registerTool(
    'track_pull_request',
    {
      title: 'Track an untracked pull request',
      description:
        'Adopt an open pull request that was opened outside OpenPocket (list_tasks shows them as kind untracked, with a PR number) as a normal task on the same ' +
        'branch and pull request. The OpenPocket-Task line is added to its description, so it gets checks, a preview and the usual way to go live. ' +
        'Nothing is merged or deployed. Pass the PR number and the project when more than one project has that number. A pull request from a fork cannot be tracked.',
      inputSchema: { pr_number: z.number().int(), project: z.string().optional() },
    },
    async ({ pr_number, project }) => {
      const p = project ? await sc.projects.find(project) : null;
      if (project && !p) return text(`I don't know a project called "${project}".`);
      const found = (await sc.untracked.list(p?.id)).filter((u) => u.number === pr_number);
      if (!found.length) return text(`No untracked pull request #${pr_number}${p ? ` in ${p.name}` : ''}. It may be tracked already or closed.`);
      if (found.length > 1) return text(`Several projects have an untracked pull request #${pr_number} (${found.map((u) => u.projectName).join(', ')}). Say which project.`);
      try {
        const t = await sc.untracked.track(found[0]!.id);
        return text(`Tracking pull request #${pr_number} as task ${t.ref}. It gets checks and a preview like any task.`);
      } catch (err) {
        return text(`Couldn't track it: ${(err as Error).message}`);
      }
    },
  );

  server.registerTool(
    'close_untracked_pull_request',
    {
      title: 'Close an untracked pull request',
      description: 'Close an open pull request that was opened outside OpenPocket, without merging. The branch is kept. Pass the PR number and the project when needed. ' +
        'An optional comment is posted on the pull request before it is closed; if posting fails the PR is still closed and the reply says so.',
      inputSchema: { pr_number: z.number().int(), project: z.string().optional(), comment: z.string().optional() },
    },
    async ({ pr_number, project, comment }) => {
      const p = project ? await sc.projects.find(project) : null;
      if (project && !p) return text(`I don't know a project called "${project}".`);
      const found = (await sc.untracked.list(p?.id)).filter((u) => u.number === pr_number);
      if (!found.length) return text(`No untracked pull request #${pr_number}${p ? ` in ${p.name}` : ''}.`);
      if (found.length > 1) return text(`Several projects have an untracked pull request #${pr_number} (${found.map((u) => u.projectName).join(', ')}). Say which project.`);
      try { return text(await sc.untracked.close(found[0]!.id, comment)); } catch (err) { return text(`Couldn't close it: ${(err as Error).message}`); }
    },
  );

  server.registerTool(
    'close_task',
    {
      title: 'Close a task (a finished plan or diagnosis is merged)',
      description:
        'For a PLANNING or DIAGNOSIS task that has finished (run done, checks passed): merges its pull request into the release branch of its feature (never main; the document reaches main when the feature does, nothing deploys now) and marks the task done. ' +
        'If plan questions are still open it refuses and says how many; ask the owner, then call again with confirm_open: true to merge with the assumed defaults. ' +
        'For every other task: close a task for good without merging it: its pull request is closed, a running session is stopped first, ' +
        'queued follow-ups are dropped, the task\'s preview is deleted (closing the PR does that) and the task is marked Closed. ' +
        'A code task is NEVER merged and NEVER deployed. The branch is kept, so the pull request can be reopened later. ' +
        'One call, no code. Refuses a task that is already merged or live. Same as "Close" on the ' +
        'Tasks page. Pass task_id, or the project when it has one open task.',
      inputSchema: { task_id: taskIdArg().optional(), project: z.string().optional(), confirm_open: z.boolean().optional() },
    },
    async ({ task_id, project, confirm_open }) => {
      const found = await resolveTask(sc, task_id, project, (t) => t.state !== 'closed', 'No open tasks');
      if (typeof found === 'string') return text(found);
      try {
        return text(await sc.svc.closeTask(found.id, confirm_open === true));
      } catch (err) {
        return text(`Couldn't close it: ${(err as Error).message}`);
      }
    },
  );

  server.registerTool(
    'archive_task',
    {
      title: 'Close a task (put it in Stale)',
      description:
        'Close a finished task so it leaves the Active list and shows as Closed in Stale. Any task with nothing running can be closed this way, including failed ones; it is refused while a run, queued follow-ups or a deploy are going. If its changes are merged but not live in production yet, it still closes and the reply warns about that. ' +
        'Reversible with unarchive_task (reopen), so no confirmation is needed. Does not merge or deploy anything.',
      inputSchema: { task_id: taskIdArg(), reason: z.string().max(500).optional().describe('Why it is being closed, in a few words. Shown on the task.') },
    },
    async ({ task_id, reason }) => {
      try {
        return text(await sc.svc.archiveTask(task_id, reason));
      } catch (err) {
        return text(`Couldn't archive it: ${(err as Error).message}`);
      }
    },
  );

  server.registerTool(
    'goes_live_with',
    {
      title: 'Link a failed prod deploy to its fixing task',
      description:
        'For a merged task whose production deploy failed and a fixing task exists: it moves to Awaiting "Goes live with #fix" and becomes Live by itself when the fix is live; if the fix fails, is closed or archived it goes back to Needs action. Omit fix_task_id to remove the link. start_task links by itself when the brief names the failed task.',
      inputSchema: { task_id: taskIdArg(), fix_task_id: taskIdArg().optional() },
    },
    async ({ task_id, fix_task_id }) => {
      try {
        return text(await sc.svc.goesLiveWith(task_id, fix_task_id));
      } catch (err) {
        return text(`Couldn't link it: ${(err as Error).message}`);
      }
    },
  );

  server.registerTool(
    'retry_stuck_task',
    {
      title: 'Retry a stuck task',
      description: 'A task shown as "Stuck: ..." was caught by the safety net because an event never arrived. This looks again now (re-reads GitHub, restarts the batch if needed). Does not deploy or merge anything new.',
      inputSchema: { task_id: taskIdArg() },
    },
    async ({ task_id }) => {
      try {
        return text(await sc.svc.retryStuck(task_id));
      } catch (err) {
        return text(`Couldn't retry it: ${(err as Error).message}`);
      }
    },
  );

  server.registerTool(
    'check_project_contract',
    {
      title: 'Check the project contract',
      description:
        'Checks that every project declares its production deploy (workflow and job) and has a working GitHub webhook, so merges, checks and deploys reach OpenPocket. Say in one sentence which projects meet it, then list what is missing. With resync true it first creates or repairs the webhook and re-reads the deploy workflow.',
      inputSchema: { project: z.string().optional().describe('Project name or slug; omit for all'), resync: z.boolean().optional() },
    },
    async ({ project, resync }) => {
      try {
        const all = (await sc.projects.list()).filter((p) => !project || [p.slug, p.name.toLowerCase()].includes(project.toLowerCase()));
        if (!all.length) return text(project ? `I don't know a project called "${project}".` : 'No projects yet.');
        const notes: string[] = [];
        if (resync) for (const p of all) notes.push(`${p.name}: ${(await resyncContract(p)).join('; ')}`);
        const rep = await contractReport(all);
        const bad = rep.filter((r) => !r.ok);
        return text([
          bad.length ? `${bad.length} of ${rep.length} projects do not meet the contract.` : `All ${rep.length} projects meet the contract.`,
          ...bad.flatMap((r) => r.issues.map((i) => `- ${i.text} ${i.fix}`)), ...notes,
        ].join('\n'));
      } catch (err) {
        return text(`Couldn't check the contract: ${(err as Error).message}`);
      }
    },
  );

  server.registerTool(
    'mark_task_live',
    {
      title: 'Mark a merged task as live',
      description:
        'Refused while any run on the merge commit is still active. For a merged task stuck on "Going live" when you have confirmed by hand that the production deploy succeeded (for example the project\'s pipeline never reported back). Only for merged tasks. Does not deploy anything.',
      inputSchema: { task_id: taskIdArg(), override_active_run: z.boolean().optional().describe('Only for a deploy that is genuinely stuck while GitHub still shows a run as active. The owner must have confirmed it.') },
    },
    async ({ task_id, override_active_run }) => {
      try {
        return text(await sc.svc.markLive(task_id, override_active_run === true));
      } catch (err) {
        return text(`Couldn't mark it live: ${(err as Error).message}`);
      }
    },
  );

  server.registerTool(
    'unarchive_task',
    {
      title: 'Reopen a closed task',
      description: 'Bring a closed task back to the Active list, where it stays. Does not change the task itself.',
      inputSchema: { task_id: taskIdArg() },
    },
    async ({ task_id }) => {
      try {
        return text(await sc.svc.unarchiveTask(task_id));
      } catch (err) {
        return text(`Couldn't unarchive it: ${(err as Error).message}`);
      }
    },
  );

  server.registerTool(
    'steer_task',
    {
      title: 'Steer a running task',
      description:
        'Change direction on a task that is running right now: "actually, use a dropdown", "skip the tests, do X ' +
        'first". The running session is stopped (its commits so far are kept) and a new run starts straight away ' +
        'on the same branch and pull request, with the original brief, the new direction and the work already ' +
        'committed. It restarts rather than interrupts mid-thought, so the last few uncommitted minutes of work ' +
        'may be redone. Choose between the three: stop_task to halt and wait, continue_task to queue something ' +
        'for AFTER the current run, steer_task to redirect the run NOW. Write the direction as a complete ' +
        'instruction; the session does not see this conversation. Pass task_id, or the project when it has one ' +
        'running task.',
      inputSchema: {
        direction: z.string().describe('The new direction, as a self-contained instruction'),
        task_id: taskIdArg().optional(),
        project: z.string().optional(),
      },
    },
    async ({ direction, task_id, project }) => {
      const found = await resolveTask(sc, task_id, project, (t) => t.runActive && t.state !== 'stopped', 'Nothing is running');
      if (typeof found === 'string') return text(found);
      try {
        const { task, restarting } = await sc.svc.steerTask(found.id, direction);
        return text(
          restarting
            ? `Steering task ${task.ref}, ${task.title}. I'm restarting it on the same branch with your new direction; ` +
                `the commits so far are kept.`
            : `The run couldn't be interrupted right now, so I queued your direction for task ${task.ref}. ` +
                `It starts as soon as the current run finishes.`,
        );
      } catch (err) {
        return text(`Couldn't steer it: ${(err as Error).message}`);
      }
    },
  );

  server.registerTool(
    'rename_task',
    {
      title: 'Rename a task',
      description:
        'Gives a task a new title (by ref like OP-12). Only the title changes: the ref, branch and pull request keep their names. ' +
        'History gets one row "Renamed from X to Y". Owner and admin only. To rename a feature use rename_feature.',
      inputSchema: { task_id: taskIdArg(), title: z.string() },
    },
    async ({ task_id, title }) => {
      try {
        return text(await sc.svc.renameTask(task_id, title));
      } catch (err) {
        return text(`Couldn't rename it: ${(err as Error).message}`);
      }
    },
  );

  server.registerTool(
    'add_task_comment',
    {
      title: 'Add a comment to a task',
      description:
        'Adds a plain note to a task in any stage (awaiting, not started, needs action, working, live). It starts no run and changes nothing else; ' +
        "the task's next run (first run or follow-up) gets the comments in its brief under \"Owner comments\". Use it for \"add a comment to task N: ...\". " +
        'To change what a task does, use continue_task instead.',
      inputSchema: { task_id: taskIdArg(), text: z.string() },
    },
    async ({ task_id, text: body }) => {
      try {
        const c = await sc.comments.add(task_id, cleanComment(body), 'voice');
        return text(`Added a comment to ${idRef(task_id)}. It starts nothing; the next run will see it.`);
      } catch (err) {
        return text(`Couldn't add the comment: ${(err as Error).message}`);
      }
    },
  );

  server.registerTool(
    'task_status',
    {
      title: 'Task status',
      description:
        'How a task is going. Pass task_id, or a project to get its one active task. Reads GitHub, so it is quick.',
      inputSchema: {
        task_id: taskIdArg().optional(),
        project: z.string().optional(),
        detail: z
          .union([z.literal('full'), z.number().int().min(1).max(200)])
          .optional()
          .describe('Only when asked for more: "full" (last 50 steps) or a number of recent steps, with output.'),
      },
    },
    async ({ task_id, project, detail }) => {
      const found = await resolveTask(sc, task_id, project);
      if (typeof found === 'string') return text(found);
      const s = await sc.svc.refresh(found.id);
      const [sw] = attachWaits([s.task], await sc.tasks.list({ limit: 1000 }));
      const mediaLine = [mediaText(s.task), shotsText(s.task.shots)].filter(Boolean).join(' ');
      let live = '';
      if (s.task.state === 'working' || detail !== undefined) {
        const all = await sc.events.list(s.task.id, { limit: detail === 'full' ? 50 : typeof detail === 'number' ? detail : 200 });
        const run = all.length ? all[all.length - 1]!.runId : '';
        const events = typeof detail === 'number' || detail === 'full' ? all : all.filter((e) => e.runId === run);
        if (detail !== undefined) live = events.length ? `\nRecent steps:\n${rawLines(events, 1000)}` : '\nNo steps reported yet.';
        else if (s.task.state === 'working') {
          const p = summarize(events);
          live = p ? ` ${p}` : '';
        }
      }
      const manual = (s.task.manualGuide ? manualSpeech(s.task.manualGuide, s.task.manual?.commands ?? []) : '');
      const extra = [
        s.task.prUrl && `Pull request: ${s.task.prUrl}`,
        s.task.runUrl && `Run: ${s.task.runUrl}`,
      ].filter(Boolean);
      const prog = ['working', 'queued', 'open', 'merged'].includes(s.task.state) ? await progressSpeech(sc, s.task) : null;
      if (prog) extra.unshift(`Progress: ${prog}`);
      if (s.task.archiveOverride === 'archived' && s.task.archiveReason) extra.unshift(`Closed because: ${s.task.archiveReason}`);
      if (s.task.failure && ['fixing', 'diagnose', 'redeploy', 'manual'].includes(s.task.status.key)) extra.unshift(failureSpeech(s.task.failure));
      if (s.task.state === 'awaiting') extra.unshift(`${sw!.waitsLine ? `${sw!.waitsLine}. ` : ''}${sw!.waits?.reason ? `Why: ${sw!.waits.reason} ` : ''}Waiting for: ${depsText(s.task.dependsOn)}${s.task.depBlock ? `. ${s.task.depBlock}` : ''}`);
      if (s.task.taskType === 'diagnosis' && s.task.status.key === 'diagnosis') {
        const v = await sc.svc.diagnosisView(s.task.id).catch(() => null);
        if (v?.text) extra.unshift(`${diagnosisSpoken(s.task.number, { summary: v.summary, confidence: v.confidence, fixes: v.fixes.length })}${v.fixes.length ? `\nSuggested fixes: ${v.fixes.map((f) => `${f.n}. ${f.title}${[f.size && `size ${f.size}`, f.risk && `risk ${f.risk}`].filter(Boolean).length ? ` (${[f.size && `size ${f.size}`, f.risk && `risk ${f.risk}`].filter(Boolean).join(', ')})` : ''}`).join('; ')}` : ''}${v.spawned.length ? `\nFix task already made: #${v.spawned[0]}.` : ''}\nFindings: ${v.path ?? 'not on the branch yet'}`);
      }
      if (s.task.overlap) extra.unshift(`Heads up: ${s.task.overlap}`);
      const fv = await sc.files.view(s.task.id).catch(() => null);
      if (fv) extra.unshift(...fileLines(fv, false));
      if (s.task.planTaskId) extra.unshift(`Plan ${idRef(s.task.planTaskId)}${s.task.effortEstimate != null ? `, effort ${s.task.effortEstimate}/100` : ''}`);
      if (s.task.conflictWith && s.task.failure?.category === 'conflict') extra.unshift(s.task.conflictWith);
      if (mediaLine) extra.unshift(mediaLine);
      const ownerComments = commentsText(await sc.comments.list(s.task.id));
      if (ownerComments) extra.push(ownerComments);
      const latest = (await sc.rounds.finalAnswers(s.task.id)).filter((r) => r.finalAnswer).at(-1);
      if (latest) extra.push(`Final answer: ${shortAnswer(latest.finalAnswer)} (task_details has all of it)`);
      if (s.task.description) extra.unshift(`Description: ${s.task.description}`);
      if (s.task.requestSummary) extra.unshift(`Asked for: ${s.task.requestSummary}`);
      const kindLine = kindSentence(s.task) + (s.task.riskScore != null ? ` Risk score ${s.task.riskScore.toFixed(2)} out of 1: ${s.task.riskReasons.join('; ')}.` : '');
      // A preview is what the person is waiting for once the task is ready: only then is Vercel (or a database) asked for.
      const ask = ['ready', 'nopreview'].includes(s.task.status.key) ? await jitText(sc, s.task.id, ['preview', 'database']) : '';
      return text(`Task ${s.task.ref} (id ${s.task.id}), ${s.task.title}: ${s.summary}${kindLine ? ` ${kindLine}` : ''}${live}${extra.length ? '\n' + extra.join('\n') : ''}${manual}${ask}`);
    },
  );

  server.registerTool(
    'rerun_preview',
    {
      title: 'Re-run the preview',
      description:
        'For a task whose preview deploy was cancelled with no newer deploy to replace it, or whose preview shows an older commit: ' +
        'run the preview deploy again (the checks that already passed are reused). ' +
        'No coding session starts. Pass task_id, or a project for its one active task.',
      inputSchema: { task_id: taskIdArg().optional(), project: z.string().optional() },
    },
    async ({ task_id, project }) => {
      const found = await resolveTask(sc, task_id, project, () => true, 'No active task to re-run a preview for');
      if (typeof found === 'string') return text(found);
      try {
        return text(await sc.svc.rerunPreview(found.id));
      } catch (err) {
        return text(`Couldn't re-run the preview: ${(err as Error).message}`);
      }
    },
  );

  server.registerTool(
    'set_checks_mode',
    {
      title: 'Choose how many checks run between rounds of a task',
      description:
        'Fast mode for one task: "full" (today\'s checks), "cheap" (typecheck, lint and tests of changed files, on the preview machine) or "none" ' +
        '(no checks between rounds; the task shows a "no checks" chip and autopilot never approves it), or "auto" to follow the project. ' +
        'The full run on the feature before staging or prod can not be switched off. Database and workflow tasks always run the full checks.',
      inputSchema: { task_id: taskIdArg(), mode: z.enum(['full', 'cheap', 'none', 'auto']) },
    },
    async ({ task_id, mode }) => {
      try {
        return text(await sc.svc.setChecksChoice(task_id, mode === 'auto' ? null : mode));
      } catch (err) {
        return text(`Couldn't change it: ${(err as Error).message}`);
      }
    },
  );

  server.registerTool(
    'answer_preview_start_failure',
    {
      title: 'Answer the preview start failure warning',
      description:
        'A version failed to start on the preview machine and the task asks what to do. choice "github" builds the preview on GitHub instead (slower, costs Actions minutes); ' +
        'choice "machine" keeps trying on the machine for this round; choice "approve" records that the owner approves without a preview and then shows the normal approve options. Nothing moves to GitHub and nothing is approved without a yes: never choose for the user, ask them first.',
      inputSchema: { task_id: taskIdArg(), choice: z.enum(['github', 'machine', 'approve']) },
    },
    async ({ task_id, choice }) => {
      try {
        return text(await sc.svc.answerStartFailure(task_id, choice));
      } catch (err) {
        return text(`Couldn't answer it: ${(err as Error).message}`);
      }
    },
  );

  server.registerTool(
    'answer_preview_machine_offline',
    {
      title: 'Answer the offline preview machine prompt',
      description:
        'The preview machine is offline and a task in fast mode asks what to do. choice "github" builds the preview on GitHub now (slower, costs Actions minutes); ' +
        'choice "wait" holds the task until the machine is back. The answer is for the current round only. Never choose for the user: ask them first.',
      inputSchema: { task_id: taskIdArg(), choice: z.enum(['github', 'wait']) },
    },
    async ({ task_id, choice }) => {
      try {
        return text(await sc.svc.answerHostOffline(task_id, choice));
      } catch (err) {
        return text(`Couldn't answer it: ${(err as Error).message}`);
      }
    },
  );

  server.registerTool(
    'set_task_preview',
    {
      title: 'Turn the preview of a task on or off',
      description:
        'Whether a task is a preview task (its result can be checked visually). Preview tasks get a fresh preview on every round that ' +
        'changes code and are Ready only when the preview of the latest commit is up; others build no preview and are Ready once the checks pass. ' +
        'OpenPocket guesses it from the files; use this when the user says e.g. "task 12 needs a preview" or "no preview for 12". ' +
        'preview: true or false, or "auto" to go back to the guess. Planning tasks never have a preview.',
      inputSchema: { task_id: taskIdArg(), preview: z.union([z.boolean(), z.literal('auto')]) },
    },
    async ({ task_id, preview }) => {
      try {
        return text(await sc.svc.setPreviewChoice(task_id, preview === 'auto' ? null : preview));
      } catch (err) {
        return text(`Couldn't change it: ${(err as Error).message}`);
      }
    },
  );

  // ---- Features (OP #558, plan #554 part 4). Every tool has a web button; the answer leads with one plain sentence. ----
  const featureTool = (name: string, title: string, description: string, inputSchema: Record<string, z.ZodTypeAny>, run: (a: any) => Promise<string>) =>
    server.registerTool(name, { title, description, inputSchema }, async (a: any) => {
      try {
        // OP #686: a feature is named by its ref (OP-F31); the internal id is found here, once, for every feature tool.
        if (a && a.feature_id !== undefined && a.feature_id !== null) a = { ...a, feature_id: await sc.features.resolve(a.feature_id) };
        return text(await run(a));
      } catch (err) {
        return text(`Couldn't do that: ${(err as Error).message}`);
      }
    });
  const reasonField = z.string().optional().describe('Optional reason, kept in the feature History');

  featureTool(
    'list_features',
    'List the features of a project',
    'A feature is a group of tasks that goes to prod together. Lists the open and finished features with their stage and how many tasks are in. Pass project (name) or leave out for all projects.',
    { project: z.string().optional() },
    async ({ project }) => {
      const p = project ? await sc.projects.find(project) : null;
      if (project && !p) return `I don't know a project called "${project}".`;
      const list = await sc.features.list(p?.id);
      if (!list.length) return 'There are no features yet.';
      return `${list.length} feature${list.length === 1 ? '' : 's'}.\n` + list.map((f) => `${f.ref} ${f.projectName}: ${f.title}, ${f.stageLabel}, ${f.tasksIn} of ${f.tasksTotal} tasks in`).join('\n');
    },
  );
  featureTool(
    'create_feature',
    'Create a feature',
    'Makes a feature in a project. Optionally include existing active tasks by id or ref. The UI says feature, the data says release.',
    { project: z.string(), title: z.string(), task_ids: z.array(taskIdArg()).optional() },
    async ({ project, title, task_ids }) => {
      const p = await sc.projects.find(project);
      if (!p) return `I don't know a project called "${project}".`;
      const f = await sc.features.create(p.id, title, task_ids ?? []);
      return `Created feature ${f.ref} "${f.title}" on ${p.name} with ${task_ids?.length ?? 0} task${task_ids?.length === 1 ? '' : 's'}.`;
    },
  );
  featureTool(
    'add_task_to_feature',
    'Add a task to a feature',
    'Puts an active task in a feature of the same project. A live task cannot join. Nothing may be running on the task.',
    { feature_id: featureIdArg(), task_id: taskIdArg() },
    ({ feature_id, task_id }) => sc.features.addTask(feature_id, task_id),
  );
  featureTool(
    'remove_task_from_feature',
    'Take a task out of a feature',
    'Every task lives in a feature, and this never makes one. A closed or archived task leaves its feature and ends with no feature; nothing deploys. An open task that is waiting, rejected or taken out needs `to_feature_id`: the existing feature to move it to (without it the call is refused and you ask the person which feature). For a task already merged into the feature (Take out): its merge commit is reverted on the feature branch, the checks run again and the person is asked before the feature goes on. Pass merged: true for the second kind.',
    { task_id: taskIdArg(), merged: z.boolean().optional(), to_feature_id: featureIdArg().optional().describe('The existing feature an open task moves to, by its ref like OP-F31.'), reason: reasonField },
    ({ task_id, merged, to_feature_id, reason }) => (merged ? sc.features.takeOut(task_id, reason) : sc.features.leave(task_id, to_feature_id)),
  );
  featureTool(
    'approve_into_feature',
    'Approve a task into its feature',
    'Merges the task branch into the feature branch with a merge commit (never squash). Ask first; the reason is optional. This is the first of two approvals; the feature going out is the second.',
    { task_id: taskIdArg(), reason: reasonField },
    ({ task_id, reason }) => sc.features.approve(task_id, reason).then((r) => r.text),
  );
  featureTool(
    'reject_from_feature',
    'Reject a task from its feature',
    'Nothing merges; the task stays listed in the feature, greyed out, and can be put back in (put_back: true).',
    { task_id: taskIdArg(), reason: reasonField, put_back: z.boolean().optional().describe('true = put a rejected or taken-out task back to waiting instead') },
    ({ task_id, reason, put_back }) => (put_back ? sc.features.putBack(task_id) : sc.features.reject(task_id, reason)),
  );
  featureTool(
    'move_feature',
    'Move a feature Back or Next',
    'Next sends the feature on: with staging off the feature PR merges into the main branch and goes to prod as one deploy. Only one feature of a project goes out at a time; others queue. Held while tasks still wait for a decision. Back is only possible before it goes out. Prod is live for everyone: confirm with the person before calling Next.',
    { feature_id: featureIdArg(), direction: z.enum(['next', 'back']), reason: reasonField },
    ({ feature_id, direction, reason }) => sc.features.move(feature_id, direction, reason),
  );
  featureTool(
    'revert_feature',
    'Revert a feature',
    'After a feature went out: adds one commit that undoes it and deploys the previous state. The feature reopens as Building with its tasks and History intact. Confirm with the person first.',
    { feature_id: featureIdArg(), reason: reasonField },
    ({ feature_id, reason }) => sc.features.revert(feature_id, reason),
  );
  featureTool(
    'rename_feature',
    'Rename a feature',
    'Changes only the title of a feature (by ref like OP-F31). The ref, number and branch never change; History gets one row "Renamed from X to Y". Owner and admin only.',
    { feature_id: featureIdArg(), title: z.string() },
    ({ feature_id, title }) => sc.features.rename(feature_id, title),
  );
  featureTool(
    'comment_on_feature',
    'Comment on a feature',
    'Adds a comment to the feature History. Everyone on the project may comment. It never starts a run; the team is told through their own notification settings.',
    { feature_id: featureIdArg(), text: z.string() },
    ({ feature_id, text: t }) => sc.features.comment(feature_id, t),
  );
  featureTool(
    'set_project_checks_mode',
    'Set the checks mode of a project',
    'Checks between rounds: full (today), cheap (typecheck, lint, tests of changed files) or none. The full run before staging or prod always stays.',
    { project: z.string(), mode: z.enum(['full', 'cheap', 'none']) },
    async ({ project, mode }) => {
      const p = await sc.projects.find(project);
      if (!p) return `I don't know a project called "${project}".`;
      await sc.features.setRules(p.id, { checksMode: mode });
      return `Checks between rounds on ${p.name} are now ${mode}.`;
    },
  );
  featureTool(
    'set_project_rules',
    'Set the feature rules of a project',
    'Use staging and Require QA approval (turning staging off turns QA off). Features are always on. Solo with both off: Next goes straight to prod.',
    { project: z.string(), use_staging: z.boolean().optional(), require_qa: z.boolean().optional() },
    async ({ project, use_staging, require_qa }) => {
      const p = await sc.projects.find(project);
      if (!p) return `I don't know a project called "${project}".`;
      const r = await sc.features.setRules(p.id, { useStaging: use_staging, requireQa: require_qa });
      return `${p.name}: staging ${r.useStaging ? 'on' : 'off'}, QA approval ${r.requireQa ? 'required' : 'not required'}.`;
    },
  );

  featureTool(
    'set_project_train',
    'Switch the prod train on or off for a project',
    'Off (the default for every project): an approved task goes to prod by itself through its own feature; GitHub queues the deploys and none is cancelled. On: the old train batches approved tasks. Refused while a batch is in flight.',
    { project: z.string(), train: z.boolean().describe('true = batch approved tasks on the train, false = each task deploys by itself') },
    async ({ project, train }) => {
      const p = await sc.projects.find(project);
      if (!p) return `I don't know a project called "${project}".`;
      try {
        await sc.features.setRules(p.id, { train });
      } catch (err) {
        return `The train was not changed: ${(err as Error).message}`;
      }
      return train ? `The prod train is on for ${p.name}: approved tasks are batched.` : `The prod train is off for ${p.name}: each approved task deploys by itself, in turn.`;
    },
  );

  server.registerTool(
    'run_full_check',
    {
      title: 'Run the full check',
      description:
        'Follow-up rounds still being iterated only run the checks for what changed (preview tasks still get their preview). This ends the in-between ' +
        'round: the full test suite runs now, without deploying anything. Deploying, staging and putting ' +
        'a task on prod do this first anyway. Pass task_id, or a project for its one active task.',
      inputSchema: { task_id: taskIdArg().optional(), project: z.string().optional() },
    },
    async ({ task_id, project }) => {
      const found = await resolveTask(sc, task_id, project, () => true, 'No active task to run the full check for');
      if (typeof found === 'string') return text(found);
      try {
        return text(await sc.svc.requestFullCheck(found.id));
      } catch (err) {
        return text(`Couldn't start the full check: ${(err as Error).message}`);
      }
    },
  );

  server.registerTool(
    'rerun_failed_checks',
    {
      title: 'Re-run the failed checks',
      description:
        "Also for a merged task whose production deploy failed: re-runs the failed deploy jobs (same commit, nothing new merged). " +
        "For a task whose checks failed or were cancelled for a temporary reason (e.g. cancelled at 'Install system packages'): " +
        're-run the failed jobs on the same commit. No coding session starts, no code changes, no confirmation code. ' +
        'Refused when the latest checks pass or are still running. Pass task_id, or a project for its one active task.',
      inputSchema: { task_id: taskIdArg().optional(), project: z.string().optional() },
    },
    async ({ task_id, project }) => {
      const found = await resolveTask(sc, task_id, project, () => true, 'No active task to re-run checks for');
      if (typeof found === 'string') return text(found);
      try {
        return text(await sc.svc.rerunFailedChecks(found.id));
      } catch (err) {
        return text(`Couldn't re-run the checks: ${(err as Error).message}`);
      }
    },
  );

  server.registerTool(
    'manual_step_done',
    {
      title: 'Manual step done',
      description:
        'For a task in "Do it": the user says they did the manual step (granted the role, ran the ' +
        'owner-only script). Moves the task back to normal stages and by itself re-runs whatever stopped (run, check or deploy); if nothing stopped, it finishes or closes the task. Only when the ' +
        'user says it is done. Pass task_id, or a project for its one active task.',
      inputSchema: { task_id: taskIdArg().optional(), project: z.string().optional() },
    },
    async ({ task_id, project }) => {
      const found = await resolveTask(sc, task_id, project, (t) => !!t.manual, 'No task is waiting for a manual step');
      if (typeof found === 'string') return text(found);
      try {
        return text(await sc.svc.manualDone(found.id));
      } catch (err) {
        return text(`Couldn't carry on after the manual step: ${(err as Error).message}`);
      }
    },
  );

  server.registerTool(
    'answer_plan_question',
    {
      title: 'Answer an open question in a plan',
      description:
        'Write an answer to one open question of a planning task into the plan document on its branch. With no answer, ' +
        'it lists the questions (id, assumed default, answer) and how many are answered. Lead with the progress.',
      inputSchema: {
        task_id: taskIdArg().describe('The planning task'),
        question: z.string().optional().describe('Question id, e.g. "Q3"'),
        answer: z.string().optional().describe('The answer; use the assumed default text to accept it'),
        done: z.boolean().optional().describe('true = "Done answering": commit every held answer in one commit (otherwise they are committed after 10 quiet minutes)'),
      },
    },
    async ({ task_id, question, answer, done }) => {
      try {
        if (question && answer) return text((await sc.svc.answerPlanQuestion(task_id, question, answer)).text);
        if (done) return text((await sc.svc.commitPlanAnswers(task_id)).text);
        const v = await sc.svc.planView(task_id);
        const lines = v.questions.map((q) => `${q.id}: ${q.text} | assumed: ${q.assumed ?? 'none'} | ${q.answer ? `answered: ${q.answer}` : 'open'}`);
        return text(`${v.answered} of ${v.total} questions answered.\n${lines.join('\n')}`);
      } catch (err) {
        return text(`Couldn't do it: ${(err as Error).message}`);
      }
    },
  );

  server.registerTool(
    'plan_to_tasks',
    {
      title: 'Turn a finished plan into change tasks',
      description:
        'Create change tasks from a planning task whose questions are all answered. Each item has a title, a brief and optionally ' +
        '"after": the 1-based position of an earlier item it waits for (until live). Without items, it returns the plan\'s suggested split.',
      inputSchema: {
        task_id: taskIdArg(),
        tasks: z.array(z.object({ title: z.string(), brief: z.string(), after: z.number().int().nullable().optional() })).optional(),
        mode: z.enum(['chain', 'one_task', 'milestones', 'computer']).optional(),
      },
    },
    async ({ task_id, tasks, mode }) => {
      try {
        if (!tasks?.length) {
          const v = await sc.svc.planView(task_id);
          return text(v.suggested.length ? v.suggested.map((t, i) => `${i + 1}. ${t.title}: ${t.brief}${t.after ? ` (after ${t.after})` : ''}`).join('\n') : 'The plan has no suggested split. Pass tasks.');
        }
        return text((await sc.svc.spawnTasksFromPlan(task_id, tasks, mode)).text);
      } catch (err) {
        return text(`Couldn't do it: ${(err as Error).message}`);
      }
    },
  );

  server.registerTool(
    'read_file',
    {
      title: 'Read a file',
      description:
        'Read the text of a file in an OpenPocket project\'s GitHub repo, for example a document a task wrote (docs/plan.md) ' +
        'on its branch. Pass project (name, slug or owner/name) and path. Optional: ref (branch, tag or SHA; default ' +
        'the task\'s branch when task_id is given, else the default branch), task_id, section (a markdown heading, ' +
        'e.g. "Open questions" or "8", to get only that section) and offset/limit for long files. The reply gives ' +
        'the total length and the next offset when it was cut off. Read the result yourself and summarise it for ' +
        'voice: never read raw file content aloud. Only repos onboarded in OpenPocket; binary files are refused.',
      inputSchema: {
        project: z.string(),
        path: z.string(),
        ref: z.string().optional(),
        task_id: taskIdArg().optional(),
        section: z.string().optional(),
        offset: z.number().int().min(0).optional(),
        limit: z.number().int().min(1).max(40000).optional(),
      },
    },
    async (input) => {
      try {
        return text(await readProjectFile(input, { findProject: sc.projects.find, listProjects: sc.projects.list, getTask: sc.tasks.get, read: github.readFileBytes }));
      } catch (err) {
        return text(`Couldn't read the file: ${(err as Error).message}`);
      }
    },
  );

  server.registerTool(
    'task_details',
    {
      title: 'Task details',
      description:
        'The full detail behind a task, for diagnosis: the pull request (description, files changed, comments), ' +
        'every Actions run with its jobs and steps (done, running, still to come, with durations), and, for a ' +
        'failed step, the tail of its log with error lines marked ">>". Starts with a one-line summary. Use it to ' +
        'explain what is happening or why something failed; task_status is the quick check, use that first for ' +
        'simple "how is it going". Never read logs aloud: read them yourself and explain at a high level. Pass ' +
        'task_id, or a project for its one active task. Optional job: a job id or part of a job or step name, to ' +
        'fetch the log of that one. Ends with what was asked for: the original brief and every follow-up, with its status, ' +
        'then the coding session\'s "Final answer" for each run (also for follow-ups that changed nothing). PR comments: the last 5 in full.',
      inputSchema: {
        task_id: taskIdArg().optional(),
        project: z.string().optional(),
        job: z.string().optional(),
      },
    },
    async ({ task_id, project, job }) => {
      const found = await resolveTask(sc, task_id, project);
      if (typeof found === 'string') return text(found);
      const p = await sc.projects.get(found.projectId);
      if (!p) return text(`The project of ${refOrId(found)} is gone.`);
      try {
        const details = await taskDetails({ owner: p.repoOwner, name: p.repoName }, found, { job });
        const asked = formatRequests(await sc.requests.get(found.id));
        const answers = formatFinalAnswers(await sc.rounds.finalAnswers(found.id));
        const media = [mediaText(found), shotsText(found.shots)].filter(Boolean).join(' ');
        const ownerComments = commentsText(await sc.comments.list(found.id));
        const dv = found.taskType === 'diagnosis' ? await sc.svc.diagnosisView(found.id).catch(() => null) : null;
        const diag = dv?.text ? `Findings (${dv.path}): ${dv.summary || 'no summary'}\nConfidence: ${dv.confidence ?? 'not stated'}. ${dv.fixes.length} suggested fix${dv.fixes.length === 1 ? '' : 'es'}${dv.fixes.map((f) => `\n${f.n}. ${f.title}${f.size || f.risk || f.kind ? ` (size ${f.size ?? '?'}, risk ${f.risk ?? '?'}, kind ${f.kind ?? '?'})` : ''}${f.text ? `: ${f.text}` : ''}`).join('')}${dv.missing.length ? `\nMissing sections: ${dv.missing.join(', ')}` : ''}${dv.spawned.length ? `\nFix task made: #${dv.spawned[0]}` : ''}` : '';
        const fl = await sc.files.view(found.id).then((v) => fileLines(v, true).join('\n')).catch(() => '');
        return text(`${diag ? `${diag}\n\n` : ''}${fl ? `${fl}\n\n` : ''}${media ? `${media}\n\n` : ''}${found.manualGuide ? `${manualSpeech(found.manualGuide, found.manual?.commands ?? [])}\n\n` : ''}${details}\n\n${asked}${ownerComments ? `\n\n${ownerComments}` : ''}${answers ? `\n\n${answers}` : ''}`);
      } catch (err) {
        return text(`Couldn't read the details: ${(err as Error).message}`);
      }
    },
  );

  server.registerTool(
    'list_tasks',
    {
      title: 'List tasks',
      description: 'Tasks, with the total count per board group at the top (Needs action, In progress, Going live, Awaiting, Paused, Live), using the same grouping as the board. With `group` or `active_only` every matching task is returned, whatever its age or number (never capped; over 50 it pages with `cursor`, the reply gives the next one). Without either, the 20 newest tasks, newest first, and the reply says how many more exist. To see everything the user must act on, call with group "needs_action". Optionally for one project or kinds. Each line shows its kind in brackets, its stage and, when it needs a decision from the user, what needs action, as a group in braces: Answer, Preview, Review, Database change, Workflow change or Do it.',
      inputSchema: {
        project: z.string().optional(),
        active_only: z.boolean().optional().describe('Every task still open, any age'),
        group: z.enum(TASK_GROUPS as [TaskGroup, ...TaskGroup[]]).optional().describe('Only this board group: needs_action, in_progress, deploying, awaiting, paused or live'),
        cursor: z.number().int().optional().describe('From a previous reply, to read the next page'),
        kind: z.union([z.string(), z.array(z.string())]).optional().describe('Only these kinds: one or several of planning, diagnosis, preview, review, database, workflow or untracked (a list, or comma separated). Untracked are open pull requests opened outside OpenPocket.'),
      },
    },
    async ({ project, active_only, group, cursor, kind }) => {
      const p = project ? await sc.projects.find(project) : null;
      if (project && !p) return text(`I don't know a project called "${project}".`);
      // `untracked` is a kind of its own (OP #582): pull requests opened outside OpenPocket, in Needs action.
      const words = (Array.isArray(kind) ? kind : (kind ?? '').split(',')).map((s) => s.trim().toLowerCase()).filter(Boolean);
      const onlyUntracked = words.length > 0 && words.every((w) => w === 'untracked');
      const wantUntracked = (words.length === 0 || words.includes('untracked')) && (!group || group === 'needs_action');
      let kinds: ReturnType<typeof parseKinds>;
      try { kinds = parseKinds(words.filter((w) => w !== 'untracked')); } catch (err) { return text((err as Error).message.replace('Kinds are ', 'Kinds are untracked, ')); }
      const untracked = wantUntracked ? await sc.untracked.list(p?.id) : [];
      if (onlyUntracked) {
        return text(untracked.length ? `${untracked.length} untracked pull request${untracked.length === 1 ? '' : 's'}, opened outside OpenPocket. Track one with track_pull_request.\n${untracked.map(untrackedLine).join('\n')}` : 'No untracked pull requests.');
      }
      const untrackedText = untracked.length ? `${untracked.length} untracked pull request${untracked.length === 1 ? '' : 's'} in Needs action (opened outside OpenPocket, track one with track_pull_request):\n${untracked.map(untrackedLine).join('\n')}\n` : '';
      const full = !!(group || active_only);
      const q = { projectId: p?.id, activeOnly: group ? undefined : active_only, kinds, limit: 100000 };
      // Run flags that GitHub contradicts are cleared (and queues started) first.
      let all = await sc.tasks.list(q);
      const stale = await Promise.all(all.filter((t) => t.runActive).map((t) => sc.svc.reconcileRun(t.id).catch(() => false)));
      const settled = await sc.svc.settleProdTasks(all);
      if (stale.some(Boolean) || settled) all = await sc.tasks.list(q);
      const now = Date.now();
      const counts = groupCounts(all, now);
      let list: ReturnType<typeof attachWaits<Task>> = attachWaits(group ? all.filter((t) => groupOf(t, now) === group) : all, all);
      const total = list.length;
      if (!total) return text(`${counts}.\n${untrackedText}${group ? `No tasks in ${GROUP_LABEL[group]}.` : 'No tasks.'}`);
      const size = full ? PAGE_SIZE : UNFILTERED_LIMIT;
      const from = full ? Math.max(0, cursor ?? 0) : 0;
      list = list.slice(from, from + size);
      const next = from + list.length;
      const more = total - next;
      const tail = more > 0
        ? full ? `\nShowing ${from + 1}-${next} of ${total}. ${more} more: call again with cursor ${next}.` : `\nShowing the ${list.length} newest of ${total}. ${more} more exist: use group or active_only to see all open tasks.`
        : '';
      return text(`${counts}.\n${untrackedText}${group ? `${GROUP_LABEL[group]}: ${total}.\n` : ''}${list.map(line).join('\n')}${tail}`);
    },
  );

  server.registerTool(
    'deploy_to_staging',
    {
      title: 'Put on staging',
      description:
        "Send a task's work to staging, where alpha testers try it. For experimental changes. Merges the task's " +
        'branch into the staging branch, whose pipeline deploys it; the pull request to production stays open so ' +
        'it can be promoted later with deploy_to_prod. Only when the user explicitly asks. Refuses while checks are ' +
        'failing or running unless force is true, and force needs the user to say so after hearing why.',
      inputSchema: {
        task_id: taskIdArg().optional(),
        project: z.string().optional(),
        force: z.boolean().optional(),
      },
    },
    async ({ task_id, project, force }) => {
      const found = await resolveTask(sc, task_id, project);
      if (typeof found === 'string') return text(found);
      try {
        return text(await sc.svc.deployToStaging(found.id, force ?? false));
      } catch (err) {
        return text(`Couldn't send it to staging: ${(err as Error).message}`);
      }
    },
  );

  server.registerTool(
    'put_on_staging',
    {
      title: 'Put it on staging',
      description:
        "Put a task's work on staging for an app on Vercel: merges its pull request into main, waits until the staging " +
        'deployment is ready and answers with the stable staging link ("On staging"). A database change that loses data is ' +
        'not applied until the user approves it: the first call then says what it would remove and returns a plan hash; ' +
        'call again with approved_hash after the user says yes. Only when the user asks. Never touches production.',
      inputSchema: {
        task_id: taskIdArg().optional(),
        project: z.string().optional(),
        approved_hash: z.string().optional(),
        force: z.boolean().optional(),
      },
    },
    async ({ task_id, project, approved_hash, force }) => {
      const found = await resolveTask(sc, task_id, project);
      if (typeof found === 'string') return text(found);
      try {
        return text((await sc.svc.putOnStaging(found.id, approved_hash, force ?? false)) + (await jitText(sc, found.id, ['publish'])));
      } catch (err) {
        return text(`Couldn't put it on staging: ${(err as Error).message}`);
      }
    },
  );

  server.registerTool(
    'answer_database_prompt',
    {
      title: 'Answer the database recommendation',
      description:
        'The user answers "Say yes to set it up" (a free Neon database for a task that needs one). Pass answer "yes" or "no". ' +
        'Yes sets the database up, or says which account to connect first (reply with that link). No is remembered for the task: it is not asked again.',
      inputSchema: { task_id: taskIdArg().optional(), project: z.string().optional(), answer: z.enum(['yes', 'no']) },
    },
    async ({ task_id, project, answer }) => {
      const found = await resolveTask(sc, task_id, project);
      if (typeof found === 'string') return text(found);
      const { moment: _moment, ...state } = await sc.jit.state(found.id, 'database');
      const r = answerDatabase(answer, state);
      if (r.action === 'nothing' || r.action === 'connect') return text(r.text);
      if (r.action === 'decline') { await sc.jit.decline(found.id, 'neon'); return text(r.text); }
      try {
        const p = (await sc.projects.get(found.projectId))!;
        const conn = (await sc.vercel.connections()).connections.find((c) => c.provider === 'neon' && c.status === 'active');
        if (!conn) return text('Connect Neon first, then say yes again.');
        await sc.neon.setup(p, conn.id);
        return text('The database is set up. Production data stays in its main branch; previews and staging only get fake data.');
      } catch (err) {
        return text(`Couldn't set up the database: ${(err as Error).message}`);
      }
    },
  );

  server.registerTool(
    'reset_staging_data',
    {
      title: 'Reset staging data',
      description:
        "Reset a project's staging database to the fake seed data. Only when the user asks for it, and confirm must be true. " +
        'Only the staging data is touched, never production.',
      inputSchema: { project: z.string(), confirm: z.boolean().optional() },
    },
    async ({ project, confirm }) => {
      const p = await sc.projects.find(project);
      if (!p) return text(`I don't know a project called "${project}".`);
      return text(await sc.svc.resetStaging(p, confirm === true));
    },
  );

  server.registerTool(
    'deploy_to_prod',
    {
      title: 'Approve and go live',
      description:
        "Put a task's work live for real users: merges its pull request into main (main always matches prod), " +
        'whose pipeline deploys production and then brings staging up to date. Each pull request already has its ' +
        'own preview. After the code it joins the project\'s prod batch: requests within about 10 seconds are merged ' +
        'one by one and deployed once; the task shows Going live until it is live. Ask the user whether they checked it there. Works straight from a task (a small safe change) or for ' +
        'one already on staging (promoting it). Two steps, always: call it first WITHOUT a code; it answers with ' +
        'what would ship, with the four-digit code. Per project there are two modes (list_projects shows which). ' +
        'Enhanced security OFF: the reply contains the code; read it out so the user can say it back. Enhanced ' +
        'security ON: the code is sent only to the user\'s phone through ntfy and the reply says so without any ' +
        'digits; ask them to read it out. Call again with the code only once they say it themselves. Never guess or ' +
        'invent one. It works once, expires in 5 minutes and, with enhanced security, is cancelled after 3 wrong tries. ' +
        'If the reply says the code could not be sent, nothing was deployed: tell the user. Refuses on failing or running ' +
        'checks unless force is true, and force needs the user to say so after hearing why, and the code too. ' +
        'Unless the project opted out (voice_confirm), the production deploy then waits for the user to approve ' +
        'it in the GitHub app; the reply says so, pass that on. Optional `after`: task ids, any project. The ' +
        'deploy is then approved now (same code flow, same code binding the list) but only goes to production by itself ' +
        'once all of them are Live in production (the default), or merged into main when you choose that: `after_criterion: after_merged` applies to every id in `after`, and `after_merged` lists ids that only need to be merged (pull request in main, production deploy not waited for), so the two lists can mix per task. Tell the user which criterion applies to which task. It waits in Awaiting, re-checks the checks and that the branch is current with main, and ' +
        'is dropped to Needs action if one of them fails, is closed or bounces back from prod. A database or workflow deploy ' +
        'that must run alone while another one is in progress is queued after it automatically. Say in your answer that it is ' +
        'queued to deploy after those tasks. Cancel with cancel_deploy_after.',
      inputSchema: {
        task_id: taskIdArg().optional(),
        project: z.string().optional(),
        code: z.string().optional().describe('The four-digit code from the phone, only as the user said it'),
        force: z.boolean().optional(),
        after: z.array(taskIdArg()).max(20).optional().describe('Deploy only once these tasks are Live in production (or merged, with after_criterion)'),
        after_criterion: z.enum(['after_in_feature', 'after_merged', 'after_live']).optional().describe('after_in_feature: wait only until their pull requests are merged into the feature branch. after_live (default): wait until the `after` tasks are Live in production. after_merged: wait only until their pull requests are merged into main; this task\'s branch is updated from main before it deploys.'),
        after_merged: z.array(taskIdArg()).max(20).optional().describe('Task ids that only need to be merged into main, not Live. Use together with `after` (those wait for Live) to choose per task; an id in both lists waits for Live.'),
      },
    },
    async ({ task_id, project, code, force, after, after_criterion, after_merged }) => {
      const found = await resolveTask(sc, task_id, project);
      if (typeof found === 'string') return text(found);
      try {
        return text(await sc.svc.deployToProd(found.id, code, force ?? false, 'mcp', after ?? [], after_criterion ?? 'after_live', after_merged ?? []));
      } catch (err) {
        return text(`Couldn't deploy it: ${(err as Error).message}`);
      }
    },
  );

  server.registerTool(
    'deploy_tasks_to_prod',
    {
      title: 'Approve several tasks to go live',
      description:
        'Deploy a list of tasks of ONE project to production with a single confirmation code, same rules as deploy_to_prod ' +
        '(call first WITHOUT a code; with enhanced security ON the code goes only to the phone, OFF it is in the reply and you read it out; ' +
        'call again with the code only once the user says it). The tasks join the prod batch, are merged one by one and production deploys once. ' +
        'Tasks that cannot deploy (failing or running checks, no open pull request, still being worked on) are left out and the reply says which and why. ' +
        'The code is bound to the eligible tasks and their commits; if the selection changes, a new code is needed.',
      inputSchema: {
        task_ids: z.array(taskIdArg()).min(1).max(50),
        code: z.string().optional().describe('The four-digit code from the phone, only as the user said it'),
        force: z.boolean().optional(),
      },
    },
    async ({ task_ids, code, force }) => {
      try {
        return text(await sc.svc.deployManyToProd(task_ids, code, force ?? false));
      } catch (err) {
        return text(`Couldn't deploy them: ${(err as Error).message}`);
      }
    },
  );

  server.registerTool(
    'cancel_send_after',
    {
      title: 'Cancel a follow-up that waits for other tasks',
      description: 'Cancels a follow-up stored with continue_task `after`. Nothing is sent and the task goes back to where it was.',
      inputSchema: { task_id: taskIdArg() },
    },
    async ({ task_id }) => {
      try {
        return text(await sc.svc.cancelSendAfter(task_id));
      } catch (err) {
        return text((err as Error).message);
      }
    },
  );

  server.registerTool(
    'cancel_deploy_after',
    {
      title: 'Cancel a go-live-after',
      description: "Cancel a task's \"deploy after\" (it was approved to go to production once other tasks are live). Nothing is deployed; the task is back where it was.",
      inputSchema: { task_id: taskIdArg().optional(), project: z.string().optional() },
    },
    async ({ task_id, project }) => {
      const found = await resolveTask(sc, task_id, project);
      if (typeof found === 'string') return text(found);
      try {
        return text(await sc.svc.cancelDeployAfter(found.id));
      } catch (err) {
        return text((err as Error).message);
      }
    },
  );

  server.registerTool(
    'approve_database_change',
    {
      title: 'Approve a database change',
      description:
        "Let a deploy that stopped for a database change go ahead. Production stops for any change to its " +
        'database; staging only for changes that lose data. Two steps, always: call it first WITHOUT a code; it ' +
        'answers with what the change does, in plain words, with the four-digit code. Per project there are two modes ' +
        '(list_projects shows which). Enhanced security OFF: the reply contains the code; read it out so the user can ' +
        'say it back. Enhanced security ON: the code is sent only to the user\'s phone through ntfy and the reply says ' +
        'so without any digits; ask them to read it out. Call again with the code only once they say it themselves. ' +
        'Never guess or invent one; it works once and expires in 5 minutes. If the code could not be sent, nothing ' +
        'was changed: tell the user. ' +
        'Without a project, it uses the only one that is waiting.',
      inputSchema: {
        project: z.string().optional(),
        environment: z.enum(['prod', 'staging']).optional().describe('Defaults to whichever is waiting, prod first'),
        code: z.string().optional().describe('The four-digit code from the phone, only as the user said it'),
      },
    },
    async ({ project, environment, code }) => {
      let waits = await sc.waits.open();
      if (project) {
        const p = await sc.projects.find(project);
        if (!p) return text(`I don't know a project called "${project}".`);
        waits = waits.filter((w) => w.projectId === p.id);
      }
      if (environment) waits = waits.filter((w) => w.env === environment);
      if (waits.length === 0) return text('Nothing is waiting for a database change.');
      const projectIds = [...new Set(waits.map((w) => w.projectId))];
      if (projectIds.length > 1) {
        const names = await Promise.all(projectIds.map(async (id) => (await sc.projects.get(id))?.name ?? `#${id}`));
        return text(`More than one project is waiting: ${names.join(', ')}. Which one?`);
      }
      const wait = waits.find((w) => w.env === 'prod') ?? waits[0]!;
      const p = (await sc.projects.get(wait.projectId))!;
      try {
        return text(await sc.svc.approveSchema(p, wait.env, code));
      } catch (err) {
        return text(`Couldn't approve it: ${(err as Error).message}`);
      }
    },
  );

  // --- Sketches: throwaway visual previews in the conversation, before any task (sketch.ts). ---
  const artifactsSchema = z
    .array(z.object({ name: z.string(), content_type: z.string().describe('image/png or model/gltf-binary'), base64: z.string() }))
    .optional()
    .describe('Rendered images or GLB files for this version, base64.');
  const artifactArgs = (a?: { name: string; content_type: string; base64: string }[]) =>
    (a ?? []).map((x) => ({ name: x.name, contentType: x.content_type, base64: x.base64 }));
  const SKETCH_GUIDE =
    'A sketch is not a task: no number, no run, branch or pull request, nothing deploys. Previews are always visual (a rendered page, PNG or GLB), never code. ' +
    'Use fake data and never secrets. If the change is mostly wiring across many files, needs a database or pipeline change or real data, suggest start_task instead, but still sketch if the owner insists. ' +
    'To look like the app, read only its design tokens (colours, fonts, spacing, corner radius) with read_file, from files like a tailwind config, theme or tokens file or the :root CSS variables; never read or copy component code, and never import app code. ' +
    'Do not ask the owner for permission to look at tokens, but do say which token file you used.';

  server.registerTool(
    'start_sketch',
    {
      title: 'Start a sketch',
      description:
        `Start a quick throwaway sketch of a change and store its first version. ${SKETCH_GUIDE} ` +
        'Kinds: cad (a standalone CadQuery script), ui (one self-contained HTML file, inline CSS/JS, no network), copy (the text itself; pass `before` with the current text when changing existing text to get a before / after view). ' +
        'Give the version\'s source. For cad, OpenPocket renders the script itself (four views and a 3D model) when no artifacts are given; for other kinds add rendered files as artifacts when you have them. Unkept sketches are deleted 3 days after the last activity.',
      inputSchema: {
        project: z.string(),
        kind: z.enum(SKETCH_KINDS),
        title: z.string(),
        brief: z.string().describe('What the owner asked for, in a sentence or two'),
        source: z.string().describe('The version\'s source: HTML, CadQuery script or markdown text'),
        before: z.string().optional().describe('copy only: the current text being changed, shown beside the new one (before / after)'),
        artifacts: artifactsSchema,
      },
    },
    async ({ project, kind, title, brief, source, before, artifacts }) => {
      const p = await sc.projects.find(project);
      if (!p) return text(`I don't know a project called "${project}".`);
      const r = await sc.sketches.start({ project: p.id, kind, title, brief, source, before, artifacts: artifactArgs(artifacts) });
      if (!r.ok) return text(r.message);
      const { sketch, version, link, advice } = r.value;
      return text(`Sketch ${sketch.id} started for ${p.name}: "${sketch.title}", version ${version}. Look at it: ${link}\nTo change it, call revise_sketch with sketch_id ${sketch.id}.${advice ? `\n${advice}` : ''}`);
    },
  );

  server.registerTool(
    'revise_sketch',
    {
      title: 'Revise a sketch',
      description:
        `Make the next version of a sketch from the owner's reaction (older versions stay, so "go back to the second one" works). Soft cap: ${VERSION_SOFT_CAP} versions per sketch; ` +
        'at the cap, ask the owner before going on and pass confirm_over_cap. A sketch is kept when the owner says anything meaning "keep this one"; ask if unclear.',
      inputSchema: {
        sketch_id: z.string(),
        instruction: z.string().describe('The owner\'s reaction, what to change'),
        source: z.string().describe('The new version\'s full source'),
        artifacts: artifactsSchema,
        confirm_over_cap: z.boolean().optional(),
      },
    },
    async ({ sketch_id, instruction, source, artifacts, confirm_over_cap }) => {
      const r = await sc.sketches.revise({ id: sketch_id, instruction, source, artifacts: artifactArgs(artifacts), confirmOverCap: confirm_over_cap });
      if (!r.ok) return text(r.message);
      return text(`Version ${r.value.version} of "${r.value.sketch.title}" is ready. Look at it: ${r.value.link}`);
    },
  );

  server.registerTool(
    'show_sketch',
    {
      title: 'Show a sketch',
      description: 'The link to look at a sketch version (the latest unless a version is given), with the list of versions.',
      inputSchema: { sketch_id: z.string(), version: z.number().int().optional() },
    },
    async ({ sketch_id, version }) => {
      const r = await sc.sketches.show(sketch_id, version);
      if (!r) return text(`There's no sketch ${sketch_id}.`);
      if (!r.version || !r.link) return text(`"${r.sketch.title}" has no version ${version ?? r.sketch.currentVersion}. Versions: ${r.versions.join(', ') || 'none'}.`);
      return text(
        `"${r.sketch.title}", version ${r.version.version} of ${r.versions.length}${r.sketch.state === 'kept' ? ' (kept)' : ''}. Look at it: ${r.link}\n` +
          `Asked for: ${r.version.instruction || r.sketch.brief}\nVersions: ${r.versions.join(', ')}`,
      );
    },
  );

  server.registerTool(
    'list_sketches',
    {
      title: 'List sketches',
      description: 'Open and kept sketches, optionally for one project.',
      inputSchema: { project: z.string().optional() },
    },
    async ({ project }) => {
      const p = project ? await sc.projects.find(project) : null;
      if (project && !p) return text(`I don't know a project called "${project}".`);
      const all = await sc.sketches.list(p?.id);
      if (!all.length) return text(`No sketches${p ? ` for ${p.name}` : ''}.`);
      const names = new Map((await sc.projects.list()).map((x) => [x.id, x.name]));
      return text(
        `${all.length} sketch${all.length === 1 ? '' : 'es'}.\n` +
          all.map((s) => `${s.id} ${names.get(s.projectId) ?? ''}: "${s.title}" [${s.kind}] version ${s.currentVersion}, ${s.state === 'kept' ? `kept (version ${s.keptVersion})` : 'open'}`).join('\n'),
      );
    },
  );

  server.registerTool(
    'keep_sketch',
    {
      title: 'Keep a sketch',
      description:
        'Save one version of a sketch as a draft: writes drafts/<id>-<slug>/ (source, files, SKETCH.md) on a drafts/* branch on GitHub. Nothing runs and nothing deploys; ' +
        'only that version is saved. Call it when the owner says anything that means "keep this one" (not exact words); if it is unclear which version or whether they mean it, ask first. ' +
        'The latest version unless a version is given. A kept draft that is never made real is deleted after 30 days, with a notice 3 days before.',
      inputSchema: { sketch_id: z.string(), version: z.number().int().optional() },
    },
    async ({ sketch_id, version }) => {
      const r = await sc.sketches.keep(sketch_id, version);
      if (!r.ok) return text(r.message);
      const { sketch, version: v, branch, files } = r.value;
      return text(`Kept version ${v} of "${sketch.title}" as a draft; nothing deploys.\nBranch ${branch}, folder ${branch}/ with ${files.join(', ')}.`);
    },
  );

  server.registerTool(
    'make_sketch_real',
    {
      title: 'Make sketches real',
      description:
        'Turn one or more sketches into ONE normal change task. Sketches that are not kept yet are kept first (their latest version). The task builds on the drafts branch, so the draft files are already in its tree; ' +
        'several sketches are combined on one branch and get one brief, written from their SKETCH.md files. Pass sketch_ids (all in one project) and optionally a brief with anything extra the owner said. ' +
        'From then on it is an ordinary task: checks, preview and the usual deploy approvals.',
      inputSchema: { sketch_ids: z.array(z.string()).min(1), brief: z.string().optional() },
    },
    async ({ sketch_ids, brief }) => {
      const r = await sc.sketches.makeReal(sketch_ids, brief ?? '');
      if (!r.ok) return text(r.message);
      const { task, sketches } = r.value;
      return text(`Started task ${task.ref} "${task.title}" from ${sketches.length === 1 ? 'the sketch' : `${sketches.length} sketches`}; it builds on the draft and nothing deploys without the usual approvals.`);
    },
  );

  server.registerTool(
    'discard_sketch',
    {
      title: 'Discard a sketch',
      description: 'Delete a sketch and all its versions and files. A sketch that became a task can\'t be discarded.',
      inputSchema: { sketch_id: z.string() },
    },
    async ({ sketch_id }) => {
      const r = await sc.sketches.discard(sketch_id);
      return text(r.ok ? `Discarded "${r.value.title}".` : r.message);
    },
  );

  return server;
}

// Stateless: a fresh server per request. Nothing is kept between calls, so
// Cloud Run can scale to zero and any instance can answer.
// What a voice assistant says for a task that needs the owner on a computer: the
// workspace and branch out loud, the rest pointed to on the task page.
function manualDetails(g: ManualGuide, commands: string[]): string {
  return [
    `Workspace: ${g.workspace.text}`,
    `Branch: ${g.branch.text}`,
    `Prerequisites: ${g.prerequisites.text}`,
    ...(commands.length ? [`Commands to run:\n${commands.join('\n')}`] : []),
    `How to tell it worked: ${g.verify}`,
  ].join('\n');
}

// Prompt first (it has everything), details after.
function manualSpeech(g: ManualGuide, commands: string[]): string {
  return [
    '',
    `${g.summary} This needs the user on a computer, not the coding session. Point to "Copy prompt" on the task page; the prompt is complete. When the step is done, call manual_step_done.`,
    `Prompt to paste into Claude Code:\n${g.prompt}`,
    '',
    `Details, only if needed:\n${manualDetails(g, commands)}`,
  ].join('\n');
}

export async function handleMcp(req: Request, res: Response, identity?: { userId: number }): Promise<void> {
  // The connector's secret in the path names the one user of single mode; a bearer token (OAuth,
  // OP T10) carries its user. Multi mode serves nothing without one of them.
  const userId = currentUserId(identity);
  if (userId === null) {
    res.status(401).json({ error: 'Sign in first' });
    return;
  }
  const server = build(scope(userId));
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  res.on('close', () => {
    void transport.close();
    void server.close();
  });
  await server.connect(transport);
  await transport.handleRequest(req, res, req.body);
}

async function progressSpeech(sc: Scope, task: import('./repos/tasks.js').Task): Promise<string | null> {
  const project = await sc.projects.get(task.projectId);
  const p = project ? await taskProgress(task, project).catch(() => null) : null;
  if (!p) return null;
  const said = p.indeterminate ? `${p.speech}${p.latest ? `, latest: ${p.latest}` : ''}` : p.speech;
  // A machine run: its live log is in OpenPocket, not on GitHub (OP #528).
  return p.machine ? `${said}. Live log: ${p.machine.logUrl}` : said;
}
