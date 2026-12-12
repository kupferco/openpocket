// OP #534: smarter checks and previews. Preview tasks get a preview on every code-changing round, others never;
// the owner's switch wins; a preview task is never Ready on an older build; the pipelines follow the labels.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { guessPreview, labelChange, needsPreview, previewLabelFor, previewSettingText, previewStale, PREVIEW_OFF_LABEL, PREVIEW_ON_LABEL } from './previewrule.js';
import { taskStatus, type StatusInput } from './status.js';
import { FULL_CHECK_STARTED, roundModeText } from './roundmode.js';

const ui = ['apps/web/src/App.tsx'];
const api = ['apps/api/src/service.ts'];

test('the guess: visual files or a chosen preview kind; a chosen review or workflow never previews', () => {
  assert.equal(guessPreview({ files: ui }), true);
  assert.equal(guessPreview({ files: api }), false);
  assert.equal(guessPreview({ files: null }), null);
  assert.equal(guessPreview({ files: api, kind: 'preview', chosenKind: true }), true);
  assert.equal(guessPreview({ files: ui, kind: 'review', chosenKind: true }), false);
  assert.equal(guessPreview({ files: ui, kind: 'workflow', chosenKind: true }), false);
  // A guessed (predicted/detected) kind does not override the files.
  assert.equal(guessPreview({ files: ui, kind: 'review' }), true);
  assert.equal(guessPreview({ files: ui, taskType: 'planning' }), false);
});

test('the owner switch wins over the guess, except on planning tasks', () => {
  assert.equal(needsPreview({ files: api, choice: true }), true);
  assert.equal(needsPreview({ files: ui, choice: false }), false);
  assert.equal(needsPreview({ files: null, choice: true }), true);
  assert.equal(needsPreview({ files: ui, choice: null }), true);
  assert.equal(needsPreview({ files: ui, taskType: 'planning', choice: true }), false);
});

test('labels: one per setting, changed only when the setting changes', () => {
  assert.equal(previewLabelFor(true), PREVIEW_ON_LABEL);
  assert.equal(previewLabelFor(false), PREVIEW_OFF_LABEL);
  assert.equal(previewLabelFor(null), null);
  assert.deepEqual(labelChange(null, PREVIEW_ON_LABEL), { add: PREVIEW_ON_LABEL, remove: PREVIEW_OFF_LABEL });
  assert.deepEqual(labelChange(PREVIEW_ON_LABEL, PREVIEW_OFF_LABEL), { add: PREVIEW_OFF_LABEL, remove: PREVIEW_ON_LABEL });
  assert.equal(labelChange(PREVIEW_ON_LABEL, PREVIEW_ON_LABEL), null);
  assert.equal(labelChange(PREVIEW_ON_LABEL, null), null);
});

test('stale preview: only for preview tasks with both commits known, not firebase or cad', () => {
  const t = { needsPreview: true, previewUrl: 'https://p', previewSha: 'aaa1111', headSha: 'bbb2222' };
  assert.equal(previewStale(t), true);
  assert.equal(previewStale({ ...t, previewSha: 'bbb2222' }), false);
  assert.equal(previewStale({ ...t, needsPreview: false }), false);
  assert.equal(previewStale({ ...t, previewSha: null }), false);
  assert.equal(previewStale({ ...t, previewKind: 'firebase' }), false);
});

const base: StatusInput = {
  state: 'preview_ready', runActive: false, lastNote: null, summary: null, followups: 1, previewUrl: 'https://p',
  checks: 'passed', checksDetail: null, conflicts: false, previewDeploy: 'success', codeChanged: true, needsPreview: true, changeType: 'app',
};

test('a preview task is Ready only when the preview is from the latest commit', () => {
  assert.equal(taskStatus({ ...base, headSha: 'b', previewSha: 'b' }).key, 'ready');
  // The in-between round pushed b; the preview is still a's.
  const old = taskStatus({ ...base, headSha: 'b', previewSha: 'a' });
  assert.equal(old.key, 'nopreview');
  assert.match(old.reason ?? "", /older version/);
  // The new commit's runs are not read yet, or its preview is deploying: working, never Ready.
  assert.equal(taskStatus({ ...base, headSha: 'b', previewSha: 'a', previewDeploy: null }).key, 'working');
  assert.equal(taskStatus({ ...base, headSha: 'b', previewSha: 'a', previewDeploy: 'running' }).key, 'working');
  // Not a preview task: Ready from the checks, whatever the old preview shows.
  assert.equal(taskStatus({ ...base, headSha: 'b', previewSha: 'a', needsPreview: false }).key, 'ready');
  // Old tasks with no recorded commit behave as before.
  assert.equal(taskStatus({ ...base }).key, 'ready');
});

test('in-between round wording no longer says there is no preview', () => {
  assert.doesNotMatch(roundModeText('in_between'), /preview/);
  assert.doesNotMatch(FULL_CHECK_STARTED, /preview/);
  assert.match(previewSettingText(null, true), /guessed/);
  assert.match(previewSettingText(false, true), /your choice; the guess was preview/);
});

const workflows = ['../../../.github/workflows/deploy.yml', '../../../templates/deploy-cloudrun.yml'].map((f) => [f, readFileSync(new URL(f, import.meta.url), 'utf8')] as const);

