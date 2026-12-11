import { checkSingleModeOrg } from './orgs.js';
import { existsSync } from 'node:fs';
import path from 'node:path';
import express from 'express';
import { config } from './config.js';
import { safeEqual } from './crypto.js';
import { ensurePreviewDatabase, migrate, pool } from './db.js';
import { seedPreview } from './seed.js';
import { switchOwnProjectCode } from './codeswitch.js';
import { backfillAllRounds } from './repos/rounds.js';
import { backfillKinds } from './repos/kinds.js';
import { backfillAgentManual } from './service.js';
import { reconcilePreviewDbs } from './neonpreviewwire.js';
import { syncPreviewHostVariables } from './previewtasklinkwire.js';
import { checkHostOffline } from './fastmodewire.js';
import './sharedpreviewwire.js';
import { backfillRequests } from './repos/requests.js';
import { backfillFeatures } from './releaseengine.js';
import { reconcileBoard, reopenWronglyClosedFeatures, sweepStaleAndEmpty } from './boardcleanup.js';
import { realDeps as featureRealDeps } from './releasewire.js';
import { purgeOldEvents } from './repos/events.js';
import { purgeTaskFiles } from './repos/taskfiles.js';
import { handleMcp } from './mcp.js';
import { oauthRoutes, bearerUser, challenge } from './routes/oauth.js';
import { pgOAuthStore } from './oauthstore.js';
import { registerBuiltInProviders, githubApp } from './idp.js';
import { registerCopilot } from './copilotwire.js';
import { githubAuthRoutes } from './routes/githubauth.js';
import { githubFallbackRoutes, githubInstallRoutes, originOf } from './routes/githubinstall.js';
import { engineRoutes } from './routes/engine.js';
import { engineDeps } from './enginewire.js';
import { signupRoutes } from './routes/welcome.js';
import { landingRoutes } from './routes/landing.js';
import { guideRoutes } from './guides.js';
import { firstRunRoutes } from './routes/firstrun.js';
import { firstRunDeps } from './firstrunwire.js';
import { freshLoginEnabled, previewFreshRoutes } from './previewfresh.js';
import { accountRoutes } from './routes/account.js';
import { pgAccountStore } from './accountstore.js';
import { providerRevoke } from './accountwire.js';
import { DELETE_JOB, deleteDeps, enqueueDeletion, pgDeleteStore } from './accountdeletestore.js';
import { runAccountDeletion } from './accountdelete.js';
import { pgAppStore } from './githubappstore.js';
import { admin, sessionUserId } from './routes/admin.js';
import { runner } from './routes/runner.js';
import { agentDist } from './routes/agentdist.js';
import { hooks } from './routes/hooks.js';
import { githubHook } from './routes/githubhook.js';
import { sketchRoutes } from './routes/sketch.js';
import { listTasks } from './repos/tasks.js';
import { sweepContracts } from './contractwire.js';
import { sweepPublicUrl } from './publicurlwire.js';
import { startWebhookQueue } from './webhookqueuewire.js';
import { archiveClosedTasks, checkAwaiting, releaseMissedDependents, sweepManualDone, refresh, ensureTrainJobs, healProdLocks, checkProdInvariant, stopStuckRuns, checkStuck, checkUsageLimits, runAutopilot, commitQuietPlanAnswers, checkMachines, reconcileStaleChecks, reconcileRunFlags, retryTransientRuns, settleProdSweep } from './service.js';
import { sweepSketches } from './sketch.js';
import { reconcileFeatures, healFeatureMergedTasks } from './reconcilefeatures.js';
import { syncAllUntracked } from './untrackedwire.js';
import { SWEEP_EVERY_MS, runSteps, sweepOnce } from './sweep.js';
import { syncActionsRuns } from './actionsusage.js';
import { pgJobStore, registerHandler, runDueJobs } from './jobstore.js';
import { mcpBlocked, signupBlocked } from './userlimitsdb.js';
import { previewRouteRoutes } from './routes/previewroute.js';
import { checkWorkerUsage, rewriteStoredLinks } from './previewroutewire.js';
import { healthReport, markSweepDone, sendHealthAlert } from './healthwire.js';
import { currentUserId } from './scope.js';

