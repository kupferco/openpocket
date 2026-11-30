import { test } from 'node:test';
import assert from 'node:assert/strict';
import { droppedEnv, droppedMessage, jobEnvKeys, parseExtraSecrets } from './extrasecrets.js';
import { workflowText } from './onboard.js';

test('names are validated, trimmed and de-duplicated', () => {
  assert.deepEqual(parseExtraSecrets([' A_B1 ', 'A_B1', '']), ['A_B1']);
  assert.throws(() => parseExtraSecrets(['lower']), /valid secret name/);
  assert.throws(() => parseExtraSecrets(['A-B']), /valid secret name/);
  assert.throws(() => parseExtraSecrets(['CLAUDE_CODE_OAUTH_TOKEN']), /already passed/);
  assert.throws(() => parseExtraSecrets(['GITHUB_FOO']), /GITHUB_/);
  assert.throws(() => parseExtraSecrets(['BRANCH']), /already passed/);
});

test('re-sync warns about env lines a person added', () => {
  const hand = workflowText([]).replace('      FROM: ${{ inputs.base }}\n', '      FROM: ${{ inputs.base }}\n      SPIKE_X: ${{ secrets.SPIKE_X }}\n      SPIKE_Y: ${{ secrets.SPIKE_Y }}\n');
  assert.deepEqual(jobEnvKeys(hand).slice(-0).filter((k) => k.startsWith('SPIKE')), ['SPIKE_X', 'SPIKE_Y']);
  const dropped = droppedEnv(hand, workflowText([]));
  assert.deepEqual(dropped, ['SPIKE_X', 'SPIKE_Y']);
  assert.equal(droppedMessage(dropped), 'Re-sync removed: SPIKE_X, SPIKE_Y');
});

test('nothing is dropped when the extras are listed, or the file is the template', () => {
  const hand = workflowText(['SPIKE_X']);
  assert.deepEqual(droppedEnv(hand, workflowText(['SPIKE_X'])), []);
  assert.deepEqual(droppedEnv(workflowText([]), workflowText([])), []);
  assert.deepEqual(droppedEnv(null, workflowText([])), []);
});
