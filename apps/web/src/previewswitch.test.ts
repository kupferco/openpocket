import test from 'node:test';
import assert from 'node:assert/strict';
import { actionsFor, previewSwitch } from './tasks.ts';
import type { Task } from './api.ts';

const t = (o: Record<string, unknown>) => ({ taskType: 'change' as const, state: 'pr_open', needsPreview: null, previewGuess: null, previewChoice: null, ...o });

test('OP #534 preview switch: shows the guess, the owner choice wins, hidden for planning and finished tasks', () => {
  assert.deepEqual(previewSwitch(t({ needsPreview: true, previewGuess: true })), { on: true, hint: 'Guessed from the change: you can check it visually.' });
  assert.equal(previewSwitch(t({ needsPreview: false, previewGuess: false }))!.on, false);
  const chosen = previewSwitch(t({ needsPreview: false, previewGuess: true, previewChoice: false }))!;
  assert.equal(chosen.on, false);
  assert.match(chosen.hint, /Your choice\. The guess was preview\./);
  assert.match(previewSwitch(t({}))!.hint, /once the files are known/);
  assert.equal(previewSwitch(t({ taskType: 'planning' })), null);
  assert.equal(previewSwitch(t({ state: 'merged' })), null);
});

test('OP #534: a preview from an older commit offers Re-run preview, never Deploy', () => {
  const task = { id: 1, state: 'preview_ready', prUrl: 'https://github.com/o/r/pull/1', status: { key: 'nopreview', stage: 'Preview', reason: 'the preview shows an older version', label: 'No preview yet', next: '' } } as unknown as Task;
  const keys = actionsFor(task);
  assert.deepEqual(keys.slice(0, 3), ['rerun_preview', 'fix', 'close']);
  assert.ok(!keys.includes('deploy_prod'));
});

test('OP #625 preview off reason on the card', () => {
  assert.match(previewSwitch(t({ needsPreview: false, previewGuess: false }))!.hint, /No preview: nothing visual changed/);
  assert.match(previewSwitch(t({ needsPreview: false, previewGuess: false, changeType: 'database' }))!.hint, /preview database can't run this change/);
});
