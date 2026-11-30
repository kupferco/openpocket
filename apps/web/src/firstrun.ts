// Pure rules of the first-run journey (OP #519): four setup steps, then a tooltip tour on the board.
export const SETUP_STEPS = [
  { id: 'signin', label: 'Sign in', badge: 'GitHub' },
  { id: 'install', label: 'Install the app', badge: 'GitHub App' },
  { id: 'ai', label: 'Choose your AI', badge: 'AI' },
  { id: 'project', label: 'Start a project', badge: 'Vercel' },
] as const;

export type TourView = 'board' | 'admin';
/** target '' = a welcome step with nothing to point at (centred). */
export type TourStep = { target: string; title: string; text: string; view: TourView; tab?: string; modal?: boolean; menu?: boolean; section?: string };

export const TOUR: TourStep[] = [
  { target: 'create', title: 'Start a task', text: 'Say or type what you want changed. OpenPocket builds it for you.', view: 'board' },
  { target: 'views', title: 'List or Board', text: 'Switch between List and Board here. List is the default; Board shows your tasks as columns. OpenPocket remembers your choice.', view: 'board' },
  { target: 'task', title: 'Something to try', text: 'When a change is ready, it shows up here. Open it to see the details.', view: 'board' },
  { target: 'preview', title: 'Try the preview', text: 'Opens the change on a test copy of your project, so you can check it on your phone.', view: 'board', modal: true },
  { target: 'approve', title: 'Approve it', text: 'Happy with it? Approve and it goes live.', view: 'board', modal: true },
  { target: 'tab-live', title: "It's live", text: 'Approved changes move to Live once they are online.', view: 'board', tab: 'live' },
  { target: 'menu-admin', title: 'Your admin', text: "Open your menu to find Admin. That's where you run your workspace.", view: 'board', menu: true },
  { target: 'admin-stats', title: 'At a glance', text: "How many tasks went live, who's in your team, and what the AI has cost so far.", view: 'admin', section: 'overview' },
  { target: 'admin-side', title: 'Everything else', text: 'Invite people, change your AI or key, connect hosting and see usage, all from this menu.', view: 'admin', section: 'overview' },
  { target: 'admin-machines', title: 'Choose where tasks run', text: "Tasks run in the OpenPocket cloud, or you can add your own computer and pick which projects run on it. That's the tour, you're ready to go.", view: 'admin', section: 'machines' },
];

/** What the account is shown: the full tour when it has tasks, a short one on an empty account (nothing to point at after the first buttons). */
export const EMPTY_TOUR: TourStep[] = [
  { target: '', title: 'Welcome to OpenPocket', text: "A short look around. You haven't got any tasks yet, so this is quick.", view: 'board' },
  TOUR[0]!,
  TOUR[1]!,
  { target: 'create-empty', title: 'Your first task', text: 'Create your first task here. Say what you want changed and OpenPocket builds it.', view: 'board' },
];

export const tourFor = (hasTasks: boolean): TourStep[] => (hasTasks ? TOUR : EMPTY_TOUR);

/** Drops the step at i (its target is not on the screen). Returns the steps and where to continue: the step that moved into i, or the one before when going back. */
export function skipStep(steps: TourStep[], i: number, back = false): { steps: TourStep[]; i: number } {
  const next = steps.filter((_, k) => k !== i);
  return { steps: next, i: back ? Math.max(i - 1, 0) : i };
}

export const ADMIN_SECTIONS = [
  ['overview', 'Overview'], ['members', 'People'], ['projects', 'Projects'], ['machines', 'Machines'], ['ai', 'AI and keys'], ['hosting', 'Hosting'], ['usage', 'Usage'],
] as const;

export type AppType = 'website' | 'mobile';
export type Setup = {
  step: number; ai: { copilot: boolean; key: boolean }; keyOk: boolean; copilotOk: boolean; mode: 'new' | 'existing';
  name: string; types: AppType[]; slug: string; code: string; slugEdited: boolean; codeEdited: boolean;
  pick: string | null; host: 'now' | 'skip' | null; hostConnected: boolean;
};

export const freshSetup = (): Setup => ({ step: 0, ai: { copilot: false, key: false }, keyOk: false, copilotOk: false, mode: 'new', name: '', types: ['website'], slug: '', code: '', slugEdited: false, codeEdited: false, pick: null, host: null, hostConnected: false });

// The same rules as the server (apps/api/src/firstrun.ts): repo name and task code suggested from the project name.
export const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,39}$/;
export const CODE_RE = /^[A-Z][A-Z0-9]{1,7}$/;

export function suggestSlug(name: string): string {
  return name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '');
}

export function suggestCode(name: string): string {
  const words = name.toUpperCase().replace(/[^A-Z0-9 ]+/g, ' ').split(/\s+/).filter(Boolean);
  if (!words.length) return '';
  const initials = words.map((w) => w[0]).join('');
  return (initials.length >= 2 ? initials : words[0]!).slice(0, 4);
}

/** Can the person leave this step with "Next"? Steps 0 and 1 are button-driven, so always. */
export function canContinue(s: Setup): boolean {
  if (s.step === 2) return (s.ai.copilot || s.ai.key) && (!s.ai.key || s.keyOk) && (!s.ai.copilot || s.copilotOk);
  if (s.step === 3) {
    const project = s.mode === 'new' ? s.name.trim().length > 1 && s.types.length > 0 && SLUG_RE.test(s.slug) && CODE_RE.test(s.code) : !!s.pick;
    return project && (s.host === 'skip' || (s.host === 'now' && s.hostConnected));
  }
  return true;
}

/** Width of the green fill between the dots, in percent of the full line (dots sit at 12.5%..87.5%). */
export function timelineFill(step: number): number { return (Math.min(Math.max(step, 0), 3) / 3) * 75; }

export function dotState(n: number, step: number): 'done' | 'now' | 'todo' { return n < step ? 'done' : n === step ? 'now' : 'todo'; }

export const tourDone = (i: number, steps: readonly TourStep[] = TOUR) => i < 0 || i >= steps.length;
export const tourNext = (i: number, steps: readonly TourStep[] = TOUR) => Math.min(i + 1, steps.length);
export const tourPrev = (i: number) => Math.max(i - 1, 0);
