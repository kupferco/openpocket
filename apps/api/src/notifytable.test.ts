import test from 'node:test';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { announceSites } from './notifytable.helpers.js';
import { pushDropReason } from './activity.js';
import { DEFAULT_PREFS, shouldPush, OPTIONAL_CLASSES, type OptionalClass } from './notifyprefs.js';
import type { StatusKey } from './status.js';

// Every `announce(...)` call site, its class and the push it is expected to make (plan 296, part 6).
//   owner:  only the owner can act or decide, always pushes (unless the task is archived or a round is running)
//   auto:   the system handles it, feed only
//   result: the outcome of something the owner did; pushes only under a setting, or never by default
//   mixed:  the call site decides from the cause (a push flag computed at run time)
// push: 'always' = literal `true`, 'never' = literal `false` or no flag, 'conditional' = computed flag.
// A new `announce` call that is not in this table fails the first test: give it a class here.
type Cls = 'owner' | 'auto' | 'result' | 'mixed';
interface Row { cls: Cls; push: 'always' | 'never' | 'conditional'; setting?: OptionalClass; quiet?: boolean }
const owner: Row = { cls: 'owner', push: 'always' };
const auto: Row = { cls: 'auto', push: 'never' };

const TABLE: Record<string, Row> = {
  "service.ts: 'Needs action' / 'The coding run did not start, so nothing changed.'": owner,
  "service.ts: 'Needs action' / 'The coding run did not start, so nothing changed.' #2": owner,
  "service.ts: 'Live commit incomplete' / note": owner,
  "service.ts: 'Deploy failed' / p.env ? `The ${p.env} deploy did not start.` : 'The deploy did not start.'": owner,
  "service.ts: `${project.name}: ${task.title} started`": auto,
  "service.ts: 'Needs attention' / 'The task could not start.'": owner,
  "service.ts: 'Paused: Copilot plan used up' / err.message": owner,
  "service.ts: `${project.name}: ${task.title} follow-up sent`": auto,
  "service.ts: 'Needs action' / 'Your follow-up did not start.'": owner,
  "service.ts: 'Round 3' / text": owner,
  "service.ts: 'Long run' / `The agent has been running for ${v.minutes} minutes.`": owner,
  "service.ts: 'Stuck' / `Stuck: ${c.what}.`": owner,
  "service.ts: 'Stuck' / `Stuck: ${plan.what}.`": owner,
  "service.ts: text / `${text}. This task has not started.`": owner,
  "service.ts: v.text.replace(/^Stopped: / / `${v.text}.`": owner,
  "service.ts: 'Send back to fix' / 'The change cannot be merged as it is.'": owner,
  "service.ts: 'Preview failed' / 'The Vercel build failed.'": owner,
  "service.ts: 'Needs you: AI changed approved code' / 'The AI resolved a conflict with main in code you had appr": owner,
  "service.ts: 'Needs action' / report.aiResolved ? 'The AI could not resolve a conflict with main.' : 'Merging m": owner,
  "service.ts: 'Do it' / 'A step is left that only you can do.'": owner,
  "service.ts: `Follow-up ${what}` / pushFailed ? 'The follow-up could not be saved.' : report.pushed ? 'The foll": { cls: 'mixed', push: 'conditional' },
  "service.ts: `${project.name}: ${task.title} updated`": auto,
  "service.ts: 'Ready for you' / 'Your follow-up is in and the checks passed.'": owner,
  "service.ts: 'Needs action' / 'The follow-up is in, but it needs you.'": owner,
  "service.ts: 'Send back to fix' / 'The work was done but could not be saved to GitHub.'": owner,
  "service.ts: report.outcome === 'success' ? 'No changes' : 'Send back to fix' / report.outcome === 'success' ? ": owner,
  "service.ts: 'Ready for you' / 'The change is ready; there is nothing to run.'": owner,
  "service.ts: `${project.name}: ${task.title}: pull request opened`": auto,
  "service.ts: `${project.name}: ${task.title}: pull request opened` #2": auto,
  "service.ts: 'Send back to fix' / `Step ${next.step} could not pass its checks.`": owner,
  "service.ts: `${project.name}: ${task.title} sent to staging`": auto,
  "service.ts: `${project.name}: ${task.title} is on staging` / 'It is on staging.'": auto,
  "service.ts: 'Needs you: conflict not fixed' / `It did not go live: ${why}.`": owner,
  "service.ts: `Not deploying to ${where} by itself` / `It was not deployed to ${where} by itself: ${v.why}.`": owner,
  "service.ts: 'Back in the prod batch' / 'The task is back in the prod batch.'": auto,
  "service.ts: 'Live after an automatic retry' / `It is live. It was sent back after a conflict and deployed by i": { cls: 'result', push: 'always', quiet: true },
  "service.ts: 'Auto-deployed' / `\"${task.title}\" was auto-deployed to prod because its checks passed.`": auto,
  "service.ts: 'Deploy did not go' / `It was waiting to deploy after ${idsText(claimed.ids)}, but ${why}.`": owner,
  "service.ts: 'Going live' / `${idsText(claimed.ids)} ${afterVerb(claimed.criterion)}, so it is now going live o": auto,
  "service.ts: 'Follow-up not sent' / `Its follow-up was waiting for ${idsText(claimed.ids)}, but ${why}.`": owner,
  "service.ts: 'Going live did not start' / 'Going live did not start.'": owner,
  "service.ts: 'Left out of the prod deploy' / 'It was left out of the prod deploy.'": owner,
  "service.ts: 'Prod train waiting for checks' / 'The prod train is waiting for this task\\'s checks.'": auto,
  "service.ts: 'Missed the prod train' / 'Its checks were still running when the train left.'": auto,
  "service.ts: 'Left out of the prod deploy' / 'It was left out of the prod deploy.' #2": owner,
  "service.ts: 'Prod deploy not reported' / e.reason + '.'": owner,
  "service.ts: 'Prod deploy is waiting' / 'An earlier deploy has not finished, so this one has not started.'": owner,
  "service.ts: ids.length === 1 ? 'Going live' : `Going live: ${ids.length} tasks (${listIds(ids)})` / `${plural(": auto,
  "service.ts: 'Approve the deploy again' / 'There are new commits since you approved the deploy, so it was not d": owner,
  "service.ts: 'Done'": { cls: 'result', push: 'always', quiet: true },
  "service.ts: 'Autopilot gave up' / `Autopilot gave up: ${v.why}`": owner,
  "service.ts: 'Plan added' / 'The plan is on main.'": { cls: 'result', push: 'always', quiet: true },
  "service.ts: task.taskType === 'planning' ? 'Plan added' : 'Findings added' / `The ${what} is in ${featureLabel": { cls: 'result', push: 'always', quiet: true },
  "service.ts: review ? 'Ready to review' : first ? 'Preview ready' : 'Preview updated' / review ? 'It is ready t": { cls: 'mixed', push: 'conditional' },
  "service.ts: 'Needs approving in GitHub' / 'The production deploy is waiting for your approval.'": owner,
  "service.ts: 'Live in production' / 'It is live in production.'": { cls: 'result', push: 'always', setting: 'live' },
  "service.ts: 'Deploy failed' / 'The production deploy failed, so it is not live.'": owner,
  "service.ts: 'Do it' / 'The deploy needs a step only you can do.'": owner,
  "service.ts: 'Database change waiting' / 'A database change is waiting for your approval.'": owner,
  "service.ts: `${project.name}: ${task.title} has a database change` / 'A database change needs your approval be": owner,
  "service.ts: 'Do it' / 'The deploy needs a step only you can do.' #2": owner,
  "service.ts: batch ? `Live in production: ${names}` : 'Live in production' / batch ? `${names} are live in prod": { cls: 'result', push: 'always', setting: 'live' },
  "service.ts: 'Deploy failed' / `The production deploy failed: ${why(task)}`": owner,
  "service.ts: `${project.name}: ${task ? `": auto,
  "service.ts: 'Deploy failed' / `The ${where} deploy failed: ${why(task)}`": owner,
  "service.ts: 'Deploy failed' / `It was waiting for the fix ${idRef(fixId)}, but ${r.why}.`": owner,
  "service.ts: 'Auto-deploy cancelled' / `It was not deployed by itself: ${why}.`": owner,
  "service.ts: `Now a ${u.kind} change` / `It was a ${u.changedFrom} task, but ${u.reason}, so it is now a ${u.ki": { cls: 'owner', push: 'always', setting: 'risky_kind' },
  "projects.ts: `${before.name}: auto-deploy switched ${on ? 'on' : 'off'}`": auto,
  "projects.ts: `${before.name}: autopilot settings changed`": auto,
  "projects.ts: `${before.name}: preview type is now ${kind}`": auto,
  "projects.ts: `${before.name}: enhanced security switched ${on ? 'on' : 'off'}`": auto,
  "projects.ts: `${before.name}: final production approval changed`": auto,
  "projects.ts: `${p.name}: extra secrets for sessions`": auto,
  "service.ts: cause ? 'Cause found' : 'Cause not found' / cause ?? 'The agent read the run but could not say wha": owner,
};

