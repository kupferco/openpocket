import express, { Router, type Request, type Response, type NextFunction } from 'express';
import { z } from 'zod';
import { config } from '../config.js';
import { safeEqual } from '../crypto.js';
import { forRepo } from '../scope.js';
import { redact, tail } from '../redact.js';
import { runDueJobs } from '../jobstore.js';
import { MAX_SHOTS, cleanShots, shotObject, validShotName } from '../shots.js';
import { putShot, shotsEnabled } from '../shotstore.js';
import { record } from '../eventwire.js';
import { parseUsage } from '../usage.js';
import { nightlyBody, nightlyBodyText, nightlySummary } from '../nightly.js';
import { announce } from '../activity.js';
import { previewAddressOf } from '../previewroutewire.js';
import { cleanPaths, MAX_FILES_PER_TASK } from '../filetrack.js';
import { refreshProjectOverlaps } from '../filetrackwire.js';

// Called from app repos' workflows with the OPENPOCKET_HOOK_SECRET that
// onboarding put in their secrets.

const repoField = z.string().regex(/^[\w.-]+\/[\w.-]+$/);

function requireSecret(req: Request, res: Response, next: NextFunction): void {
  if (safeEqual(req.headers.authorization ?? '', `Bearer ${config.hookSecret}`)) return next();
  res.status(401).json({ error: 'Bad secret' });
}

export const hooks = Router();
hooks.use(requireSecret);

// Cron-style trigger for the durable job runner (jobs.ts). Same secret as the other hooks.
hooks.post('/jobs', async (_req, res) => {
  try {
    res.json({ ran: await runDueJobs() });
  } catch (err) {
    console.error('job runner failed', err);
    res.status(500).json({ error: 'Job runner failed' });
  }
});

// The OpenPocket workflow's last step: the coding run has finished.
const runBody = z.object({
  repo: repoField,
  branch: z.string().min(1),
  taskId: z.number().int(),
  outcome: z.string(),
  pushed: z.boolean(),
  // Sent by workflows from after the OPENPOCKET_PUSH_TOKEN change.
  pushError: z.string().max(20000).default(''),
  runUrl: z.string().url(),
  summary: z.string().max(60000).default(''),
  // The session's final message, sent by workflows from after the final-answer change.
  finalAnswer: z.string().max(60000).default(''),
  // The sync-with-main step before Ready (current, synced, resolved or failed; empty when it did not run).
  syncStatus: z.string().max(20).default(''),
  syncNote: z.string().max(1000).default(''),
  syncRisky: z.boolean().default(false),
  // The focused AI resolution (part 3): used, the resolved hunks as a diff, tokens spent, round on the branch.
  aiResolved: z.boolean().default(false),
  aiHunks: z.string().max(20000).default(''),
  aiTokens: z.number().int().min(0).default(0),
  aiRound: z.number().int().min(0).default(0),
  syncFiles: z.array(z.string().max(300)).max(100).default([]),
  // What each session reported (usage.ts). Kept loose: bad entries are dropped, never a 400.
  usage: z.unknown().optional(),
  // The coding agent that did the round (OP #535), its model, and why Claude took over from Grok (empty when it did not).
  // What the tests of this run cost (OP #638): seconds, tests selected, tests in the suite.
  testSeconds: z.number().int().min(0).max(86400).optional(),
  testsSelected: z.number().int().min(0).max(100000).optional(),
  testsTotal: z.number().int().min(0).max(100000).optional(),
  coder: z.string().max(20).optional(),
  coderModel: z.string().max(100).optional(),
  coderFallback: z.string().max(1000).optional(),
});

hooks.post('/run', async (req, res) => {
  const parsed = runBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Bad report' });
    return;
  }
  const r = parsed.data;
  const [owner, name] = r.repo.split('/') as [string, string];
  // The repo names the user it belongs to; the task must be that user's.
  const ctx = await forRepo(owner, name);
  const task = ctx ? await ctx.scope.tasks.get(r.taskId) : null;
  const project = task ? ctx!.project : null;
  // The task must belong to the repo that reports it, on the same branch.
  if (!task || !project || task.projectId !== project.id || task.branch !== r.branch) {
    res.status(404).json({ error: 'No such task for this repo' });
    return;
  }
  try {
    await record({ type: 'agent.finished', source: 'workflow-callback', at: new Date().toISOString(), repo: { owner, name }, taskId: task.id, branch: task.branch, report: { ...r, usage: parseUsage(r.usage) } });
    res.json({ ok: true });
  } catch (err) {
    console.error('runFinished failed', err);
    res.status(500).json({ error: (err as Error).message });
  }
});

