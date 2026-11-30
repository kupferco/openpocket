// Real implementations behind the first-run journey (routes/firstrun.ts). Hosted (multi mode with the GitHub
// App): the real install, key, repo and Vercel calls. A preview has no GitHub at all: the same screens run on
// the fresh test user, the install is the stand-in from githubinstall.ts, and "Start project" makes only the
// project row (no repo, no pull request), which the reply says.
import { pool } from './db.js';
import { config } from './config.js';
import { githubApp } from './idp.js';
import { engineDeps, pgKeyStore } from './enginewire.js';
import { pgAppStore } from './githubappstore.js';
import { chooseProject, reposFor, userToken } from './githubsignin.js';
import { createRepoForMe } from './reposcreate.js';
import { checkKeyShape, last4, saveApiKey } from './apikey.js';
import { installLink } from './routes/githubinstall.js';
import { freshLoginEnabled } from './previewfresh.js';
import { scope } from './scope.js';
import { createProject } from './repos/projects.js';
import { createSetupTask } from './setuptask.js';
import { listConnections } from './repos/connections.js';
import { FirstRunError, type FirstRunDeps, type StartedProject } from './routes/firstrun.js';
import type { NewProjectInput } from './firstrun.js';
import { CopilotApi } from './copilot.js';

const login = async (userId: number): Promise<string | null> => (await pool.query<{ login: string }>('SELECT login FROM users WHERE id = $1', [userId])).rows[0]?.login ?? null;

async function startSetupTask(projectId: number, prUrl: string | null, standIn: string | null = null): Promise<void> {
  const name = (await pool.query<{ name: string | null; repo_name: string }>('SELECT name, repo_name FROM projects WHERE id = $1', [projectId])).rows[0];
  if (!name) return;
  // Best effort: a failed setup task never fails the project that was just made.
  await createSetupTask(projectId, name.name ?? name.repo_name, prUrl, standIn).catch((e) => console.error('setup task failed', e));
}

async function ai(userId: number) {
  const r = (await pool.query<{ engine_default: string | null; api_key_last4: string | null }>(
    'SELECT u.engine_default, s.api_key_last4 FROM users u LEFT JOIN user_settings s ON s.user_id = u.id WHERE u.id = $1', [userId])).rows[0];
  return { copilot: r?.engine_default === 'copilot', key: !!r?.api_key_last4, last4: r?.api_key_last4 ?? null };
}

async function setCopilot(userId: number, on: boolean): Promise<void> {
  const now = await ai(userId);
  if (on && !now.copilot) await pgKeyStore.setDefaultEngine(userId, 'copilot');
  if (!on && now.copilot) await pgKeyStore.setDefaultEngine(userId, now.key ? 'claude_actions' : null);
}

const vercelConn = async (userId: number) => (await listConnections(userId)).find((c) => c.provider === 'vercel' && c.status === 'active') ?? null;

// The name, task key and kind the person chose. A task key someone else in the org already uses keeps the automatic one.
async function nameProject(userId: number, projectId: number, input: Extract<NewProjectInput, { mode: 'new' }>): Promise<string | null> {
  await pool.query('UPDATE projects SET name = $2, app_type = $3, app_types = $5 WHERE id = $1 AND user_id = $4', [projectId, input.name, input.type, userId, input.types]);
  try {
    await pool.query('UPDATE projects SET code = $2 WHERE id = $1 AND user_id = $3', [projectId, input.code, userId]);
    return null;
  } catch (err) {
    if ((err as { code?: string }).code !== '23505') throw err;
    const kept = (await pool.query<{ code: string }>('SELECT code FROM projects WHERE id = $1', [projectId])).rows[0]?.code;
    return `The task code ${input.code} is already used, so it is ${kept}. You can change it in Admin, Projects.`;
  }
}

const common = {
  login,
  async installed(userId: number) { return (await pool.query('SELECT 1 FROM github_installations WHERE user_id = $1 AND suspended_at IS NULL LIMIT 1', [userId])).rowCount! > 0; },
  ai,
  setCopilot,
  async vercel(userId: number) { return (await vercelConn(userId)) !== null; },
  async connectVercel(userId: number, token: string) { await scope(userId).vercel.connect(token); },
  async linkVercel(userId: number, projectId: number) {
    const sc = scope(userId);
    const p = await sc.projects.get(projectId);
    const c = await vercelConn(userId);
    if (!p) throw new FirstRunError('That project is not yours.');
    if (!c) throw new FirstRunError('Connect Vercel first.');
    await sc.vercel.link(p, c.id);
  },
  async hasProject(userId: number) { return (await scope(userId).projects.list()).length > 0; },
};