const app = express();
app.set('trust proxy', true);
// GitHub's webhook needs the raw body for its signature, so it comes before the JSON parser.
app.use('/hooks/github', express.raw({ type: '*/*', limit: '5mb' }), githubHook);
app.use(express.json({ limit: '1mb' }));

app.get('/healthz', (_req, res) => {
  res.json({ ok: true });
});
// For an uptime check: 503 with the reasons when the instance is up but not doing its work (OP #727).
app.get('/healthz/deep', async (_req, res) => {
  const r = await healthReport();
  res.status(r.ok ? 200 : 503).json(r);
});
// Sign-up and GitHub sign-in: at most signupsPerHour attempts per address per hour (multi mode only).
app.use(['/signup', '/auth/github', '/account/signin'], async (req, res, next) => {
  try {
    const msg = await signupBlocked(req.ip ?? 'unknown');
    if (!msg) return next();
    res.status(429).setHeader('Retry-After', '3600').type('text/plain').send(msg);
  } catch (err) {
    next(err);
  }
});

registerBuiltInProviders();
app.use(oauthRoutes(pgOAuthStore));
const ghApp = config.mode === 'multi' ? githubApp() : null;
if (ghApp) registerCopilot();
// The GitHub App's Setup URL: on every instance, so an install return (or a relay to a preview) never 404s.
app.use(githubInstallRoutes({
  app: ghApp, store: pgAppStore, githubSignIn: !!ghApp, isPreview: config.isPreview, servicePrefix: config.servicePrefix, publicUrl: config.publicUrl,
  async login(userId) { return (await pool.query<{ login: string }>('SELECT login FROM users WHERE id = $1', [userId])).rows[0]?.login ?? null; },
}));
if (ghApp) {
  app.use(githubAuthRoutes({ app: ghApp, store: pgAppStore, oauth: pgOAuthStore }));
  const eng = engineDeps();
  if (eng) app.use(engineRoutes(eng));
  app.use(accountRoutes({ store: pgAccountStore, providerRevoke, del: pgDeleteStore, enqueueDeletion }));
} else {
  app.use(githubFallbackRoutes());
}
// The first-run journey: /signup here, /welcome is the web app's FirstRun screens on /api/firstrun.
if (config.mode === 'multi' || freshLoginEnabled(config.environment, config.mode)) {
  app.use(signupRoutes());
  const fr = firstRunDeps();
  if (fr) app.use('/api', firstRunRoutes(fr, originOf));
}
if (freshLoginEnabled(config.environment, config.mode)) app.use('/api', previewFreshRoutes());
app.use(previewRouteRoutes);
app.use(landingRoutes());
app.use(guideRoutes());
app.use('/api', admin);
app.use('/hooks', hooks);
app.use('/runner', runner);
app.use(agentDist);
app.use(sketchRoutes);

// The connector URL carries the secret in its path. Claude's custom
// connectors accept a plain URL, and this keeps the first version free of an
// OAuth server. Rotate MCP_SECRET to revoke.
// Multi mode has no path secret: only a bearer token from the OAuth flow gets in.
app.all('/mcp/:secret', async (req, res) => {
  if (config.mode !== 'single' || !safeEqual(req.params.secret ?? '', config.mcpSecret)) {
    res.status(404).end();
    return;
  }
  try {
    const userId = currentUserId();
    const blocked = userId === null ? null : await mcpBlocked(userId);
    if (blocked) {
      res.status(429).json({ error: blocked });
      return;
    }
    await handleMcp(req, res);
  } catch (err) {
    console.error('MCP error', err);
    if (!res.headersSent) res.status(500).json({ error: 'Internal error' });
  }
});