// A repo's preview workflow: the preview for a branch is live.
// sha (OP #534, optional): the commit the preview was built from, so a preview task is Ready only on its latest commit.
const previewBody = z.object({ repo: repoField, branch: z.string().min(1), url: z.string().url(), sha: z.preprocess((v) => (v === null || v === '' ? undefined : v), z.string().regex(/^[0-9a-f]{7,40}$/i).optional()) });

// OP #799: the fixed address of a task's preview, asked by the preview workflow before it deploys (the service gets it as PUBLIC_URL).
// Empty without the preview domain; the workflow then keeps the service's own address.
hooks.get('/preview-address', async (req, res) => {
  const repo = typeof req.query.repo === 'string' ? req.query.repo : '';
  const id = Number(req.query.task);
  const [owner, name] = repo.split('/');
  const ctx = owner && name ? await forRepo(owner, name) : null;
  const url = ctx && Number.isInteger(id) ? await previewAddressOf(ctx.project.id, id).catch(() => null) : null;
  res.json({ url });
});

hooks.post('/preview', async (req, res) => {
  const parsed = previewBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Expected { repo, branch, url, sha? }' });
    return;
  }
  const [owner, name] = parsed.data.repo.split('/') as [string, string];
  const ctx = await forRepo(owner, name);
  const task = ctx ? await ctx.scope.tasks.findByBranch(owner, name, parsed.data.branch) : null;
  if (!ctx || !task) {
    // A branch the owner pushed directly, not an OpenPocket task; keep the link for a taskless PR's Quick preview.
    if (ctx) await ctx.scope.untracked.keepPreview(ctx.project.id, parsed.data.branch, parsed.data.url).catch(() => false);
    res.json({ ok: true, task: null });
    return;
  }
  // Reply first, then run the handler (it reads GitHub and the database several times; a cold instance
  // could pass the workflow step's timeout). The event is stored by `record` before the handler runs.
  res.json({ ok: true, task: task.id, queued: true });
  void record({ type: 'preview.ready', source: 'workflow-callback', at: new Date().toISOString(), repo: { owner, name }, taskId: task.id, branch: parsed.data.branch, url: parsed.data.url, ...(parsed.data.sha ? { sha: parsed.data.sha } : {}) })
    .catch((err: Error) => console.error(`preview.ready of task ${task.id} failed`, err.message));
});

// An app's deploy pipeline, at the end of every staging or prod deploy:
// deployed, failed, or stopped for a database change that needs approval.
// Workflows built with jq often send null for what they have nothing to say
// about (plan, manual), so null counts as missing.
const orMissing = <T extends z.ZodTypeAny>(t: T) => z.preprocess((v) => (v === null ? undefined : v), t);

const clipped = (n: number) => orMissing(z.string().transform((v) => v.slice(0, n)));

// Text a sender may give as one string or as an array of strings (one per
// line or step). Arrays are joined with newlines. Anything else is a 400 that
// names the field.
const textOrLines = (n: number) =>
  orMissing(
    z.union([z.string(), z.array(z.string())], { errorMap: () => ({ message: 'Expected string or array of strings' }) })
      .transform((v) => (Array.isArray(v) ? v.map((l) => l.trim()).filter(Boolean).join('\n') : v).slice(0, n)),
  );
// A list that may arrive as one string (a single item) or an array.
const listOf = (n: number, max: number) =>
  orMissing(
    z.union([z.string(), z.array(z.string())], { errorMap: () => ({ message: 'Expected string or array of strings' }) })
      .transform((v) => (Array.isArray(v) ? v : [v]).map((c) => c.trim().slice(0, n)).filter(Boolean).slice(0, max)),
  );

