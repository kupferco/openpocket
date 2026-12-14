import { afterWord } from '../deployafter.js';
import { RUN_ON_GITHUB_ACTION } from '../taskrules.js';
import { principalFor } from '../orgs.js';
import { profileKeyRoutes } from './profilekey.js';
import { memoryStatus, startMemoryRefresh } from '../projectmemorywire.js';
import { measureLines } from '../filemeasure.js';
import { taskExtras } from '../taskextras.js';
import { attachWaits } from '../waits.js';
import { runLiveDoctor } from '../doctorwire.js';
import { getPrefs, setPrefs } from '../notifyprefs.js';
import { cleanComment } from '../comments.js';
import { Router, type NextFunction, type Request, type Response } from 'express';
import { LEGACY_COOKIE } from '../legacy.js';
import { Refused } from '../orgapi.js';
import { z } from 'zod';
import { config } from '../config.js';
import { safeEqual, sign } from '../crypto.js';
import { frame, subscribe } from '../hub.js';
import { formatTitle } from '../notify.js';
import { onboard } from '../onboard.js';
import { storeContract, contractReport, resyncContract } from '../contractwire.js';
import { autopilotWarnings, normalizeAutopilot, CATEGORIES, OWNER_AUTOPILOT, DEFAULT_AUTOPILOT } from '../autopilot.js';
import { detectPipeline } from '../pipeline.js';
import { taskProgress } from '../taskprogress.js';
import { machineRunsOfTask, readLog } from '../machinerun.js';
import * as github from '../github.js';
import { PAT_PERMISSIONS, patCreationUrl } from '../modeguard.js';
import { NEON_KEYS_URL } from '../neonconnect.js';
import { ApiError } from '../spikehttp.js';
import { getShot, shotsEnabled } from '../shotstore.js';
import { shotObject, validShotName } from '../shots.js';
import { mediaType } from '../media.js';
import { taskDetails } from '../details.js';
import { SETTING_DEFS } from '../settings.js';
import { pushStagingSync, readStagingStatus, syncStagingNow } from '../stagingsync.js';
import { sketchCards } from '../sketchboard.js';
import { sendBackText } from '../sendback.js';
import { reconcileOnOpen } from '../reconcileopen.js';
import { NotFound, currentUserId, scope, type Scope } from '../scope.js';
import type { BulkOutcome } from '../service.js';
import { unpackSession } from '../githubapp.js';
import { freshLoginEnabled } from '../previewfresh.js';
import { passwordLoginOpen } from '../passwordlogin.js';
import { SESSION_COOKIE, clearCookie, cookie as ghCookie } from './githubauth.js';
import { revokeAllTokens } from '../account.js';
import { pgAccountStore } from '../accountstore.js';
import { providerRevoke } from '../accountwire.js';

// One user, so the session is a signed cookie with an expiry and nothing in
// the database. Changing ADMIN_PASSWORD doesn't sign anyone out; rotating
// ENCRYPTION_KEY does.

const COOKIE = 'openpocket_session';
const WEEK = 7 * 24 * 3600 * 1000;

function readCookie(req: Request): string | undefined {
  const raw = req.headers.cookie ?? '';
  for (const part of raw.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === COOKIE || k === LEGACY_COOKIE) return decodeURIComponent(v.join('='));
  }
  return undefined;
}

function signedIn(req: Request): boolean {
  const value = readCookie(req);
  if (!value) return false;
  const [expires, mac] = value.split('.');
  if (!expires || !mac) return false;
  return Number(expires) > Date.now() && safeEqual(mac, sign(`session:${expires}`));
}

// Every handler below reads and writes through `res.locals.scope`, never the tables.
// Hosted (multi) mode: the user signed in with GitHub (signed cookie, see githubauth.ts). Single mode: the admin cookie.
export function sessionUserId(req: Request): number | null {
  if (config.mode === 'multi') return unpackSession(ghCookie(req, SESSION_COOKIE));
  // A preview (single mode) also honours the fresh test user's cookie, so the first-run journey can be reviewed.
  if (freshLoginEnabled(config.environment)) { const u = unpackSession(ghCookie(req, SESSION_COOKIE)); if (u !== null) return u; }
  return signedIn(req) ? currentUserId() : null;
}

function requireAdmin(req: Request, res: Response, next: NextFunction): void {
  const userId = sessionUserId(req);
  if (userId === null) {
    res.status(401).json({ error: 'Sign in first' });
    return;
  }
  // The org picked in the profile menu travels in a cookie; it only counts when the user is a member of it.
  const picked = Number(readNamedCookie(req, ORG_COOKIE));
  const base = scope(userId);
  const resolve = Number.isInteger(picked) && picked > 0 ? base.orgs.canSwitchTo(picked) : Promise.resolve(false);
  resolve.then(async (ok) => {
    const org = ok ? picked : (await base.principal())?.orgId;
    res.locals.scope = scope(userId, org);
    next();
  }, next);
}

const ORG_COOKIE = 'openpocket_org';
function readNamedCookie(req: Request, name: string): string | undefined {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return decodeURIComponent(v.join('='));
  }
  return undefined;
}
const setOrgCookie = (res: Response, id: number) => res.append('Set-Cookie', `${ORG_COOKIE}=${id}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${365 * 24 * 3600}`);

// CSRF: a cookie-authenticated request that changes something must come from this site. Browsers
// send Origin (or Referer) on such requests; a different host is refused. Requests with neither
// (scripts, curl) carry no ambient cookie from a page, so they pass; SameSite=Lax covers the rest.
export function sameSite(req: Request): boolean {
  const from = req.headers.origin ?? req.headers.referer;
  if (typeof from !== 'string' || from === 'null') return from === undefined;
  try {
    const host = new URL(from).host;
    const own = req.headers.host ?? '';
    return host === own || (config.publicUrl !== '' && host === new URL(config.publicUrl).host);
  } catch {
    return false;
  }
}

export function csrfGuard(req: Request, res: Response, next: NextFunction): void {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method) || sameSite(req)) {
    next();
    return;
  }
  res.status(403).json({ error: 'Cross-site request refused' });
}

const slugRe = /^[a-z0-9][a-z0-9-]{1,40}$/;

const newProject = z.object({
  repo: z.string().trim().regex(/^[\w.-]+\/[\w.-]+$/, 'owner/name'),
  name: z.string().trim().min(1).optional(),
  slug: z.string().trim().regex(slugRe, 'lowercase letters, numbers and dashes').optional(),
  stagingUrl: z.string().trim().url().nullable().optional(),
  prodApproval: z.enum(['github_approval', 'voice_confirm']).optional(),
  autopilotTemplateId: z.number().int().positive().optional(),
  code: z.string().trim().optional(),
});

const autopilotPatch = z.object({
  enabled: z.boolean().optional(),
  riskThreshold: z.number().min(0).max(1).optional(),
  goLive: z.boolean().optional(),
  categories: z.object(Object.fromEntries(CATEGORIES.map((c) => [c, z.boolean().optional()])) as Record<(typeof CATEGORIES)[number], z.ZodOptional<z.ZodBoolean>>).optional(),
});

const patchProject = z.object({
  name: z.string().trim().min(1).optional(),
  enabled: z.boolean().optional(),
  webSearch: z.boolean().optional(),
  previewKind: z.enum(['cloudrun', 'firebase', 'static', 'cad', 'vercel']).optional(),
  extraSecrets: z.array(z.string().trim().max(100)).max(30).optional(),
  appPaths: z.array(z.string().trim().min(1).max(200)).max(50).optional(),
  sketchKinds: z.array(z.enum(['cad', 'ui', 'copy'])).max(3).optional(),
  stagingUrl: z.string().trim().url().nullable().optional(),
  prodApproval: z.enum(['github_approval', 'voice_confirm']).optional(),
  enhancedSecurity: z.boolean().optional(),
  autoDeploy: z.boolean().optional(),
  autopilot: autopilotPatch.optional(),
  prodWindowSeconds: z.number().int().min(0).max(600).optional(),
  trainMaxWaitSeconds: z.number().int().min(0).max(1800).optional(),
  trainDeployDeadlineSeconds: z.number().int().min(300).max(7200).optional(),
});

export const admin = Router();
admin.use(csrfGuard);

const S = (res: Response) => res.locals.scope as Scope;
const fail = (res: Response, err: unknown) => res.status(err instanceof NotFound ? 404 : err instanceof Refused ? 403 : 400).json({ error: (err as Error).message });

admin.post('/login', async (req, res) => {
  // A converted instance (conversion.ts): after the owner claims the account with GitHub the web password login is off.
  if (config.mode === 'multi' && !(await passwordLoginOpen().catch(() => false))) {
    res.status(403).json({ error: 'Password sign-in is off on this instance. Sign in with GitHub.' });
    return;
  }
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  // The same login for everyone; a preview also accepts its test password.
  const ok = safeEqual(password, config.adminPassword) || (config.previewTestPassword !== null && safeEqual(password, config.previewTestPassword));
  if (!ok) {
    res.status(401).json({ error: 'Wrong password' });
    return;
  }
  const expires = String(Date.now() + WEEK);
  res.setHeader(
    'Set-Cookie',
    `${COOKIE}=${expires}.${sign(`session:${expires}`)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${WEEK / 1000}`,
  );
  res.json({ ok: true });
});

admin.post('/logout', (_req, res) => {
  res.setHeader('Set-Cookie', [`${COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`, clearCookie(SESSION_COOKIE, '/')]);
  res.json({ ok: true });
});

// Public. Only a preview hands out the test credentials (fake data only).
admin.get('/login-options', (_req, res) => {
  // Single mode signs in with the admin password only: no GitHub sign-in is offered.
  res.json({ mode: config.mode, signIn: config.mode === 'single' ? ['password'] : ['github'], testLogin: config.previewTestPassword ? { label: 'Test user', password: config.previewTestPassword } : null, freshTestLogin: freshLoginEnabled(config.environment, config.mode) });
});

