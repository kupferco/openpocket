// npm run ui:check: layout check in a real browser (Playwright, Chromium).
// Builds the app, starts it in preview mode (fake seeded data, no GitHub)
// against a local Postgres, signs in and loads Tasks and History on an
// iPhone 12 and a 1280x800 desktop. Fails on any sideways page scroll, and on
// desktop when a header cell is not above its column in the first row.
// Screenshots go to docs/screenshots/ (git-ignored, never committed).
//
// Needs a local Postgres: UI_CHECK_DATABASE_URL (default
// postgres://viber@localhost:54329/viber_ui; the database must exist).
// Needs the browser once: npx playwright install chromium
import { spawn, execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { chromium, devices } from '@playwright/test';

const PORT = process.env.UI_CHECK_PORT ?? '8099';
const BASE = `http://127.0.0.1:${PORT}`;
const PASSWORD = 'ui-check';
// The board columns come from the central rules (BOARD_STAGES in apps/web/src/tasks.ts), not a copy here.
const tasksSrc = readFileSync(new URL('../apps/web/src/tasks.ts', import.meta.url), 'utf8');
const inFeatureLabel = /IN_FEATURE_LABEL = '([^']+)'/.exec(tasksSrc)?.[1];
const boardLabels = [...(/BOARD_STAGES[^=]*=\s*\[([\s\S]*?)\n\];/.exec(tasksSrc)?.[1] ?? '').matchAll(/label: (?:'([^']+)'|(IN_FEATURE_LABEL))/g)]
  .map((m) => m[1] ?? inFeatureLabel);
if (!boardLabels.length || boardLabels.some((l) => !l)) throw new Error('ui:check could not read BOARD_STAGES from apps/web/src/tasks.ts');
const shots = new URL('../docs/screenshots/', import.meta.url).pathname;
mkdirSync(shots, { recursive: true });

if (!process.env.UI_CHECK_SKIP_BUILD) execFileSync('npm', ['run', 'build'], { stdio: 'inherit' });

const server = spawn('node', ['apps/api/dist/index.js'], {
  stdio: ['ignore', 'inherit', 'inherit'],
  env: {
    ...process.env,
    OPENPOCKET_ENV: 'preview',
    PORT,
    DATABASE_URL: process.env.UI_CHECK_DATABASE_URL ?? 'postgres://viber@localhost:54329/viber_ui',
    ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'), ADMIN_PASSWORD: PASSWORD, MCP_SECRET: 'x', HOOK_SECRET: 'x',
    GITHUB_TOKEN: 'x', CLAUDE_OAUTH_TOKEN: 'x', SEED_REV: `ui-check-${Date.now()}`,
  },
});
let failures = [];
const fail = (m) => { failures.push(m); console.error('FAIL', m); };

async function waitUp() {
  for (let i = 0; i < 60; i++) {
    try { if ((await fetch(`${BASE}/healthz`)).ok) return; } catch { /* not yet */ }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error('Server did not start');
}

// On a mobile browser a too-wide page makes innerWidth grow to fit it, so the
// width to hold the page to is the device's, not window.innerWidth.
let deviceWidth = 0;
const overflow = (page) => page.evaluate((w) => ({ scroll: document.documentElement.scrollWidth, inner: Math.min(window.innerWidth, w) }), deviceWidth);
async function noOverflow(page, label) {
  await page.waitForTimeout(150);
  const o = await overflow(page);
  if (o.scroll > o.inner) fail(`${label}: horizontal overflow, scrollWidth ${o.scroll} > innerWidth ${o.inner}`);
  else console.log(`ok   ${label}: no overflow (${o.scroll} <= ${o.inner})`);
}

// Contrast of every visible piece of text (and icon buttons) against the
// background it sits on, in the theme the page is in. Text needs 4.5:1,
// icons and borders of controls 3:1.
async function contrast(page, label) {
  const bad = await page.evaluate(() => {
    const rgb = (c) => { const m = c.match(/rgba?\(([^)]+)\)/); if (!m) return null; const [r, g, b, a = 1] = m[1].split(/[ ,/]+/).filter(Boolean).map(Number); return { r, g, b, a }; };
    const lum = ({ r, g, b }) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
    const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
    const bgOf = (el) => { for (let e = el; e; e = e.parentElement) { const c = rgb(getComputedStyle(e).backgroundColor); if (c && c.a >= 0.99) return c; } return rgb(getComputedStyle(document.body).backgroundColor); };
    const out = [];
    const seen = new Set();
    for (const el of document.querySelectorAll('.pill, button, a, .muted, h1, h2, h4, .tnum, .ttitle, .next, code, th, .trow.thead *')) {
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height || !el.textContent.trim() && !el.querySelector('svg')) continue;
      const cs = getComputedStyle(el);
      if (cs.visibility === 'hidden' || el.disabled) continue;
      const fg = rgb(cs.color);
      const own = bgOf(el);
      const need = el.matches('.iconbtn, .chevron') ? 3 : 4.5;
      const c = ratio(fg, own);
      const key = `${el.className}|${cs.color}|${own.r},${own.g},${own.b}`;
      if (c < need && !seen.has(key)) { seen.add(key); out.push(`${el.tagName.toLowerCase()}.${el.className} "${el.textContent.trim().slice(0, 30)}" ${c.toFixed(2)}:1 (need ${need})`); }
    }
    return out;
  });
  if (bad.length) bad.forEach((b) => fail(`${label}: low contrast: ${b}`));
  else console.log(`ok   ${label}: contrast`);
}