export const deployBody = z.object({
  repo: repoField,
  env: z.string().min(1),
  sha: z.string().regex(/^[0-9a-f]{7,40}$/),
  // needs_manual: the deploy stopped on a step only the owner can do (send `manual` with it).
  outcome: z.enum(['deployed', 'waiting_schema', 'failed', 'needs_manual']),
  branch: orMissing(z.string().max(250).optional()),
  plan: orMissing(z.string().max(200000).default('')),
  planHash: orMissing(z.string().max(128).default('')),
  runUrl: z.string().url(),
  // A failure only the owner can fix (permission denied, a secret only he can
  // set). Either say so here, or send the log tail with a ::openpocket-manual:: line.
  manual: orMissing(z
    .object({
      // Too long is cut, not rejected: a report about a failure must get through.
      // Text fields take a string or an array of strings (joined by lines).
      reason: textOrLines(500).default(''),
      action: textOrLines(1000).default(''),
      commands: listOf(500, 20).default([]),
      prerequisites: listOf(300, 10).default([]),
      verify: textOrLines(500).default(''),
    })
    .optional()),
  log: orMissing(z.string().max(200000).default('')),
});

// "outcome: Invalid enum value…": the bad fields by name, so the sender can fix them.
export const badFields = (err: z.ZodError): string =>
  err.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).slice(0, 5).join('; ');

hooks.post('/deploy', async (req, res) => {
  const parsed = deployBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: `Bad report: ${badFields(parsed.error)}` });
    return;
  }
  const [owner, name] = parsed.data.repo.split('/') as [string, string];
  const ctx = await forRepo(owner, name);
  if (!ctx) {
    res.json({ ok: true, project: null });
    return;
  }
  try {
    const d = parsed.data;
    await record({ type: 'deploy.reported', source: 'workflow-callback', at: new Date().toISOString(), repo: { owner, name }, branch: d.branch, sha: d.sha, report: d });
    res.json({ ok: true });
  } catch (err) {
    console.error('deployReported failed', err);
    res.status(500).json({ error: (err as Error).message });
  }
});

// OP #637: the full test run on main (nightly, per deploy or per feature, the project's choice) reports a failure.
// One notification through `announce` with the failing test names; a pass says nothing.
hooks.post('/nightly', async (req, res) => {
  const parsed = nightlyBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: `Bad report: ${badFields(parsed.error)}` });
    return;
  }
  const d = parsed.data;
  const [owner, name] = d.repo.split('/') as [string, string];
  const ctx = await forRepo(owner, name);
  if (!ctx || d.outcome === 'passed') {
    res.json({ ok: true, notified: false });
    return;
  }
  try {
    await announce({
      projectId: ctx.project.id, kind: 'failed', status: 'Full tests failed', title: `${ctx.project.name}: full tests failed`,
      summary: nightlySummary(d), action: 'Open the run to see which tests.', body: nightlyBodyText(d), link: d.runUrl || null,
    }, true);
    res.json({ ok: true, notified: true });
  } catch (err) {
    console.error('nightly report failed', err);
    res.status(500).json({ error: (err as Error).message });
  }
});

// A step the coding session reports about itself, from Claude Code hooks in
// the workflow. Stored for task_status and the web feed; never pushed to
// anyone. Redacted here whatever the sender did.
const progressBody = z.object({
  repo: repoField,
  taskId: z.number().int(),
  runId: z.string().max(40).default(''),
  at: z.string().datetime({ offset: true }).optional(),
  kind: z.enum(['start', 'tool', 'stop']),
  tool: z.string().max(80).default(''),
  description: z.string().max(20000).default(''),
  success: z.boolean().default(true),
  output: z.string().max(200000).default(''),
});

hooks.post('/progress', async (req, res) => {
  const parsed = progressBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Bad event' });
    return;
  }
  const e = parsed.data;
  const [owner, name] = e.repo.split('/') as [string, string];
  const ctx = await forRepo(owner, name);
  const task = ctx ? await ctx.scope.tasks.get(e.taskId) : null;
  const project = task ? ctx!.project : null;
  if (!task || !project || task.projectId !== project.id) {
    res.status(404).json({ error: 'No such task for this repo' });
    return;
  }
  try {
    // A clock far from ours is the runner's problem; keep ours then.
    const sent = e.at ? new Date(e.at) : new Date();
    const at = Math.abs(sent.getTime() - Date.now()) < 3600_000 ? sent : new Date();
    await ctx!.scope.events.add({
      taskId: task.id,
      runId: e.runId,
      at: at.toISOString(),
      kind: e.kind,
      tool: e.tool,
      description: tail(redact(e.description), 300),
      success: e.success,
      output: tail(redact(e.output), 2048),
    });
    res.json({ ok: true });
  } catch (err) {
    console.error('addEvent failed', err);
    res.status(500).json({ error: 'Could not store the event' });
  }
});

