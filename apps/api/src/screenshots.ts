// Screenshot contract (part 1 of inline screenshots, docs/plans/inline-screenshots-on-task-cards.md).
// Each project declares what to capture in `.openpocket/screenshots.json`; the repo's own
// Playwright script does the capturing. Images never go into git: they are uploaded to a
// bucket with an expiry (a later part), so the rules forbid committing PNGs.

export const SCREENSHOTS_PATH = '.openpocket/screenshots.json';

export const VIEWPORTS = ['phone', 'desktop'] as const;
export const THEMES = ['light', 'dark'] as const;
export type Viewport = (typeof VIEWPORTS)[number];
export type Theme = (typeof THEMES)[number];

export interface ShotPage {
  name: string;
  path: string;
  states?: string[];
}
export interface ShotConfig {
  command: string;
  viewports: Viewport[];
  themes: Theme[];
  pages: ShotPage[];
}

// What onboarding writes when the repo has none. The default is all four variants.
export function starterConfig(): ShotConfig {
  return {
    command: 'npm run screenshots',
    viewports: [...VIEWPORTS],
    themes: [...THEMES],
    pages: [{ name: 'home', path: '/' }],
  };
}
export function starterConfigText(): string {
  return `${JSON.stringify(starterConfig(), null, 2)}\n`;
}

const NAME = /^[a-z0-9][a-z0-9-]*$/;

// Parses and checks a screenshots.json. Missing viewports/themes mean the general
// default (all four); a project narrows them in its own file.
export function parseShotConfig(text: string): { ok: true; config: ShotConfig } | { ok: false; error: string } {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, error: 'not valid JSON' };
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, error: 'must be an object' };
  const o = raw as Record<string, unknown>;
  if (typeof o.command !== 'string' || !o.command.trim()) return { ok: false, error: '"command" must be a non-empty string' };
  const pick = <T extends string>(key: string, allowed: readonly T[]): T[] | string => {
    const v = o[key];
    if (v === undefined) return [...allowed];
    if (!Array.isArray(v) || !v.length || !v.every((x) => allowed.includes(x as T))) return `"${key}" must be a non-empty list of: ${allowed.join(', ')}`;
    return [...new Set(v as T[])];
  };
  const viewports = pick('viewports', VIEWPORTS);
  if (typeof viewports === 'string') return { ok: false, error: viewports };
  const themes = pick('themes', THEMES);
  if (typeof themes === 'string') return { ok: false, error: themes };
  if (!Array.isArray(o.pages) || !o.pages.length) return { ok: false, error: '"pages" must be a non-empty list' };
  const pages: ShotPage[] = [];
  const seen = new Set<string>();
  for (const p of o.pages) {
    const q = p as Record<string, unknown> | null;
    if (!q || typeof q.name !== 'string' || !NAME.test(q.name)) return { ok: false, error: 'each page needs a "name" of lowercase letters, digits and dashes' };
    if (seen.has(q.name)) return { ok: false, error: `page name "${q.name}" is used twice` };
    seen.add(q.name);
    if (typeof q.path !== 'string' || !q.path.startsWith('/') || q.path.startsWith('//')) return { ok: false, error: `page "${q.name}": "path" must be a route starting with /` };
    let states: string[] | undefined;
    if (q.states !== undefined) {
      if (!Array.isArray(q.states) || !q.states.every((s) => typeof s === 'string' && NAME.test(s))) return { ok: false, error: `page "${q.name}": "states" must be names of lowercase letters, digits and dashes` };
      states = q.states as string[];
    }
    pages.push({ name: q.name, path: q.path, ...(states ? { states } : {}) });
  }
  return { ok: true, config: { command: o.command.trim(), viewports: viewports as Viewport[], themes: themes as Theme[], pages } };
}

// File name of one image: <page>-<state>-<viewport>-<theme>.png (state left out when none).
export function shotName(page: string, state: string | null, viewport: Viewport, theme: Theme): string {
  return `${[page, state, viewport, theme].filter(Boolean).join('-')}.png`;
}

