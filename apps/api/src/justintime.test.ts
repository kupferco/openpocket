import assert from 'node:assert/strict';
import { test } from 'node:test';
import { answerDatabase, jitPrompt, neonConnectPrompt, neonRecommend, vercelPrompt, type JitState } from './justintime.js';

const base: JitState = {
  moment: 'start', hostedVercel: true, vercelConnected: false, projectLinked: false, neonConnected: false, dbReady: false,
  needsDatabase: false, declined: [], vercelUrl: 'https://op.example/account#vercel', neonUrl: 'https://op.example/account#neon',
};
const at = (moment: JitState['moment'], over: Partial<JitState> = {}): JitState => ({ ...base, moment, ...over });

test('first task: nothing is asked, with or without providers or a database need', () => {
  assert.equal(jitPrompt(at('start')), null);
  assert.equal(jitPrompt(at('start', { needsDatabase: true })), null);
});

test('first preview: asks for Vercel with the exact words and link, once connected asks nothing', () => {
  const p = jitPrompt(at('preview'));
  assert.deepEqual(p, { provider: 'vercel', text: 'To show you a preview I need your Vercel account. Open this link to connect it: https://op.example/account#vercel' });
  assert.equal(jitPrompt(at('preview', { vercelConnected: true })), null);
});

test('publish: the same ask in publish words', () => {
  assert.equal(jitPrompt(at('publish'))?.text, vercelPrompt('publish', base.vercelUrl));
  assert.match(vercelPrompt('publish', 'u'), /^To publish this I need your Vercel account/);
});

test('apps that do not run on Vercel are never asked for it', () => {
  assert.equal(jitPrompt(at('preview', { hostedVercel: false })), null);
  assert.equal(jitPrompt(at('publish', { hostedVercel: false })), null);
});

test('first database: recommends Neon only when needed and not set up, and nothing at preview time', () => {
  assert.equal(jitPrompt(at('database')), null);
  assert.equal(jitPrompt(at('database', { needsDatabase: true, dbReady: true })), null);
  assert.deepEqual(jitPrompt(at('database', { needsDatabase: true, vercelConnected: true })), { provider: 'neon', text: neonRecommend });
  assert.match(neonRecommend, /Say yes to set it up\.$/);
  assert.equal(jitPrompt(at('preview', { needsDatabase: true, vercelConnected: true })), null);
});

test('database before Vercel: the Vercel connection comes first', () => {
  assert.equal(jitPrompt(at('database', { needsDatabase: true }))?.provider, 'vercel');
});

test('never repeated after a decline on the task', () => {
  assert.equal(jitPrompt(at('preview', { declined: ['vercel'] })), null);
  assert.equal(jitPrompt(at('database', { needsDatabase: true, vercelConnected: true, declined: ['neon'] })), null);
});

test('yes without Neon connected: Connect Neon first; with it: set up; no: decline', () => {
  const ready = { ...base, needsDatabase: true, vercelConnected: true, projectLinked: true };
  assert.deepEqual(answerDatabase('yes', ready), { action: 'connect', provider: 'neon', text: neonConnectPrompt(base.neonUrl) });
  assert.deepEqual(answerDatabase('yes', { ...ready, neonConnected: true }), { action: 'setup' });
  assert.equal(answerDatabase('no', ready).action, 'decline');
});

test('yes is refused in plain words when it is not needed, done already or the project is not linked', () => {
  assert.equal(answerDatabase('yes', { ...base, needsDatabase: false }).action, 'nothing');
  assert.equal(answerDatabase('yes', { ...base, needsDatabase: true, dbReady: true, vercelConnected: true }).action, 'nothing');
  const unlinked = answerDatabase('yes', { ...base, needsDatabase: true, vercelConnected: true });
  assert.equal(unlinked.action, 'nothing');
  assert.equal(answerDatabase('yes', { ...base, needsDatabase: true }).action, 'connect'); // Vercel first
});