// The task detail is a dialog: open it from a card, leave it with Escape.
// Admin lives in the avatar menu. Phone: a list of rows, each pushes its section (back button, no dropdown). Desktop: side menu.
const openAdmin = async (page, section) => {
  await page.getByRole('button', { name: 'Account menu' }).click();
  await page.getByRole('menuitem', { name: 'Admin', exact: true }).click();
  // Wait for either layout to render before deciding which one this is.
  await page.locator('.tm-adminm .tm-gl, .tm-sidelist').first().waitFor();
  const phone = await page.locator('.tm-adminm').count();
  if (phone) await page.locator('.tm-adminm .tm-gl').getByRole('button', { name: section, exact: true }).click();
  else await page.locator('.tm-sidelist').getByRole('button', { name: section, exact: true }).click();
};
// Board stages (task 540): the desktop board shows every column at once; a phone shows one, chosen by its tab.
// Live is a stage chip of the Active list.
const STAGE_NAMES = ['Needs action', 'Coding', 'Checking', 'Previewing', 'To staging', 'Going live', 'Awaiting', 'Paused', 'Live'];
const toLiveChip = async (page) => {
  await page.getByRole('group', { name: 'Show' }).getByRole('button', { name: 'Active', exact: true }).click();
  await page.getByRole('tab', { name: 'List', exact: true }).click();
  await page.getByRole('group', { name: 'Filter by stage' }).getByRole('button', { name: /^Live/ }).click();
};
// There is no All chip: forget the saved stage (keeping List / Board) so the default stage view (every stage) comes back.
const resetStage = async (page) => {
  // The stage lives in the address (#t.stage=live) first, then in the per-browser copies (OP #736): clear all three.
  await page.evaluate(() => {
    for (const k of Object.keys(localStorage)) {
      if (!k.startsWith('openpocket_tasks_view:') && !k.startsWith('openpocket_list:tasks:')) continue;
      const v = JSON.parse(localStorage.getItem(k) || '{}'); delete v.stage; localStorage.setItem(k, JSON.stringify(v));
    }
    const q = new URLSearchParams(location.hash.replace(/^#\/?/, ''));
    q.delete('t.stage');
    const h = q.toString();
    history.replaceState(history.state, '', location.pathname + location.search + (h ? '#' + h : ''));
  });
  await page.reload();
  await page.getByRole('group', { name: 'Show' }).waitFor();
};
// The Live chip is a list: Board and the phone's stage tabs need the default stage view back.
const leaveLive = async (page) => {
  await page.getByRole('group', { name: 'Show' }).getByRole('button', { name: 'Active', exact: true }).click();
  const live = page.getByRole('group', { name: 'Filter by stage' }).getByRole('button', { name: /^Live/ });
  if (await live.count() && (await live.getAttribute('aria-pressed')) === 'true') await resetStage(page);
};
const toBoard = async (page) => {
  await leaveLive(page);
  // OP #737: on a phone there is no Board and no switch; the plain list stays.
  if (!(await page.getByRole('tab', { name: 'Board', exact: true }).count())) return;
  await page.getByRole('tab', { name: 'Board', exact: true }).click();
};
const go = async (page, re) => {
  const name = STAGE_NAMES.find((n) => re.test(n)) ?? 'Needs action';
  if (name === 'Live') { await toLiveChip(page); return; }
  // Live (a list) left the board, so stage names are reached from the board again.
  await toBoard(page);
  if ((page.viewportSize()?.width ?? 1000) <= 700) await page.getByRole('tab', { name: new RegExp('^' + name) }).click();
};
const TASKS_SEL = '.tm-task, tr.click, .bd-row, .card.task, .tgroup';
const openFirst = async (page) => { await page.getByRole('button', { name: /^Show details for [A-Z][A-Z0-9]+-\d+/ }).first().click(); await page.getByRole('dialog').waitFor(); };
const closeDialog = async (page) => { await page.keyboard.press('Escape'); await page.getByRole('dialog').waitFor({ state: 'detached' }); };
// An action that sits behind the dialog's More menu (or is the main button).
const moreAction = async (page, name) => {
  const d = page.getByRole('dialog');
  const main = d.getByRole('button', { name, exact: true });
  if (await main.count()) { await main.click(); return; }
  await d.getByRole('button', { name: 'More actions' }).click();
  await page.getByRole('menuitem', { name, exact: true }).click();
};
const openAccordion = async (page, name) => { const h = page.getByRole('dialog').locator('.acc-head', { hasText: name }).first(); if (await h.getAttribute('aria-expanded') !== 'true') await h.click(); };

async function alignment(page, label, headSel, rowSel) {
  const head = await page.locator(headSel).evaluateAll((els) => els.map((e) => e.getBoundingClientRect().left));
  const first = await page.locator(rowSel).first().locator(':scope > *').evaluateAll((els) => els.map((e) => e.getBoundingClientRect().left));
  const before = failures.length;
  if (head.length !== first.length) fail(`${label}: header has ${head.length} cells, row has ${first.length}`);
  head.forEach((x, i) => {
    if (Math.abs(x - first[i]) > 2) fail(`${label}: header cell ${i} at x=${x.toFixed(1)}, row cell at x=${first[i]?.toFixed(1)}`);
  });
  if (failures.length === before) console.log(`ok   ${label}: header cells line up with row cells`);
}

async function run() {
  await waitUp();
  // GitHub's install return (the App's Setup URL) and the links /welcome and /signup use are served, never a 404.
  for (const path of ['/github/installed?installation_id=123&setup_action=install', '/github/installed', '/account/signin?next=/welcome', '/signup']) {
    const res = await fetch(`${BASE}${path}`, { redirect: 'manual' });
    if (res.status === 404 || res.status >= 500) fail(`${path}: answered ${res.status}`);
    else if (path.includes('installation_id') && res.status !== 303) fail(`${path}: expected a redirect, got ${res.status}`);
    else console.log(`ok   ${path}: ${res.status}${res.headers.get('location') ? ` -> ${res.headers.get('location')}` : ''}`);
  }
  // Logged out, the root goes to the landing page (LANDING_URL default); /?login=1 and the legal pages stay on the app (OP #502).
  const rootRes = await fetch(`${BASE}/`, { redirect: 'manual' });
  if (rootRes.status !== 302 || rootRes.headers.get('location') !== 'https://getopenpocket.vercel.app') fail(`/: expected a redirect to the landing page, got ${rootRes.status} ${rootRes.headers.get('location')}`);
  else console.log('ok   /: logged out goes to the landing page');
  for (const path of ['/?login=1', '/terms', '/privacy']) {
    const res = await fetch(`${BASE}${path}`, { redirect: 'manual' });
    if (res.status !== 200) fail(`${path}: expected 200 without sign-in, got ${res.status}`);
    else console.log(`ok   ${path}: 200 without sign-in`);
  }
  const browser = await chromium.launch();
  const profiles = [
    { name: 'phone', ctx: { ...devices['iPhone 12'] } },
    { name: 'desktop', ctx: { viewport: { width: 1280, height: 800 } } },
  ];
  for (const p of profiles) for (const theme of ['light', 'dark']) {
    const tag = `${p.name} ${theme}`;
    const desktop = p.name === 'desktop';
    const file = `${p.name}-${theme}`;
    deviceWidth = (p.ctx.viewport ?? devices['iPhone 12'].viewport).width;
    await firstRun(browser, p, theme, tag, file);
    // Phone dark also runs with reduced motion, to check the pulse replaces the spin.
    const reduced = p.name === 'phone' && theme === 'dark';
    const context = await browser.newContext({ ...p.ctx, ...(reduced ? { reducedMotion: 'reduce' } : {}) });
    await context.addInitScript((t) => { try { localStorage.setItem('openpocket_theme', t); } catch { /* blocked */ } }, theme);
    const page = await context.newPage();
    page.on('dialog', (d) => void d.accept());
    deviceWidth = (p.ctx.viewport ?? devices['iPhone 12'].viewport).width;
    await page.goto(`${BASE}/?login=1`);
    await page.getByPlaceholder('Password').fill(PASSWORD);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await page.locator('.tm-avbtn').waitFor();
    const applied = await page.evaluate(() => document.documentElement.getAttribute('data-theme'));
    if (applied !== theme) fail(`${tag}: data-theme is ${applied}`);

    // Direct task links (OP #533): /?task=<id> must open for a machine-run task, a stuck task and a missing id, with no uncaught error.
    {
      const errs = [];
      const dl = await context.newPage();
      dl.on('pageerror', (e) => errs.push(e.message));
      await dl.route('**/api/tasks', async (route) => {
        if (route.request().method() !== 'GET') return route.continue();
        const res = await route.fetch();
        const list = await res.json();
        if (list[0]) { list[0].runsOn = 'Demo Mac'; list[0].status = { ...list[0].status, key: 'working', stage: 'In progress', label: 'Working', waiting: null, activity: { label: 'Wait for Demo Mac' } }; }
        if (list[1]) list[1].stuck = { what: 'The run stopped answering', marked: true, button: 'Retry' };
        await route.fulfill({ response: res, json: list });
      });
      const list = await (await dl.request.get(`${BASE}/api/tasks`)).json().catch(() => []);
      const ids = [list[0]?.id, list[0]?.ref, list[1]?.id, 999999].filter((x) => x);
      for (const id of ids) {
        await dl.goto(`${BASE}/?task=${id}`);
        await dl.locator('.tm-avbtn').waitFor().catch(() => {});
        await dl.waitForTimeout(800);
        if (!(await dl.locator('.tm-avbtn').count())) fail(`${tag}: /?task=${id} shows a blank page`);
        if (id === 999999 && !(await dl.getByText('Task not found').count())) fail(`${tag}: /?task=999999 does not say Task not found`);
        if (id !== 999999 && !(await dl.getByRole('dialog').count())) fail(`${tag}: /?task=${id} did not open the task`);
      }
      for (const e of errs) fail(`${tag}: uncaught page error on a task link: ${e}`);
      await dl.close();
    }

    // Tasks, collapsed. Show everything so long titles and all pills are covered.
    // Board and List are underlined tabs, Active / Archive a segmented switch on the same line (Live is a stage chip, not a switch).
    await page.getByRole('group', { name: 'Show' }).waitFor();
    if (!desktop && await page.getByRole('tablist', { name: 'View' }).count()) fail(`${tag}: no List/Board switch on a phone`);
    for (const l of ['Active', 'Archive']) {
      if (await page.getByRole('group', { name: 'Show' }).getByRole('button', { name: l, exact: true }).count() !== 1) fail(`${tag}: missing switch ${l}`);
    }
    if (await page.getByRole('group', { name: 'Show' }).getByRole('button', { name: 'Live', exact: true }).count() !== 0) fail(`${tag}: Live is still in the top switch`);
    if (await page.getByRole('group', { name: 'Filter by stage' }).getByRole('button', { name: /^Live/ }).count() !== 1) fail(`${tag}: Live is not a stage chip`);
    if (desktop) {
      const bt = await page.getByRole('tab', { name: 'Board', exact: true }).boundingBox();
      const sw = await page.getByRole('group', { name: 'Show' }).getByRole('button', { name: 'Active', exact: true }).boundingBox();
      if (Math.abs((bt.y + bt.height / 2) - (sw.y + sw.height / 2)) > 20) fail(`${tag}: Board/List tabs and the Active/Archive switch are not on one line`);
    }
    // List is first and the default; Board is second.
    if (desktop) {
      const views = await page.getByRole('tablist', { name: 'View' }).getByRole('tab').allInnerTexts();
      if (views.join() !== 'List,Board') fail(`${tag}: view tabs are ${views}, want List,Board`);
      if ((await page.getByRole('tab', { name: 'List', exact: true }).getAttribute('aria-selected')) !== 'true') fail(`${tag}: List must be the default view`);
      await toBoard(page);
    }
    if (await page.getByLabel('Project').count() !== 1 || await page.getByLabel('Type').count() !== 1) fail(`${tag}: Project and Type filters must be in the top bar`);
    if (await page.getByRole('button', { name: 'History', exact: true }).count()) fail(`${tag}: no History tab on the main screen`);
    if (desktop) {
      const cols = page.locator('.bd-col');
      if (await cols.count() !== boardLabels.length) fail(`${tag}: the board needs exactly ${boardLabels.length} columns`);
      const names = await cols.locator('h4').evaluateAll((hs) => hs.map((h) => h.firstChild.textContent));
      if (names.join() !== boardLabels.join()) fail(`${tag}: board columns are ${names}`);
      // No sideways scrolling anywhere: the layouts squeeze, then flip to the phone layout. For every width
      // from 360 to 1600 in 40 px steps, in List and Board, nothing overflows and every link is fully visible.
      for (const mode of ['List', 'Board']) {
        await page.getByRole('tab', { name: mode, exact: true }).click();
        for (let w = 360; w <= 1600; w += 40) {
          await page.setViewportSize({ width: w, height: 900 });
          await page.waitForTimeout(120);
          const r = await page.evaluate(() => {
            const de = document.documentElement;
            const bad = [];
            for (const el of document.querySelectorAll('.tasks-col *')) {
              const cs = getComputedStyle(el);
              if (cs.display === 'none' || el.getClientRects().length === 0) continue;
              if (el.matches('.bd-tabs, .bd-tabs *, .bd-views, .bd-views *')) continue;
              if (el.scrollWidth > el.clientWidth + 1 && cs.overflowX !== 'visible' && el.clientWidth > 0) bad.push(el.className || el.tagName);
            }
            const links = [...document.querySelectorAll('.tasks-col .bd-chip.link, .tasks-col .bd-log')].map((a) => {
              const rc = a.getBoundingClientRect();
              return { cut: a.scrollWidth > a.clientWidth + 1 || rc.right > de.clientWidth + 0.5 || rc.left < -0.5 };
            });
            const pills = document.querySelector('.bd-filters');
            const pr = pills ? [...pills.children].some((c) => c.getBoundingClientRect().right > de.clientWidth + 0.5) : false;
            const boardEl = document.querySelector('.bd-board');
            return { sw: de.scrollWidth, cw: de.clientWidth, bad, links, pr, board: boardEl ? boardEl.scrollWidth > boardEl.clientWidth + 1 : false };
          });
          if (r.sw > r.cw) fail(`${tag} ${mode} ${w}px: page scrolls sideways (${r.sw} > ${r.cw})`);
          if (r.bad.length) fail(`${tag} ${mode} ${w}px: overflowing: ${r.bad.slice(0, 3)}`);
          if (r.links.some((l) => l.cut)) fail(`${tag} ${mode} ${w}px: a link is cut off`);
          if (r.pr) fail(`${tag} ${mode} ${w}px: a stage pill runs past the edge`);
          if (r.board) fail(`${tag} ${mode} ${w}px: the board scrolls sideways`);
          if (mode === 'Board' && w >= 1200) {
            const heads = await page.locator('.bd-col h4').evaluateAll((hs) => hs.map((e) => e.scrollWidth - e.clientWidth));
            if (heads.some((x) => x > 0)) fail(`${tag} board ${w}px: a column header overflows`);
            const boxes = await page.locator('.bd-col').evaluateAll((cs) => cs.map((c) => { const q = c.getBoundingClientRect(); return [q.x, q.width]; }));
            boxes.forEach((b, i) => { if (i && boxes[i - 1][0] + boxes[i - 1][1] > b[0] + 0.5) fail(`${tag} board ${w}px: columns ${i - 1} and ${i} overlap`); });
          }
        }
        console.log(`ok   ${tag} ${mode}: 360-1600px sweep, nothing overflows`);
      }
      await toBoard(page);
      for (const [w, h] of [[390, 800], [768, 900], [1100, 800], [1440, 900]]) {
        await page.setViewportSize({ width: w, height: h });
        deviceWidth = w;
        await page.waitForTimeout(150);
        await noOverflow(page, `${tag} board ${w}px`);
        await page.screenshot({ path: `${shots}${file}-tasks-board-${w}.png` });
        await page.getByRole('tab', { name: 'List', exact: true }).click();
        await page.waitForTimeout(150);
        await noOverflow(page, `${tag} list ${w}px`);
        await page.screenshot({ path: `${shots}${file}-tasks-list-${w}.png` });
        await toBoard(page);
      }
      await page.setViewportSize(p.ctx.viewport);
      deviceWidth = p.ctx.viewport.width;
      await page.waitForTimeout(100);
    } else {
      await page.getByRole('tab', { name: /^Needs action/ }).waitFor();
    }
    await noOverflow(page, `${tag} board`);
    await contrast(page, `${tag} board`);
    // OP #582: pull requests opened outside OpenPocket sit in Needs action as compact rows (type Taskless PR) with Open on GitHub, Close PR and Create task.
    const untracked = page.locator('[data-untracked]');
    if ((await untracked.count()) < 1) fail(`${tag}: no taskless pull request shown in Needs action`);
    const first = untracked.first();
    // OP #585: the row has no action buttons; it opens a modal with Create task (primary), a note, quiet Close PR and Open on GitHub.
    for (const name of ['Close PR', 'Create task']) if ((await first.getByRole('button', { name }).count()) !== 0) fail(`${tag}: untracked row still has a ${name} button`);
    if ((await first.getByRole('link', { name: 'Open on GitHub' }).count()) !== 1) fail(`${tag}: untracked row has no Open on GitHub link`);
    await first.click({ position: { x: 20, y: 8 } });
    const dlg = page.getByRole('dialog');
    await dlg.waitFor();
    if (!(await dlg.locator('[data-untracked-modal]').count())) fail(`${tag}: taskless PR modal did not open`);
    const create = dlg.getByRole('button', { name: 'Create task' });
    if ((await create.count()) !== 1 || !(await create.evaluate((el) => el.classList.contains('p')))) fail(`${tag}: Create task is not the primary button`);
    if ((await dlg.getByRole('textbox', { name: 'Note (optional)' }).count()) !== 1 || (await dlg.getByRole('textbox').count()) !== 1) fail(`${tag}: taskless PR modal needs exactly one Note (optional) box`);
    if ((await dlg.getByRole('button', { name: 'Close PR' }).count()) !== 1) fail(`${tag}: taskless PR modal has no Close PR`);
    if ((await dlg.getByRole('link', { name: 'Open on GitHub' }).count()) !== 1) fail(`${tag}: taskless PR modal has no Open on GitHub`);
    // OP #585 round 3: two buttons side by side, plain explanations, checks line, Quick preview disabled with its reason, never the word Reject.
    const [bc, bx] = await Promise.all([create.boundingBox(), dlg.getByRole('button', { name: 'Close PR' }).boundingBox()]);
    if (!bc || !bx || Math.abs(bc.y - bx.y) > 6) fail(`${tag}: Create task and Close PR are not next to each other`);
    if ((await dlg.locator('[data-untracked-checks]').count()) !== 1) fail(`${tag}: taskless PR modal shows no checks line`);
    const qp = dlg.getByRole('button', { name: 'Quick preview' });
    if ((await qp.count()) !== 1 || (await qp.isDisabled())) fail(`${tag}: Quick preview is missing or a dead button`);
    // The seeded PR has no preview: pressing it says so in the modal (a PR with a preview would open it instead).
    await qp.click();
    await dlg.locator('[data-quick-preview-reason]').waitFor({ timeout: 5000 }).catch(() => fail(`${tag}: Quick preview said nothing`));
    if (/reject/i.test(await dlg.innerText())) fail(`${tag}: taskless PR modal says Reject`);
    if ((await dlg.getByRole('button', { name: 'Cancel' }).count()) !== 0 || (await dlg.locator('[data-untracked-close-confirm]').count()) !== 0 || (await dlg.locator('.untracked-explain').count()) !== 0) fail(`${tag}: taskless PR modal still has a confirm step or the help bullets`);
    await noOverflow(page, `${tag} taskless PR modal`);
    await contrast(page, `${tag} taskless PR modal`);
    await page.screenshot({ path: `${shots}${file}-tasks-taskless-modal.png` });
    await page.keyboard.press('Escape');
    await dlg.waitFor({ state: 'detached' });
    await page.screenshot({ path: `${shots}${file}-tasks-needs-action.png` });
    // OP #577: a long error toast is a compact rounded bar (never a tall oval), inside the viewport, and can be dismissed.
    {
      const longMsg = 'GitHub refused the request because the token has no permission to close pull requests in this repository, ask the owner to tick the repository on the GitHub token and try again later, nothing was changed on the branch.';
      await page.route('**/untracked/*/close', (route) => route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: longMsg }) }));
      // The row has no buttons any more (OP #585): Close PR is in the modal, which stays open when the request fails.
      await first.click({ position: { x: 20, y: 8 } });
      await dlg.waitFor();
      await dlg.getByRole('button', { name: 'Close PR' }).click();
      const toast = page.locator('.tm-toast.bad');
      await toast.waitFor({ timeout: 5000 });
      const tb = await toast.evaluate((e) => { const r = e.getBoundingClientRect(); return { x: r.x, w: r.width, h: r.height, vw: innerWidth, vh: innerHeight, rad: parseFloat(getComputedStyle(e).borderTopLeftRadius) }; });
      if (tb.x < 0 || tb.x + tb.w > tb.vw + 0.5) fail(`${tag} error toast runs past the screen edge`);
      if (tb.h > tb.vh * 0.3 + 1) fail(`${tag} error toast is too tall (${Math.round(tb.h)}px)`);
      if (tb.rad > 16) fail(`${tag} error toast is a pill (radius ${tb.rad})`);
      if (p.name === 'phone' && tb.w < tb.vw * 0.8) fail(`${tag} error toast is narrow on a phone (${Math.round(tb.w)}px)`);
      await page.screenshot({ path: `${shots}${file}-toast-error-long.png` });
      if (p.name === 'phone') {
        const prev = page.viewportSize();
        await page.setViewportSize({ width: 390, height: 800 });
        await page.waitForTimeout(150);
        await page.screenshot({ path: `${shots}${file}-toast-error-long-390.png` });
        await page.setViewportSize(prev);
      }
      await toast.getByRole('button', { name: 'Dismiss' }).click();
      if ((await page.locator('.tm-toast').count()) !== 0) fail(`${tag} toast did not dismiss`);
      await page.unroute('**/untracked/*/close');
      await page.keyboard.press('Escape');
      await dlg.waitFor({ state: 'detached' });
    }
    // OP #584: Task settings opens inside the modal on desktop (a bottom sheet only on a phone); nothing outside is covered.
    const rows = page.getByRole('button', { name: /^Show details for [A-Z][A-Z0-9]+-\d+/ });
    for (let i = 0, n = Math.min(await rows.count(), 8); i < n; i++) {
      await rows.nth(i).click();
      await page.getByRole('dialog').waitFor();
      const gear = page.getByRole('dialog').getByRole('button', { name: 'Task settings' }).first();
      if (await gear.count()) {
        await gear.click();
        if (p.name === 'phone') {
          await page.locator('.tm-drawer').waitFor();
        } else {
          await page.getByRole('dialog').locator('section.task-settings').waitFor();
          if (await page.locator('.tm-drawer').count()) fail(`${tag}: Task settings opened as a window-wide sheet`);
        }
        await noOverflow(page, `${tag} task settings`);
        await contrast(page, `${tag} task settings`);
        await page.screenshot({ path: `${shots}${file}-task-settings.png` });
        if (p.name === 'phone') await page.keyboard.press('Escape');
        await closeDialog(page);
        break;
      }
      await closeDialog(page);
    }
    await page.evaluate(() => window.scrollTo(0, 0));
    // Live: a list, the Board tab greyed and disabled but still in place.
    const boardBefore = desktop ? await page.getByRole('tab', { name: 'Board', exact: true }).boundingBox() : null;
    await go(page, /^Live/);
    await page.locator(TASKS_SEL).first().waitFor();
    if (desktop && !(await page.getByRole('tab', { name: 'Board', exact: true }).isDisabled())) fail(`${tag}: Board must be disabled in Live`);
    if (desktop && (await page.getByRole('tab', { name: 'List', exact: true }).getAttribute('aria-selected')) !== 'true') fail(`${tag}: List must be selected in Live`);
    const boardAfter = desktop ? await page.getByRole('tab', { name: 'Board', exact: true }).boundingBox() : null;
    if (desktop && Math.abs(boardBefore.x - boardAfter.x) > 1 || Math.abs(boardBefore.y - boardAfter.y) > 1) fail(`${tag}: the tabs jumped when Live was selected`);
    await noOverflow(page, `${tag} tasks collapsed`);
    await contrast(page, `${tag} tasks collapsed`);
    await page.screenshot({ path: `${shots}${file}-tasks-collapsed.png` });
    // Archive: a list too, project and search still there.
    await page.getByRole('group', { name: 'Show' }).getByRole('button', { name: 'Archive', exact: true }).click();
    await page.getByText('Tasks move here 7 days after going live or being closed').waitFor();
    if (await page.getByLabel('Project').count() !== 1 || await page.getByLabel('Search tasks').count() !== 1) fail(`${tag}: project and search must stay in the archive view`);
    await noOverflow(page, `${tag} archive view`);
    await contrast(page, `${tag} archive view`);
    await page.screenshot({ path: `${shots}${file}-tasks-archived.png` });
    await page.getByRole('group', { name: 'Show' }).getByRole('button', { name: 'Active', exact: true }).click();
    await page.getByRole('group', { name: 'Show' }).waitFor();
    // The list: a table on desktop, compact rows on a phone, with the stage filter row.
    await leaveLive(page);
    await page.getByRole('tab', { name: 'List', exact: true }).click();
    await page.getByRole('group', { name: 'Filter by stage' }).waitFor();
    if (desktop && await page.locator('.bd-table th').allInnerTexts().then((t) => t.join() !== 'Task,Project,Feature,Stage,Status,Updated,Where,Type,Links')) fail(`${tag}: list columns are wrong`);
    await noOverflow(page, `${tag} list`);
    await page.screenshot({ path: `${shots}${file}-tasks-list.png` });
    // OP #699: one table engine. It drops low-priority columns by the width of its own box (Type and Feature, then Project), keeps the
    // Feature name as a chip under the title, and a tap anywhere on a row (not only the ID) opens the task window.
    if (desktop) {
      const vp = page.viewportSize();
      for (const w of [880, 1100, 1600]) {
        await page.setViewportSize({ width: w, height: vp.height });
        await page.waitForTimeout(150);
        const heads = await page.locator('.bd-table th:visible').allInnerTexts();
        const has = (n) => heads.includes(n);
        if (w === 880 && (has('Type') || has('Feature') || has('Project'))) fail(`${tag} list ${w}px: Type, Feature and Project should be dropped (${heads})`);
        if (w === 1100 && (has('Type') || has('Feature') || !has('Status'))) fail(`${tag} list ${w}px: Type and Feature should be dropped, Status kept (${heads})`);
        if (w === 1600 && !(has('Type') && has('Feature') && has('Project'))) fail(`${tag} list ${w}px: every column should show when wide (${heads})`);
        deviceWidth = w;
        await noOverflow(page, `${tag} list ${w}px (engine squeeze)`);
        const chip = await page.locator('.bd-table .tm-featchip:visible').count();
        if (has('Feature') && chip) fail(`${tag} list ${w}px: the feature chip shows while the Feature column does`);
        if (!has('Feature') && await page.locator('.bd-table .tm-featchip').count() === 0) console.log(`note ${tag} list ${w}px: no task in a feature here, chip not exercised`);
      }
      await page.setViewportSize(vp);
      deviceWidth = vp.width;
      await page.waitForTimeout(100);
      await page.locator('.bd-table tbody tr[id^="task-"]').first().locator('td.muted').click({ position: { x: 4, y: 4 } });
      await page.getByRole('dialog').waitFor({ timeout: 5000 }).catch(() => fail(`${tag}: a tap on a table row (not the ID) did not open the task window`));
      await page.keyboard.press('Escape');
      await page.getByRole('dialog').waitFor({ state: 'detached', timeout: 3000 }).catch(() => undefined);
    }
    // The same table on a feature page, at phone width: a tap on the row's status text, not the ID, opens the task window.
    {
      const vp = page.viewportSize();
      await page.setViewportSize({ width: 390, height: 800 });
      deviceWidth = 390;
      await page.getByRole('tab', { name: 'Features', exact: true }).click();
      await page.locator('.ft .bd-table, .ft .empty, .ft h1').first().waitFor();
      await page.waitForTimeout(800);
      // Features list on the shared table (OP #713): chips Building / Deploying / Live, the Active / Backlog / Archive switch, search and refresh.
      for (const n of ['Building', 'Deploying', 'Live']) if (await page.locator('.ft .bd-filters .bd-f', { hasText: n }).count() !== 1) fail(`${tag}: Features list has no ${n} chip`);
      if (await page.locator('.ft .bd-seg button', { hasText: 'Archive' }).count() !== 1) fail(`${tag}: Features list has no Archive switch`);
      if (await page.getByRole('button', { name: 'Refresh now' }).count() < 1) fail(`${tag}: Features list has no refresh button`);
      await noOverflow(page, `${tag} features list 390px`);
      const first = page.locator('.ft .bd-table tbody tr[id^="feature-"]').first();
      if (await first.count()) {
        await first.click();
        const row = page.locator('.ft .bd-table tbody tr[id^="task-"]').first();
        await row.waitFor({ timeout: 4000 }).catch(() => undefined);
        if (await row.count()) {
          await noOverflow(page, `${tag} feature page 390px`);
          await row.locator('td.muted').click({ position: { x: 4, y: 4 } });
          await page.getByRole('dialog').waitFor({ timeout: 5000 }).catch(() => fail(`${tag}: a tap on a feature page row at 390px did not open the task window`));
          await page.keyboard.press('Escape');
          await page.getByRole('dialog').waitFor({ state: 'detached', timeout: 3000 }).catch(() => undefined);
        } else console.log(`note ${tag}: the first feature has no task rows, phone row tap not exercised`);
      } else console.log(`note ${tag}: no feature in the seed, phone row tap not exercised`);
      await page.setViewportSize(vp);
      deviceWidth = vp.width;
      await page.getByRole('tab', { name: 'Tasks', exact: true }).click();
    }
    await toBoard(page);
    await go(page, /^Live/);

    // Running task with progress (route mocked: the preview has no GitHub runs).
    {
      await page.route('**/api/tasks/*/progress', (r) => r.fulfill({ json: {
        total: 16, done: 9, label: 'Build the schema and seed it', indeterminate: true, latest: null, etaSeconds: 60,
        steps: [], text: 'Step 9 of 16: Build the schema and seed it, about 1 min left', speech: 'step 9 of 16',
      } }));
      await go(page, /^Coding/);
      // A Coding card: title, number and only the where / type / link chips (no stage chip, no status sentence).
      const card = page.locator('.bd-card', { has: page.locator('.bd-where:has-text("Agent: ")') }).first();
      await card.waitFor();
      if (!/[A-Z][A-Z0-9]+-\d+/.test(await card.locator('.tnum').innerText())) fail(`${tag}: running card lost its task ref`);
      if (!(await card.locator('.ttitle').innerText()).trim()) fail(`${tag}: running card lost its title`);
      if (!/^(Agent|Actions): /.test(await card.locator('.bd-where').innerText())) fail(`${tag}: running card does not say where it runs`);
      if (await card.locator('button:not(.ttitle):not(.rn-pen), .pill, p').count()) fail(`${tag}: a card shows more than the title and chips (buttons, pills or sentences)`);
      await noOverflow(page, `${tag} running task`);
      await contrast(page, `${tag} running task`);
      await page.screenshot({ path: `${shots}${file}-tasks-running.png`, fullPage: p.name === 'phone' });
      await page.unroute('**/api/tasks/*/progress');
      await go(page, /^Live/);
    }

    // Expanded, with "Show all events" and "View run details" open.
    await openFirst(page);
    await noOverflow(page, `${tag} tasks expanded`);
    await contrast(page, `${tag} tasks expanded`);
    await page.screenshot({ path: `${shots}${file}-tasks-expanded.png` });
    // The body of the task view is only accordions: after the header, no text sits outside one.
    // The one exception is Comments, a plain section at the bottom (checked below).
    const loose = await page.getByRole('dialog').locator('.tm-td').evaluate((root) => {
      const firstAcc = root.querySelector('.acc');
      if (!firstAcc) return ['no accordions'];
      const out = [];
      const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let n = w.nextNode(); n; n = w.nextNode()) {
        if (!n.textContent.trim()) continue;
        if (firstAcc.compareDocumentPosition(n) & Node.DOCUMENT_POSITION_PRECEDING) continue;
        if (!n.parentElement.closest('.acc, .comments')) out.push(n.textContent.trim().slice(0, 60));
      }
      for (const el of root.querySelectorAll('img, canvas, svg, button')) {
        if (firstAcc.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_PRECEDING) continue;
        if (!el.closest('.acc, .comments')) out.push(`<${el.tagName.toLowerCase()}>`);
      }
      return out;
    });
    if (loose.length) fail(`${tag}: content outside the accordions: ${loose.join(' | ')}`);
    // No accordion inside an accordion, and the same space between every two.
    const stack = await page.getByRole('dialog').locator('.tm-td').evaluate((root) => {
      const accs = [...root.querySelectorAll('.acc')];
      const nested = accs.filter((a) => a.parentElement.closest('.acc')).map((a) => a.querySelector('.acc-title')?.textContent ?? '?');
      const gaps = [];
      for (let i = 1; i < accs.length; i++) {
        const prev = accs[i - 1].getBoundingClientRect();
        const cur = accs[i].getBoundingClientRect();
        gaps.push({ after: accs[i - 1].querySelector('.acc-title')?.textContent ?? '?', gap: Math.round(cur.top - prev.bottom) });
      }
      return { nested, gaps };
    });
    if (stack.nested.length) fail(`${tag}: accordion inside an accordion: ${stack.nested.join(', ')}`);
    const uneven = stack.gaps.filter((g) => Math.abs(g.gap - (stack.gaps[0]?.gap ?? 0)) > 1);
    if (uneven.length) fail(`${tag}: uneven space between accordions: ${stack.gaps.map((g) => `${g.after} ${g.gap}px`).join(', ')}`);
    // Comments is never collapsible: a plain "Comments" heading, no chevron or toggle, the list and the box always
    // visible, after the last accordion.
    const cm = await page.getByRole('dialog').locator('.tm-td').evaluate((root) => {
      const sec = root.querySelector('section.comments');
      if (!sec) return { problem: 'no Comments section' };
      const out = [];
      if (sec.closest('.acc')) out.push('inside an accordion');
      if (sec.querySelector('.acc, .acc-head, .acc-chev, [aria-expanded], [aria-controls]')) out.push('has a toggle or chevron');
      if (sec.querySelector('h3')?.textContent !== 'Comments') out.push('no "Comments" heading');
      const accs = [...root.querySelectorAll('.acc')];
      const last = accs[accs.length - 1];
      if (last && !(last.compareDocumentPosition(sec) & Node.DOCUMENT_POSITION_FOLLOWING)) out.push('not after the last accordion');
      return { problem: out.join(', ') };
    });
    if (cm.problem) fail(`${tag}: Comments: ${cm.problem}`);
    const cmBox = page.getByRole('dialog').locator('section.comments');
    if (!(await cmBox.getByRole('heading', { name: 'Comments' }).isVisible())) fail(`${tag}: Comments heading not visible`);
    if (!(await cmBox.getByRole('textbox', { name: 'New comment' }).isVisible())) fail(`${tag}: Add a comment box not visible`);
    // Accordions: closed by default, a chevron on each header, aria-expanded toggles, no overflow open.
    const heads = page.getByRole('dialog').locator('.request .acc-head');
    const hc = await heads.count();
    for (let i = 0; i < hc; i++) {
      const h = heads.nth(i);
      if (await h.locator('svg.acc-chev').count() !== 1) fail(`${tag}: accordion ${i} has no chevron`);
      if (await h.getAttribute('aria-expanded') !== 'false') fail(`${tag}: accordion ${i} not collapsed by default`);
    }
    if (hc) {
      const first = heads.first();
      await first.click();
      if (await first.getAttribute('aria-expanded') !== 'true') fail(`${tag}: accordion did not open`);
      await noOverflow(page, `${tag} accordion open`);
      await contrast(page, `${tag} accordion open`);
      await first.click();
      if (await first.getAttribute('aria-expanded') !== 'false') fail(`${tag}: accordion did not close`);
    }
    await openAccordion(page, 'Events and steps');
    const all = page.getByRole('button', { name: /^Show all events/ });
    if (await all.count()) await all.first().click();
    const details = page.getByRole('button', { name: 'View run details' });
    if (await details.count()) { await details.first().click(); await page.waitForTimeout(500); }
    await noOverflow(page, `${tag} tasks expanded, all events and run details open`);
    await closeDialog(page);
    if (await page.getByRole('button', { name: /refresh/i }).count() !== 1) fail(`${tag}: expected only the top Refresh now button`);
    {
      // Refresh: 44px hit area, larger icon, spins in flight, error state with retry.
      const btn = page.getByRole('button', { name: 'Refresh now' });
      const box = await btn.boundingBox();
      if (!box || box.width < 44 || box.height < 44) fail(`${tag}: refresh hit area ${box && box.width}x${box && box.height} < 44x44`);
      const icon = await btn.locator('svg.refresh-icon').boundingBox();
      if (!icon || icon.width < 16) fail(`${tag}: refresh icon too small`);
      let hold;
      const gate = new Promise((r) => { hold = r; });
      await page.route('**/api/tasks', async (route) => { await gate; await route.abort(); });
      await btn.click();
      if (await btn.getAttribute('aria-busy') !== 'true') fail(`${tag}: refresh not busy while in flight`);
      const anim = await btn.locator('svg.refresh-icon').evaluate((e) => getComputedStyle(e).animationName);
      const expected = reduced ? 'pulse' : 'spin';
      if (anim !== expected) fail(`${tag}: refresh animation is ${anim}, expected ${expected}`);
      hold();
      await page.getByText("Couldn't update").waitFor({ timeout: 5000 });
      if (await btn.getAttribute('aria-busy') !== 'false') fail(`${tag}: refresh still busy after failure`);
      await page.unroute('**/api/tasks');
      await page.getByRole('button', { name: 'Retry' }).click();
      await page.getByText("Couldn't update").waitFor({ state: 'detached', timeout: 5000 });
      await noOverflow(page, `${tag} refresh error state`);
    }

    // Every task opened in turn (one dialog at a time), so any long content is covered.
    const n = await page.getByRole('button', { name: /^Show details for [A-Z][A-Z0-9]+-\d+/ }).count();
    for (let i = 0; i < Math.min(n, 25); i++) {
      await page.getByRole('button', { name: /^Show details for [A-Z][A-Z0-9]+-\d+/ }).nth(i).click();
      await page.getByRole('dialog').waitFor();
      const o = await overflow(page);
      if (o.scroll > o.inner) fail(`${tag} task ${i} opened: overflow ${o.scroll} > ${o.inner}`);
      await closeDialog(page);
    }

    // Admin: the top row has only Tasks and History; every side-menu page reachable without sideways scroll.
    if (await page.locator('nav.tabs').count()) fail(`${tag}: the Tasks / History tab pair should be gone from the main screen`);
    for (const sec of ['Overview', 'People', 'Projects', 'AI and keys', 'Planning', 'Usage', 'Machines', 'History', 'Organisation']) {
      await openAdmin(page, sec);
      await page.waitForTimeout(300);
      await noOverflow(page, `${tag} admin ${sec}`);
    }
    await page.screenshot({ path: `${shots}${file}-admin.png` });
    if (p.name === 'phone') {
      // list -> section -> back, no dropdown anywhere
      await page.getByRole('button', { name: 'Account menu' }).click();
      await page.getByRole('menuitem', { name: 'Admin', exact: true }).click();
      await page.locator('.tm-adminm .tm-gl').waitFor();
      if (await page.locator('select, [aria-haspopup="listbox"], .tm-sidetoggle').count()) fail(`${tag}: a dropdown switches Admin screens on the phone`);
      if (await page.locator('.tm-adminm .tm-gl .tm-row').count() < 9) fail(`${tag}: admin list is missing rows`);
      await page.screenshot({ path: `${shots}${file}-admin-list.png` });
      await page.locator('.tm-adminm .tm-gl').getByRole('button', { name: 'People', exact: true }).click();
      await page.locator('.tm-adminm h1', { hasText: 'People' }).waitFor();
      // Only the header (back button and title) must have no dropdown. The section's own
      // content may use selects (People has one role select per member, loaded async).
      const headerSelects = await page.locator('.tm-adminm select').count() - await page.locator('.tm-adminm .tm-content select').count();
      if (headerSelects > 0) fail(`${tag}: select inside admin section header`);
      await page.goBack();
      await page.locator('.tm-adminm .tm-gl').waitFor();
      await page.locator('.tm-adminm .tm-gl').getByRole('button', { name: 'Usage', exact: true }).click();
      await page.locator('.tm-adminm .tm-backbtn', { hasText: 'Admin' }).click();
      await page.locator('.tm-adminm .tm-gl').waitFor();
      await page.locator('.tm-adminm .tm-backbtn', { hasText: 'Tasks' }).click();
      await page.getByRole('button', { name: 'Account menu' }).waitFor();
      if (await page.locator('.tm-adminm').count()) fail(`${tag}: Tasks back button stayed in Admin`);
    }

    // History: one row per round; the link from a task filters to it.
    await openAdmin(page, 'History');
    await page.locator(TASKS_SEL).first().waitFor();
    await noOverflow(page, `${tag} history`);
    {
      // Strictly newest first across all tasks: the Time column never increases.
      const times = await page.locator('.card.task time, .tgroup time').evaluateAll((els) => els.map((e) => Date.parse(e.getAttribute('title'))));
      const bad = times.findIndex((t, i) => i > 0 && t > times[i - 1]);
      if (!times.length || bad >= 0) fail(`${tag} history: Time column not newest first at row ${bad + 1}`);
      else console.log(`ok   ${tag} history: ${times.length} rows newest first`);
      // Outcome wording: one of the allowed pills, never "Done · Checks failed".
      // A bare "Failed" is fine only when the pill's title carries "Failed: <reason>".
      const pills = await page.locator('.card.task .pill[class*="out-"], .tgroup .pill[class*="out-"]').evaluateAll((els) => els.map((e) => ({ text: e.textContent.trim(), title: e.getAttribute('title') || e.getAttribute('aria-label') || '' })));
      const full = /^(Checks passed|Checks running|Failed: .+|Done|Running|Paused|Closed|Stopped|Deployed)$/;
      const odd = pills.filter((p) => !(full.test(p.text) || (p.text === 'Failed' && /^Failed: .+/.test(p.title)))).map((p) => p.text);
      if (odd.length) fail(`${tag} history: unexpected outcome wording ${JSON.stringify([...new Set(odd)])}`);
      else console.log(`ok   ${tag} history: outcome wording`);
    }
    if (p.name === 'phone') {
      // A log, not cards: dense rows, 8+ visible above the fold.
      const boxes = await page.locator('.hphone .trow.main').evaluateAll((els) => els.map((e) => { const r = e.getBoundingClientRect(); return { h: r.height, bottom: r.bottom }; }));
      const tall = boxes.filter((b) => b.h > 72);
      if (!boxes.length) fail(`${tag} history: no compact rows`);
      else if (tall.length) fail(`${tag} history: ${tall.length} rows taller than 72px (${Math.max(...tall.map((b) => b.h)).toFixed(0)}px)`);
      const visible = boxes.filter((b) => b.bottom <= 844).length;
      if (visible < 8) fail(`${tag} history: only ${visible} rows above the fold, need 8`);
      else console.log(`ok   ${tag} history: rows <= 72px, ${visible} above the fold`);
    }
    await contrast(page, `${tag} history`);
    await page.screenshot({ path: `${shots}${file}-history-collapsed.png` });
    if (p.name === 'desktop') await alignment(page, `${tag} history`, '.hgrid .thead > *', '.hgrid .trow.main');
    await page.getByRole('button', { name: /^Show details for [A-Z][A-Z0-9]+-\d+/ }).first().click();
    await noOverflow(page, `${tag} history expanded`);
    await contrast(page, `${tag} history expanded`);
    await page.screenshot({ path: `${shots}${file}-history-expanded.png` });
    const hn = await page.getByRole('button', { name: /^(Show|Hide) details for [A-Z][A-Z0-9]+-\d+/ }).count();
    for (let i = 0; i < Math.min(hn, 25); i++) {
      await page.getByRole('button', { name: /^(Show|Hide) details for [A-Z][A-Z0-9]+-\d+/ }).nth(i).click();
      const o = await overflow(page);
      if (o.scroll > o.inner) fail(`${tag} history row ${i} expanded: overflow ${o.scroll} > ${o.inner}`);
    }

    if (theme === 'light') await behaviour(page, p.name);
    await context.close();
  }
  await browser.close();
}

