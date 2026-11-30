import { test } from 'node:test';
import assert from 'node:assert/strict';
import { collectCosts, hostOf, neonSnapshot, parseNeonConsumption, periodOf, readNeon } from './costs.js';

test('hostOf', () => {
  assert.equal(hostOf('cloudrun'), 'cloudrun');
  assert.equal(hostOf('cad'), null);
  assert.equal(hostOf('static'), null);
});

test('neon consumption is summed and priced as an estimate', () => {
  const r = parseNeonConsumption({ projects: [{ periods: [{ consumption: [{ compute_time_seconds: 7200 }, { compute_time_seconds: 3600 }] }] }, { periods: [] }] })!;
  assert.equal(r.computeHours, 3);
  const s = neonSnapshot('2026-11', r);
  assert.equal(s.source, 'estimate');
  assert.equal(s.amountUsd, 0.32);
  assert.equal(parseNeonConsumption({}), null);
});

test('no key or a failing API is unavailable, never a number', async () => {
  delete process.env.NEON_API_KEY;
  assert.equal((await readNeon('2026-11')).amountUsd, null);
  process.env.NEON_API_KEY = 'k';
  const bad = await readNeon('2026-11', (async () => ({ ok: false, status: 401 })) as unknown as typeof fetch);
  assert.equal(bad.source, 'unavailable');
  const boom = await readNeon('2026-11', (async () => { throw new Error('down'); }) as unknown as typeof fetch);
  assert.match(boom.note ?? '', /down/);
  delete process.env.NEON_API_KEY;
});

test('collectCosts lists each host once, plus Neon', async () => {
  const out = await collectCosts(['cloudrun', 'cloudrun', 'vercel', 'cad'], periodOf(new Date('2026-11-19')));
  assert.deepEqual(out.map((c) => c.provider).sort(), ['cloudrun', 'neon', 'vercel']);
  assert.ok(out.every((c) => c.amountUsd == null));
});
