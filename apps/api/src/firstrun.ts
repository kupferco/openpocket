// The first-run journey (OP #500, design from #519): the pure rules behind /welcome and /api/firstrun.
// Four steps read from real state on every load (never a stored "done" flag): signed in with GitHub,
// the GitHub App installed, an AI chosen, a project started. Then the board and its tooltip tour.
import { isReservedCode, reservedCodeMessage } from './orgrules.js';

export type AppType = 'website' | 'mobile';
export const APP_TYPES: AppType[] = ['website', 'mobile'];

export interface FirstRunState {
  signedIn: boolean;
  login: string | null;
  /** Where "Continue with GitHub" goes; null on a preview, which signs in with the fresh test login. */
  signInUrl: string | null;
  installed: boolean;
  /** The GitHub App install link (back to /github/installed, then /welcome). */
  installUrl: string;
  /** Set on a preview: there is no GitHub App, so the install is a stand-in (see docs/github-app.md). */
  preview: boolean;
  ai: { copilot: boolean; key: boolean; last4: string | null };
  repos: { fullName: string; installationId: number }[];
  vercel: boolean;
  hasProject: boolean;
  /** Can OpenPocket make a new repo from the starter here? */
  canCreateRepo: boolean;
}

/** The step to show: the first one that is not done (0 sign in, 1 install, 2 AI, 3 project). */
export function currentStep(s: Pick<FirstRunState, 'signedIn' | 'installed' | 'ai'>): number {
  if (!s.signedIn) return 0;
  if (!s.installed) return 1;
  if (!s.ai.copilot && !s.ai.key) return 2;
  return 3;
}

/** Repo name / project slug suggested from the project name: lowercase letters, numbers and dashes. */
export function suggestSlug(name: string): string {
  return name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '');
}

/** Task key suggested from the project name (tasks are numbered KEY-1, KEY-2): the initials of up to four words, or the first three letters of one word. */
export function suggestCode(name: string): string {
  const words = name.toUpperCase().replace(/[^A-Z0-9 ]+/g, ' ').split(/\s+/).filter(Boolean);
  if (!words.length) return '';
  // Several words: the initials of up to four of them. One word: its first three letters.
  const code = words.length > 1 ? words.slice(0, 4).map((w) => w[0]).join('') : words[0]!.slice(0, 3);
  // OP #726: never suggest a code that is kept for OpenPocket's own addresses (APP for "Application").
  return isReservedCode(code) ? `${code}1` : code;
}

export const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,39}$/;
export const CODE_RE = /^[A-Z][A-Z0-9]{1,7}$/;

export type NewProjectInput =
  | { mode: 'new'; name: string; type: AppType; types: AppType[]; slug: string; code: string }
  | { mode: 'existing'; repo: string; installationId: number };

/** Checks the "Start project" form; returns the cleaned input or a plain reason. */
export function checkProjectInput(b: Record<string, unknown>): NewProjectInput | { error: string } {
  if (b.mode === 'existing') {
    const repo = typeof b.repo === 'string' ? b.repo.trim() : '';
    const installationId = Number(b.installationId);
    if (!/^[\w.-]+\/[\w.-]+$/.test(repo) || !Number.isInteger(installationId) || installationId <= 0) return { error: 'Pick one of your repos.' };
    return { mode: 'existing', repo, installationId };
  }
  const name = typeof b.name === 'string' ? b.name.trim() : '';
  if (name.length < 2 || name.length > 80) return { error: 'Give the project a name.' };
  // `types` is the list (a project can be a website and a mobile app); a single `type` from older clients still works.
  const raw = Array.isArray(b.types) ? b.types : b.type !== undefined ? [b.type] : [];
  const types = APP_TYPES.filter((t) => raw.includes(t));
  if (types.length === 0 || raw.some((t) => !APP_TYPES.includes(t as AppType))) return { error: 'Say whether it is a website, a mobile app or both.' };
  const slug = typeof b.slug === 'string' ? b.slug.trim() : '';
  if (!SLUG_RE.test(slug)) return { error: 'The slug uses lowercase letters, numbers and dashes.' };
  const code = typeof b.code === 'string' ? b.code.trim().toUpperCase() : '';
  if (!CODE_RE.test(code)) return { error: 'The task code is 2 to 8 letters or numbers, starting with a letter.' };
  if (isReservedCode(code)) return { error: reservedCodeMessage(code) };
  return { mode: 'new', name, type: types[0]!, types, slug, code };
}
