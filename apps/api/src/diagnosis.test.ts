import './testrefs.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { diagnosisFolderFor, diagnosisPathFor, diagnosisPathAllowed, diagnosisPaths, diagnosisViolation, diagnosisRules, parseFindings, diagnosisNext, DIAGNOSIS_MARKER, diagnosisBrief, fixTaskBrief, diagnosisSpoken, DIAGNOSIS_STARTED } from './diagnosis.js';
import { DIAG_LOGS_SCRIPT } from './diagscript.js';
import { nextStates, rowsFor } from './lifecycle.js';
import { taskStatus, diagnosisStatus, type StatusInput } from './status.js';
import { autopilotDecide } from './autopilotengine.js';
import { autoDeployVerdict } from './autodeploy.js';
import { TASK_TYPES } from './plan.js';

test('a diagnosis is a task type', () => assert.ok(TASK_TYPES.includes('diagnosis')));

test('the folder and path come from the task number and branch', () => {
  assert.equal(diagnosisFolderFor(12, 'feat/why-slow'), 'docs/diagnoses/12-why-slow');
  assert.equal(diagnosisPathFor(12, 'feat/why-slow'), 'docs/diagnoses/12-why-slow/findings.md');
});

test('only the task\'s own findings folder is allowed', () => {
  assert.ok(diagnosisPathAllowed(12, 'docs/diagnoses/12-why-slow/findings.md'));
  assert.ok(diagnosisPathAllowed(12, './docs/diagnoses/12-x/logs/run.txt'));
  for (const p of ['src/app.ts', 'docs/diagnoses/13-x/findings.md', 'docs/diagnoses/120-x/findings.md', 'docs/diagnoses/12-x', 'docs/diagnoses/12-x/', 'docs/diagnoses/12/findings.md',
    'docs/plans/12-x/plan.md', '.github/workflows/deploy.yml', 'docs/diagnoses/12-x/../../../src/a.ts', '/docs/diagnoses/12-x/a.md', '', 'docs/diagnoses//12-x/a.md']) {
    assert.equal(diagnosisPathAllowed(12, p), false, p);
  }
});

test('diagnosisPaths lists what is not allowed and says it in one sentence', () => {
  assert.deepEqual(diagnosisPaths(7, ['docs/diagnoses/7-a/findings.md']), []);
  assert.deepEqual(diagnosisPaths(7, ['docs/diagnoses/7-a/findings.md', 'apps/api/x.ts', 'package.json']), ['apps/api/x.ts', 'package.json']);
  assert.equal(diagnosisViolation(7, ['docs/diagnoses/7-a/findings.md']), null);
  assert.match(diagnosisViolation(7, ['a.ts', 'b.ts'])!, /^Diagnosis changed app files: a\.ts, b\.ts\./);
  assert.match(diagnosisViolation(7, Array.from({ length: 13 }, (_, i) => `f${i}.ts`))!, /and 3 more/);
});

test('the workflow check applies the same rule as diagnosisPaths', async () => {
  const { WORKFLOW } = await import('./onboard.js');
  assert.ok(WORKFLOW.includes('name: Diagnosis changed app files'));
  assert.ok(WORKFLOW.includes('Diagnosis changed app files: $LIST'));
  assert.ok(WORKFLOW.indexOf('name: Diagnosis changed app files') > WORKFLOW.indexOf('name: Sync with main before Ready'));
  assert.ok(WORKFLOW.indexOf('name: Diagnosis changed app files') < WORKFLOW.indexOf('name: Push the branch'));
  assert.ok(WORKFLOW.indexOf('name: Detect a diagnosis') < WORKFLOW.indexOf('name: Claude Code\n'));
  assert.ok(WORKFLOW.includes(`grep -qxF '${DIAGNOSIS_MARKER}'`));
  assert.match(WORKFLOW, /unset-all http\.https:\/\/github\.com\/\.extraheader/);
  assert.match(WORKFLOW, /steps\.kind\.outputs\.deny/);
  assert.match(WORKFLOW, /Bash\(git push:\*\)/);
  assert.match(WORKFLOW, /PUSH_ERROR: \$\{\{ steps\.push\.outputs\.error \|\| steps\.diag\.outputs\.error \}\}/);
});

