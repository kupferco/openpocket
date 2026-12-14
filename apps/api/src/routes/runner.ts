// The agent protocol (OP #504, plan #480 part 1). A machine's agent connects OUT to these endpoints; nothing is pushed to it.
//   POST /runner/register          pairing code -> credential (single use, 15 minutes)
//   POST /runner/heartbeat         every ~15 s: version, load, the jobs it runs, boot id, uptime; answers with settings and jobs to stop
//   GET  /runner/next              long poll (25 s) for one leased job
//   POST /runner/jobs/:id/renew    keep the lease; says whether commits were pushed
//   POST /runner/jobs/:id/progress same payload as /hooks/progress (repo and task are filled in from the job)
//   POST /runner/jobs/:id/result   same payload as /hooks/run
//   POST /runner/jobs/:id/log      { text, phase? }: the next part of the run log (OP #528), shown live on the task
//   GET  /runner/install.sh, /runner/agent.mjs   public: the one-line install and the agent (one file)
//   GET  /runner/sync-script       the shared sync-with-main script (syncscript.ts), the same one the workflow runs
// Progress and result are handed to the existing hook handlers, so a run on a machine ends exactly like one on GitHub.
import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { config } from '../config.js';
import { advertisedUrl } from '../publicurl.js';
import { authAgent, finishJob, heartbeat, leaseJob, ownJob, redeemPairing, renewLease, type AgentIdentity } from '../machines.js';
import { hooks } from './hooks.js';
import { appendLog, isPhase, runLogUrl, setOutcome, setPhase } from '../machinerun.js';
import { diagnoseMachineRun, handleLostJobs, machineRunStarted, previewReady } from '../service.js';
import { readFileSync } from 'node:fs';
import { SYNC_SCRIPT } from '../syncscript.js';
import { installScript } from '../installscript.js';
import { syncMachineRoutes } from '../previewroutewire.js';
import { ensureMachineIngress, ensureTunnel } from '../tunnels.js';
import { recordSessionReport } from '../featuresessionwire.js';
import { syncHostPreviews } from '../previewtasklinkwire.js';

export const runner = Router();

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const attempts = new Map<string, { n: number; at: number }>();

runner.post('/register', async (req, res) => {
  // A guessable code is limited: 10 tries a minute per address.
  const key = req.ip ?? 'x';
  const a = attempts.get(key);
  const fresh = !a || Date.now() - a.at > 60_000;
  const n = fresh ? 1 : a.n + 1;
  attempts.set(key, { n, at: fresh ? Date.now() : a.at });
  if (n > 10) return void res.status(429).json({ error: 'Too many tries. Wait a minute.' });
  const code = z.string().min(6).max(40).safeParse((req.body as { code?: unknown })?.code);
  const out = code.success ? await redeemPairing(code.data) : null;
  if (!out) return void res.status(400).json({ error: 'That pairing code is wrong, used or out of time. Make a new one on the Machines page.' });
  res.json({ credential: out.credential, machineId: out.machineId, name: out.name });
});

// Public on purpose: the install command runs before the machine has a credential. The pairing code is the secret.
runner.get('/install.sh', (_req, res) => { res.type('text/x-shellscript').send(installScript(config.publicUrl || `${_req.protocol}://${_req.get('host')}`)); });
runner.get('/agent.mjs', (_req, res) => {
  try { res.type('text/javascript').send(readFileSync(new URL('../../../agent/openpocket-agent.mjs', import.meta.url), 'utf8')); } catch { res.status(404).json({ error: 'The agent file is not part of this build.' }); }
});

async function agentOnly(req: Request, res: Response, next: NextFunction): Promise<void> {
  if (config.isPreview || config.environment !== 'production') return void res.status(403).json({ error: 'Machines are not reachable from a test copy of OpenPocket.' });
  const m = /^Bearer (.+)$/.exec(req.headers.authorization ?? '');
  const agent = m ? await authAgent(m[1]!) : null;
  if (!agent) return void res.status(401).json({ error: 'Bad machine credential' });
  res.locals.agent = agent;
  next();
}
runner.use(agentOnly);
const A = (res: Response): AgentIdentity => res.locals.agent as AgentIdentity;