// The real first-run journey (/welcome) as a brand-new user: the preview's fresh test login is step 1, the
// install goes through /github/installed (the preview's stand-in install) and back, then AI, project and the
// tooltip tour on the real board.
async function firstRun(browser, p, theme, tag, file) {
  const context = await browser.newContext({ ...p.ctx });
  await context.addInitScript((t) => { try { localStorage.setItem('openpocket_theme', t); } catch { /* blocked */ } }, theme);
  const page = await context.newPage();
  const step = async (n, label) => {
    await page.locator(`.tl > div:nth-child(${n})[aria-current="step"]`).waitFor({ timeout: 10000 }).catch(() => fail(`${tag} first run: step ${n} (${label}) is not the current step`));
    await noOverflow(page, `${tag} first run ${label}`);
    await contrast(page, `${tag} first run ${label}`);
    await page.screenshot({ path: `${shots}${file}-firstrun-${label}.png` });
  };
  await page.goto(`${BASE}/welcome`);
  if (await page.getByText('Demo: run your first task').count()) fail(`${tag} first run: the old checklist is still there`);
  await page.getByRole('heading', { name: 'Sign in with GitHub' }).waitFor();
  await step(1, 'signin');
  await page.getByRole('button', { name: 'Continue as a new test user' }).click();
  await page.getByRole('heading', { name: 'Let OpenPocket work on your GitHub projects' }).waitFor();
  await step(2, 'install');
  if (await page.getByRole('heading', { name: 'Install the OpenPocket app' }).count()) fail(`${tag} first run: the old step 3 heading is still there`);
  if (!(await page.getByRole('button', { name: 'Next', exact: true }).isDisabled())) fail(`${tag} first run: Next should wait until the GitHub install is detected`);
  if (await page.getByText('Done: OpenPocket is allowed to work on your projects').count()) fail(`${tag} first run: "Done" shows before the install`);
  await page.getByRole('button', { name: 'Choose projects on GitHub' }).click();
  await page.waitForURL((u) => u.pathname === '/welcome', { timeout: 10000 });
  // Back from GitHub the step shows the green "Done" line and Next works; the person goes on with Next.
  await page.getByText('Done: OpenPocket is allowed to work on your projects').waitFor({ timeout: 10000 }).catch(() => fail(`${tag} first run: no "Done" line after the install`));
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await page.getByRole('heading', { name: 'Choose which AI does the work' }).waitFor();
  console.log(`ok   ${tag} first run: Choose projects on GitHub came back from /github/installed to /welcome with step 2 done`);
  await step(3, 'ai');
  // Both boxes start unticked and closed: no controls to reach until one is ticked.
  const copilotBox = page.getByRole('checkbox', { name: /^GitHub Copilot/ }); const keyBox = page.getByRole('checkbox', { name: /^Your own API key/ });
  if ((await copilotBox.isChecked()) || (await keyBox.isChecked())) fail(`${tag} first run: the AI boxes should start unticked`);
  if (await page.getByLabel('Provider').isVisible() || await page.getByRole('button', { name: 'Save key' }).isVisible()) fail(`${tag} first run: the API key box should start closed`);
  if (await page.getByRole('button', { name: 'How do I get this?' }).count()) fail(`${tag} first run: a closed AI box still shows "How do I get this?"`);
  if (!(await page.getByRole('button', { name: 'Next', exact: true }).isDisabled())) fail(`${tag} first run: Next should wait until an AI is chosen`);
  if ((await copilotBox.evaluate((e) => parseFloat(getComputedStyle(e.nextElementSibling).borderTopLeftRadius))) > 10) fail(`${tag} first run: the AI tick box is not square`);
  await copilotBox.check();
  // Ticking an AI opens its controls in the box and never instructions; they open only from "How do I get this?".
  if (await page.getByRole('dialog').count()) fail(`${tag} first run: ticking an AI opened instructions`);
  // A preview can't read GitHub, so its stand-in finds Copilot at once and shows it as connected.
  await page.getByText('Connected', { exact: false }).first().waitFor();
  await page.getByRole('button', { name: 'How do I get this?' }).first().click();
  await page.getByRole('dialog').waitFor();
  if (!(await page.getByRole('dialog').getByRole('link', { name: /^More on/ }).getAttribute('href'))?.match(/docs\.github\.com\/en\/copilot\/.*copilot-plan/)) fail(`${tag} first run: the Copilot link does not go to the Copilot guide`);
  await page.keyboard.press('Escape'); await page.getByRole('dialog').waitFor({ state: 'detached' });
  // Both can be ticked; the key box opens with the provider, key field and Save key (disabled until a key is typed).
  await keyBox.check();
  if (!(await copilotBox.isChecked())) fail(`${tag} first run: ticking the key box unticked Copilot`);
  await page.getByLabel('Provider').waitFor({ state: 'visible' });
  if (!(await page.getByRole('button', { name: 'Save key' }).isDisabled())) fail(`${tag} first run: Save key should be disabled until a key is typed`);
  // The key box names its provider; the instructions and their link follow the choice.
  const provSel = page.getByLabel('Provider');
  for (const [val, re] of [['anthropic', /platform\.claude\.com\/docs/], ['openai', /openai\.com\/api\/docs\/quickstart/], ['gemini', /ai\.google\.dev\/gemini-api\/docs\/api-key/]]) {
    await provSel.selectOption(val);
    await page.getByRole('button', { name: 'How do I get this?' }).last().click();
    const pd = page.getByRole('dialog'); await pd.waitFor();
    if (!(await pd.getByRole('link', { name: /^More on/ }).getAttribute('href'))?.match(re)) fail(`${tag} first run: the ${val} link does not go to its key guide`);
    await page.keyboard.press('Escape'); await pd.waitFor({ state: 'detached' });
  }
  await provSel.selectOption('anthropic');
  await noOverflow(page, `${tag} first run both AI boxes open`);
  // Unticking closes the box again.
  await keyBox.uncheck();
  await provSel.waitFor({ state: 'hidden', timeout: 3000 }).catch(() => fail(`${tag} first run: unticking the key box did not close it`));
  // With reduced motion the box opens and closes without animation.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const dur = await page.locator('.opt .body').first().evaluate((e) => getComputedStyle(e).transitionDuration);
  if (!/^0s(, 0s)*$/.test(dur)) fail(`${tag} first run: the AI boxes still animate with reduced motion (${dur})`);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await page.getByRole('heading', { name: 'Start a project' }).waitFor();
  if (await page.getByRole('dialog').count()) { await page.keyboard.press('Escape'); await page.getByRole('dialog').waitFor({ state: 'detached' }); }
  await page.mouse.move(0, 0);
  // Project name is empty at first; typing it fills the repository name and the task key until they are edited by hand.
  const nameIn = page.getByLabel('Project name'); const repoIn = page.getByLabel('GitHub repository name'); const keyIn = page.getByLabel('Task key');
  if ((await nameIn.inputValue()) !== '' || (await nameIn.getAttribute('placeholder')) !== 'Your project name') fail(`${tag} first run: Project name should start empty with the placeholder "Your project name"`);
  await nameIn.pressSequentially('Bakery orders');
  if ((await repoIn.inputValue()) !== 'bakery-orders') fail(`${tag} first run: repository name not filled from the project name`);
  if ((await keyIn.inputValue()) !== 'BO') fail(`${tag} first run: task key not filled from the project name`);
  if (!(await page.getByText('BO-1', { exact: false }).count())) fail(`${tag} first run: the task key help does not follow the key`);
  await keyIn.fill('BAKE');
  await nameIn.fill('Bakery orders app');
  if ((await keyIn.inputValue()) !== 'BAKE') fail(`${tag} first run: the task key was overwritten after being edited`);
  if ((await repoIn.inputValue()) !== 'bakery-orders-app') fail(`${tag} first run: repository name should keep following the project name until edited`);
  await repoIn.fill('my-bakery');
  await nameIn.fill('Bakery orders');
  if ((await repoIn.inputValue()) !== 'my-bakery') fail(`${tag} first run: the repository name was overwritten after being edited`);
  await repoIn.fill('bakery-orders'); await keyIn.fill('BO');
  // Block 1 tabs: Existing project swaps the repository name for a repository dropdown.
  await page.getByRole('button', { name: 'Existing project', exact: true }).click();
  await page.getByRole('combobox', { name: /^GitHub repository/ }).waitFor();
  if (await repoIn.count()) fail(`${tag} first run: the existing-project tab still asks for a repository name`);
  await page.getByRole('button', { name: 'New project', exact: true }).click();
  await repoIn.waitFor();
  // Block 2: four square tick boxes. Block 3: round radios, nothing selected by default.
  for (const n of ['A website', 'A mobile app', 'A CAD project', 'Something else']) if (!(await page.getByRole('checkbox', { name: new RegExp(`^${n}`) }).count())) fail(`${tag} first run: "${n}" is missing from "What are you making?"`);
  const site = page.getByRole('checkbox', { name: /^A website/ }); const mobile = page.getByRole('checkbox', { name: /^A mobile app/ });
  const cad = page.getByRole('checkbox', { name: /^A CAD project/ }); const other = page.getByRole('checkbox', { name: /^Something else/ });
  await site.check(); await mobile.check();
  if (!(await site.isChecked()) || !(await mobile.isChecked())) fail(`${tag} first run: a website and a mobile app could not both be ticked`);
  await cad.check(); await cad.uncheck(); await other.check(); await other.uncheck();
  const radius = (loc) => loc.evaluate((e) => { const b = e.nextElementSibling; return parseFloat(getComputedStyle(b).borderTopLeftRadius) / (b.getBoundingClientRect().width || 1); });
  const connect = page.getByRole('radio', { name: /^Connect Vercel now/ }); const skip = page.getByRole('radio', { name: /^Skip for now/ });
  if ((await connect.isChecked()) || (await skip.isChecked())) fail(`${tag} first run: neither hosting choice should be selected at first`);
  if (await page.getByRole('textbox', { name: 'Vercel token' }).isVisible()) fail(`${tag} first run: the Vercel token field should start closed`);
  if (!(await page.getByRole('button', { name: 'Start project', exact: true }).isDisabled())) fail(`${tag} first run: "Start project" should stay disabled until hosting is chosen`);
  if ((await radius(connect)) < 0.4) fail(`${tag} first run: the hosting radio is not round`);
  if ((await radius(site)) > 0.4) fail(`${tag} first run: the kind checkbox is not square`);
  await noOverflow(page, `${tag} first run kind and hosting`);
  await contrast(page, `${tag} first run kind and hosting`);
  await site.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${shots}${file}-firstrun-controls.png` });
  await connect.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${shots}${file}-firstrun-hosting.png` });
  await skip.check();
  if (await connect.isChecked()) fail(`${tag} first run: both hosting choices are selected`);
  await step(4, 'project');
  await connect.check();
  if (await skip.isChecked()) fail(`${tag} first run: "Skip for now" stayed selected after choosing "Connect Vercel now"`);
  if (await page.getByRole('dialog').count()) fail(`${tag} first run: choosing Vercel opened a dialog; the token field belongs in the box`);
  const vtok = page.getByRole('textbox', { name: 'Vercel token' });
  await vtok.waitFor({ state: 'visible' });
  const vsave = page.getByRole('button', { name: 'Save', exact: true });
  if (!(await vsave.isDisabled())) fail(`${tag} first run: Save should wait for a Vercel token`);
  const inCard = await vtok.evaluate((e, c) => e.closest('.opt')?.contains(c) ?? false, await connect.elementHandle());
  if (!inCard) fail(`${tag} first run: the Vercel token field is not inside the "Connect Vercel now" box`);
  const [ib, sb] = await Promise.all([vtok.boundingBox(), vsave.boundingBox()]);
  if (ib && sb && Math.abs((ib.y + ib.height / 2) - (sb.y + sb.height / 2)) > 2) fail(`${tag} first run: Save is not lined up with the Vercel token box`);
  await skip.check();
  await vtok.waitFor({ state: 'hidden', timeout: 3000 }).catch(() => fail(`${tag} first run: the Vercel token field should close unless Vercel is chosen`));
  await connect.check();
  await page.getByRole('button', { name: 'How do I get this?' }).last().click();
  const vd = page.getByRole('dialog'); await vd.waitFor();
  if (await vd.getByRole('textbox').count()) fail(`${tag} first run: the Vercel instructions still hold the token field`);
  if (!(await vd.getByRole('link', { name: /^More on/ }).getAttribute('href'))?.match(/vercel\.com\/docs\/accounts\/access-tokens/)) fail(`${tag} first run: the Vercel link does not go to the token guide`);
  await page.keyboard.press('Escape'); await vd.waitFor({ state: 'detached' });
  await noOverflow(page, `${tag} first run vercel`);
  await page.screenshot({ path: `${shots}${file}-firstrun-vercel.png` });
  await page.getByRole('radio', { name: /^Skip for now/ }).check();
  await page.getByRole('button', { name: 'Start project', exact: true }).click();
  await page.locator('.ob-run .prog').waitFor();
  await page.waitForURL((u) => u.pathname === '/' && u.search.includes('tour=1'), { timeout: 15000 });
  // A fresh account starts with one real task, the project's own setup (OP #576), so every board step has something to point at.
  await page.locator('[data-tour="task"]').first().waitFor({ timeout: 10000 }).catch(() => fail(`${tag} first run: the new project has no first task`));
  if (!(await page.getByText(/^Set up Bakery orders$/).count())) fail(`${tag} first run: the first task is not "Set up Bakery orders"`);
  // The tour on the real board: every step shows a tip, then it closes.
  let shown = 0;
  for (let i = 0; i < 12; i++) {
    const tip = page.locator('.ob-tour');
    if (!(await tip.count())) { await tip.waitFor({ timeout: 3000 }).catch(() => undefined); if (!(await tip.count())) break; }
    shown++;
    await page.waitForTimeout(300);
    await noOverflow(page, `${tag} tour step ${shown}`);
    // Board steps (1 to 7) always point at real UI: a highlighted target, never a tip floating over unrelated parts of the page.
    if (shown <= 7 && !(await page.locator('.ob-hl').count())) fail(`${tag} tour step ${shown}: nothing is highlighted, the tip is floating`);
    if (shown === 1) await page.screenshot({ path: `${shots}${file}-firstrun-tour-board.png` });
    if (shown === 4) await page.screenshot({ path: `${shots}${file}-firstrun-tour-task.png` });
    // Never over unrelated parts of the page: after the welcome, the box sits right beside the thing it points at.
    const box = await tip.boundingBox();
    const hl = page.locator('.ob-hl').first();
    if (shown > 1 && shown <= 7) {
      const r = (await hl.count()) ? await hl.boundingBox() : null;
      if (!r || !box) fail(`${tag} tour step ${shown}: nothing is highlighted`);
      else if (box.y > r.y + r.height + 40 || box.y + box.height < r.y - 40) fail(`${tag} tour step ${shown}: the box is not next to what it points at`);
    }
    // The full tour (a task exists), shortened only by admin steps whose target the layout does not have (the phone's Admin list).
    // A tip whose target is missing stays hidden until the tour skips the step, so wait for it to show or go.
    const text = await tip.waitFor({ state: 'visible', timeout: 8000 }).then(() => tip.innerText({ timeout: 3000 })).catch(() => '');
    if (!text) { await tip.waitFor({ state: 'detached', timeout: 8000 }).catch(() => undefined); break; } // the remaining steps had no target and the tour closed on its own
    if (!/\d+ of \d+/.test(text) || /of 4\b/.test(text)) fail(`${tag} tour step ${shown}: the tour is not the full one (${text.split('\n').pop()})`);
    const next = tip.getByRole('button', { name: /^(Next|Done)$/ });
    const label = await next.innerText({ timeout: 3000 }).catch(() => '');
    if (!label) break;
    await next.click();
    if (label === 'Done') break;
  }
  if (shown < 7) fail(`${tag} first run: the tour showed ${shown} steps, expected the full tour (7 board steps at least)`);
  else console.log(`ok   ${tag} first run: full tour of ${shown} steps on a new account`);
  if (await page.locator('.ob-tour').count()) fail(`${tag} first run: the tour did not close`);
  await page.getByRole('group', { name: 'Show' }).or(page.getByRole('tab', { name: /^Live/ })).or(page.getByRole('button', { name: 'Live', exact: true })).first().waitFor({ timeout: 10000 }).catch(() => fail(`${tag} first run: not on the real board after the tour`));
  await context.close();
}

