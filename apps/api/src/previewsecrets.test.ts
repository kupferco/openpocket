import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { checkPreviewSecretName, isSealed, openWith, sealTo, slotEnv } from './previewsecrets.js';

const pair = () => {
  const k = generateKeyPairSync('x25519');
  return { pub: k.publicKey.export({ format: 'der', type: 'spki' }).toString('base64'), priv: k.privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64') };
};

test('sealed to the machine key: only that key opens it, and nothing readable is in the envelope', () => {
  const a = pair();
  const b = pair();
  const env = { STRIPE_TEST_KEY: 'sk_test_123', DATABASE_URL: 'postgres://preview' };
  const sealed = sealTo(a.pub, env);
  assert.ok(isSealed(sealed));
  assert.ok(!JSON.stringify(sealed).includes('sk_test_123'));
  assert.deepEqual(openWith(a.priv, sealed), env);
  assert.throws(() => openWith(b.priv, sealed));
  // Sealed twice, never the same bytes.
  assert.notEqual(sealTo(a.pub, env).ct, sealed.ct);
});

test('a tampered envelope is refused', () => {
  const a = pair();
  const s = sealTo(a.pub, { A: 'b' });
  const ct = Buffer.from(s.ct, 'base64');
  ct[0] = ct[0]! ^ 1;
  assert.throws(() => openWith(a.priv, { ...s, ct: ct.toString('base64') }));
});

test('only an x25519 key is accepted', () => {
  const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
  assert.throws(() => sealTo(rsa, {}));
});

test('production-looking names and the ones the workflow owns are never stored', () => {
  assert.equal(checkPreviewSecretName('STRIPE_TEST_KEY'), null);
  assert.match(checkPreviewSecretName('PROD_DATABASE_URL')!, /production/);
  assert.match(checkPreviewSecretName('STRIPE_LIVE_KEY')!, /production/);
  assert.match(checkPreviewSecretName('DB_PRODUCTION')!, /production/);
  assert.match(checkPreviewSecretName('OPENPOCKET_HOOK_SECRET')!, /already passed/);
  assert.match(checkPreviewSecretName('APP_ENV')!, /host itself/);
  assert.match(checkPreviewSecretName('lower')!, /not a valid/);
});

test('a slot is always APP_ENV=preview and a secret cannot override the host lines', () => {
  const env = slotEnv({ APP_ENV: 'production', PORT: '1', API_KEY: 'k', PROD_X: 'no' }, { PORT: '44001', HOST: '127.0.0.1' });
  assert.equal(env.APP_ENV, 'preview');
  assert.equal(env.PORT, '44001');
  assert.equal(env.API_KEY, 'k');
  assert.equal(env.PROD_X, undefined);
});