const beat = z.object({
  wantTunnel: z.boolean().optional(), version: z.string().max(40).optional(), authMode: z.enum(['subscription', 'api_key']).optional(), load: z.record(z.string(), z.unknown()).optional(),
  // OP #532: what the agent runs now, its start id and uptime; jobs leased here that it doesn't run are released.
  previewOpens: z.array(z.object({ at: z.number(), user: z.number().int().nullable(), projectId: z.number().int(), task: z.number().int().nullable() })).max(200).optional(),
  previewKey: z.string().max(200).optional(), previewDigests: z.record(z.string(), z.string().max(100)).optional(),
  jobs: z.array(z.number().int().positive()).max(64).optional(), bootId: z.string().max(80).optional(), uptime: z.number().nonnegative().optional(),
});
runner.post('/heartbeat', async (req, res) => {
  const b = beat.safeParse(req.body ?? {});
  if (!b.success) return void res.status(400).json({ error: 'Bad heartbeat' });
  const a = A(res);
  const { wantTunnel, ...info } = b.data;
  const { released, ...hb } = await heartbeat(a.machineId, info);
  // Jobs the machine no longer runs (it restarted, or left them out twice): moved on, paused or Stuck straight away.
  // Not awaited: moving a run to GitHub must not hold up the machine's heartbeat.
  if (released.length) void handleLostJobs(released).catch((err: Error) => console.error(`released jobs of machine ${a.machineId}`, err.message));
  // A named tunnel (stable hostname) when Cloudflare is configured here; otherwise the agent makes a quick one. Never fails the heartbeat.
  const tunnel = wantTunnel && hb.settings.allowApp ? await ensureTunnel(a.machineId).catch((err: Error) => { console.error(`tunnel for machine ${a.machineId}`, err.message); return null; }) : null;
  // OP #552: the fixed addresses of the projects this host serves (wildcard ingress once, a DNS name per address). Throttled by content.
  if (tunnel && hb.previews?.routes) void syncRoutes(a.machineId, hb.previews.routes.projects).catch((err: Error) => console.error(`preview routes for machine ${a.machineId}`, err.message));
  // OP #553: versions that are warm now get the host's link and Ready; not awaited, never fails the heartbeat.
  if (hb.previews) void syncHostPreviews(a.machineId, previewReady).catch((err: Error) => console.error(`host previews of machine ${a.machineId}`, err.message));
  // OP #726: the address OpenPocket answers on now; agents paired against an older one follow it.
  res.json({ disabled: a.disabled, ...hb, tunnel, serverUrl: advertisedUrl(config.publicUrl, config.environment, config.isPreview) });
});

// OP #799: the machine's versions are route rows (`preview_routes`, provider machine); no DNS name or ingress per address.
const routesDone = new Map<number, string>();
async function syncRoutes(machineId: number, projects: { projectId: number; label: string; versions: { number: number; title?: string }[] }[]): Promise<void> {
  const sig = JSON.stringify(projects.map((p) => [p.projectId, p.label, p.versions.map((v) => v.number)]));
  if (routesDone.get(machineId) === sig) return;
  if (!(await ensureMachineIngress(machineId))) return;
  await syncMachineRoutes(machineId, projects);
  routesDone.set(machineId, sig);
}

runner.get('/sync-script', (_req, res) => { res.type('text/x-shellscript').send(SYNC_SCRIPT); });