const sites = announceSites();

test('every announce call site has a class in the table, and no entry is stale', () => {
  const found = new Set(sites.map((s) => s.key));
  const missing = [...found].filter((k) => !TABLE[k]);
  assert.deepEqual(missing, [], 'announce call sites with no class: add them to TABLE in notifytable.test.ts');
  const stale = Object.keys(TABLE).filter((k) => !found.has(k));
  assert.deepEqual(stale, [], 'table rows for call sites that no longer exist');
});

test('the push flag at each call site matches its row', () => {
  for (const s of sites) {
    const row = TABLE[s.key];
    if (!row) continue;
    const actual = s.push === 'true' ? 'always' : s.push === 'expr' ? 'conditional' : 'never';
    assert.equal(actual, row.push, `${s.key}: push flag is ${s.push}`);
  }
});

test('classes follow the rules: auto is feed only, results sit behind a setting or stay quiet, settings and quiet flags match', () => {
  for (const s of sites) {
    const row = TABLE[s.key];
    if (!row) continue;
    if (row.cls === 'auto') assert.equal(row.push, 'never', `${s.key}: an automatic event must not push`);
    if (row.cls === 'owner') assert.equal(row.push, 'always', `${s.key}: an owner event must push`);
    if (row.cls === 'result') assert.ok(row.setting || row.quiet, `${s.key}: a result needs a setting or quiet default`);
    assert.equal(/\bpushClass: '(\w+)'/.exec(s.src)?.[1], row.setting, `${s.key}: pushClass`);
    assert.equal(/\bquietByDefault: true\b/.test(s.src), !!row.quiet, `${s.key}: quietByDefault`);
  }
});

