import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

// A task's state changes through updateTask/the claims in repos/tasks.ts, which judge the move (guardState) and record it.
// No other file may write it, and inside repos/tasks.ts only the claims (each calls a guard) may.
const dir = fileURLToPath(new URL('.', import.meta.url));
function files(d: string): string[] {
  return readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? files(p) : p.endsWith('.ts') && !p.endsWith('.test.ts') ? [p] : []; });
}
const name = (f: string): string => f.split('(')[0] ?? '';
const RAW = /UPDATE\s+tasks\b[^`'"]*?\bSET\b(?:(?!\bWHERE\b)[^`'"])*?(?<![_\w.])state\s*=/is;

test('no raw task state write outside the transition module', () => {
  const bad = files(dir).filter((f) => !f.endsWith(join('repos', 'tasks.ts')) && RAW.test(readFileSync(f, 'utf8')));
  assert.deepEqual(bad, []);
});

test('every raw state write in repos/tasks.ts sits in a claim that judges its move first', () => {
  const src = readFileSync(join(dir, 'repos', 'tasks.ts'), 'utf8');
  const fns = src.split(/\nexport async function /).slice(1);
  const raw = fns.filter((f) => RAW.test(f));
  assert.ok(raw.length >= 6);
  for (const f of raw) {
    assert.match(name(f), /^claim/, `raw state write in ${name(f)}`);
    assert.match(f, /guard(If|Target)\(/, `${name(f)} does not call the guard`);
  }
});

test('the moves the claims make are in the lifecycle table', async () => {
  const { checkMove } = await import('./lifecycle.js');
  for (const [from, to] of [['awaiting', 'queued'], ['backlog', 'queued'], ['backlog', 'awaiting'], ['awaiting', 'pr_open'], ['backlog', 'pr_open']] as const) {
    const v = checkMove('change', from, to, 'claim');
    assert.equal(v.ok, true, `${from} -> ${to}`);
  }
});