runner.get('/next', async (req, res) => {
  let gone = false;
  req.on('close', () => { gone = true; });
  const until = Date.now() + 25_000;
  while (!gone && Date.now() < until) {
    // OP #771: a database hiccup (a dropped connection on a long poll) is not the agent's problem: log it, answer "nothing yet" and let it ask again.
    const job = await leaseJob(A(res)).catch((err: Error) => { console.error(`runner /next of machine ${A(res).machineId}:`, err.message); return 'error' as const; });
    if (job === 'error') return void (gone ? undefined : res.status(204).end());
    if (job) {
      // The task shows as running on this machine straight away, not only when the session reports its first step.
      const ids = Array.isArray(job.payload.requestIds) ? (job.payload.requestIds as unknown[]).filter((x): x is number => Number.isInteger(x)) : [];
      await machineRunStarted(job.taskId, job.id, A(res).name, ids).catch((err: Error) => console.error(`machine run start of task ${job.taskId}`, err.message));
      return void res.json({ job });
    }
    await sleep(2000);
  }
  if (!gone) res.status(204).end();
});

async function jobOf(req: Request, res: Response): Promise<{ id: number; taskId: number; repo: string; branch: string; cancel: boolean; status: string } | null> {
  const job = await ownJob(A(res).machineId, Number(req.params.id));
  if (!job) { res.status(404).json({ error: 'No such job for this machine' }); return null; }
  return job;
}

runner.post('/jobs/:id/renew', async (req, res) => {
  const job = await jobOf(req, res);
  if (!job) return;
  const r = await renewLease(A(res).machineId, job.id, (req.body as { pushed?: unknown })?.pushed === true);
  if (!r.ok) return void res.status(409).json({ error: 'The lease is gone' });
  res.json({ cancel: r.cancel });
});

// Hands the body to the hook handler of the same name, with the repo and task taken from the job, never from the agent.
function viaHook(path: '/progress' | '/run' | '/preview') {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const job = await jobOf(req, res);
    if (!job) return;
    // A released job (OP #532) has moved on or been paused: a late report from it must not land on the task.
    if (job.status === 'lost') return void res.status(409).json({ error: 'This job was released: the machine was no longer running it.' });
    const body = (req.body ?? {}) as Record<string, unknown>;
    // The run link of a machine run is its live log on this OpenPocket.
    req.body = { ...body, repo: job.repo, taskId: job.taskId, ...(path === '/run' ? { branch: job.branch, runUrl: runLogUrl(job.taskId, job.id) } : {}) };
    req.headers.authorization = `Bearer ${config.hookSecret}`;
    if (path === '/preview') req.body = { url: body.url, repo: job.repo, branch: job.branch };
    if (path === '/run') {
      // OP #721: the feature's session id and context size, for the next task of the feature on this machine.
      if (body.session) await recordSessionReport(job.id, job.taskId, A(res).machineId, body.session);
      const outcome = typeof body.outcome === 'string' ? body.outcome : 'failure';
      await setOutcome(job.id, outcome).catch(() => null);
      res.on('finish', () => {
        if (res.statusCode >= 400) return;
        void finishJob(job.id, 'done')
          // A failed run says why from its own log, as a GitHub run does from its job log.
          .then(() => (outcome !== 'success' && outcome !== 'cancelled' ? diagnoseMachineRun(job.taskId) : false))
          .catch((err: Error) => console.error(`machine run end of task ${job.taskId}`, err.message));
      });
    }
    if (path === '/progress' && body.kind === 'stop') await setPhase(job.id, 'done').catch(() => null);
    req.url = path;
    hooks(req, res, next);
  };
}
runner.post('/jobs/:id/progress', viaHook('/progress'));
const logBody = z.object({ text: z.string().max(300_000).default(''), phase: z.string().max(20).optional() });
runner.post('/jobs/:id/log', async (req, res) => {
  const job = await jobOf(req, res);
  if (!job) return;
  const b = logBody.safeParse(req.body ?? {});
  if (!b.success) return void res.status(400).json({ error: 'Expected { text, phase? }' });
  const phase = isPhase(b.data.phase) ? b.data.phase : null;
  if (b.data.text) await appendLog(job.id, b.data.text, phase);
  else if (phase) await setPhase(job.id, phase);
  res.json({ ok: true, cancel: job.cancel });
});
runner.post('/jobs/:id/result', viaHook('/run'));
// The machine built and uploaded the shareable preview itself (OP #513): same payload as /hooks/preview, only { url }.
runner.post('/jobs/:id/preview', viaHook('/preview'));