// What a phone push does for a row, given the task's stage and the settings: the same two checks announce() makes.
function pushes(row: Row, task: { archived: boolean; runActive: boolean; statusKey: StatusKey }, prefs = DEFAULT_PREFS): boolean {
  const wanted = row.push !== 'never';
  const send = shouldPush(wanted, prefs, row.setting, row.quiet);
  if (!send) return false;
  return pushDropReason({ ...task, statusLabel: task.statusKey }) === null;
}

const STAGES: StatusKey[] = ['working', 'ready', 'fixing', 'manual', 'live', 'paused', 'closed', 'awaiting', 'deploying', 'nopreview'];

test('expected push per task stage with the default settings', () => {
  for (const s of sites) {
    const row = TABLE[s.key];
    if (!row) continue;
    for (const statusKey of STAGES) {
      const idle = { archived: false, runActive: false, statusKey };
      // Event feed only (auto) and quiet results never push by default; everything else pushes when the task is idle.
      const expected: boolean = row.push !== 'never' && !row.quiet;
      assert.equal(pushes(row, idle), expected, `${s.key} at ${statusKey}`);
      assert.equal(pushes(row, { ...idle, archived: true }), false, `${s.key}: archived task`);
      assert.equal(pushes(row, { ...idle, runActive: true }), false, `${s.key}: a round is running`);
    }
  }
});

test('settings: each optional class can be switched off, and Strict sends the quiet events', () => {
  // draft_deleted is sent by a direct notify() in sketch.ts (checked below), not through announce().
  for (const cls of OPTIONAL_CLASSES.filter((c) => c !== 'draft_deleted')) {
    const rows = Object.entries(TABLE).filter(([, r]) => r.setting === cls);
    assert.ok(rows.length > 0, `no call site uses the "${cls}" setting`);
    for (const [key, row] of rows) {
      const idle = { archived: false, runActive: false, statusKey: 'live' as StatusKey };
      assert.equal(pushes(row, idle, { ...DEFAULT_PREFS, [cls]: false }), false, `${key} with ${cls} off`);
      assert.equal(pushes(row, idle, { ...DEFAULT_PREFS, [cls]: true }), true, `${key} with ${cls} on`);
    }
  }
  const strict = { ...DEFAULT_PREFS, strict: true };
  for (const [key, row] of Object.entries(TABLE)) {
    assert.equal(pushes(row, { archived: false, runActive: false, statusKey: 'ready' }, strict), true, `${key} in strict mode`);
  }
});

test('direct notify() callers are the known ones, and the draft warning respects its setting', () => {
  const read = (f: string) => readFileSync(fileURLToPath(new URL(`./${f}`, import.meta.url)), 'utf8');
  const callers = readdirSync(fileURLToPath(new URL('.', import.meta.url)))
    .concat(readdirSync(fileURLToPath(new URL('./routes', import.meta.url))).map((f) => `routes/${f}`))
    .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts') && !f.endsWith('.helpers.ts') && f !== 'notify.ts')
    .filter((f) => /\b(?<![.\w])(notify|sendCodePush)\(/.test(read(f).replace(/^export (async )?function .*$/gm, '')))
    .sort();
  // githubwebhookwire.ts / accountnotice (account notices such as Reconnect GitHub, no task, always pushed);
  // publicurlwire.ts: the instance moved to a new address (OP #726), an owner notice, once per move, no task;
  // activity.ts: announce itself; sketch.ts: draft warning; service.ts: deploy code; scope.ts: test button (the route goes through scope).
  assert.deepEqual(callers, ['accountdeletestore.ts', 'activity.ts', 'githubwebhookwire.ts', 'publicurlwire.ts', 'scope.ts', 'service.ts', 'sketch.ts'], 'a new direct notify() call needs a class: add it here and to the notification settings');
  assert.match(read('sketch.ts'), /shouldPush\(true, prefs, 'draft_deleted'\)/);
});
