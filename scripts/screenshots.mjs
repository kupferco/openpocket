// npm run screenshots [-- --page tasks,history] [-- --states a,b] [-- --out dir]
// Review screenshots for OpenPocket, driven by .openpocket/screenshots.json
// (viewports, themes, pages and their states). Same setup as ui:check: builds
// the app, runs it in preview mode (fake seeded data, test login, no GitHub) on
// a local Postgres, drives Chromium. It does no checks, it only takes pictures.
//
// Files are named <page>-<state>-<viewport>-<theme>.png and go to the config's
// "out" folder (git-ignored). They are never committed: OpenPocket uploads them
// to its screenshot bucket for review. Only ever run this against seeded fake data.
//
// Needs a local Postgres: UI_CHECK_DATABASE_URL (default
// postgres://viber@localhost:54329/viber_ui) and once: npx playwright install chromium
// Env: UI_CHECK_PORT, UI_CHECK_SKIP_BUILD=1.
import { spawn, execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, devices } from '@playwright/test';
import pg from 'pg';

const root = new URL('../', import.meta.url).pathname;
const cfg = JSON.parse(readFileSync(`${root}.openpocket/screenshots.json`, 'utf8'));
const arg = (n) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : undefined; };

const VIEWPORTS = {
  phone: { ...devices['iPhone 12'] },
  desktop: { viewport: { width: 1280, height: 800 } },
};
const THEMES = ['light', 'dark'];
const viewports = cfg.viewports ?? ['phone', 'desktop'];
const themes = cfg.themes ?? THEMES;
const only = arg('page')?.split(',');
const pages = (cfg.pages ?? []).filter((p) => !only || only.includes(p.name));
for (const v of viewports) if (!VIEWPORTS[v]) throw new Error(`Unknown viewport "${v}" (phone, desktop)`);
for (const t of themes) if (!THEMES.includes(t)) throw new Error(`Unknown theme "${t}" (light, dark)`);
if (only && pages.length !== only.length) throw new Error(`Unknown page in --page ${only}; known: ${(cfg.pages ?? []).map((p) => p.name)}`);

const out = resolve(root, arg('out') ?? cfg.out ?? '.openpocket/screenshots-out');
mkdirSync(out, { recursive: true });

const PORT = process.env.UI_CHECK_PORT ?? '8098';
const BASE = `http://127.0.0.1:${PORT}`;
const PASSWORD = 'screenshots';