test('the rules name the folder, the marker and the sections', () => {
  const r = diagnosisRules('docs/diagnoses/5-x', '# Diagnosis: x');
  assert.ok(r.includes(DIAGNOSIS_MARKER));
  assert.ok(r.includes('`docs/diagnoses/5-x/findings.md`'));
  for (const s of ['## Summary', '## Timeline', '## Root cause', '## Could not confirm', '## Suggested fixes', '## Ruled out', 'Confidence: confirmed']) assert.ok(r.includes(s), s);
  assert.match(r, /scripts\/diag-logs\.sh/);
});

const DOC = `# Diagnosis: Orders are slow

- Task: #5

## Summary
Orders time out after 30 seconds.
The database pool is exhausted.

## Timeline
- 2026-11-20 14:02 first timeout (run 123)

## Root cause
The pool size is 2 in \`config.ts:14\`.

**Confidence:** likely

## Could not confirm
Cloud Run logs were not available.

## Suggested fixes
1. Raise the pool size (size: small, risk: low, kind: preview): set it to 10.
2. **Add a pool metric** (size: medium, risk: low, kind: workflow): so it shows early.
   Needs a dashboard.
3. Look again later

## Ruled out
- The network
`;

test('parseFindings reads summary, confidence and fixes', () => {
  const f = parseFindings(DOC);
  assert.equal(f.summary, 'Orders time out after 30 seconds. The database pool is exhausted.');
  assert.equal(f.confidence, 'likely');
  assert.deepEqual(f.missing, []);
  assert.equal(f.fixes.length, 3);
  assert.deepEqual(f.fixes[0], { n: 1, title: 'Raise the pool size', size: 'small', risk: 'low', kind: 'preview', text: 'set it to 10.' });
  assert.equal(f.fixes[1]!.title, 'Add a pool metric');
  assert.equal(f.fixes[1]!.kind, 'workflow');
  assert.equal(f.fixes[1]!.text, 'so it shows early. Needs a dashboard.');
  assert.deepEqual([f.fixes[2]!.title, f.fixes[2]!.size], ['Look again later', null]);
});

test('parseFindings never throws and reports what is missing', () => {
  const f = parseFindings('');
  assert.deepEqual([f.summary, f.confidence, f.fixes.length, f.missing.length], ['', null, 0, 6]);
  assert.equal(parseFindings('## Root cause\nConfidence: certain').confidence, null);
  assert.equal(parseFindings('## Root cause\n- Confidence: Confirmed').confidence, 'confirmed');
  // a heading inside a code fence is not a section
  assert.equal(parseFindings('## Summary\nOk.\n```\n## Timeline\n```\n').missing.includes('Timeline'), true);
});

test('diagnosisNext words the confidence and the fixes', () => {
  assert.match(diagnosisNext('confirmed', 2), /sure, 2 suggested fixes/);
  assert.match(diagnosisNext('guess', 1), /not sure, 1 suggested fix\b/);
  assert.match(diagnosisNext(null, 0), /no suggested fixes/);
});

test('a diagnosis follows the planning rows: no preview, no staging', () => {
  assert.deepEqual(rowsFor('diagnosis'), rowsFor('planning'));
  assert.ok(rowsFor('diagnosis').every((r) => r.from !== 'preview_ready' && r.from !== 'on_staging'));
  assert.deepEqual(nextStates('diagnosis', 'working', 'agent.finished').sort(), ['failed', 'no_changes', 'pr_open']);
  assert.deepEqual(nextStates('diagnosis', 'pr_open', 'owner.close'), ['closed']);
});

const base = (o: Partial<StatusInput> = {}): StatusInput => ({ state: 'pr_open', taskType: 'diagnosis', ...o } as StatusInput);

test('status: a finished diagnosis is "Findings ready", never ready to deploy or "No preview yet"', () => {
  for (const state of ['pr_open', 'preview_ready']) {
    const s = taskStatus(base({ state, diagnosisConfidence: 'likely', diagnosisFixes: 2 }));
    assert.equal(s.key, 'diagnosis');
    assert.equal(s.label, 'Findings ready');
    assert.equal(s.stage, 'Needs you');
    assert.match(s.next, /fairly sure, 2 suggested fixes/);
  }
  assert.equal(diagnosisStatus({}).key, 'diagnosis');
});