test('pipelines: preview follows the labels, in-between rounds are not skipped any more', () => {
  for (const [f, y] of workflows) {
    const from = /^  visual:/m.test(y) ? y.indexOf('  visual:') : y.indexOf('name: Is this a preview task?');
    const visual = y.slice(from, /^  visual:/m.test(y) ? y.indexOf('  preview:\n') : y.indexOf('      - uses: actions/checkout@v4', from));
    assert.ok(visual.length > 100, `${f} visual job`);
    assert.ok(visual.includes(`*,${PREVIEW_OFF_LABEL},*) echo "visual=false"`), `${f}: op-no-preview never builds`);
    assert.ok(visual.includes(`*,${PREVIEW_ON_LABEL},*) echo "visual=true"`), `${f}: op-preview always builds`);
    assert.ok(!/op-light/.test(visual.split('run: |')[1] ?? ''), `${f}: the light label no longer skips the preview`);
    // op-no-preview is read before anything else; the already-built check comes before op-preview.
    assert.ok(visual.indexOf(PREVIEW_OFF_LABEL) < visual.indexOf('preview-built-'), f);
    assert.ok(visual.indexOf('preview-built-') < visual.indexOf(`*,${PREVIEW_ON_LABEL},*)`), f);
    assert.match(y, /name: preview-built-\$\{\{ github\.event\.pull_request\.head\.sha \}\}/, `${f}: records the built commit`);
    assert.match(y, /types: \[opened, synchronize, reopened, closed, labeled, unlabeled\]/, f);
    assert.match(y, /github\.event\.action != 'labeled' \|\| github\.event\.label\.name == 'op-preview'/, `${f}: other label events start nothing`);
  }
});

test('pipelines: light passes are recorded and reused, the final round runs only the full tests', () => {
  for (const [f, y] of workflows) {
    assert.match(y, /name: checks-light-\$\{\{ (steps\.(tree|mode)|needs\.unit)\.outputs\.tree \}\}/, `${f}: records a light pass`);
    assert.match(y, /has "checks-light-\$tree"/, `${f}: reuses it`);
    assert.match(y, /run: npm run typecheck[^\n]*\n\s+if: [^\n]*outputs\.rest != 'true'/, `${f}: typecheck not re-run on the final round`);
    assert.match(y, /run: npm test[^\n]*\n\s+if: [^\n]*outputs\.light != 'true'/, `${f}: full tests on every non-light round`);
  }
  // A light pass never counts as the full check a deploy trusts.
  const own = workflows[0]![1];
  assert.match(own, /outputs\.why \}\}" = light-reused \]; then\n\s+echo "verified=false"/);
  assert.match(own, /name: checks-ok-\$\{\{ needs\.unit\.outputs\.tree \}\}/);
});

test('preview reports carry the commit they were built from', () => {
  for (const f of ['../../../.github/workflows/deploy.yml', '../../../templates/deploy-cloudrun.yml', '../../../templates/preview-callback.yml', '../../../templates/static-preview.yml']) {
    const y = readFileSync(new URL(f, import.meta.url), 'utf8');
    const at = y.search(/\/hooks\/preview(?![-\w])/);
    assert.ok(at > 0, f);
    assert.match(y.slice(Math.max(0, at - 600), at + 400), /sha/, `${f}: preview report has sha`);
  }
});

// OP #637: the unit tests and the browser check run side by side, `check` is the gate, a schedule and a merged group deploy nothing.
test('deploy.yml: unit and browser run in parallel, check waits for both, the selector and the full run exist', async () => {
  const { parse } = await import('yaml');
  const y = workflows[0]![1];
  const wf = parse(y) as { on: { schedule?: unknown[]; workflow_dispatch?: { inputs?: Record<string, unknown> } }; jobs: Record<string, { needs?: string | string[]; if?: string }> };
  assert.deepEqual([wf.jobs.check!.needs].flat(), ['unit', 'browser']);
  for (const j of ['unit', 'browser']) assert.equal(wf.jobs[j]!.needs, undefined, `${j} starts at once`);
  assert.ok(wf.on.schedule?.length, 'scheduled full run');
  assert.ok(wf.on.workflow_dispatch?.inputs?.merge_group_base, 'merged group input');
  assert.match(wf.jobs.nightly!.if ?? '', /schedule/);
  assert.match(wf.jobs.deploy!.if ?? '', /event_name != 'schedule'/);
  assert.match(wf.jobs.deploy!.if ?? '', /merge_group_base == ''/);
  assert.match(y, /node scripts\/affected-tests\.mjs --files/);
  assert.match(y, /hooks\/nightly/);
  // A selection is never recorded as a full pass.
  assert.match(y, /needs\.unit\.outputs\.mode == 'full'[^\n]*\n[^\n]*\n\s+name: checks-ok-/);
  assert.match(y, /needs\.unit\.outputs\.mode == 'selected'[^\n]*\n[^\n]*\n\s+name: checks-affected-/);
  // The template keeps the full suite on every non-light round.
  const t = workflows[1]![1];
  assert.match(t, /run: npm test --if-present\n\s+if: [^\n]*light != 'true'/);
});