admin.get('/me', async (req, res) => {
  const userId = sessionUserId(req);
  const user = (config.mode === 'multi' || freshLoginEnabled(config.environment)) && userId !== null && userId !== 1 ? await pgAccountStore.profile(userId).catch(() => null) : null;
  // A hosted (or fresh preview) user with no project yet starts at the first-run journey (/welcome).
  const needsSetup = user !== null && userId !== null && (await scope(userId).projects.list().catch(() => [1])).length === 0;
  // OP #750: who "Mine" means, and whether this person owns the org (then the Owner filter starts on All).
  const p = userId !== null ? await principalFor(userId).catch(() => null) : null;
  res.json({ signedIn: userId !== null, mode: config.mode, user: user ? { login: user.login, name: user.name } : null, needsSetup, userId, projectOwner: !p || p.orgRole !== null });
});

// Kill switch (T15): revoke every token of one user (their connections and Claude connector tokens), pause their tasks.
admin.post('/users/:id/revoke-tokens', async (req, res) => {
  // The instance operator (admin password session), not a user: it acts on any user, so it sits before the per-user scope.
  if (!signedIn(req)) { res.status(401).json({ error: 'Sign in first' }); return; }
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) { res.status(400).json({ error: 'A user id is required' }); return; }
  try {
    res.json(await revokeAllTokens(pgAccountStore, id, providerRevoke, 'admin'));
  } catch (err) {
    fail(res, err);
  }
});

admin.use(requireAdmin);

// Server-sent events for open pages. Behind the session check above. Cloud
// Run cuts requests off at its timeout, so the stream ends itself a little
// before 1 h and the page reconnects; a comment every 25 s keeps proxies from
// idling it out.
const STREAM_MAX_MS = 50 * 60_000;

admin.get('/stream', (req, res) => {
  // The feed is one stream for everyone; until it is filtered per user, multi mode has none.
  if (config.mode === 'multi') return void res.status(404).json({ error: 'Not available' });
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write('retry: 3000\n: connected\n\n');
  const unsubscribe = subscribe((m) => res.write(frame(m)));
  const ping = setInterval(() => res.write(': ping\n\n'), 25_000);
  const limit = setTimeout(() => res.end(), STREAM_MAX_MS);
  req.on('close', () => {
    clearInterval(ping);
    clearTimeout(limit);
    unsubscribe();
  });
});

admin.get('/setup', (_req, res) => {
  // What the onboarding screen needs to show; the secret itself only here.
  res.json({
    connectorUrl: config.publicUrl ? `${config.publicUrl}/mcp/${config.mcpSecret}` : null,
    previewHookUrl: config.publicUrl ? `${config.publicUrl}/hooks/preview` : null,
    tokenSettingsUrl: 'https://github.com/settings/personal-access-tokens',
    mode: config.mode,
    // Single mode: the owner's own fine-grained token. The link opens GitHub's form already filled in.
    github: config.mode === 'single' ? { kind: 'pat', createUrl: patCreationUrl(), permissions: PAT_PERMISSIONS, repoAccess: 'Only select repositories: tick each app you add.' } : null,
    engine: { name: config.defaultEngine, claudeToken: Boolean(config.claudeOauthToken), apiKey: Boolean(config.anthropicApiKey), subscriptionNotice: config.claudeOauthToken && config.mode === 'single' ? 'A Claude subscription token is for personal use on your own instance only. Do not share it or run a service on it.' : null },
    neonKeysUrl: NEON_KEYS_URL,
    notifications: { push: Boolean(config.ntfyTopic), email: Boolean(config.resendApiKey && config.notifyEmail) },
    ntfyTopic: config.mode === 'single' ? (config.ntfyTopic ?? null) : null,
  });
});

admin.get('/doctor', async (_req, res) => {
  if (config.mode !== 'single') { res.status(404).json({ error: 'Doctor is for self-hosted instances.' }); return; }
  res.json({ checks: await runLiveDoctor() });
});

admin.get('/notification-settings', async (_req, res) => {
  res.json(await getPrefs());
});

admin.put('/notification-settings', async (req, res) => {
  const prefs = await setPrefs(req.body);
  console.log('Notification settings changed', JSON.stringify(prefs));
  res.json(prefs);
});

admin.post('/notify-test', async (_req, res) => {
  await S(res).notifications.test(formatTitle({ project: 'OpenPocket' }, 'Test'), 'Notifications are working.', config.publicUrl || undefined);
  res.json({ ok: true });
});

// Connections (OP T25): data-driven provider list; Vercel by pasted token until OAuth (T53).
admin.get('/connections', async (_req, res) => {
  res.json(await S(res).vercel.connections());
});

admin.post('/connections/vercel', async (req, res) => {
  const parsed = z.object({ token: z.string().trim().min(8).max(500), teamId: z.string().trim().max(100).optional() }).safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: 'Paste the Vercel token' }); return; }
  try {
    res.json(await S(res).vercel.connect(parsed.data.token, parsed.data.teamId));
  } catch (err) {
    res.status(err instanceof ApiError && err.unauthorized ? 400 : 502).json({ error: err instanceof ApiError && err.unauthorized ? 'Vercel did not accept that token' : 'Could not reach Vercel' });
  }
});

admin.post('/connections/neon', async (req, res) => {
  const parsed = z.object({ token: z.string().trim().min(8).max(500) }).safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: 'Paste the Neon API key' }); return; }
  try {
    res.json(await S(res).neon.connect(parsed.data.token));
  } catch (err) {
    res.status(err instanceof ApiError && err.unauthorized ? 400 : 502).json({ error: err instanceof ApiError && err.unauthorized ? 'Neon did not accept that key' : 'Could not reach Neon' });
  }
});

// Does this task need a database? (PR marker, db/schema.sql, pg / @neondatabase/serverless imports.)
admin.get('/tasks/:id/needs-database', async (req, res) => {
  try {
    res.json(await S(res).neon.detect(Number(req.params.id)));
  } catch (err) {
    res.status(err instanceof Error && err.message.includes('not found') ? 404 : 502).json({ error: (err as Error).message });
  }
});

// "Yes" to the database recommendation: Neon project, branches and DATABASE_URL per scope.
admin.post('/projects/:id/database', async (req, res) => {
  const project = await S(res).projects.get(Number(req.params.id));
  const parsed = z.object({ connectionId: z.number().int() }).safeParse(req.body);
  if (!project || !parsed.success) { res.status(project ? 400 : 404).json({ error: project ? 'connectionId is required' : 'Not found' }); return; }
  try {
    res.json(await S(res).neon.setup(project, parsed.data.connectionId));
  } catch (err) {
    res.status(502).json({ error: (err as Error).message });
  }
});

admin.delete('/connections/:id', async (req, res) => {
  const ok = await S(res).vercel.revoke(Number(req.params.id));
  res.status(ok ? 200 : 404).json(ok ? { ok: true } : { error: 'Not found' });
});

const linkBody = z.object({ connectionId: z.number().int(), teamId: z.string().trim().max(100).optional(), env: z.record(z.string().max(100), z.string().max(5000)).optional() });
admin.post('/projects/:id/vercel', async (req, res) => {
  const project = await S(res).projects.get(Number(req.params.id));
  const parsed = linkBody.safeParse(req.body);
  if (!project || !parsed.success) { res.status(project ? 400 : 404).json({ error: project ? 'connectionId is required' : 'Not found' }); return; }
  try {
    res.json(await S(res).vercel.link(project, parsed.data.connectionId, parsed.data.teamId, parsed.data.env));
  } catch (err) {
    res.status(502).json({ error: (err as Error).message });
  }
});

// Reads the Vercel deployment for the task PR's head SHA; READY posts the preview URL to the task and notifies.
admin.post('/tasks/:id/vercel-preview', async (req, res) => {
  try {
    const r = await S(res).vercel.previewCheck(Number(req.params.id));
    if ('error' in r) { res.status(404).json({ error: r.error }); return; }
    res.json(r);
  } catch (err) {
    res.status(502).json({ error: (err as Error).message });
  }
});