// The same endpoint for OAuth clients: Authorization: Bearer <access token>.
app.all('/mcp', async (req, res) => {
  const identity = await bearerUser(pgOAuthStore, req).catch(() => null);
  if (!identity) {
    challenge(req, res);
    return;
  }
  try {
    await handleMcp(req, res, identity);
  } catch (err) {
    console.error('MCP error', err);
    if (!res.headersSent) res.status(500).json({ error: 'Internal error' });
  }
});

// The built web app, served from the same origin so the session cookie works.
if (existsSync(config.webDist)) {
  // A signed-out visitor at the root goes to the landing page (LANDING_URL); /?login=1 is the sign-in screen (OP #502).
  app.get('/', (req, res, next) => {
    if (config.landingUrl && !('login' in req.query) && sessionUserId(req) === null) { res.redirect(302, config.landingUrl); return; }
    next();
  });
  app.use(express.static(config.webDist, { index: false, maxAge: '1h' }));
  app.get(/^\/(?!api|hooks|runner|agent[./]|mcp|sketch|authorize|oauth|auth|github|\.well-known).*/, (_req, res) => {
    res.setHeader('Cache-Control', 'no-cache');
    // Relative to its root: send refuses an absolute path with a dot-directory in it (a checkout under ~/.something).
    res.sendFile('index.html', { root: config.webDist });
  });
}