export function firstRunDeps(): FirstRunDeps | null {
  const app = config.mode === 'multi' ? githubApp() : null;
  const eng = app ? engineDeps() : null;
  if (app && eng) {
    return {
      ...common,
      preview: false,
      signInUrl: '/account/signin?next=/welcome',
      canCreateRepo: !!config.starterTemplate,
      installUrl: (origin) => installLink(app, origin, config.publicUrl),
      async saveKey(userId, key) { await saveApiKey(eng.keys, userId, key); },
      async copilotCheck(userId) {
        const repo = (await reposFor(app, pgAppStore, userId)).flatMap((c) => c.repos)[0];
        if (!repo) return { found: false, reason: 'Install the OpenPocket app on a repo first, so we can check Copilot there.' };
        const found = await new CopilotApi(app.http).findCopilot(await userToken(app, pgAppStore, userId), repo.owner, repo.name).catch(() => null);
        return found ? { found: true, reason: null } : { found: false, reason: `Copilot is not turned on for ${repo.fullName}. Turn it on in your GitHub settings, then press Connect again.` };
      },
      async repos(userId) { return (await reposFor(app, pgAppStore, userId)).flatMap((c) => c.repos.map((r) => ({ fullName: r.fullName, installationId: c.installationId }))); },
      async startProject(userId, input): Promise<StartedProject> {
        let out: StartedProject;
        if (input.mode === 'existing') {
          const made = await chooseProject(app, pgAppStore, userId, input.installationId, input.repo);
          out = { projectId: made.projectId, prUrl: made.prUrl, note: null, link: null };
        } else {
          if (!config.starterTemplate) throw new FirstRunError('Making a new repo is not set up on this OpenPocket yet. Choose an existing project instead.');
          const made = await createRepoForMe(app, pgAppStore, userId, { name: input.slug, template: config.starterTemplate });
          if (made.kind === 'template_link') return { projectId: null, prUrl: null, link: made.templateUrl, note: "GitHub didn't let OpenPocket make the repo, so make it in one tap from the template. Then come back and choose it under Existing project." };
          if (made.kind === 'install_needed') return { projectId: null, prUrl: null, link: made.installUrl, note: `${made.fullName} was made. Give OpenPocket access to it on GitHub, then choose it under Existing project.` };
          out = { projectId: made.projectId, prUrl: made.prUrl, note: await nameProject(userId, made.projectId, input), link: null };
        }
        // Task one: the project's own setup, a real task that follows the setup pull request (OP #576).
        if (out.projectId) await startSetupTask(out.projectId, out.prUrl);
        // Copilot chosen: its checks setup goes by pull request to the new project too (best effort, it says so on /engine).
        if ((await ai(userId)).copilot) await eng.copilotSetup(userId).catch(() => undefined);
        return out;
      },
    };
  }
  if (!freshLoginEnabled(config.environment, config.mode)) return null;
  // A preview: the same screens on the fresh test user, with nothing sent to GitHub.
  return {
    ...common,
    preview: true,
    signInUrl: null,
    canCreateRepo: false,
    installUrl: (origin) => installLink(null, origin, config.publicUrl),
    async saveKey(userId, key) {
      const k = checkKeyShape(key); // the shape only: a preview never calls out with a pasted key, nor keeps it
      await pgKeyStore.setLast4(userId, last4(k));
      if (!(await ai(userId)).copilot) await pgKeyStore.setDefaultEngine(userId, 'claude_actions');
    },
    async copilotCheck() { return { found: true, reason: null }; }, // a preview can't read GitHub: a stand-in
    async repos() { return []; },
    async startProject(userId, input): Promise<StartedProject> {
      if (input.mode === 'existing') throw new FirstRunError("A preview can't read GitHub, so choose New project here.");
      const owner = (await login(userId)) ?? 'preview';
      const p = await createProject({ repoOwner: owner, repoName: input.slug, name: input.name, slug: input.slug, defaultBranch: 'main', stagingUrl: null }, userId);
      const kept = await nameProject(userId, p.id, input);
      await startSetupTask(p.id, `https://github.com/${owner}/${input.slug}/pull/1`, `${config.publicUrl || ''}/`); // a stand-in pull request: a preview has no GitHub
      return { projectId: p.id, prUrl: null, link: null, note: kept ?? 'This is a preview: nothing was made on GitHub and there is no setup pull request.' };
    },
  };
}
