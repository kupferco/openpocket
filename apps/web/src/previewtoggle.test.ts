import test from 'node:test';
import assert from 'node:assert/strict';
import { guardAction } from './ui/action.ts';
import { previewPlace, cloudStep } from '../../api/src/previewplace.ts';
import { previewToggleSub, PREVIEW_TOGGLE_CLOUD, PREVIEW_TOGGLE_MACHINE } from '../../api/src/taskrules.ts';

const mac = { machineKey: 'machine:1', machineLabel: 'Alex Mac Air', machineStatus: 'offline' as const };

test('OP #767 preview toggle: switching changes the place, creates the cloud preview and deletes it on the way back', () => {
  const onMachine = previewPlace({ choice: null, ...mac });
  assert.equal(previewToggleSub(onMachine.where), PREVIEW_TOGGLE_MACHINE);
  assert.match(onMachine.text, /^Alex Mac Air is offline\. Switch Preview to cloud/);
  const cloud = previewPlace({ choice: 'cloud', ...mac });
  assert.equal(previewToggleSub(cloud.where), PREVIEW_TOGGLE_CLOUD);
  assert.equal(cloudStep(onMachine, cloud), 'create');
  const back = previewPlace({ choice: 'machine', ...mac, machineStatus: 'online' });
  assert.equal(cloudStep(cloud, back), 'delete');
});

test('OP #767 action button: busy while the request runs, second clicks ignored, free again after', async () => {
  const log: string[] = [];
  let release!: () => void;
  let calls = 0;
  const click = guardAction(() => { calls++; return new Promise<void>((r) => { release = r; }); }, { busy: (b) => log.push(`busy:${b}`), error: (m) => log.push(`error:${m}`) });
  click(); click(); click();
  assert.equal(calls, 1);
  assert.deepEqual(log, ['error:null', 'busy:true']);
  release();
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(log.at(-1), 'busy:false');
  click();
  assert.equal(calls, 2);
});

test('OP #767 action button: a failure shows a plain message and frees the button', async () => {
  const log: string[] = [];
  const click = guardAction(() => Promise.reject(new Error('No machine to move back to')), { busy: (b) => log.push(`busy:${b}`), error: (m) => log.push(`error:${m}`) });
  click();
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(log, ['error:null', 'busy:true', 'error:No machine to move back to', 'busy:false']);
});