test('autopilot and auto-deploy never act on a diagnosis', () => {
  const t = { state: 'pr_open', runActive: false, archived: false, taskType: 'diagnosis', checks: 'passed', previewDeploy: null, conflicts: false, failure: null, manual: false, depBlock: null, schemaWait: null,
    followups: 0, approved: false, agentSteps: [], agentSafe: null, kind: 'review', kindAlso: [], changeType: 'repo', riskScore: 0 } as unknown as Parameters<typeof autopilotDecide>[1];
  const s = { enabled: true, goLive: true } as unknown as Parameters<typeof autopilotDecide>[0];
  const c = { sendBacks: 0, checkReruns: 0, previewReruns: 0, gaveUp: false } as unknown as Parameters<typeof autopilotDecide>[2];
  const b = { projectToday: 0, totalToday: 0 } as unknown as Parameters<typeof autopilotDecide>[3];
  assert.equal(autopilotDecide(s, t, c, b).action, null);
  // even with failing checks, which autopilot otherwise sends back
  const failing = { ...t, checks: 'failed', failure: { category: 'code', step: 'test', error: 'x', rerun: false, repeat: false, noChange: false } } as unknown as typeof t;
  assert.equal(autopilotDecide(s, failing, c, b).action, null);
  assert.deepEqual(autoDeployVerdict({ autoDeploy: true, autopilotOn: false, taskType: 'diagnosis', resumeDeploy: false, state: 'pr_open', checks: 'passed', runActive: false } as unknown as Parameters<typeof autoDeployVerdict>[0]), { go: false, why: null });
});

test('the log wrapper in scripts/ is the one the workflow writes, and it only reads', () => {
  const file = readFileSync(new URL('../../../scripts/diag-logs.sh', import.meta.url), 'utf8');
  assert.equal(DIAG_LOGS_SCRIPT, file);
  for (const w of ['github', 'gcloud', 'cloudrun', 'vercel']) assert.ok(file.includes(`"${w} `), w);
  assert.match(file, /gcloud logging read/);
  assert.match(file, /-X GET/);
  assert.ok(!/-X (POST|PUT|PATCH|DELETE)|gcloud [a-z ]*(deploy|delete|update)|gh [a-z]+ (merge|close|edit|create|rerun|cancel)|--key-file|GOOGLE_APPLICATION_CREDENTIALS/.test(file.replace(/^#.*$/gm, '')), 'read-only, no key file');
  assert.match(file, /NOT AVAILABLE/);
});

test('the app CLAUDE.md block carries the diagnosis rules', async () => {
  const { claudeBlock } = await import('./onboard.js');
  const t = claudeBlock('Owner', 'o/openpocket');
  assert.match(t, /### Diagnosis tasks/);
  assert.match(t, /docs\/diagnoses\/<task number>-<slug>\//);
  assert.match(t, /Diagnosis changed app files/);
});

const doc = ['# D', '', '## Summary', 'Exports time out. Likely the missing index.', '## Timeline', '- x', '## Root cause', 'The query scans the table.', 'Confidence: likely', '## Could not confirm', 'logs', '## Suggested fixes', '1. Add index (size: small, risk: low, kind: database): on orders.created_at', '2. Page the export (size: medium, risk: low, kind: preview): stream rows', '## Ruled out', '- cpu'].join('\n');
test('#603 puts the symptom and since first', () => {
  assert.equal(diagnosisBrief('Why?', 'exports hang', 'Monday'), 'Symptom (what the owner saw): exports hang\nSince: Monday\n\nWhy?');
  assert.equal(diagnosisBrief(' Why? '), 'Why?');
});
test('#603 builds a fix brief naming the findings, the cause and only the picked fixes', () => {
  const f = parseFindings(doc);
  const b = fixTaskBrief({ taskId: 7, title: 'Exports slow', path: 'docs/diagnoses/7-x/findings.md', summary: f.summary, confidence: f.confidence, fixes: [f.fixes[1]!], text: doc });
  assert.match(b, /diagnosis OP-7/);
  assert.match(b, /docs\/diagnoses\/7-x\/findings\.md/);
  assert.match(b, /The query scans the table/);
  assert.match(b, /2\. Page the export/);
  assert.doesNotMatch(b, /Add index/);
});
test('#603 speaks the result in one plain sentence each way', () => {
  assert.match(diagnosisSpoken(7, { summary: 'Exports time out. More.', confidence: 'likely', fixes: 2 }), /^Diagnosis ready for OP-7: Exports time out\. I'm fairly sure\. Say 'fix it'/);
  assert.match(diagnosisSpoken(7, { summary: '', confidence: 'guess', fixes: 0 }), /not sure.*no fixes|lists no fixes/);
  assert.match(DIAGNOSIS_STARTED, /won't change anything/);
});
