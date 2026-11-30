import type { TaskEvent } from './repos/events.js';

// Turns the steps a session reported into a few sentences that read well
// aloud. Built only when someone asks; nothing here pushes anything.

const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
const LOOK_TOOLS = new Set(['Read', 'Grep', 'Glob', 'LS']);
const TEST_CMD = /\b(npm|pnpm|yarn|npx)\s+(run\s+)?(test|typecheck|build|lint)\b|\b(vitest|jest|pytest|mocha|tsc|go test|cargo test|cargo check|eslint|playwright)\b/;
const GIT_CMD = /\bgit\s+(commit|push)\b/;

const isEdit = (e: TaskEvent) => e.kind === 'tool' && EDIT_TOOLS.has(e.tool);
const isBash = (e: TaskEvent) => e.kind === 'tool' && e.tool === 'Bash';
const isTest = (e: TaskEvent) => isBash(e) && TEST_CMD.test(e.description);
const isGit = (e: TaskEvent) => isBash(e) && GIT_CMD.test(e.description);

export type Phase = 'starting' | 'exploring' | 'editing' | 'running tests' | 'fixing failures' | 'committing' | 'wrapping up';

export function phaseOf(events: TaskEvent[]): Phase {
  const last = events[events.length - 1];
  if (!last) return 'starting';
  if (last.kind === 'stop') return 'wrapping up';
  const tools = events.filter((e) => e.kind === 'tool');
  if (!tools.length) return 'starting';
  const lastTool = tools[tools.length - 1]!;
  if (isGit(lastTool)) return 'committing';
  // A failed check, and nothing but edits or reading since: fixing it.
  const lastTest = [...tools].reverse().find(isTest);
  if (lastTest && !lastTest.success && tools.indexOf(lastTest) < tools.length - 1) return 'fixing failures';
  if (isTest(lastTool)) return lastTool.success ? 'running tests' : 'fixing failures';
  if (isEdit(lastTool)) return 'editing';
  if (!tools.some(isEdit)) return 'exploring';
  return 'editing';
}

const base = (p: string) => p.split('/').slice(-2).join('/');
const clip = (s: string, n: number) => {
  const one = s.replace(/\s+/g, ' ').trim();
  return one.length > n ? `${one.slice(0, n - 1)}…` : one;
};

export function sayStep(e: TaskEvent): string {
  if (e.kind === 'start') return 'the session started';
  if (e.kind === 'stop') return 'the session finished';
  const ok = e.success ? '' : ' (failed)';
  if (EDIT_TOOLS.has(e.tool)) return `edited ${base(e.description)}${ok}`;
  if (e.tool === 'Bash') return `${isTest(e) ? 'ran checks' : 'ran'} "${clip(e.description, 60)}"${ok}`;
  if (LOOK_TOOLS.has(e.tool)) return `looked at ${base(e.description) || e.tool}`;
  return `${e.tool}${e.description ? ` ${clip(e.description, 40)}` : ''}${ok}`;
}

function ago(iso: string, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000));
  if (s < 90) return `${s} seconds`;
  const m = Math.round(s / 60);
  return `${m} minutes`;
}

// `events` oldest first, the newest run of the task.
export function summarize(events: TaskEvent[], now = Date.now()): string | null {
  if (!events.length) return null;
  const last = events[events.length - 1]!;
  const phase = phaseOf(events);
  const files = new Set(events.filter(isEdit).map((e) => e.description));
  const commands = events.filter(isBash);
  const tests = events.filter(isTest);
  const passed = tests.filter((e) => e.success).length;
  const failed = tests.length - passed;

  const parts = [`Right now it's ${phase}.`];
  const counts = [`${files.size} ${files.size === 1 ? 'file' : 'files'} changed`, `${commands.length} ${commands.length === 1 ? 'command' : 'commands'} run`];
  if (tests.length) counts.push(`checks: ${passed} passed, ${failed} failed`);
  parts.push(`${counts.join(', ')}.`);

  // Notable: edits, commands, failures; reading is only noise.
  const notable = events.filter((e) => e.kind === 'tool' && !LOOK_TOOLS.has(e.tool)).slice(-4);
  if (notable.length) parts.push(`Latest: ${notable.map(sayStep).join('; ')}.`);

  const quiet = now - new Date(last.at).getTime();
  if (last.kind === 'stop') parts.push(`The session reported finishing ${ago(last.at, now)} ago.`);
  else if (quiet > 5 * 60_000) parts.push(`Nothing reported for ${ago(last.at, now)}, so it may be stuck or in a long step.`);
  else parts.push(`Last step ${ago(last.at, now)} ago.`);
  return parts.join(' ');
}

// For "detail": the raw recent steps, with output cut short.
export function rawLines(events: TaskEvent[], outputChars: number): string {
  return events
    .map((e) => {
      const t = new Date(e.at).toISOString().slice(11, 19);
      const head = `${t} ${e.kind === 'tool' ? e.tool : e.kind}${e.success ? '' : ' FAILED'} ${e.description}`.trim();
      const out = e.output ? `\n    ${e.output.slice(-outputChars).replace(/\n/g, '\n    ')}` : '';
      return head + out;
    })
    .join('\n');
}
