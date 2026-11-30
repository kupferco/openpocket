// "Create a new repo for me" (OP T14, plan 3.1 step 6). Creates a repo from the starter template as
// the signed-in user, makes sure the App can see it, then adds it as a project like any chosen repo.
// Needs an org owner or admin (plan 434 5.1). When GitHub refuses (no permission for personal
// accounts, or the template is not usable), the answer is the one-tap "Use this template" link.
import { GithubApp, GithubAppError } from './githubapp.js';
import { chooseProject, userToken, type AppStore } from './githubsignin.js';

export type CreateRepoResult =
  | { kind: 'created'; fullName: string; projectId: number; prUrl: string | null }
  | { kind: 'template_link'; templateUrl: string; installUrl: string }
  | { kind: 'install_needed'; fullName: string; installUrl: string };

export const REPO_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const ADMIN_ROLES = ['owner', 'admin'];

export const templateUrl = (template: string): string => `https://github.com/${template}/generate`;

export async function createRepoForMe(app: GithubApp, store: AppStore, userId: number, o: { name: string; template: string; private?: boolean }): Promise<CreateRepoResult> {
  if (!o.template) throw new GithubAppError('no_template', 'Creating a repo is not set up on this OpenPocket yet.');
  const role = await store.orgRole(userId);
  if (!role || !ADMIN_ROLES.includes(role)) throw new GithubAppError('forbidden', 'Only an owner or admin of the organisation can create a repo.');
  const name = o.name.trim();
  if (!REPO_NAME.test(name) || name.endsWith('.git')) throw new GithubAppError('bad_name', 'Use letters, numbers, dots, dashes or underscores for the repo name.');
  const token = await userToken(app, store, userId);
  const me = await app.getUser(token);
  let repo;
  try {
    repo = await app.generateFromTemplate(token, o.template, { owner: me.login, name, private: o.private ?? true });
  } catch (err) {
    // Q1 fallback: no App permission lets it create a personal repo, so the person taps the template link themselves.
    if (err instanceof GithubAppError && err.code === 'not_allowed') return { kind: 'template_link', templateUrl: templateUrl(o.template), installUrl: app.installUrl() };
    throw err;
  }
  await store.audit?.(userId, 'connect', `repo created ${repo.fullName}`);
  const inst = (await app.listInstallations(token)).find((i) => i.accountLogin.toLowerCase() === me.login.toLowerCase() && !i.suspended);
  if (!inst) return { kind: 'install_needed', fullName: repo.fullName, installUrl: app.installUrl() };
  if (inst.repositorySelection === 'selected') await app.addRepoToInstallation(token, inst.installationId, repo.id);
  const out = await chooseProject(app, store, userId, inst.installationId, repo.fullName);
  return { kind: 'created', fullName: repo.fullName, projectId: out.projectId, prUrl: out.prUrl };
}