// A per-task preview has its own database, made and filled with sample data
// here; the other environments just migrate.
if (config.isPreview) await ensurePreviewDatabase();
await migrate();
await checkSingleModeOrg();
await backfillAllRounds().catch((err) => console.error('round backfill failed', err));
await backfillKinds().catch((err) => console.error('kind backfill failed', err));
await backfillAgentManual().catch((err) => console.error('manual backfill failed', err));
await backfillRequests().catch((err) => console.error('request backfill failed', err));
await switchOwnProjectCode().then((d) => d.length && console.log('Task code switched to OP')).catch((err) => console.error('task code switch failed', err));
await backfillFeatures(config.isPreview || process.env.OPENPOCKET_ENV !== 'production' ? null : await featureRealDeps()).catch((err: unknown) => console.error('feature backfill failed', err));
await reopenWronglyClosedFeatures().then((t) => { if (t.length) console.log('Reopened features closed with open tasks', JSON.stringify(t)); }).catch((err: unknown) => console.error('reopen features failed', err));
await reconcileBoard(config.isPreview || process.env.OPENPOCKET_ENV !== 'production' ? null : await featureRealDeps()).then((r) => { if (r.deletedFeatures.length || r.movedTasks.length) console.log('Board cleanup', JSON.stringify(r)); }).catch((err: unknown) => console.error('board cleanup failed', err));
if (config.isPreview) {
  const seeded = await seedPreview(pool, process.env.SEED_REV ?? 'dev');
  console.log(seeded ? 'Preview database seeded' : 'Preview database already seeded for this revision');
}
registerHandler(DELETE_JOB, async (p) => { await runAccountDeletion(Number(p.userId), deleteDeps); });
// Cleanup and refresh are periodic jobs: each run does its work and queues the next.
const periodic = (kind: string, everyMs: number, work: () => Promise<unknown>) => {
  registerHandler(kind, async () => {
    try { await work(); } finally { await pgJobStore.enqueue({ kind, runAt: Date.now() + everyMs, dedupeKey: `periodic:${kind}` }); }
  });
  // Only if none is queued: a restart must not push the next run back.
  return () => pool.query(
    "INSERT INTO jobs (kind, run_at, dedupe_key) VALUES ($1, now(), $2) ON CONFLICT (dedupe_key) WHERE dedupe_key IS NOT NULL AND status = 'pending' DO NOTHING",
    [kind, `periodic:${kind}`],
  );
};
// Run minutes of finished GitHub Actions runs, per repo (the Actions budget).
const startActionsSync = periodic('sync.actions', 30 * 60_000, () => syncActionsRuns());
// Progress events of tasks that finished long ago.
const startPurge = periodic('purge.events', 6 * 3600_000, async () => (await purgeOldEvents()) + (await purgeTaskFiles()));
// Keeps stored task stages in step with GitHub (previews have no GitHub).
const last = new Map<number, number>();
const startSweep = periodic('sweep.tasks', SWEEP_EVERY_MS, async () => {
  await runSteps([
    // First: the net for dependents that Live did not release must not wait behind the slow refresh below.
    ['missed releases', releaseMissedDependents],
    // OP #746: every wait (ready, merged, live) is judged right after, not behind the slow refresh of every task.
    ['awaiting', checkAwaiting],
    ['stale checks', reconcileStaleChecks],
    ['run flags', reconcileRunFlags],
    ['transient retries', retryTransientRuns],
    ['settle prod', settleProdSweep],
    ['tasks', () => sweepOnce({
      list: () => listTasks({ activeOnly: true, limit: 200 }),
      refresh,
      last,
      onError: (id, err) => console.error(`refresh of task ${id} failed`, err),
    })],
    ['stuck runs', stopStuckRuns],
    ['stuck safety net', checkStuck],
    ['public address', throttled(5 * 60_000, sweepPublicUrl)],
    ['project contracts', throttled(30 * 60_000, sweepContracts)],
    ['usage limits', checkUsageLimits],
    ['machines', checkMachines],
    ['preview host offline prompt', throttled(60_000, checkHostOffline)],
    ['preview host variable', throttled(60_000, syncPreviewHostVariables)],
    ['autopilot', runAutopilot],
    ['plan answers', commitQuietPlanAnswers],
    ['preview databases', throttled(10 * 60_000, reconcilePreviewDbs)],
    ['manual done', sweepManualDone],
    ['archive', archiveClosedTasks],
    ['prod lock', healProdLocks],
    ['features follow GitHub', throttled(60_000, reconcileFeatures)],
    ['stale tasks leave their feature, empty features are tidied', throttled(60_000, sweepStaleAndEmpty)],
    ['merged into a feature is not live', throttled(300_000, healFeatureMergedTasks)],
    ['prod train jobs', ensureTrainJobs],
    ['prod train invariant', checkProdInvariant],
    ['sketches', sweepSketches],
    ['untracked pull requests', throttled(2 * 60_000, syncAllUntracked)],
    ['health alerts', throttled(5 * 60_000, sendHealthAlert)],
    ['preview worker usage', throttled(30 * 60_000, () => checkWorkerUsage())],
  ], (name, err) => console.error(`sweep step ${name} failed`, err));
  markSweepDone();
});
await startPurge();
if (!config.isPreview) {
  await ensureTrainJobs().catch((err: unknown) => console.error('prod train jobs check failed', err));
  // OP #799: open tasks' stored run.app / vercel.app links move to the fixed address once (idempotent).
  await rewriteStoredLinks().catch((err: unknown) => console.error('preview link rewrite failed', err));
  await healFeatureMergedTasks().catch((err: unknown) => console.error('merged-into-feature correction at start failed', err));
  await reconcileFeatures().catch((err: unknown) => console.error('feature reconcile at start failed', err));
  // One-off cleanup of existing closed tasks, then kept up by the sweep job.
  await archiveClosedTasks().catch((err) => console.error('closed-task cleanup failed', err));
  await startSweep();
  startWebhookQueue();
  await startActionsSync();
}
// Until the old server is retired the Node server drives the runner itself; the cron
// endpoint (POST /hooks/jobs) and webhook pokes call the same function.
setInterval(() => void runDueJobs().catch((err) => console.error('job runner failed', err)), 1000).unref();
app.listen(config.port, () => {
  console.log(`OpenPocket listening on :${config.port}`);
});

// Runs f at most once per interval (the sweep itself is much more frequent).
function throttled<T>(everyMs: number, f: () => Promise<T>): () => Promise<T | undefined> {
  let last = 0;
  return async () => {
    if (Date.now() - last < everyMs) return undefined;
    last = Date.now();
    return f();
  };
}