// The signed-in user's own channels: view, rotate the secret topic, set email / WhatsApp.
admin.get('/notify-channels', async (_req, res) => {
  res.json(await S(res).notifications.get());
});
admin.post('/notify-channels/rotate', async (_req, res) => {
  try {
    await S(res).notifications.rotate();
    res.json(await S(res).notifications.get());
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});
admin.put('/notify-channels', async (req, res) => {
  try {
    const { email, whatsapp, enhancedSecurity, topic } = (req.body ?? {}) as { email?: string | null; whatsapp?: string | null; enhancedSecurity?: boolean; topic?: string };
    if (typeof topic === 'string') await S(res).notifications.setTopic(topic);
    if (email !== undefined || whatsapp !== undefined) await S(res).notifications.setContacts({ email, whatsapp });
    if (typeof enhancedSecurity === 'boolean') await S(res).notifications.setEnhancedSecurity(enhancedSecurity);
    res.json(await S(res).notifications.get());
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

// OP #787: the signed-in user's own Claude API key (hosted mode). Write-only: the key is never returned, only whether one is set and its last four characters.
profileKeyRoutes(admin, sessionUserId);

// GitHub Actions spend: real billing when readable, recorded minutes per project and kind, hosting costs.
admin.get('/usage/actions', async (_req, res) => {
  try {
    res.json(await S(res).usage.actions());
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

// Limits: the state the board banner reads, and the one-tap raise (resumes what the limit was holding).
admin.get('/usage/limits', async (_req, res) => {
  try {
    const st = await S(res).usage.limits();
    res.json({ ...st, raiseActionsUrl: 'https://github.com/settings/billing/budgets' });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

// OP #716: the Actions job ledger (minutes per workflow and job, reason, task, feature), usage by tag, and OpenPocket + outside usage.
admin.get('/usage/ledger', async (req, res) => {
  try { res.json(await S(res).usage.ledger(Number(req.query.days) || 30)); } catch (err) { res.status(500).json({ error: (err as Error).message }); }
});
admin.get('/usage/by-tag', async (req, res) => {
  const by = String(req.query.by ?? 'purpose');
  if (by !== 'purpose' && by !== 'provider' && by !== 'task_type' && by !== 'release_id') return void res.status(400).json({ error: 'by must be purpose, provider, task_type or release_id' });
  try { res.json(await S(res).usage.byTag(by, Number(req.query.days) || 30)); } catch (err) { res.status(500).json({ error: (err as Error).message }); }
});
admin.get('/usage/combined', async (req, res) => {
  try { res.json(await S(res).usage.combined(Number(req.query.days) || 7)); } catch (err) { res.status(500).json({ error: (err as Error).message }); }
});
// Body: the JSON of `ccusage daily --json`, optional ?source=<machine name>.
admin.post('/usage/outside', async (req, res) => {
  try { res.json({ days: await S(res).usage.saveOutside(String(req.query.source ?? 'ccusage'), req.body) }); } catch (err) { res.status(500).json({ error: (err as Error).message }); }
});

// Preview runs and Actions minutes the "previews only for visual changes" rule saves per week, from history (#392).
admin.get('/usage/preview-savings', async (_req, res) => {
  try {
    res.json(await S(res).usage.previewSavings());
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

// Limits and the monthly free cap (OP T18): read your own; the admin override sets numbers for one user or all.
admin.get('/limits', async (_req, res) => {
  try {
    res.json(await S(res).limits.mine());
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

admin.post('/limits', async (req, res) => {
  try {
    const b = (req.body ?? {}) as { instance?: boolean; userId?: number; orgId?: number; limits?: unknown };
    const l = S(res).limits;
    // Raising limits for others (or the whole instance) is the instance owner's; anyone may only touch their own row.
    if ((b.instance === true || Number.isInteger(b.userId) || Number.isInteger(b.orgId)) && !l.isOwner()) {
      res.status(403).json({ error: 'Only the owner of this instance can change limits for others.' });
      return;
    }
    if (Number.isInteger(b.orgId)) {
      res.json({ limits: await l.overrideOrg(b.orgId!, b.limits) });
      return;
    }
    const target = b.instance === true ? null : Number.isInteger(b.userId) ? b.userId! : undefined;
    res.json({ limits: await l.override(b.limits, target) });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

// Owner view (OP #727): new users, the limits, and the kill switch (new work refused while on; nothing running is stopped).
admin.get('/owner/signups', async (req, res) => {
  try {
    const l = S(res).limits;
    if (!l.isOwner()) { res.status(403).json({ error: 'Only the owner of this instance can see this.' }); return; }
    res.json(await l.signups(Number(req.query.days) || 30));
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

admin.post('/owner/kill-switch', async (req, res) => {
  try {
    const l = S(res).limits;
    if (!l.isOwner()) { res.status(403).json({ error: 'Only the owner of this instance can use the kill switch.' }); return; }
    const b = (req.body ?? {}) as { on?: unknown; reason?: unknown };
    if (typeof b.on !== 'boolean') { res.status(400).json({ error: 'Say on: true or on: false.' }); return; }
    res.json({ killSwitch: await l.setKill(b.on, typeof b.reason === 'string' ? b.reason : '') });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

// Machines page: list with status, add with a pairing code, settings, project placement (plan #480).
const machineErr = (res: Response, err: unknown): void => { res.status(err instanceof NotFound ? 404 : 400).json({ error: (err as Error).message }); };
const placementBody = z.object({ preset: z.enum(['always_github', 'cheapest_first', 'fastest_finish']).optional(), list: z.array(z.number().int()).nullable().optional(), asleep: z.enum(['wait', 'fall_through', 'wait_then_fall']).optional() });
const machineBody = z.object({
  name: z.string().max(60).optional(), disabled: z.boolean().optional(), capacity: z.number().int().optional(), authMode: z.enum(['subscription', 'api_key']).optional(),
  allowApp: z.boolean().optional(), allowSimulator: z.boolean().optional(), allowBrowser: z.boolean().optional(), keepAvailable: z.boolean().optional(), autoRestart: z.boolean().optional(),
  model: z.enum(['sonnet', 'opus']).nullable().optional(),
  allowedProjects: z.array(z.number().int()).optional(), confirmSeesCode: z.boolean().optional(),
  servesPreviews: z.boolean().optional(), previewProjects: z.array(z.number().int()).optional(), previewMaxSlots: z.number().int().optional(), slotsPerProject: z.number().int().optional(), slotDiskGb: z.number().int().optional(), slotIdleDays: z.number().int().optional(),
});
// Preview-only secrets for a preview host (OP #551): write-only, names are all that is ever read back.
admin.get('/projects/:id/preview-secrets', async (req, res) => { try { res.json({ names: await S(res).projects.previewSecretNames(Number(req.params.id)) }); } catch (err) { machineErr(res, err); } });
admin.put('/projects/:id/preview-secrets', async (req, res) => {
  const b = z.object({ values: z.record(z.string().max(100), z.string().min(1).max(20_000)).refine((v) => Object.keys(v).length <= 50) }).safeParse(req.body ?? {});
  if (!b.success) return void res.status(400).json({ error: 'Send { values: { NAME: "value" } }' });
  try { res.json({ names: await S(res).projects.setPreviewSecrets(Number(req.params.id), b.data.values) }); } catch (err) { machineErr(res, err); }
});
admin.delete('/projects/:id/preview-secrets/:name', async (req, res) => { try { await S(res).projects.removePreviewSecret(Number(req.params.id), String(req.params.name)); res.json({ ok: true }); } catch (err) { machineErr(res, err); } });
admin.get('/tasks/:id/live-preview', async (req, res) => { try { res.json(await S(res).machines.livePreview(Number(req.params.id))); } catch (err) { machineErr(res, err); } });
admin.get('/machines', async (_req, res) => { try { res.json(await S(res).machines.list()); } catch (err) { machineErr(res, err); } });
admin.post('/machines', async (req, res) => { try { res.json(await S(res).machines.add(String((req.body as { name?: unknown })?.name ?? ''))); } catch (err) { machineErr(res, err); } });
admin.put('/machines/:id', async (req, res) => {
  const b = machineBody.safeParse(req.body ?? {});
  if (!b.success) return void res.status(400).json({ error: 'Bad machine settings' });
  try { res.json(await S(res).machines.update(Number(req.params.id), b.data)); } catch (err) { machineErr(res, err); }
});
admin.post('/machines/:id/pair', async (req, res) => { try { res.json(await S(res).machines.repair(Number(req.params.id))); } catch (err) { machineErr(res, err); } });
admin.post('/machines/:id/preview-slots/:task/stop', async (req, res) => { try { await S(res).machines.stopPreview(Number(req.params.id), Number(req.params.task)); res.json({ ok: true }); } catch (err) { machineErr(res, err); } });
admin.post('/machines/:id/preview-slots/:task/retry', async (req, res) => { try { await S(res).machines.retryPreview(Number(req.params.id), Number(req.params.task)); res.json({ ok: true }); } catch (err) { machineErr(res, err); } });
admin.delete('/machines/:id', async (req, res) => { try { await S(res).machines.remove(Number(req.params.id)); res.json({ ok: true }); } catch (err) { machineErr(res, err); } });
admin.get('/projects/:id/placement', async (req, res) => { try { res.json(await S(res).machines.placement(Number(req.params.id))); } catch (err) { machineErr(res, err); } });
admin.put('/projects/:id/placement', async (req, res) => {
  const b = placementBody.safeParse(req.body ?? {});
  if (!b.success) return void res.status(400).json({ error: 'Bad placement' });
  try { res.json(await S(res).machines.setPlacement(Number(req.params.id), b.data)); } catch (err) { machineErr(res, err); }
});
admin.put('/projects/:id/default-machine', async (req, res) => {
  const b = z.object({ machineId: z.number().int().nullable(), fallback: z.boolean() }).safeParse(req.body ?? {});
  if (!b.success) return void res.status(400).json({ error: 'Bad default machine' });
  try { res.json(await S(res).machines.setDefaultMachine(Number(req.params.id), b.data.machineId, b.data.fallback)); } catch (err) { machineErr(res, err); }
});
admin.put('/tasks/:id/asleep', async (req, res) => {
  const v = (req.body as { choice?: unknown })?.choice;
  if (v !== null && v !== 'wait' && v !== 'fall_through' && v !== 'wait_then_fall') return void res.status(400).json({ error: 'Bad choice' });
  try { await S(res).machines.setTaskAsleep(Number(req.params.id), v); res.json({ ok: true }); } catch (err) { machineErr(res, err); }
});

admin.get('/usage', async (_req, res) => {
  try {
    res.json(await S(res).usage.report());
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

admin.post('/usage/limit', async (req, res) => {
  try {
    const r = await S(res).usage.raiseLimit((req.body as { monthlyUsd?: unknown })?.monthlyUsd);
    console.log('Monthly usage limit changed', r.state.money.limitUsd);
    res.json(r);
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

admin.get('/usage/tasks', async (_req, res) => {
  try {
    res.json(await S(res).usage.taskLines());
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

admin.get('/usage/projects', async (_req, res) => {
  try {
    res.json(await S(res).usage.byProject());
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

// Orgs, members, workspaces and profile (OP #496). The current org is the cookie above, checked for membership.
admin.get('/orgs', async (_req, res) => {
  try { res.json(await S(res).orgs.mine()); } catch (err) { fail(res, err); }
});
admin.post('/orgs', async (req, res) => {
  try {
    const org = await S(res).orgs.create(req.body?.name);
    setOrgCookie(res, org.id);
    res.status(201).json({ ...org, current: true });
  } catch (err) { fail(res, err); }
});
admin.post('/orgs/current', async (req, res) => {
  const id = Number(req.body?.orgId);
  try {
    if (!Number.isInteger(id) || !(await S(res).orgs.canSwitchTo(id))) { res.status(404).json({ error: "You're not a member of that organisation." }); return; }
    setOrgCookie(res, id);
    res.json({ ok: true, orgId: id });
  } catch (err) { fail(res, err); }
});
admin.patch('/orgs/current', async (req, res) => {
  try { res.json(await S(res).orgs.rename(req.body?.name)); } catch (err) { fail(res, err); }
});
admin.get('/orgs/current/members', async (_req, res) => {
  try { res.json(await S(res).orgs.members()); } catch (err) { fail(res, err); }
});
admin.get('/orgs/current/workspaces', async (_req, res) => {
  try { res.json(await S(res).orgs.workspaces()); } catch (err) { fail(res, err); }
});
admin.post('/orgs/current/workspaces', async (req, res) => {
  try { res.status(201).json(await S(res).orgs.createWorkspace(req.body?.name)); } catch (err) { fail(res, err); }
});
admin.patch('/workspaces/:id', async (req, res) => {
  try { res.json(await S(res).orgs.renameWorkspace(Number(req.params.id), req.body?.name)); } catch (err) { fail(res, err); }
});
admin.get('/projects/:id/members', async (req, res) => {
  try {
    const sc = S(res);
    await sc.requireProject(Number(req.params.id));
    res.json(await sc.orgs.projectMembers(Number(req.params.id)));
  } catch (err) { fail(res, err); }
});
admin.put('/projects/:id/members/:userId', async (req, res) => {
  try {
    const sc = S(res);
    await sc.requireProject(Number(req.params.id));
    await sc.orgs.setProjectMember(Number(req.params.id), Number(req.params.userId), req.body?.role);
    res.json({ ok: true });
  } catch (err) { fail(res, err); }
});
admin.delete('/projects/:id/members/:userId', async (req, res) => {
  try {
    const sc = S(res);
    await sc.requireProject(Number(req.params.id));
    await sc.orgs.removeProjectMember(Number(req.params.id), Number(req.params.userId));
    res.json({ ok: true });
  } catch (err) { fail(res, err); }
});
// Settings, users and project settings (OP #497).
admin.get('/orgs/current/policies', async (_req, res) => {
  try { res.json(await S(res).orgAdmin.policies()); } catch (err) { fail(res, err); }
});
admin.put('/orgs/current/policies/:key', async (req, res) => {
  try { await S(res).orgAdmin.setPolicy(req.params.key, req.body?.choice); res.json({ ok: true }); } catch (err) { fail(res, err); }
});
admin.put('/orgs/current/members/:userId/role', async (req, res) => {
  try { await S(res).orgAdmin.setRole(Number(req.params.userId), req.body?.role); res.json({ ok: true }); } catch (err) { fail(res, err); }
});
admin.delete('/orgs/current/members/:userId', async (req, res) => {
  try { await S(res).orgAdmin.removeMember(Number(req.params.userId)); res.json({ ok: true }); } catch (err) { fail(res, err); }
});
admin.get('/orgs/current/weekly', async (req, res) => {
  try { res.json(await S(res).orgAdmin.weekly(Number(req.query.weeks) || 12)); } catch (err) { fail(res, err); }
});
admin.get('/orgs/current/webhook-health', async (_req, res) => {
  try { res.json(await S(res).orgAdmin.webhookHealth()); } catch (err) { fail(res, err); }
});
admin.get('/orgs/current/history', async (req, res) => {
  try { res.json(await S(res).orgAdmin.history(Number(req.query.limit) || 100)); } catch (err) { fail(res, err); }
});
// Project approvals and invites (OP #498).
admin.get('/projects/:id/approvals', async (req, res) => {
  try { res.json(await S(res).team.approvals.get(Number(req.params.id))); } catch (err) { fail(res, err); }
});
admin.put('/projects/:id/approvals', async (req, res) => {
  try { await S(res).team.approvals.set(Number(req.params.id), req.body ?? {}); res.json(await S(res).team.approvals.get(Number(req.params.id))); } catch (err) { fail(res, err); }
});
admin.post('/projects/:id/approvals/templates', async (req, res) => {
  try { await S(res).team.approvals.saveTemplate(Number(req.params.id), req.body?.name); res.json(await S(res).team.approvals.get(Number(req.params.id))); } catch (err) { fail(res, err); }
});
admin.get('/projects/:id/invites', async (req, res) => {
  try { res.json(await S(res).team.invites.list(Number(req.params.id))); } catch (err) { fail(res, err); }
});
admin.post('/projects/:id/invites', async (req, res) => {
  try { res.status(201).json(await S(res).team.invites.create(Number(req.params.id), req.body ?? {})); } catch (err) { fail(res, err); }
});
admin.delete('/invites/:id', async (req, res) => {
  try { await S(res).team.invites.revoke(Number(req.params.id)); res.json({ ok: true }); } catch (err) { fail(res, err); }
});
admin.post('/invites/accept', async (req, res) => {
  try { res.json(await S(res).team.invites.accept(String(req.body?.token ?? ''))); } catch (err) { fail(res, err); }
});
admin.get('/refs/:ref', async (req, res) => {
  try {
    const r = await S(res).tasks.resolve(String(req.params.ref));
    if (!r.ok) { res.status(404).json({ error: r.message }); return; }
    res.json({ taskId: r.id, ref: (await S(res).tasks.get(r.id))?.ref ?? null });
  } catch (err) { fail(res, err); }
});
admin.get('/feature-refs/:ref', async (req, res) => {
  try { const sc = S(res); const id = await sc.features.resolve(req.params.ref); const f = await sc.features.get(id); res.json({ featureId: id, ref: f.ref }); } catch (err) { res.status(404).json({ error: (err as Error).message }); }
});
admin.put('/projects/:id/code', async (req, res) => {
  try { res.json(await S(res).orgAdmin.renameProjectCode(Number(req.params.id), req.body?.code)); } catch (err) { fail(res, err); }
});
admin.put('/projects/:id/archived', async (req, res) => {
  try { await S(res).orgAdmin.setProjectArchived(Number(req.params.id), req.body?.archived === true); res.json({ ok: true }); } catch (err) { fail(res, err); }
});
admin.get('/profile', async (_req, res) => {
  try { res.json(await S(res).orgs.profile()); } catch (err) { fail(res, err); }
});
admin.put('/profile', async (req, res) => {
  try { res.json(await S(res).orgs.setProfileName(req.body?.name)); } catch (err) { fail(res, err); }
});

admin.get('/projects', async (_req, res) => {
  const sc = S(res);
  const projects = await sc.projects.list();
  res.json(await Promise.all(projects.map(async (p) => ({ ...p, autopilotWarnings: autopilotWarnings(p.autopilot), hasDeployPipeline: await detectPipeline({ owner: p.repoOwner, name: p.repoName }, p.defaultBranch) }))));
});

admin.post('/projects', async (req, res) => {
  const sc = S(res);
  const parsed = newProject.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') });
    return;
  }
  try {
    const { project, steps } = await sc.projects.add(parsed.data);
    res.status(201).json({ project, steps });
  } catch (err) {
    fail(res, err);
  }
});

admin.get('/projects/:id/secrets', async (req, res) => {
  const sc = S(res);
  const project = await sc.projects.get(Number(req.params.id));
  if (!project) {
    res.status(404).json({ error: 'Not found' });
    return;
  }
  // null: GitHub would not say which secrets exist.
  res.json({ missing: await sc.projects.missingSecrets(project.id) });
});

// Reset staging data to the fake seed, only on request (the body must say so).
admin.post('/projects/:id/reset-staging', async (req, res) => {
  const sc = S(res);
  const project = await sc.projects.get(Number(req.params.id));
  if (!project) {
    res.status(404).json({ error: 'Not found' });
    return;
  }
  res.json({ text: await sc.svc.resetStaging(project, req.body?.confirm === true) });
});

// The fixed preview address (OP #552): a signed link for this user, as JSON or as a redirect (the agent sends browsers here).
const previewTarget = async (req: Request, res: Response) => {
  const sc = S(res);
  const project = await sc.projects.get(Number(req.params.id));
  if (!project) { res.status(404).json({ error: 'Not found' }); return null; }
  // A ref (OP-644) or an older number: kept as written, the agent finds the version (OP #686).
  const task = typeof req.query.task === 'string' && /^[A-Za-z0-9-]{1,24}$/.test(req.query.task) ? req.query.task : null;
  return sc.svc.previewOpen(project, { task, path: typeof req.query.path === 'string' ? req.query.path : null });
};
admin.get('/projects/:id/preview-link', async (req, res) => { try { const r = await previewTarget(req, res); if (r) res.json(r); } catch (err) { fail(res, err); } });
admin.get('/projects/:id/preview-open', async (req, res) => {
  try { const r = await previewTarget(req, res); if (r) 'url' in r ? res.redirect(302, r.url) : res.status(409).type('text/plain').send(r.error); } catch (err) { fail(res, err); }
});
// Project memory (OP #722): size and age of `.openpocket/memory.md` on the default branch, and the button that asks for a refresh task.
admin.get('/projects/:id/memory', async (req, res) => {
  try {
    const project = await S(res).projects.get(Number(req.params.id));
    if (!project) return void res.status(404).json({ error: 'Not found' });
    res.json(await memoryStatus(project));
  } catch (err) { fail(res, err); }
});
admin.post('/projects/:id/memory/refresh', async (req, res) => {
  try {
    const project = await S(res).projects.get(Number(req.params.id));
    if (!project) return void res.status(404).json({ error: 'Not found' });
    const st = await memoryStatus(project);
    if (st.open) return void res.status(409).json({ error: 'A memory refresh is already open for this project.' });
    res.json(await startMemoryRefresh(project, 'the owner asked for it'));
  } catch (err) { fail(res, err); }
});
admin.get('/projects/:id/preview-data', async (req, res) => {
  try {
    const sc = S(res);
    const project = await sc.projects.get(Number(req.params.id));
    if (!project) return void res.status(404).json({ error: 'Not found' });
    res.json({ data: await sc.svc.previewData(project), opens: await sc.svc.previewOpens(project) });
  } catch (err) { fail(res, err); }
});
// Reset preview data to the fake seed, only on request (the body must say so).
admin.post('/projects/:id/reset-preview-data', async (req, res) => {
  try {
    const sc = S(res);
    const project = await sc.projects.get(Number(req.params.id));
    if (!project) return void res.status(404).json({ error: 'Not found' });
    res.json(await sc.svc.resetPreviewData(project, req.body?.confirm === true));
  } catch (err) { fail(res, err); }
});
admin.post('/projects/:id/approve-preview-migration', async (req, res) => {
  try {
    const sc = S(res);
    const project = await sc.projects.get(Number(req.params.id));
    if (!project) return void res.status(404).json({ error: 'Not found' });
    if (typeof req.body?.hash !== 'string') return void res.status(400).json({ error: 'hash is required' });
    res.json(await sc.svc.approvePreviewMigration(project, req.body.hash));
  } catch (err) { fail(res, err); }
});

admin.post('/projects/:id/dismiss-dropped', async (req, res) => {
  const sc = S(res);
  const project = (await sc.projects.get(Number(req.params.id))) ? await sc.projects.dismissDropped(Number(req.params.id)) : null;
  if (!project) {
    res.status(404).json({ error: 'Not found' });
    return;
  }
  res.json(project);
});

admin.post('/projects/:id/resync', async (req, res) => {
  const sc = S(res);
  const project = await sc.projects.get(Number(req.params.id));
  if (!project) {
    res.status(404).json({ error: 'Not found' });
    return;
  }
  try {
    const result = await onboard({ owner: project.repoOwner, name: project.repoName }, project.extraSecrets);
    // A new re-sync replaces the old warning: it names what this one removed.
    await sc.projects.update(project.id, { defaultBranch: result.defaultBranch, onboardedAt: new Date(), workflowDropped: result.dropped });
    await storeContract(project, { contract: result.contract, names: result.workflowNames, webhookId: result.webhookId }).catch((err) => console.error('store contract failed', err));
    const titled = await sc.svc.backfillPullTitles(project).catch(() => 0);
    const steps = titled ? [...result.steps, `Added the task number to ${titled} open pull request title(s)`] : [...result.steps];
    // Re-sync also puts the staging sync switch (OP #538) back into GitHub.
    const stagingOn = (await sc.projects.settings(project.id))?.staging_sync !== false;
    const stagingWarning = await pushStagingSync(github, { owner: project.repoOwner, name: project.repoName }, stagingOn);
    steps.push(stagingWarning ? `Checklist: ${stagingWarning}` : `Staging sync after prod deploys: ${stagingOn ? 'on' : 'off'}`);
    res.json({ steps });
  } catch (err) {
    fail(res, err);
  }
});

// OP #612: the project contract check (declared production deploy, working webhook) and the webhook/contract re-sync.
admin.get('/contract', async (_req, res) => {
  try {
    res.json({ projects: await contractReport(await S(res).projects.list()) });
  } catch (err) {
    fail(res, err);
  }
});

admin.post('/projects/:id/contract/resync', async (req, res) => {
  const project = await S(res).projects.get(Number(req.params.id));
  if (!project) {
    res.status(404).json({ error: 'Not found' });
    return;
  }
  try {
    res.json({ steps: await resyncContract(project), issues: await contractReport([project]).then((r) => r[0]?.issues ?? []) });
  } catch (err) {
    fail(res, err);
  }
});

// Roll the preview test login out to existing projects (all but OpenPocket), or one.
admin.post('/preview-login', async (req, res) => {
  const sc = S(res);
  try {
    const project = typeof req.body?.project === 'string' ? req.body.project : undefined;
    res.json({ results: await sc.projects.enablePreviewLogin(project) });
  } catch (err) {
    fail(res, err);
  }
});

// Start one "Set up screenshots" task per project (all but OpenPocket), or one.
admin.post('/screenshots-setup', async (req, res) => {
  try {
    const project = typeof req.body?.project === 'string' ? req.body.project : undefined;
    res.json({ results: await S(res).projects.enableScreenshots(project) });
  } catch (err) {
    fail(res, err);
  }
});

admin.patch('/projects/:id', async (req, res) => {
  const sc = S(res);
  const parsed = patchProject.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues.map((i) => i.message).join('; ') });
    return;
  }
  const id = Number(req.params.id);
  const { enhancedSecurity, autoDeploy, autopilot, previewKind, extraSecrets, prodApproval, ...rest } = parsed.data;
  if (extraSecrets !== undefined) {
    try {
      await sc.projects.setExtraSecrets(id, extraSecrets);
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
      return;
    }
  }
  if (prodApproval !== undefined) {
    try { await sc.projects.setProdApproval(id, prodApproval, 'web'); } catch (err) { res.status(400).json({ error: (err as Error).message }); return; }
  }
  if (autoDeploy !== undefined) await sc.projects.setAutoDeploy(id, autoDeploy, 'web');
  if (autopilot !== undefined) await sc.projects.setAutopilot(id, autopilot, 'web');
  if (previewKind !== undefined) await sc.projects.setPreviewKind(id, previewKind);
  // Turning it off is allowed here only: the web app asks for confirmation first.
  try {
    const updated = (enhancedSecurity !== undefined ? await sc.projects.setEnhancedSecurity(id, enhancedSecurity, 'web') : null) ?? null;
    const final = Object.keys(rest).length ? await sc.projects.update(id, rest) : updated ?? (await sc.projects.get(id));
    if (!final) res.status(404).json({ error: 'Not found' });
    else res.json(final);
  } catch (err) {
    fail(res, err);
  }
});

// The owner's defaults for sizing and review style (every project, unless it overrides them).
admin.get('/settings/defaults', async (_req, res) => {
  res.json({ definitions: SETTING_DEFS.filter((d) => d.group === 'Sizing'), values: { ...Object.fromEntries(SETTING_DEFS.filter((d) => d.group === 'Sizing').map((d) => [d.key, d.default])), ...(await S(res).projects.defaults()) } });
});
admin.put('/settings/defaults', async (req, res) => {
  try {
    const values = await S(res).projects.setDefaults(req.body, 'web');
    res.json({ definitions: SETTING_DEFS.filter((d) => d.group === 'Sizing'), values: { ...Object.fromEntries(SETTING_DEFS.filter((d) => d.group === 'Sizing').map((d) => [d.key, d.default])), ...values } });
  } catch (err) { fail(res, err); }
});

// Per-project settings (settings.ts): defaults in code, changes stored with who and when.
admin.get('/projects/:id/settings', async (req, res) => {
  const id = Number(req.params.id);
  if (!(await S(res).projects.get(id))) { res.status(404).json({ error: 'Not found' }); return; }
  res.json({ definitions: SETTING_DEFS, values: await S(res).projects.settings(id) });
});

admin.put('/projects/:id/settings', async (req, res) => {
  const id = Number(req.params.id);
  const sc = S(res);
  const current = await sc.projects.get(id);
  if (!current) { res.status(404).json({ error: 'Not found' }); return; }
  try {
    const patch = req.body as Record<string, unknown>;
    const values = await sc.projects.setSettings(id, patch, 'web');
    // The staging sync switch lives in GitHub too (a repo variable the deploy workflow reads), OP #538.
    const warning = typeof patch?.staging_sync === 'boolean'
      ? await pushStagingSync(github, { owner: current.repoOwner, name: current.repoName }, patch.staging_sync)
      : null;
    res.json({ definitions: SETTING_DEFS, values, ...(warning ? { warning } : {}) });
  } catch (err) {
    fail(res, err);
  }
});

// Staging sync (OP #538): is staging behind the default branch, does GitHub skip the sync job, and a one-off sync.
admin.get('/projects/:id/staging', async (req, res) => {
  const id = Number(req.params.id);
  const sc = S(res);
  try {
    const p = await sc.projects.get(id);
    if (!p) { res.status(404).json({ error: 'Not found' }); return; }
    const on = (await sc.projects.settings(id))?.staging_sync !== false;
    res.json(await readStagingStatus(github, { owner: p.repoOwner, name: p.repoName }, p.defaultBranch, on));
  } catch (err) { fail(res, err); }
});

admin.post('/projects/:id/staging/sync', async (req, res) => {
  const id = Number(req.params.id);
  const sc = S(res);
  try {
    const p = await sc.projects.get(id);
    if (!p) { res.status(404).json({ error: 'Not found' }); return; }
    const repo = { owner: p.repoOwner, name: p.repoName };
    const result = await syncStagingNow(github, repo, p.defaultBranch);
    console.log(`Sync staging now for ${p.slug}: ${result.text}`);
    const on = (await sc.projects.settings(id))?.staging_sync !== false;
    res.status(result.ok ? 200 : 409).json({ ...result, status: await readStagingStatus(github, repo, p.defaultBranch, on) });
  } catch (err) { fail(res, err); }
});

// Autopilot templates: created once, applied to any or all projects, or chosen when adding a project.
const templateBody = z.object({ name: z.string().trim().min(1).max(60), settings: autopilotPatch });
const withWarnings = <T extends { settings: Parameters<typeof autopilotWarnings>[0] }>(t: T) => ({ ...t, warnings: autopilotWarnings({ ...t.settings, enabled: true }) });

admin.get('/autopilot/templates', async (_req, res) => {
  res.json({ templates: (await S(res).autopilotTemplates.list()).map(withWarnings), defaults: { standard: DEFAULT_AUTOPILOT, owner: OWNER_AUTOPILOT } });
});

admin.post('/autopilot/templates', async (req, res) => {
  const parsed = templateBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') });
    return;
  }
  res.status(201).json(withWarnings(await S(res).autopilotTemplates.save(parsed.data.name, normalizeAutopilot(parsed.data.settings))));
});

admin.delete('/autopilot/templates/:id', async (req, res) => {
  res.status((await S(res).autopilotTemplates.remove(Number(req.params.id))) ? 204 : 404).end();
});

admin.post('/autopilot/templates/:id/apply', async (req, res) => {
  const parsed = z.object({ projectIds: z.union([z.literal('all'), z.array(z.number().int()).max(200)]) }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'projectIds: "all" or a list of project ids' });
    return;
  }
  try {
    res.json(await S(res).projects.applyAutopilotTemplate(Number(req.params.id), parsed.data.projectIds, 'web'));
  } catch (err) {
    res.status(404).json({ error: (err as Error).message });
  }
});

admin.delete('/projects/:id', async (req, res) => {
  const sc = S(res);
  const ok = await sc.projects.remove(Number(req.params.id)).catch(() => false);
  res.status(ok ? 204 : 404).end();
});

admin.get('/tasks', async (req, res) => {
  const sc = S(res);
  const projectId = req.query.project ? Number(req.query.project) : undefined;
  // The Tasks page filters, searches and pages these itself. The plan can be
  // long and the list doesn't show it.
  // Reading never waits on GitHub: stale run flags and merged-not-live tasks are settled by the background sweep.
  const tasks = await sc.tasks.list({ projectId, limit: 500 });
  const extras = await taskExtras(tasks);
  const out = [];
  for (const { plan: _plan, ...rest } of attachWaits(tasks)) out.push({ ...rest, ...(extras.get(rest.id) ?? {}) });
  res.json(out);
});

// OP #804: the page that is open asks for the items it shows to be read from GitHub (bounded wait, minimum gap per item).
// Only items the person may see are read; the page then loads the list again.
admin.post('/reconcile', async (req, res) => {
  try {
    const sc = S(res);
    const b = (req.body ?? {}) as { taskIds?: unknown; featureIds?: unknown };
    const nums = (v: unknown): number[] => (Array.isArray(v) ? v.map(Number).filter((n) => Number.isInteger(n) && n > 0).slice(0, 60) : []);
    const taskIds: number[] = [];
    for (const id of nums(b.taskIds)) if (await sc.tasks.get(id).catch(() => null)) taskIds.push(id);
    const featureIds: number[] = [];
    for (const id of nums(b.featureIds)) if (await sc.features.get(id).then(() => true).catch(() => false)) featureIds.push(id);
    res.json(await reconcileOnOpen({ taskIds, featureIds }));
  } catch (err) { fail(res, err); }
});

// The Sketches area: open and kept sketches as thumbnail cards. Not tasks: no number, no notifications.
admin.get('/sketches', async (req, res) => {
  res.json(await sketchCards(req.query.project ? Number(req.query.project) : undefined, S(res).userId));
});
const sketchAct = (fn: (id: string, body: Record<string, unknown>, sc: Scope) => Promise<{ ok: boolean; message?: string; text?: string }>) =>
  async (req: Request, res: Response) => {
    try {
      const r = await fn(String(req.params.id), (req.body ?? {}) as Record<string, unknown>, S(res));
      res.status(r.ok ? 200 : 400).json(r.ok ? { text: r.text } : { error: r.message });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  };
admin.post('/sketches/:id/keep', sketchAct(async (id, _b, sc) => {
  const r = await sc.sketches.keep(id);
  return r.ok ? { ok: true, text: `Kept version ${r.value.version} of "${r.value.sketch.title}" on ${r.value.branch}.` } : r;
}));
admin.post('/sketches/:id/make-real', sketchAct(async (id, body, sc) => {
  const r = await sc.sketches.makeReal([id], typeof body.extra === 'string' ? body.extra : '');
  return r.ok ? { ok: true, text: `Started ${r.value.task.ref} from "${r.value.sketches[0]!.title}".` } : r;
}));
admin.post('/sketches/:id/discard', sketchAct(async (id, _b, sc) => {
  const r = await sc.sketches.discard(id);
  return r.ok ? { ok: true, text: `Discarded "${r.value.title}".` } : r;
}));

// Real actions from the Tasks page. Each answers in one sentence for the UI.
const act = (fn: (id: number, body: Record<string, unknown>, sc: Scope) => Promise<unknown>) =>
  async (req: Request, res: Response) => {
    try {
      res.json(await fn(Number(req.params.id), (req.body ?? {}) as Record<string, unknown>, S(res)));
    } catch (err) {
      fail(res, err);
    }
  };

// Pull requests opened outside OpenPocket (OP #582): listed with the tasks, adopted or closed from there.
admin.get('/untracked', async (req, res) => {
  try {
    res.json(await S(res).untracked.list(req.query.project ? Number(req.query.project) : undefined));
  } catch (err) {
    fail(res, err);
  }
});
admin.post('/untracked/:id/track', act(async (id, body, sc) => {
  const t = await sc.untracked.track(id, typeof body?.note === 'string' ? body.note : undefined);
  return { text: `Tracking it as ${t.ref}. It gets checks, a preview and the normal way to go live.`, id: t.id };
}));
admin.get('/untracked/:id/preview', async (req, res) => {
  try {
    res.json(await S(res).untracked.preview(Number(req.params.id)));
  } catch (err) {
    fail(res, err);
  }
});
admin.post('/untracked/:id/close', act(async (id, body, sc) => ({ text: await sc.untracked.close(id, typeof body?.comment === 'string' ? body.comment : typeof body?.note === 'string' ? body.note : undefined) })));

admin.post('/tasks/:id/stop', act(async (id, _body, sc) => {
  await sc.svc.stopTask(id);
  return { text: 'Paused. The work so far is kept on the branch.' };
}));

// Filing a finished task away by hand, or bringing it back to Active.
admin.post('/tasks/:id/archive', act(async (id, body, sc) => ({ text: await sc.svc.archiveTask(id, typeof body.reason === 'string' ? body.reason : null) })));
admin.post('/tasks/:id/unarchive', act(async (id, _body, sc) => ({ text: await sc.svc.unarchiveTask(id) })));

admin.post(`/tasks/:id/${RUN_ON_GITHUB_ACTION.path}`, act(async (id, _body, sc) => ({ text: await sc.svc.runOnGithubInstead(id) })));
admin.post('/tasks/:id/rerun-preview', act(async (id, _body, sc) => ({ text: await sc.svc.rerunPreview(id) })));
// The task's preview switch (OP #534): { preview: true | false | null }, null = back to the guess.
admin.post('/tasks/:id/rename', act(async (id, body, sc) => ({ text: await sc.svc.renameTask(id, body.title) })));
admin.post('/tasks/:id/preview-choice', act(async (id, body, sc) => ({ text: await sc.svc.setPreviewChoice(id, body.preview === true ? true : body.preview === false ? false : null) })));
// Fast mode (OP #557): the task's checks choice { mode: 'full' | 'cheap' | 'none' | null } and the answer to the offline-machine prompt { choice: 'github' | 'wait' }.
admin.post('/tasks/:id/checks-mode', act(async (id, body, sc) => ({ text: await sc.svc.setChecksChoice(id, body.mode ?? null) })));
admin.post('/tasks/:id/start-failure', act(async (id, body, sc) => ({ text: await sc.svc.answerStartFailure(id, body.choice) })));
admin.post('/tasks/:id/preview-place', act(async (id, body, sc) => ({ text: await sc.svc.setTaskPreviewPlace(id, body.choice) })));
admin.post('/tasks/:id/host-offline', act(async (id, body, sc) => ({ text: await sc.svc.answerHostOffline(id, body.choice) })));
admin.post('/tasks/:id/full-check', act(async (id, _body, sc) => ({ text: await sc.svc.requestFullCheck(id) })));
admin.post('/tasks/:id/stop-deploy', act(async (id, _body, sc) => ({ text: await sc.svc.stopDeploy(id) })));
admin.post('/tasks/:id/retry-stuck', act(async (id, _body, sc) => ({ text: await sc.svc.retryStuck(id) })));
admin.post('/tasks/:id/mark-live', act(async (id, body, sc) => ({ text: await sc.svc.markLive(id, (body as { override?: boolean } | undefined)?.override === true) })));
// Database change approval from the web: same code check as approve_database_change.
admin.get('/tasks/:id/schema', act(async (id, _body, sc) => {
  const v = await sc.svc.schemaApprovalView(id);
  if (!v) throw new Error('Nothing is waiting for a database change on that task.');
  return v;
}));
admin.post('/tasks/:id/schema/code', act(async (id, _body, sc) => sc.svc.requestSchemaCode(id)));
admin.post('/tasks/:id/schema/approve', async (req, res) => {
  const sc = S(res);
  try {
    const r = await sc.svc.approveSchemaWeb(Number(req.params.id), String((req.body ?? {}).code ?? ''));
    res.status(r.ok ? 200 : 400).json(r.ok ? { text: r.text } : { error: r.text });
  } catch (err) {
    fail(res, err);
  }
});
admin.post('/tasks/:id/manual-done', act(async (id, _body, sc) => ({ text: await sc.svc.manualDone(id) })));

const depList = z.array(z.object({ task_id: z.number().int(), criterion: z.enum(['after_ready', 'after_merged', 'after_in_feature', 'after_live']).optional() }));
const createBody = z.object({
  projectId: z.number().int(),
  plan: z.string().trim().min(1, 'Write the description first.'),
  title: z.string().trim().optional(),
  dependsOn: depList.optional(),
  backlog: z.boolean().optional(),
  type: z.enum(['change', 'planning']).optional(),
  kind: z.enum(['planning', 'diagnosis', 'design', 'preview', 'review', 'database', 'workflow']).optional(),
  symptom: z.string().trim().optional(),
  since: z.string().trim().optional(),
  featureId: z.number().int().positive().nullable().optional(),
});
admin.post('/tasks', async (req, res) => {
  const sc = S(res);
  const parsed = createBody.safeParse(req.body);
  if (!parsed.success) return void res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Bad request' });
  try {
    const b = parsed.data;
    const project = await sc.projects.get(b.projectId);
    if (!project) return void res.status(400).json({ error: 'Pick a project.' });
    const task = await sc.svc.startTask(project, b.title || sc.svc.deriveTitle(b.plan), b.plan, b.dependsOn, b.backlog === true, b.type ?? 'change', b.kind, undefined, undefined, b.featureId ?? null, { symptom: b.symptom, since: b.since });
    res.json({ text: task.state === 'backlog' ? `Added ${task.ref}, not started (Needs action).` : task.state === 'awaiting' ? `Created ${task.ref}; it starts when what it waits for is done.` : `Started ${task.ref}.`, id: task.id });
  } catch (err) {
    fail(res, err);
  }
});
admin.get('/tasks/:id/plan', async (req, res) => {
  const sc = S(res);
  try { res.json(await sc.svc.planView(Number(req.params.id))); } catch (err) { fail(res, err); }
});
admin.get('/tasks/:id/diagnosis', async (req, res) => {
  const sc = S(res);
  try { res.json(await sc.svc.diagnosisView(Number(req.params.id))); } catch (err) { fail(res, err); }
});
admin.post('/tasks/:id/diagnosis/fix-task', act(async (id, body, sc) => {
  const parsed = z.object({ fixes: z.array(z.number().int()).max(20).optional(), start: z.boolean().optional() }).safeParse(body);
  if (!parsed.success) throw new Error(parsed.error.issues[0]?.message ?? 'Bad request');
  return await sc.svc.turnDiagnosisIntoTask(id, parsed.data.fixes ?? [], parsed.data.start === true);
}));
admin.post('/tasks/:id/plan/answer', act(async (id, body, sc) => {
  const parsed = z.object({ question: z.string().min(1), answer: z.string().trim().min(1, 'Type an answer first.') }).safeParse(body);
  if (!parsed.success) throw new Error(parsed.error.issues[0]?.message ?? 'Bad answer');
  return await sc.svc.answerPlanQuestion(id, parsed.data.question, parsed.data.answer);
}));
admin.post('/tasks/:id/plan/done', act(async (id, _body, sc) => await sc.svc.commitPlanAnswers(id)));
admin.post('/tasks/:id/plan/spawn', act(async (id, body, sc) => {
  const parsed = z.object({ tasks: z.array(z.object({ title: z.string(), brief: z.string(), after: z.number().int().nullable().optional() })), mode: z.enum(['chain', 'one_task', 'milestones', 'computer']).optional(), groups: z.array(z.object({ title: z.string(), steps: z.array(z.number().int()) })).optional(), replace: z.array(z.number().int()).optional() }).safeParse(body);
  if (!parsed.success) throw new Error('Expected { tasks: [{ title, brief, after }], mode?, groups?, replace? }');
  return await sc.svc.spawnTasksFromPlan(id, parsed.data.tasks, parsed.data.mode, parsed.data.groups, parsed.data.replace);
}));
admin.post('/tasks/:id/computer-pushed', act(async (id, _body, sc) => ({ text: await sc.svc.computerPushed(id) })));
admin.post('/tasks/:id/start-backlog', act(async (id, _body, sc) => ({ text: await sc.svc.startBacklogTask(id) })));
admin.post('/tasks/:id/edit', act(async (id, body, sc) => {
  const parsed = z.object({ projectId: z.number().int().optional(), plan: z.string().optional(), title: z.string().optional(), dependsOn: depList.optional(), kind: z.enum(['design', 'preview', 'review', 'database', 'workflow']).nullable().optional() }).safeParse(body);
  if (!parsed.success) throw new Error('Bad edit');
  return { text: await sc.svc.editBacklogTask(id, { ...parsed.data, depends: parsed.data.dependsOn }) };
}));
admin.post('/tasks/:id/start-now', act(async (id, _body, sc) => ({ text: await sc.svc.startAwaitingNow(id) })));
const depsBody = z.object({ dependsOn: z.array(z.object({ task_id: z.number().int(), criterion: z.enum(['after_ready', 'after_merged', 'after_in_feature', 'after_live']).optional() })) });
admin.post('/tasks/:id/dependencies', act(async (id, body, sc) => {
  const parsed = depsBody.safeParse(body);
  if (!parsed.success) throw new Error('Expected { dependsOn: [{ task_id, criterion }] }');
  return { text: await sc.svc.setTaskDependencies(id, parsed.data.dependsOn) };
}));
admin.post('/tasks/:id/schedule', act(async (id, body, sc) => {
  const parsed = depsBody.extend({ instruction: z.string().optional() }).safeParse(body);
  if (!parsed.success) throw new Error('Expected { dependsOn: [{ task_id, criterion }], instruction? }');
  return { text: await sc.svc.scheduleTask(id, parsed.data.dependsOn, parsed.data.instruction) };
}));
admin.post('/tasks/:id/unschedule', act(async (id, _body, sc) => ({ text: await sc.svc.unscheduleTask(id) })));
admin.post('/tasks/chain', async (req, res) => {
  const parsed = z.object({ ids: z.array(z.number().int()).min(2), instruction: z.string().optional() }).safeParse(req.body);
  if (!parsed.success) return void res.status(400).json({ error: 'Expected { ids: [n, n, ...], instruction? }' });
  try {
    res.json({ text: await S(res).svc.chainTasks(parsed.data.ids, parsed.data.instruction) });
  } catch (err) {
    fail(res, err);
  }
});
admin.post('/tasks/:id/close', act(async (id, body, sc) => ({ text: await sc.svc.closeTask(id, body?.confirmOpen === true) })));

admin.post('/tasks/:id/fix', act(async (id, body, sc) => {
  const task = await sc.tasks.get(id);
  if (!task) throw new Error('Not found');
  const text = sendBackText(task, body.text);
  const after = Array.isArray(body.after) ? body.after.map(Number).filter((n) => Number.isInteger(n) && n > 0) : [];
  const crit = body.afterCriterion === 'after_in_feature' ? 'after_in_feature' : body.afterCriterion === 'after_merged' ? 'after_merged' : 'after_live';
  const r = await sc.svc.continueTask(id, text, after, 'owner', crit);
  if (after.length) return { text: `Stored. It is sent when ${after.map((n) => `#${n}`).join(', ')} ${after.length === 1 ? 'is' : 'are'} ${afterWord(crit)}.` };
  return { text: r.queued ? 'Queued. It starts when the current run finishes.' : 'Sent back. Claude is on it.' };
}));

// Both targets go straight through on one tap (the page asks first). Prod joins
// the project's batch (about 10 seconds, then one deploy). The spoken code
// belongs to the MCP tools only.
admin.post('/tasks/:id/deploy', act(async (id, body, sc) => {
  const target = body.target === 'staging' ? 'staging' : 'prod';
  const waiting = await sc.team.gateDeploy(id, target);
  if (waiting) return { text: waiting };
  if (body.target === 'staging') {
    // Apps on Vercel go through "put on staging" (merge to main, wait for READY); others keep the staging branch.
    const hash = typeof body.approvedHash === 'string' ? body.approvedHash : undefined;
    return { text: await sc.svc.putOnStaging(id, hash) };
  }
  const after = Array.isArray(body.after) ? body.after.map(Number).filter((n) => Number.isInteger(n) && n > 0) : [];
  return { text: await sc.svc.deployToProdWeb(id, after, body.afterCriterion === 'after_in_feature' ? 'after_in_feature' : body.afterCriterion === 'after_merged' ? 'after_merged' : 'after_live') };
}));
admin.post('/tasks/:id/cancel-send-after', act(async (id, _body, sc) => ({ text: await sc.svc.cancelSendAfter(id) })));
admin.post('/tasks/:id/find-out', act(async (id, _body, sc) => sc.svc.findOutWhatFailed(id)));
admin.post('/tasks/:id/rerun-failed', act(async (id, _body, sc) => ({ text: await sc.svc.rerunFailedChecks(id) })));
// A merged task whose prod deploy failed goes live with the task that fixes the pipeline.
admin.post('/tasks/:id/goes-live', act(async (id, body, sc) => ({ text: await sc.svc.goesLiveWith(id, Number(body.fixId) || undefined) })));
admin.post('/tasks/:id/cancel-deploy-after', act(async (id, _body, sc) => ({ text: await sc.svc.cancelDeployAfter(id) })));

// Bulk actions on the Tasks page. One tap each, like the single buttons; the list says what was left out and why.
const bulkIds = (body: Record<string, unknown>): number[] => {
  const ids = Array.isArray(body.ids) ? body.ids.map(Number).filter((n) => Number.isInteger(n) && n > 0) : [];
  if (!ids.length) throw new Error('Choose at least one task.');
  if (ids.length > 50) throw new Error('Choose 50 tasks or fewer at a time.');
  return ids;
};
const bulkOut = (): BulkOutcome => ({ ids: [], skipped: [] });
admin.post('/bulk/deploy', act(async (_id, body, sc) => { const o = bulkOut(); return { text: await sc.svc.deployManyToProd(bulkIds(body), undefined, false, 'web', o), ...o }; }));
admin.post('/bulk/send-back', act(async (_id, body, sc) => { const o = bulkOut(); return { text: await sc.svc.sendBackManyToUpdate(bulkIds(body), o), ...o }; }));
admin.post('/bulk/archive', act(async (_id, body, sc) => { const o = bulkOut(); return { text: await sc.svc.archiveMany(bulkIds(body), typeof body.reason === 'string' ? body.reason : null, o), ...o }; }));

// Takes a task out of its prod batch while the window is open.
// OP #652: move the project to another repository (org owner/admin, confirm required).
admin.post('/projects/:id/move', async (req, res) => {
  try {
    const r = await S(res).projects.move(Number(req.params.id), String(req.body?.repo ?? ''), req.body?.confirm === true);
    res.json({ text: r.text, steps: r.steps, project: r.project });
  } catch (err) { fail(res, err); }
});
admin.post('/projects/:id/release-prod-lock', act(async (id, _body, sc) => ({ text: await sc.svc.releaseProdLock(id) })));
admin.post('/tasks/:id/unqueue', act(async (id, _body, sc) => ({ text: await sc.svc.removeFromProdBatch(id) })));

admin.post('/tasks/:id/refresh', async (req, res) => {
  const sc = S(res);
  try {
    res.json(await sc.svc.refresh(Number(req.params.id)));
  } catch (err) {
    res.status(404).json({ error: (err as Error).message });
  }
});

// The progress bar of a card: real steps of the run now going, null when none.
admin.get('/tasks/:id/progress', async (req, res) => {
  const sc = S(res);
  const task = await sc.tasks.get(Number(req.params.id));
  const project = task ? await sc.projects.get(task.projectId) : null;
  if (!task || !project) return void res.status(404).json({ error: 'No such task' });
  if (config.isPreview) return void res.json(null);
  res.json(await taskProgress(task, project).catch(() => null));
});

// Runs on the owner's machines (OP #528): the task's runs, and the run log read live like a GitHub run's.
// `after` is how many characters of the log the page already has (the `to` of its last read).
admin.get('/tasks/:id/machine-runs', async (req, res) => {
  const task = await S(res).tasks.get(Number(req.params.id));
  if (!task) return void res.status(404).json({ error: 'No such task' });
  res.json(await machineRunsOfTask(task.id));
});
admin.get('/tasks/:id/machine-log', async (req, res) => {
  const task = await S(res).tasks.get(Number(req.params.id));
  if (!task) return void res.status(404).json({ error: 'No such task' });
  const jobId = num(req.query.job) ?? (await machineRunsOfTask(task.id, 1))[0]?.jobId;
  if (jobId === undefined) return void res.status(404).json({ error: 'This task has not run on a machine.' });
  const out = await readLog(task.id, jobId, num(req.query.after) ?? null);
  if (!out) return void res.status(404).json({ error: 'No such run for this task' });
  res.json({ ...out, title: task.title, number: task.number, projectName: task.projectName });
});

// The live feed on the task card. `after` is the last event id already shown.
admin.get('/tasks/:id/events', async (req, res) => {
  const sc = S(res);
  const after = req.query.after !== undefined ? Number(req.query.after) : undefined;
  try {
    res.json(await sc.events.list(Number(req.params.id), { after: Number.isFinite(after) ? after : undefined, limit: 200 }));
  } catch (err) {
    fail(res, err);
  }
});

// The Activity page. `before` is the oldest activity id already shown.
const num = (v: unknown): number | undefined => {
  const n = typeof v === 'string' && v !== '' ? Number(v) : NaN;
  return Number.isFinite(n) ? n : undefined;
};

admin.get('/activity', async (req, res) => {
  const sc = S(res);
  res.json(
    await sc.activity.list({
      projectId: num(req.query.project),
      activeOnly: req.query.active === '1',
      before: num(req.query.before),
      limit: num(req.query.limit) ?? 50,
    }),
  );
});

// The conflict count shown above History.
admin.get('/conflicts', async (req, res) => {
  res.json(await S(res).rounds.conflictCounts(num(req.query.project)));
});

// File tracking (OP #635): the files a task declared and edited with its overlaps, and the numbers shown above History.
admin.get('/tasks/:id/files', act(async (id, _b, sc) => sc.files.view(id)));
admin.get('/file-measures', async (req, res) => {
  const m = await S(res).files.measures(num(req.query.project));
  res.json({ ...m, lines: measureLines(m) });
});

// History: one row per round of work on a task.
admin.get('/rounds', async (req, res) => {
  const sc = S(res);
  res.json(
    await sc.rounds.list({
      projectId: num(req.query.project),
      taskId: num(req.query.task),
      q: typeof req.query.q === 'string' ? req.query.q : undefined,
      before: num(req.query.before),
      limit: num(req.query.limit) ?? 50,
    }),
  );
});

// One task with its timeline of events.
admin.get('/tasks/:id', async (req, res) => {
  const sc = S(res);
  const id = Number(req.params.id);
  const task = Number.isFinite(id) ? await sc.tasks.get(id) : null;
  if (!task) {
    res.status(404).json({ error: 'Not found' });
    return;
  }
  // Admin only (this router sits behind the login): the brief can hold sensitive text.
  res.json({ task, request: await sc.requests.get(id), activity: (await sc.activity.list({ taskId: id, limit: 200 })).reverse() });
});

// Plain comments on a task: any stage, never start a run.
admin.get('/tasks/:id/comments', act(async (id, _b, sc) => ({ comments: await sc.comments.list(id) })));
admin.post('/tasks/:id/comments', act(async (id, body, sc) => ({ comment: await sc.comments.add(id, cleanComment(body.text)) })));
admin.delete('/tasks/:id/comments/:commentId', async (req, res) => {
  try {
    res.json({ ok: await S(res).comments.remove(Number(req.params.id), Number(req.params.commentId)) });
  } catch (err) {
    fail(res, err);
  }
});

// A 3D model or PNG render the task's PR changed, read from its branch with OpenPocket's GitHub
// access (private repos too). Behind the login; nothing public.
admin.get('/tasks/:id/file', async (req, res) => {
  const sc = S(res);
  const task = await sc.tasks.get(Number(req.params.id));
  const project = task ? await sc.projects.get(task.projectId) : null;
  const path = typeof req.query.path === 'string' ? req.query.path : '';
  const type = mediaType(path);
  if (!task || !project || !type || ![...task.models, ...task.images].some((m) => m.path === path)) {
    res.status(404).json({ error: 'Not found' });
    return;
  }
  const r = await github.readFileBytes({ owner: project.repoOwner, name: project.repoName }, path, task.branch);
  if (r.kind !== 'file' || !r.buffer) {
    res.status(404).json({ error: 'The file is not on the branch (any more)' });
    return;
  }
  res.setHeader('Content-Type', type);
  res.setHeader('Cache-Control', 'private, max-age=300');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.send(r.buffer);
});

// A screenshot of the task, read from the bucket. Behind the login.
admin.get('/tasks/:id/shot', async (req, res) => {
  const task = await S(res).tasks.get(Number(req.params.id));
  const name = typeof req.query.name === 'string' ? req.query.name : '';
  if (!task || !shotsEnabled() || !validShotName(name) || !task.shots.some((s) => s.name === name)) {
    res.status(404).json({ error: 'Not found' });
    return;
  }
  const bytes = await getShot(shotObject(task.id, name));
  if (!bytes) {
    res.status(404).json({ error: 'The screenshot has expired' });
    return;
  }
  res.setHeader('Content-Type', 'image/png');
  res.setHeader('Cache-Control', 'private, max-age=300');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.send(bytes);
});

// GitHub run steps and failed-log tails, fetched only when asked for.
admin.get('/tasks/:id/details', async (req, res) => {
  const sc = S(res);
  const task = await sc.tasks.get(Number(req.params.id));
  const project = task ? await sc.projects.get(task.projectId) : null;
  if (!task || !project) {
    res.status(404).json({ error: 'Not found' });
    return;
  }
  res.json({ text: await taskDetails({ owner: project.repoOwner, name: project.repoName }, task) });
});

// ---- Features (OP #558, plan #554 part 4) ------------------------------------------------------------------------------
// Every route goes through `scope.features`, which checks the role on the project. Reasons are optional on every decision.
const reasonOf = (b: Record<string, unknown>): string | undefined => (typeof b.reason === 'string' ? b.reason : undefined);
admin.get('/features', async (req, res) => {
  try { res.json(await S(res).features.list(req.query.projectId ? Number(req.query.projectId) : undefined)); } catch (err) { fail(res, err); }
});
admin.post('/features', async (req, res) => {
  try {
    const b = (req.body ?? {}) as Record<string, unknown>;
    const f = await S(res).features.create(Number(b.projectId), String(b.title ?? ''), Array.isArray(b.taskIds) ? b.taskIds.map(Number) : []);
    res.json({ text: `Created feature #${f.number}.`, id: f.id });
  } catch (err) { fail(res, err); }
});
admin.get('/features/candidates', async (req, res) => {
  try { res.json(await S(res).features.candidates(Number(req.query.projectId))); } catch (err) { fail(res, err); }
});
// OP #686: a feature is OP-F31 in every address; the internal id of an old link still resolves.
const actFeature = (fn: (id: number, body: Record<string, unknown>, sc: Scope) => Promise<unknown>) =>
  async (req: Request, res: Response) => {
    try { const sc = S(res); res.json(await fn(await sc.features.resolve(req.params.id), (req.body ?? {}) as Record<string, unknown>, sc)); } catch (err) { fail(res, err); }
  };
admin.get('/features/:id', async (req, res) => {
  try { const sc = S(res); res.json(await sc.features.get(await sc.features.resolve(req.params.id))); } catch (err) { fail(res, err); }
});
admin.post('/features/:id/tasks', actFeature(async (id, body, sc) => ({ text: await sc.features.addTask(id, Number(body.taskId)) })));
admin.post('/features/:id/move', actFeature(async (id, body, sc) => ({ text: await sc.features.move(id, body.direction === 'back' ? 'back' : 'next', reasonOf(body)) })));
admin.put('/features/:id/preview-choice', actFeature(async (id, body, sc) => sc.features.setPreviewChoice(id, body.choice)));
admin.put('/features/:id/runs-with', actFeature(async (id, body, sc) => sc.features.setRunsWith(id, { machine: body.machine, agent: body.agent })));
admin.delete('/features/:id', actFeature(async (id, _b, sc) => ({ text: await sc.features.remove(id) })));
admin.post('/features/:id/bring-in-main', actFeature(async (id, _b, sc) => ({ text: await sc.features.bringInMain(id) })));
admin.post('/features/:id/stop-checks', actFeature(async (id, _b, sc) => ({ text: await sc.features.stopChecks(id) })));
admin.post('/features/:id/stop-deploy', actFeature(async (id, _b, sc) => ({ text: await sc.features.stopDeploy(id) })));
admin.post('/features/:id/retry-deploy', actFeature(async (id, _b, sc) => ({ text: await sc.features.retryDeploy(id) })));
admin.post('/features/:id/go-first', actFeature(async (id, body, sc) => ({ text: await sc.features.goFirst(id, reasonOf(body)) })));
admin.post('/features/:id/revert', actFeature(async (id, body, sc) => ({ text: await sc.features.revert(id, reasonOf(body)) })));
admin.post('/features/:id/board', actFeature(async (id, body, sc) => ({ text: await sc.features.moveTo(id, body.to) })));
admin.post('/features/:id/rename', actFeature(async (id, body, sc) => ({ text: await sc.features.rename(id, body.title) })));
admin.post('/features/:id/comments', actFeature(async (id, body, sc) => ({ text: await sc.features.comment(id, body.text) })));
// Task actions in a feature: the id is the task's.
admin.get('/tasks/:id/feature', act(async (id, _b, sc) => sc.features.ofTask(id)));
admin.post('/tasks/:id/feature/approve', act(async (id, body, sc) => ({ ...(await sc.features.approve(id, reasonOf(body))) })));
admin.post('/tasks/:id/feature/reject', act(async (id, body, sc) => ({ text: await sc.features.reject(id, reasonOf(body)) })));
admin.post('/tasks/:id/feature/take-out', act(async (id, body, sc) => ({ text: await sc.features.takeOut(id, reasonOf(body)) })));
admin.post('/tasks/:id/feature/put-back', act(async (id, _b, sc) => ({ text: await sc.features.putBack(id) })));
admin.post('/tasks/:id/feature/move', act(async (id, body, sc) => ({ text: await sc.features.moveTask(id, (body ?? {}) as { featureId?: unknown; newTitle?: unknown }) })));
admin.post('/tasks/:id/feature/leave', act(async (id, body, sc) => ({ text: await sc.features.leave(id, typeof (body as { featureId?: unknown } | null)?.featureId === 'number' ? (body as { featureId: number }).featureId : null) })));
admin.put('/projects/:id/feature-rules', act(async (id, body, sc) => ({
  rules: await sc.features.setRules(id, {
    useStaging: typeof body.useStaging === 'boolean' ? body.useStaging : undefined,
    requireQa: typeof body.requireQa === 'boolean' ? body.requireQa : undefined,
    checksMode: body.checksMode as 'full' | 'cheap' | 'none' | undefined,
  }),
})));
