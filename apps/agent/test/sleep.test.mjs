import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { awakeCommand, parseOnBattery, parseLidClosed, sleepWarning, SLEEP_WARNING, wokeUp, killStaleAwake, staleEntries, callTimeout, withTimeout, stopTreeOnAbort } from '../openpocket-agent.mjs';

test('the keep-awake hold on a Mac ends with the agent', () => {
  const [cmd, args] = awakeCommand('darwin', 4242);
  assert.equal(cmd, 'caffeinate');
  assert.deepEqual(args.slice(-2), ['-w', '4242']);
  assert.equal(awakeCommand('win32', 1), null);
});

test('battery and lid are read and warned about', () => {
  assert.equal(parseOnBattery("Now drawing from 'Battery Power'"), true);
  assert.equal(parseOnBattery("Now drawing from 'AC Power'"), false);
  assert.equal(parseLidClosed('"AppleClamshellState" = Yes'), true);
  assert.equal(parseLidClosed('"AppleClamshellState" = No'), false);
  assert.equal(sleepWarning('darwin', { onBattery: true, lidClosed: false }), SLEEP_WARNING);
  assert.equal(sleepWarning('darwin', { onBattery: false, lidClosed: true }), SLEEP_WARNING);
  assert.equal(sleepWarning('darwin', { onBattery: false, lidClosed: false }), null);
  assert.equal(sleepWarning('linux', { onBattery: true }), null);
});

test('a late timer means the machine woke from sleep', () => {
  assert.equal(wokeUp(0, 5_100, 5_000), false);
  assert.equal(wokeUp(0, 5_000 + 31_000, 5_000), true);
});

test('a stale caffeinate from an earlier start is stopped once', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'op-awake-')), 'caffeinate.pid');
  writeFileSync(file, '777');
  const killed = [];
  assert.equal(killStaleAwake(file, (p) => killed.push(p), () => true), 777);
  assert.deepEqual(killed, [777]);
  assert.equal(existsSync(file), false);
  writeFileSync(file, '778');
  assert.equal(killStaleAwake(file, (p) => killed.push(p), () => false), null);
});

test('old worktrees are listed, running ones are not', () => {
  const day = 86_400_000, now = 100 * day;
  const entries = [{ path: 'old', mtimeMs: now - 8 * day }, { path: 'busy', mtimeMs: now - 30 * day }, { path: 'new', mtimeMs: now - day }];
  assert.deepEqual(staleEntries(entries, now, 7, new Set(['busy'])), ['old']);
});

test('every call to OpenPocket is time-bounded', async () => {
  assert.equal(callTimeout('/heartbeat'), 30_000);
  assert.equal(callTimeout('/next'), 35_000);
  const own = new AbortController();
  const s = withTimeout(own.signal, 60_000);
  assert.equal(s.aborted, false);
  own.abort();
  assert.equal(s.aborted, true);
  assert.equal(withTimeout(undefined, 1).constructor.name, 'AbortSignal');
});

test('aborting a session kills its children, not only the top process', async () => {
  const proc = spawn('bash', ['-c', 'sleep 30 & echo $!; wait'], { stdio: ['ignore', 'pipe', 'ignore'], detached: true });
  const child = Number(await new Promise((r) => proc.stdout.once('data', (d) => r(String(d).trim()))));
  const ac = new AbortController();
  stopTreeOnAbort(proc, ac.signal);
  ac.abort();
  await new Promise((r) => proc.once('close', r));
  await new Promise((r) => setTimeout(r, 200));
  let alive = true;
  try { process.kill(child, 0); } catch { alive = false; }
  assert.equal(alive, false);
});

// OP #709: the agent must never switch the display off itself.
import { readFileSync as readSrc } from 'node:fs';
import test2 from 'node:test';
import assert2 from 'node:assert/strict';
test2('the agent never runs pmset displaysleepnow', () => {
  const src = readSrc(new URL('../openpocket-agent.mjs', import.meta.url), 'utf8');
  assert2.ok(!/^[^/\n]*displaysleepnow/m.test(src.split('\n').filter((l) => !l.trim().startsWith('//')).join('\n')));
});