// What each state of a page means: the clicks that get the app there.
// Stages: the desktop board shows every column at once; on a phone one column at a time, chosen by its tab.
// Backlog and Live are scopes of the switch beside the Board / List tabs.
const NAMES = ['Needs action', 'Coding', 'Checking', 'Previewing', 'To staging', 'Going live', 'Awaiting', 'Paused', 'Live'];
const tab = async (page, re) => {
  const name = NAMES.find((n) => re.test(n)) ?? 'Needs action';
  if (name === 'Live') {
    await page.getByRole('group', { name: 'Show' }).getByRole('button', { name: 'Active', exact: true }).click();
    await page.getByRole('tab', { name: 'List', exact: true }).click();
    await page.getByRole('group', { name: 'Filter by stage' }).getByRole('button', { name: /^Live/ }).click();
    return;
  }
  await page.getByRole('button', { name: 'Active', exact: true }).click();
  if ((page.viewportSize()?.width ?? 1000) <= 700) await page.getByRole('tab', { name: new RegExp('^' + name) }).click();
};
const showFirst = async (page) => { await page.getByRole('button', { name: /^Show details for [A-Z][A-Z0-9]+-\d+/ }).first().click(); await page.getByRole('dialog').waitFor(); };
const openMenu = async (p) => { await p.getByRole('button', { name: 'Account menu' }).click(); await p.getByRole('menuitem', { name: 'Profile' }).waitFor(); };
// Opens the due-date task from whatever the board shows (the phone starts on the list, the desktop on the board).
const openTask = async (p, title) => { await p.getByRole('button', { name: new RegExp('^Show details for [A-Z][A-Z0-9]+-\\d+ ' + title) }).first().click(); await p.getByRole('dialog').waitFor(); };
const openMac = async (p) => { await p.getByRole('button', { name: /^Show details for [A-Z][A-Z0-9]+-\d+ Add a gluten-free filter/ }).first().click(); await p.getByRole('dialog').waitFor(); };
// The board has Tasks and History; every other page is an Admin section, reached from the account menu.
const ADMIN_NAV = { Setup: 'AI and keys', 'Plans and review': 'Planning', Users: 'People', 'Org history': 'History', 'Admin History': 'History' };
const goTo = async (p, nav) => {
  if (nav === 'Tasks') { await p.locator('.tm-crumb').click(); return; }
  await p.getByRole('button', { name: 'Account menu' }).click();
  await p.getByRole('menuitem', { name: 'Admin', exact: true }).click();
  if (nav === 'Admin') return;
  const name = ADMIN_NAV[nav] ?? nav;
  if (await p.locator('.tm-adminm').count()) await p.locator('.tm-adminm .tm-gl').getByRole('button', { name, exact: true }).click();
  else await p.locator('.tm-sidelist').getByRole('button', { name, exact: true }).click();
};
// The diagnosis task, from the Active scope (works in the list and the board, on a phone and a desktop).
const openDiagnosis = async (p) => { await p.getByRole('button', { name: 'Active', exact: true }).click(); await p.getByText('Find out why exports are slow').first().click(); };
const STATES = {
  tasks: {
    live: (p) => tab(p, /^Live/),
    'needs-action': (p) => tab(p, /^Needs action/),
    // Needs action, opened on the task the stuck safety net caught: its card shows "Stuck: ..." and the Retry button.
    stuck: async (p) => { await tab(p, /^Needs action/); await p.getByRole('button', { name: /^Show details for [A-Z][A-Z0-9]+-\d+/ }).filter({ hasText: 'Print-friendly' }).first().click().catch(async () => { await p.getByText('Print-friendly invoices').first().click(); }); },
    // #532: a run lost when the machine restarted after pushing: "Stuck: Demo Mac restarted during the run" and Run again.
    'stuck-machine': async (p) => { await tab(p, /^Needs action/); await p.getByText('Add opening hours to the footer').first().click(); await p.getByRole('button', { name: 'Run again' }).first().waitFor(); },
    coding: (p) => tab(p, /^Coding/),
    checking: (p) => tab(p, /^Checking/),
    previewing: (p) => tab(p, /^Previewing/),
    // The list view: table on desktop, compact rows on a phone, with the stage filter row.
    list: async (p) => { await p.getByRole('tab', { name: 'List', exact: true }).click(); await p.getByRole('group', { name: 'Filter by stage' }).waitFor(); },
    // Phone: one column at a time; the stage tabs scroll sideways.
    'phone-stage': async (p) => { if ((p.viewportSize()?.width ?? 1000) <= 700) await p.getByRole('group', { name: 'Filter by stage' }).getByRole('button', { name: /^Coding/ }).click(); },
    // #527: a failed task whose cause is unknown offers "Find out what failed"; clicking it starts an investigate-only
    // agent run ("Agent is investigating…"). A failed task whose log names the cause says it once and offers Send back to fix.
    'find-out': async (p) => { await tab(p, /^Needs action/); await p.getByText('Switch the payment provider logo').first().click(); await p.getByRole('button', { name: 'Find out what failed' }).first().waitFor(); },
    investigating: async (p) => { await tab(p, /^Needs action/); await p.getByText('Switch the payment provider logo').first().click(); await p.getByRole('button', { name: 'Find out what failed' }).first().click(); await p.getByText('Agent is investigating…').first().waitFor(); },
    'failed-known': async (p) => { await tab(p, /^Needs action/); await p.getByText('Export invoices as CSV').first().click(); await p.getByRole('button', { name: 'Send back to fix' }).first().waitFor(); await p.locator('.acc-head', { hasText: 'What happened' }).first().click(); },
    // #603: a finished diagnosis: findings card with the summary, how sure, the suggested fixes and the four buttons; then the fix picker and the Create sheet's "Find out why".
    findings: async (p) => { await openDiagnosis(p); await p.getByRole('button', { name: 'Turn into fix task' }).first().waitFor(); await p.getByText('The export query has no index').first().waitFor().catch(() => undefined); },
    'fix-task-sheet': async (p) => { await openDiagnosis(p); await p.getByRole('button', { name: 'Turn into fix task' }).first().click(); await p.getByRole('dialog', { name: 'Turn into fix task' }).getByRole('checkbox').first().waitFor(); await p.addStyleTag({ content: FREEZE }); },
    'create-diagnosis': async (p) => { await p.getByRole('button', { name: /New task|Create task/ }).first().click(); const d = p.getByRole('dialog', { name: 'Create task' }); await d.getByLabel('Kind').selectOption('diagnosis'); await d.getByLabel('What did you see?').waitFor(); await p.addStyleTag({ content: FREEZE }); },
    // #528: the task running on an own machine, opened: where it runs, the phase and the Live log link.
    'on-machine': async (p) => { await tab(p, /^Coding/); await openMac(p); await p.getByRole('link', { name: 'Live log' }).first().waitFor(); },
    expanded: async (p) => { await tab(p, /^Live/); await showFirst(p); },
    // #534: a preview task whose preview is from an older commit: not Ready, Re-run preview, and the preview switch.
    'stale-preview': async (p) => { await tab(p, /^Needs action/); await p.getByText('Add a due-date reminder').first().click(); await p.getByRole('button', { name: 'Task settings' }).first().click(); await p.getByRole('switch', { name: 'Build a preview for this task' }).first().waitFor(); },
    // OP #580: Task settings sheet (the preview switch), the approve sheet and its Go live after picker.
    'task-settings': async (p) => { await openTask(p, 'Add a due-date reminder'); await p.getByRole('button', { name: 'Task settings' }).first().click(); await p.getByRole('switch', { name: 'Build a preview for this task' }).first().waitFor(); await p.addStyleTag({ content: FREEZE }); },
    'approve-sheet': async (p) => { await openTask(p, 'Order confirmation email wording'); await p.getByRole('dialog').getByRole('button', { name: /^Approve|Deploy to prod|Go live/ }).first().click(); await p.getByRole('button', { name: 'Go live now' }).waitFor(); await p.addStyleTag({ content: FREEZE }); },
    'go-live-after': async (p) => { await openTask(p, 'Order confirmation email wording'); await p.getByRole('dialog').getByRole('button', { name: /^Approve|Deploy to prod|Go live/ }).first().click(); await p.getByRole('button', { name: /^Go live after/ }).first().click(); await p.getByPlaceholder('Search by number or title').waitFor(); await p.addStyleTag({ content: FREEZE }); },
    'wait-reason': async (p) => { await tab(p, /^Awaiting/); await p.locator('[data-stage=awaiting], .bd-phone').getByRole('button', { name: /^Show details for [A-Z][A-Z0-9]+-\d+/ }).first().click(); await p.getByRole('dialog').waitFor(); },
    // #521: the bottom of the task, Comments always visible, never an accordion.
    comments: async (p) => { await tab(p, /^Live/); await showFirst(p); await p.getByRole('dialog').locator('section.comments').scrollIntoViewIfNeeded(); },
    // #446: a task built on the owner's computer: the prompt with its copy button and "Done, I pushed it".
    'do-it': async (p) => { await tab(p, /^Needs action/); await p.getByText('Rebuild the bill reminders').first().click(); await p.getByRole('button', { name: 'Done, I pushed it' }).waitFor(); },
  },
  history: {
    collapsed: async () => {},
    // History rows open in place (no dialog); a work round shows where and with which model it ran (OP #536).
    expanded: async (p) => { await p.getByRole('button', { name: /^Show details for [A-Z][A-Z0-9]+-\d+/ }).first().click(); await p.locator('.rexpanded').first().waitFor(); },
  },
  // #528: the live log of a machine run, reached from the task's Live log link.
  'run-log': {
    default: async (p) => { await tab(p, /^Coding/); await openMac(p); await p.getByRole('link', { name: 'Live log' }).first().click(); await p.getByLabel('Run log').waitFor(); await p.getByText('npm run build').first().waitFor(); await p.addStyleTag({ content: FREEZE }); },
  },
  setup: { default: async () => {} },
  // #553: the Demo Mac as a preview host: the Serves previews box, a project's warm versions and the list of running versions with Stop.
  machines: {
    default: async () => {},
    'preview-host': async (p) => { const l = p.getByRole('list', { name: 'Versions running here' }).first(); await l.waitFor(); await l.scrollIntoViewIfNeeded(); await p.addStyleTag({ content: FREEZE }); },
  },
  // #717: the top-bar usage circles and the table they open.
  usage: { default: async () => {}, table: async (p) => { await p.locator('[data-usage-meter]').click(); await p.locator('[data-usage-table]').waitFor(); await p.addStyleTag({ content: FREEZE }); } },
  // #446: sizing defaults and the per-project override.
  settings: { default: async () => {} },
  'org-settings': { default: async () => {} },
  users: { default: async () => {} },
  admin: { list: async () => {}, section: async () => {} },
  // #538: a project's Deploy tab with the Staging sync switch, its state and "Sync staging now".
  project: {
    // OP #665: the General tab with the Task code field and its live preview.
    general: async (p) => {
      const gear = p.getByRole('button', { name: 'Project settings' });
      if (await gear.count()) await gear.first().click();
      else await p.getByRole('button', { name: /\// }).filter({ hasText: /\w+\/\w+/ }).first().click();
      await p.getByRole('dialog').waitFor();
      await p.getByLabel('Task code').first().waitFor();
    },
    deploy: async (p) => {
      const gear = p.getByRole('button', { name: 'Project settings' });
      if (await gear.count()) await gear.first().click();
      else await p.getByRole('button', { name: /\// }).filter({ hasText: /\w+\/\w+/ }).first().click();
      await p.getByRole('dialog').waitFor();
      await p.getByRole('dialog').getByRole('tab', { name: 'Deploy' }).click();
      await p.getByRole('button', { name: 'Sync staging now' }).waitFor();
      await p.getByText(/Staging catches up|Staging is not updated/).first().waitFor();
    },
  },
  // #496: the profile menu, the organisation switcher, create organisation, a workspace and the profile page.
  profile: {
    menu: async (p) => { await openMenu(p); },
    'org-switcher': async (p) => { await openMenu(p); await p.getByRole('button', { name: 'Switch org' }).click(); },
    'create-org': async (p) => { await openMenu(p); await p.getByRole('button', { name: 'Switch org' }).click(); await p.getByRole('menuitem', { name: 'Create organisation' }).click(); },
    workspace: async (p) => { await openMenu(p); await p.getByRole('menuitem', { name: 'Workspaces' }).click(); await p.locator('.tm-acc [role=menuitem]').first().click(); },
    page: async (p) => { await openMenu(p); await p.getByRole('menuitem', { name: 'Profile' }).click(); await p.getByRole('heading', { name: 'Profile' }).first().waitFor(); },
  },
  'mock-first-run': { default: async () => {} },
  'mock-first-run-project': { default: async () => {} },
  // OP #558: the Features tab on the bakery's seeded feature.
  features: {
    list: async (p) => { await p.getByRole('tab', { name: 'Features', exact: true }).click(); await p.locator('.ft .bd-table tbody tr[id^="feature-"]').first().waitFor(); },
    feature: async (p) => { await STATES.features.list(p); await p.locator('.ft .bd-table tbody tr[id^="feature-"]').first().click(); await p.getByRole('region', { name: 'Progress' }).waitFor(); },
    'reason-sheet': async (p) => { await STATES.features.feature(p); await p.getByRole('button', { name: 'Approve into feature' }).first().click(); await p.getByRole('dialog').waitFor(); },
    // OP #672: the feature's own task table, Runs with, the Feature filter and a task row opening the existing task window.
    'task-table': async (p) => { await STATES.features.feature(p); await p.getByRole('group', { name: 'Stage' }).waitFor(); await p.addStyleTag({ content: FREEZE }); },
    'release-queue': async (p) => { await STATES.features.feature(p); await p.getByRole('region', { name: 'Release queue' }).scrollIntoViewIfNeeded(); },
    'delete-feature': async (p) => { await STATES.features.feature(p); await p.getByRole('region', { name: 'Delete feature' }).scrollIntoViewIfNeeded(); },
    'runs-with': async (p) => { await STATES.features.feature(p); await p.getByRole('region', { name: 'Runs with' }).scrollIntoViewIfNeeded(); },
    'feature-filter': async (p) => { await p.getByRole('button', { name: /^Feature:/ }).click(); await p.getByRole('listbox', { name: 'Feature' }).waitFor(); },
    'task-in-feature': async (p) => { await STATES.features.feature(p); await p.locator('.ft-trow').first().click(); await p.locator('.tm-td').first().waitFor(); await p.addStyleTag({ content: FREEZE }); },
    'new-feature': async (p) => { await p.getByRole('tab', { name: 'Features', exact: true }).click(); await p.getByRole('button', { name: 'New feature' }).click(); await p.getByRole('dialog').waitFor(); },
  },
  sketches: {
    // The Sketches area above the task tabs; open Needs action first so the cards under it show.
    area: (p) => p.getByRole('region', { name: 'Sketches' }).waitFor(),
  },
  // Pages opened by their path (no nav): the made-up first-run mock.
  'mock-first-run': { default: async () => {} },
  'mock-first-run-project': { default: async () => {} },
  // #500: the real first-run journey as a brand-new user (walked in order by journeyShots, not from the board).
  welcome: Object.fromEntries(['signup', 'signin', 'install', 'ai', 'project', 'hosting', 'progress', 'tour'].map((s) => [s, async () => {}])),
};

// The real journey: /signup, the preview's fresh test login, the stand-in install through /github/installed, Copilot,
// a new website and mobile project, the hosting choice, the Start project progress bar, then the first tooltip of the tour on the board. Only the asked-for states are saved.
async function journeyShots(browser, vp, theme, states, written) {
  const context = await browser.newContext({ ...VIEWPORTS[vp], reducedMotion: 'reduce' });
  await context.addInitScript((t) => { try { localStorage.setItem('openpocket_theme', t); } catch { /* blocked */ } }, theme);
  const page = await context.newPage();
  // full: true = whole page, false = whole page on phones only, 'view' = what is on screen (after scrolling to it).
  const shot = async (state, full = false) => {
    if (!states.includes(state)) return;
    await page.addStyleTag({ content: FREEZE });
    await page.waitForTimeout(300);
    const file = `welcome-${state}-${vp}-${theme}.png`;
    await page.screenshot({ path: `${out}/${file}`, fullPage: full === 'view' ? false : full || vp === 'phone' });
    written.push(file);
    console.log('shot', file);
  };
  // The landing step: /signup, the public page with "Continue with GitHub".
  await page.goto(`${BASE}/signup`);
  await page.getByRole('link', { name: 'Continue with GitHub' }).waitFor();
  await shot('signup');
  await page.goto(`${BASE}/welcome`);
  await page.getByRole('heading', { name: 'Sign in with GitHub' }).waitFor();
  await shot('signin');
  await page.getByRole('button', { name: 'Continue as a new test user' }).click();
  await page.getByRole('heading', { name: 'Let OpenPocket work on your GitHub projects' }).waitFor();
  await page.getByRole('button', { name: 'Choose projects on GitHub' }).click();
  await page.getByRole('heading', { name: 'Let OpenPocket work on your GitHub projects' }).waitFor();
  await page.getByText('✓ Done: OpenPocket is allowed to work on your projects').waitFor();
  await shot('install');
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await page.getByRole('heading', { name: 'Choose which AI does the work' }).waitFor();
  await shot('ai');
  await page.getByRole('checkbox', { name: /^GitHub Copilot/ }).check();
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await page.getByPlaceholder('Your project name').fill('Bakery orders');
  // Kind: website is ticked by default, tick mobile too.
  await page.getByRole('checkbox', { name: /^A mobile app/ }).check();
  await shot('project', true);
  // Hosting: one either-or choice. Neither is selected at first. The shot shows Skip for now picked, so the either-or is visible.
  const connect = page.getByRole('radio', { name: /^Connect Vercel now/ });
  const skip = page.getByRole('radio', { name: /^Skip for now/ });
  if ((await connect.isChecked()) || (await skip.isChecked())) throw new Error('Hosting: neither choice should be selected at first');
  await skip.scrollIntoViewIfNeeded();
  await skip.check();
  await shot('hosting', 'view');
  if (await connect.isChecked()) throw new Error('Hosting: both choices are selected');
  // Start project: the progress bar, caught while the project call is held back for a moment.
  let release;
  const held = new Promise((r) => { release = r; });
  await page.route('**/api/firstrun/project', async (route) => { await held; await route.continue(); });
  await page.getByRole('button', { name: 'Start project', exact: true }).click();
  await page.locator('.ob-prog').waitFor();
  await page.locator('.ob-prog').scrollIntoViewIfNeeded();
  await shot('progress', 'view');
  release();
  await page.locator('.ob-tour').waitFor({ timeout: 15000 });
  await shot('tour');
  await context.close();
}
for (const pg of pages) for (const s of pg.states ?? ['default']) {
  if (!STATES[pg.name]?.[s]) throw new Error(`No state "${s}" for page "${pg.name}" in scripts/screenshots.mjs`);
}

if (!process.env.UI_CHECK_SKIP_BUILD) execFileSync('npm', ['run', 'build'], { cwd: root, stdio: 'inherit' });

const server = spawn('node', ['apps/api/dist/index.js'], {
  cwd: root,
  stdio: ['ignore', 'inherit', 'inherit'],
  env: {
    ...process.env,
    OPENPOCKET_ENV: 'preview',
    PORT,
    DATABASE_URL: process.env.UI_CHECK_DATABASE_URL ?? 'postgres://viber@localhost:54329/viber_ui',
    ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'), ADMIN_PASSWORD: PASSWORD, MCP_SECRET: 'x', HOOK_SECRET: 'x',
    GITHUB_TOKEN: 'x', CLAUDE_OAUTH_TOKEN: 'x', SEED_REV: 'screenshots',
  },
});

async function waitUp() {
  for (let i = 0; i < 60; i++) {
    try { if ((await fetch(`${BASE}/healthz`)).ok) return; } catch { /* not yet */ }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error('Server did not start');
}

async function resetFoundOut() {
  const db = new pg.Client({ connectionString: process.env.UI_CHECK_DATABASE_URL ?? 'postgres://viber@localhost:54329/viber_ui' });
  await db.connect();
  try { await db.query("UPDATE tasks SET failure = NULL, run_active = false WHERE title = 'Switch the payment provider logo'"); } finally { await db.end(); }
}

// Frozen look: no animation or caret, so two runs of the same build match.
const FREEZE = '*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important}';

async function run() {
  await waitUp();
  const browser = await chromium.launch({ executablePath: process.env.UI_CHECK_CHROMIUM });
  const written = [];
  const board = pages.some((pg) => pg.name !== 'welcome');
  for (const vp of viewports) for (const theme of themes) {
    if (!board) { await journeyShots(browser, vp, theme, pages[0].states ?? [], written); continue; }
    const context = await browser.newContext({ ...VIEWPORTS[vp], reducedMotion: 'reduce' });
    await context.addInitScript((t) => { try { localStorage.setItem('openpocket_theme', t); } catch { /* blocked */ } }, theme);
    const page = await context.newPage();
    page.on('dialog', (d) => void d.accept());
    await page.goto(`${BASE}/?login=1`);
    await page.getByPlaceholder('Password').fill(PASSWORD);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await page.locator('.tm-avbtn').waitFor();
    await page.addStyleTag({ content: FREEZE });
    for (const pg of pages) for (const state of pg.states ?? ['default']) {
      if (pg.name === 'welcome') continue;
      if (arg('states') && !arg('states').split(',').includes(state)) continue;
      // Each state starts from the page's own screen: close any task dialog, leave and re-enter it.
      for (let i = 0; i < 2; i++) if (await page.getByRole('dialog').count() || await page.getByRole('menu').count()) await page.keyboard.press('Escape');
      if (!pg.nav) {
        await page.goto(`${BASE}${pg.path}`);
        await page.addStyleTag({ content: FREEZE });
      } else {
        await page.goto(BASE);
        await page.locator('.tm-avbtn').waitFor();
        await page.addStyleTag({ content: FREEZE });
        await goTo(page, pg.nav);
      }
      await page.locator('main, #root').first().waitFor();
      await STATES[pg.name][state](page);
      await page.waitForTimeout(300);
      const file = `${pg.name}-${state}-${vp}-${theme}.png`;
      await page.screenshot({ path: `${out}/${file}`, fullPage: vp === 'phone' && !(await page.locator('.sheet-backdrop, .tm-drawer').count()) });
      written.push(file);
      console.log('shot', file);
      // "Find out what failed" records a failure on the seeded task: undo it so the next viewport sees the same state.
      if (state === 'investigating' || state === 'find-out') await resetFoundOut();
    }
    await context.close();
    const welcome = pages.find((pg) => pg.name === 'welcome');
    if (welcome) await journeyShots(browser, vp, theme, welcome.states ?? [], written);
  }
  await browser.close();
  console.log(`\n${written.length} screenshots in ${out}`);
}

let failed = false;
try { await run(); } catch (e) { failed = true; console.error(String(e?.stack ?? e)); } finally { server.kill(); }
if (failed) process.exit(1);