// Files a coding session plans to touch (source "declared": the start of a run, and again when it needs another one)
// or really edits (source "edit": the edit hook). Repo-relative paths only, never contents. Information, not a lock:
// the answer is always quick and nothing here stops or orders a task (live file tracking, filetrack.ts).
const filesBody = z.object({
  repo: repoField,
  taskId: z.number().int(),
  files: z.array(z.string().max(1000)).max(2000),
  mode: z.enum(['set', 'add']).default('add'),
  source: z.enum(['declared', 'edit']).default('declared'),
  reason: z.string().max(500).optional(),
});

hooks.post('/files', async (req, res) => {
  const parsed = filesBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: `Bad report: ${badFields(parsed.error)}` });
    return;
  }
  const b = parsed.data;
  const [owner, name] = b.repo.split('/') as [string, string];
  const ctx = await forRepo(owner, name);
  const task = ctx ? await ctx.scope.tasks.get(b.taskId) : null;
  if (!ctx || !task || task.projectId !== ctx.project.id) {
    res.status(404).json({ error: 'No such task for this repo' });
    return;
  }
  try {
    const clean = cleanPaths(b.files);
    const r = await ctx.scope.files.report(task.id, clean.paths, b.mode, b.source);
    if (r.added.length || b.mode === 'set') await refreshProjectOverlaps(ctx.project.id).catch((err) => console.warn('overlap refresh failed', err));
    res.json({ ok: true, added: r.added.length, ignored: clean.ignored.length, rejected: clean.rejected, truncated: r.truncated || clean.truncated, max: MAX_FILES_PER_TASK });
  } catch (err) {
    console.error('file report failed', err);
    res.status(500).json({ error: 'Could not store the files' });
  }
});

// A screenshot of a changed screen, one PNG per request (raw body), stored in the bucket.
// ?repo=owner/name&taskId=n&name=<page>-<state>-<viewport>-<theme>.png
hooks.post('/screenshots', express.raw({ type: 'image/png', limit: '2mb' }), async (req, res) => {
  const repo = String(req.query.repo ?? '');
  const name = String(req.query.name ?? '');
  const taskId = Number(req.query.taskId);
  if (!repoField.safeParse(repo).success || !Number.isInteger(taskId) || !validShotName(name)) {
    res.status(400).json({ error: 'Expected ?repo=owner/name&taskId=n&name=<page>-<viewport>-<theme>.png' });
    return;
  }
  const body = req.body as Buffer | undefined;
  if (!Buffer.isBuffer(body) || body.length < 8 || body.subarray(1, 4).toString() !== 'PNG') {
    res.status(400).json({ error: 'The body must be a PNG (Content-Type: image/png)' });
    return;
  }
  if (!shotsEnabled()) {
    res.status(503).json({ error: 'Screenshots are not set up here (no SCREENSHOT_BUCKET)' });
    return;
  }
  const [owner, rn] = repo.split('/') as [string, string];
  const ctx = await forRepo(owner, rn);
  const task = ctx ? await ctx.scope.tasks.get(taskId) : null;
  const project = task ? ctx!.project : null;
  if (!task || !project || task.projectId !== project.id) {
    res.status(404).json({ error: 'No such task for this repo' });
    return;
  }
  try {
    const have = [...task.shots.map((s) => s.name)];
    if (!have.includes(name) && cleanShots([...have, name]).length === have.length) {
      res.status(400).json({ error: `At most ${MAX_SHOTS} screenshots per task` });
      return;
    }
    await putShot(shotObject(taskId, name), body);
    await ctx!.scope.tasks.update(taskId, { shotNames: cleanShots([...have, name]), linkRev: String(Date.now()) });
    res.json({ ok: true });
  } catch (err) {
    console.error('screenshot upload failed', err);
    res.status(500).json({ error: (err as Error).message });
  }
});