// What the three changes do, clicked through once per device.
const toTasks = async (page) => { if (await page.getByRole('dialog').count()) await closeDialog(page); if (await page.locator('.tm-adminm').count()) { const sub = page.locator('.tm-adminm .tm-backbtn', { hasText: 'Admin' }); if (await sub.count()) await sub.click(); await page.locator('.tm-adminm .tm-backbtn', { hasText: 'Tasks' }).click(); return; } const back = page.getByRole('button', { name: /Back to tasks/ }); if (await back.count()) await back.first().click(); if (await page.locator('.tm-adminm, .tm-sidelist').count() === 0 && await page.getByRole('group', { name: 'Show' }).getByRole('button', { name: 'Active', exact: true }).count() === 0) await page.locator('.tm-crumb').click(); };
async function behaviour(page, name) {
  // "View history (n rounds)" opens History on that task only, one row per round.
  await toTasks(page);
  await page.getByPlaceholder('Search tasks').fill('Holiday banner');
  await go(page, /^Live/);
  await openFirst(page);
  await openAccordion(page, 'History');
  const link = page.getByRole('link', { name: /^View history \(\d+ rounds?\)/ });
  const count = Number(/\((\d+)/.exec(await link.textContent())[1]);
  await link.click();
  await page.locator(TASKS_SEL).first().waitFor();
  // Rows arrive in pieces; wait (up to 10 s) for the full list before comparing.
  let rows = 0;
  for (let i = 0; i < 40; i++) {
    rows = await page.locator('.card.task, .tgroup').count();
    if (rows === count) break;
    await page.waitForTimeout(250);
  }
  if (rows !== count) fail(`${name}: task has ${count} rounds, History shows ${rows} rows`);
  else console.log(`ok   ${name}: View history shows one row per round (${rows})`);

  // Owner-action task: one Copy prompt button, Details closed by default.
  await toTasks(page);
  await go(page, /^Needs action/);
  await page.getByPlaceholder('Search tasks').fill('Attach receipts');
  await openFirst(page);
  const card = page.locator('.manual-card');
  await card.waitFor();
  if (await card.getByRole('button', { name: 'Copy prompt' }).count() !== 1) fail(`${name}: owner card needs exactly one Copy prompt button`);
  if (await card.locator('button:visible').count() !== 1) fail(`${name}: owner card shows more than one button while Details is closed`);
  if (await card.locator('details').evaluate((d) => d.open)) fail(`${name}: Details should be closed by default`);
  if (await card.getByRole('button', { name: /Copy (workspace|branch|prerequisites|commands)/ }).first().isVisible()) fail(`${name}: Details content visible while closed`);
  await card.locator('summary').click();
  if (await card.getByRole('button', { name: 'Copy commands' }).count() !== 1) fail(`${name}: Details should hold a copyable Commands block`);
  const ob = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  if (ob > 0) fail(`${name}: owner card overflows by ${ob}px`);
  console.log(`ok   ${name}: owner card has one Copy prompt and a closed Details`);

  // #527: a failed task says what failed once, with a quiet Log link, and the main button fits what is known.
  const failedCard = async (title, sentence, button, notButton) => {
    await toTasks(page);
    await go(page, /^Needs action/);
    await page.getByPlaceholder('Search tasks').fill(title);
    await openFirst(page);
    const d = page.getByRole('dialog');
    await openAccordion(page, 'What happened');
    const text = await d.innerText();
    const times = text.split(sentence).length - 1;
    if (times !== 1) fail(`${name}: "${title}" shows "${sentence}" ${times} times, expected once`);
    const main = d.locator('.tm-td-a .btn, .tm-td-a button').first();
    if ((await main.innerText()).trim() !== button) fail(`${name}: "${title}" main button is "${(await main.innerText()).trim()}", expected "${button}"`);
    if (await d.getByRole('button', { name: notButton, exact: true }).count()) fail(`${name}: "${title}" should not offer "${notButton}"`);
    if (!(await d.getByRole('link', { name: 'Log ↗' }).count())) fail(`${name}: "${title}" has no Log ↗ link`);
    if (/https?:\/\/\S+\/actions\/runs\//.test(text)) fail(`${name}: "${title}" shows a raw run URL`);
    if (await d.locator('.tm-td-s').innerText().then((t) => t.trim()) !== 'Failed') fail(`${name}: "${title}" status chip should just say Failed`);
    return d;
  };
  await failedCard('Export invoices as CSV', 'The test "the export has a due date column" in src/csv.test.ts failed.', 'Send back to fix', 'Find out what failed');
  const board = await page.locator('.bd-card, tr.click', { hasText: 'Export invoices as CSV' }).first().innerText().catch(() => '');
  if (/FAIL src\//.test(board)) fail(`${name}: the board card shows a raw log line`);
  console.log(`ok   ${name}: failed task with a known cause says it once and offers Send back to fix`);
  const unknown = await failedCard('Dark mode for the trail list', "What failed isn't known yet.", 'Find out what failed', 'Send back to fix');
  console.log(`ok   ${name}: failed task with an unknown cause offers Find out what failed`);
  // Clicked once (the last device), since it changes the seeded task: it then shows the agent investigating.
  if (name === 'desktop') {
    await unknown.getByRole('button', { name: 'Find out what failed', exact: true }).click();
    // Instant feedback (#573): the modal closes at once; the card spins until the server's answer is applied.
    await page.getByRole('dialog').waitFor({ state: 'detached', timeout: 3000 }).then(
      () => console.log(`ok   ${name}: acting on a task closes its modal at once`),
      () => fail(`${name}: the task modal stayed open after an action`),
    );
    await page.waitForFunction(() => !document.querySelector('.acting'), null, { timeout: 15000 }).then(
      () => console.log(`ok   ${name}: the card spinner clears when the answer arrives`),
      () => fail(`${name}: the card spinner never cleared`),
    );
    await openFirst(page);
    await page.getByRole('dialog').getByText('Agent is investigating…').first().waitFor({ timeout: 10000 }).then(
      () => console.log(`ok   ${name}: Find out what failed shows the agent investigating`),
      () => fail(`${name}: Find out what failed did not show "Agent is investigating…"`),
    );
  }

  // Manual archive, then unarchive, with confirmation.
  await toTasks(page);
  await go(page, /^Live/);
  await page.getByPlaceholder('Search tasks').fill('Holiday banner');
  await openFirst(page);
  const toScope = (n) => page.getByRole('group', { name: 'Show' }).getByRole('button', { name: n, exact: true }).click();
  const archiveCount = async () => { if (await page.getByRole('dialog').count()) await closeDialog(page); await page.getByPlaceholder('Search tasks').fill(''); await toScope('Archive'); await page.getByText('Tasks move here 7 days after going live or being closed').waitFor(); await page.waitForTimeout(300); return page.locator('tr.click, .bd-row').count(); };
  const before = await archiveCount();
  await toLiveChip(page);
  await page.getByPlaceholder('Search tasks').fill('Holiday banner');
  await openFirst(page);
  await moreAction(page, 'Archive');
  if (await page.getByRole('dialog').count()) await closeDialog(page);
  let after = await archiveCount();
  for (let i = 0; i < 20 && after !== before + 1; i++) { await page.waitForTimeout(500); after = await archiveCount(); }
  if (after !== before + 1) fail(`${name}: archive moved ${after - before} tasks`);
  await page.getByPlaceholder('Search tasks').fill('Holiday banner');
  await openFirst(page);
  await page.getByRole('dialog').getByRole('button', { name: 'Unarchive', exact: true }).click();
  await page.getByRole('dialog').waitFor({ state: 'detached' }).catch(() => undefined);
  if (await page.getByRole('dialog').count()) await closeDialog(page);
  let restored = await archiveCount();
  for (let i = 0; i < 20 && restored !== before; i++) { await page.waitForTimeout(500); restored = await archiveCount(); }
  if (restored !== before) fail(`${name}: unarchive left ${restored} archived, expected ${before}`);
  else console.log(`ok   ${name}: archive and unarchive`);

  // The stage filter is remembered: pick a pill, reload, and again after a trip to Admin.
  await toTasks(page);
  await page.getByRole('group', { name: 'Show' }).getByRole('button', { name: 'Active', exact: true }).click();
  await page.getByRole('tab', { name: 'List', exact: true }).click();
  const pills = page.getByRole('group', { name: 'Filter by stage' });
  await pills.waitFor({ timeout: 10000 }).catch(() => fail(`${name}: stage filter pills missing`));
  if (await pills.count()) {
    await pills.getByRole('button', { name: /^Needs action/ }).click();
    const picked = () => pills.getByRole('button', { name: /^Needs action/ }).getAttribute('aria-pressed');
    await page.reload();
    await pills.waitFor();
    if (await picked() !== 'true') fail(`${name}: stage filter not kept after reload`);
    await openAdmin(page, 'AI and keys');
    await toTasks(page);
    await pills.waitFor();
    if (await picked() !== 'true') fail(`${name}: stage filter not kept after Admin and back`);
    // Backlog, Live and Archive and back: the Active choice comes back unchanged.
    const show = page.getByRole('group', { name: 'Show' });
    for (const other of ['Archive']) {
      await show.getByRole('button', { name: other, exact: true }).click();
      await show.getByRole('button', { name: 'Active', exact: true }).click();
      await pills.waitFor();
      if (await picked() !== 'true') fail(`${name}: stage filter lost after ${other} and back`);
    }
    // The Live chip is remembered the same way.
    const livePicked = () => pills.getByRole('button', { name: /^Live/ }).getAttribute('aria-pressed');
    await pills.getByRole('button', { name: /^Live/ }).click();
    await page.reload();
    await pills.waitFor();
    if (await livePicked() !== 'true') fail(`${name}: Live chip not kept after reload`);
    await openAdmin(page, 'AI and keys');
    await toTasks(page);
    await pills.waitFor();
    if (await livePicked() !== 'true') fail(`${name}: Live chip not kept after Admin and back`);
    await pills.getByRole('button', { name: /^Needs action/ }).click();
    console.log(`ok   ${name}: stage filter kept after reload, Admin and Archive; Live chip kept`);
  }

  // Theme: the top bar button switches light and dark, Admin > AI and keys shows the choice.
  const toggle = page.getByRole('button', { name: /^Switch to (light|dark)$/ });
  await page.evaluate(() => localStorage.setItem('openpocket_theme', 'light'));
  await page.reload();
  await toggle.click();
  const t1 = await page.evaluate(() => document.documentElement.getAttribute('data-theme'));
  await toggle.click();
  const t3 = await page.evaluate(() => document.documentElement.getAttribute('data-theme'));
  if (t1 !== 'dark' || t3 !== 'light') fail(`${name}: theme cycle gave ${t1} then ${t3}`);
  await openAdmin(page, 'AI and keys');
  await page.getByRole('tab', { name: 'System' }).click();
  const sys = await page.evaluate(() => [document.documentElement.getAttribute('data-theme'), localStorage.getItem('openpocket_theme')]);
  if (sys[0] !== null || sys[1] !== null) fail(`${name}: System left ${sys}`);
  else console.log(`ok   ${name}: theme toggle and setting`);
}

try {
  await run();
} catch (e) {
  fail(String(e?.stack ?? e));
} finally {
  server.kill();
}
if (failures.length) {
  // One block at the end so the failing cases are easy to find in a long CI log.
  console.error('');
  for (const f of failures) console.error(`FAILED: ${String(f).split('\n')[0]}`);
  console.error(`\nui:check failed (${failures.length})`);
  process.exit(1);
}
console.log('\nui:check passed');