const COMMON = [
  `- Screenshots are taken only from the app running locally on fake seeded data and the test login, never a real account or real personal or financial data. If you can't, say so and capture nothing.`,
  `- The contract is \`${SCREENSHOTS_PATH}\`: \`command\` (the repo's Playwright script), \`viewports\` (phone, desktop), \`themes\` (light, dark; all four combinations by default), \`pages\` (\`name\`, \`path\`, optional \`states\`).`,
  `- Name images \`<page>-<state>-<viewport>-<theme>.png\` (no state: \`<page>-<viewport>-<theme>.png\`). Freeze animations and the clock so captures are stable.`,
  `- Never commit the PNGs, not on the task branch and not on main: write them outside the repo (for example \`$RUNNER_TEMP/openpocket-screenshots/\`). OpenPocket stores them in a bucket with an expiry.`,
];

// Written into each app's CLAUDE.md by onboarding.
export function screenshotRules(): string {
  return [
    '## Screenshots for visual changes',
    '',
    'When a task changes something you look at in a browser, the owner reviews it from screenshots first. Rules:',
    '',
    `- Required whenever the requested change is visual: screenshots of the specific screens and states the task changed. Run the project's screenshot command for the pages the change touched (all if unsure). Skip them for non-visual tasks (docs, licence, workflows, deploy config, backend only).`,
    `- When the change adds a screen or a state, add it to \`pages\` in \`${SCREENSHOTS_PATH}\` in the same commit.`,
    ...COMMON,
    `- If the file or the script is missing, capture what you can with plain Playwright using the same names and say so in the final answer.`,
    `- CAD projects are different: they commit renders and a GLB, as their brief says.`,
  ].join('\n');
}

// Added to the brief of a visual-capable task (not planning, not CAD, project has a preview).
export function screenshotBriefRules(): string {
  return [
    '---',
    'If this change is visual (something you look at in a browser), take screenshots of the screens and states you changed.',
    'Skip this for non-visual changes (docs, workflows, deploy config, backend only) and say that you skipped them.',
    `Use the project's screenshot command and \`${SCREENSHOTS_PATH}\` (all four phone/desktop and light/dark variants unless the file narrows them).`,
    ...COMMON.slice(0, 1),
    ...COMMON.slice(2),
    `Add any new screen or state to \`pages\` in \`${SCREENSHOTS_PATH}\`.`,
  ].join('\n');
}

export function wantsScreenshotRules(project: { previewKind: string; hasPreview: boolean }, taskType: string | undefined): boolean {
  return taskType !== 'planning' && taskType !== 'diagnosis' && project.previewKind !== 'cad' && project.hasPreview;
}

// Rolling screenshots out to the other projects: one "Set up screenshots" task per project.
export const SCREENSHOTS_TITLE = 'Set up screenshots';

export const screenshotsBrief = (projectName: string): string => `# Set up screenshots

${projectName} has no screenshot setup yet. Add it, so OpenPocket can show
screenshots of changed screens on the task card instead of only a preview link.
Plain Playwright, no hosted tool.

Do:
1. Add \`${SCREENSHOTS_PATH}\` listing this app's screens:
   \`\`\`json
   {
     "command": "npm run screenshots",
     "viewports": ["phone", "desktop"],
     "themes": ["light", "dark"],
     "pages": [{ "name": "home", "path": "/", "states": ["default"] }]
   }
   \`\`\`
   Cover the screens a reviewer would look at (every main route, and key
   states such as empty, filled, open dialog). Variants are this project's
   choice: the default is all four (phone and desktop, light and dark); drop
   viewports or themes the app does not have. Skip themes if there is no dark mode.
2. Add a \`screenshots\` npm script (Playwright, like a UI check) that reads that
   file, captures every page x state x viewport x theme and writes
   \`<page>-<state>-<viewport>-<theme>.png\` files to a git-ignored folder such as
   \`.openpocket/out/\`. Freeze animations, fix the clock, wait for fonts, and
   report failures instead of hiding them. Phone is about 390x844, desktop 1280x800.
3. **Fake data only.** Capture against a local build seeded with fake data,
   signed in as the preview test user (see "Preview test login" in CLAUDE.md).
   Never a real account, a deployed environment, or real personal or
   financial data. If the app has no seed, add a small idempotent one that only
   runs against a local or preview database, and make the script refuse to run
   against anything else.
4. **Never commit images.** Add the output folder to \`.gitignore\`. PNGs do not
   belong on the branch or on main; OpenPocket stores them outside git.
5. Add a short "Screenshots" section to the README: how to run the script and
   how to add a page. Run the repo's checks before your last commit.
6. In the final answer, say which pages you listed and whether the script ran.`;
