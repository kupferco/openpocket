import { MANUAL_MARKERS } from './legacy.js';
// Why a task failed, in plain words: the failing step, the key error line and
// a category that decides what to do next. Pure helpers; service.ts stores the
// result on the task so the web app, list_tasks and task_status agree.

export type FailureCategory = 'code' | 'owner' | 'conflict' | 'infra' | 'unknown';

export interface Failure {
  category: FailureCategory;
  // The step that failed ("Evidence storage"); '' when unknown.
  step: string;
  // The key error line from the failed log.
  error: string;
  runUrl: string;
  // Where it was seen: a preview deploy, checks, a staging/prod deploy or the coding run.
  kind: 'preview' | 'checks' | 'deploy' | 'run' | 'conflict';
  // Step and error with numbers, ids and times removed: equal for "the same failure".
  sig: string;
  // Same step and error as the failure before it, after a follow-up that changed nothing.
  repeat: boolean;
  // A follow-up round ended without changing anything since this failure.
  noChange: boolean;
  at: string;
  // A newer run has started since; read its log again if it fails too.
  stale?: boolean;
  // The same thing in one plain sentence ("Timed out after 15 minutes at 'Install Playwright'").
  reason?: string;
  // Probably a GitHub or network hiccup: re-running the failed jobs is likelier to help than sending it back.
  rerun?: boolean;
  // "Find out what failed" read the run again. Even when the cause is still unknown, send back is then offered.
  diagnosed?: boolean;
  // What actually failed, in plain words, as the investigation run found it (#527 follow-up). Wins over the log line.
  cause?: string;
  // An investigate-only agent run is reading the run for this failure: the state to return to when it ends.
  investigating?: { from: string; at: string } | null;
}

// A line that names what failed (a test, a browser check, a compiler or runtime error), not just where it stopped.
export const SPECIFIC_ERROR = /waiting for (?:locator|selector|getBy)|resolved to hidden|timeout \d+ ?ms exceeded|\b(?:locator|page|expect)\b[.(]|^FAIL(?:ED)?\b|assert|expected .* (?:to|but)|\bTS\d{4}\b|syntaxerror|typeerror|referenceerror|cannot find module|not ok \d/i;

const clipCause = (s: string, n = 200) => (s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s);
const sentence = (s: string) => s.trim().replace(/([^.!?…])$/, '$1.');

// The real cause in plain words, or null when only the step is known (#527 follow-up, rule 1). "Tests failed at
// 'Coding run'" is where it stopped, not what failed: null. A failing test, assertion, browser check or compiler
// error from the log is a cause; so is a merge conflict, and whatever the investigation run reported.
export function knownCause(f: Pick<Failure, 'category' | 'error' | 'step' | 'cause'> | null | undefined): string | null {
  if (!f) return null;
  if (f.cause?.trim()) return sentence(clipCause(f.cause.trim()));
  if (f.category === 'conflict') return 'The branch has merge conflicts with main.';
  const e = (f.error ?? '').replace(/^>>\s*/, '').trim();
  if (!e || !SPECIFIC_ERROR.test(e)) return null;
  const pw = /waiting for ((?:locator|getBy\w+)\(.*?\)|selector \S+)(?: to be (\w+))?/i.exec(e);
  if (pw) return `A browser check waited for ${pw[1]}${pw[2] ? ` to be ${pw[2]}` : ''}${/resolved to hidden/i.test(e) ? ', but it stayed hidden' : ''}.`;
  const ts = /(?:^|\s)([\w./-]+\.[cm]?[jt]sx?)(?:\(\d+,\d+\)|:\d+:\d+)?:?\s*error (TS\d{4}): (.+)/i.exec(e);
  if (ts) return sentence(clipCause(`Type error in ${ts[1]}: ${ts[3]}`));
  const tsBare = /error (TS\d{4}): (.+)/i.exec(e);
  if (tsBare) return sentence(clipCause(`Type error: ${tsBare[2]}`));
  // The recap line of scripts/test-reporter.mjs: "FAIL <file> > <test name>: <message> (<file>:<line>)".
  const rep = /^FAIL (\S+\.test\.[cm]?[jt]sx?) > (.+?)(?:: (.*?))?(?: \(\S+:\d+\))?$/.exec(e);
  if (rep) return sentence(clipCause(`The test "${rep[2]}" in ${rep[1]} failed${rep[3] ? `: ${rep[3]}` : ''}`));
  const test = /^(?:FAIL(?:ED)?:?|not ok \d+\s*-?)\s*(.+)$/i.exec(e);
  if (test) return sentence(clipCause(`The test "${test[1]!.trim()}" failed`));
  const assertion = /assert\w*(?:ion)?(?:error)?\s*[:\[]?\s*(.+)/i.exec(e);
  if (assertion && /assert/i.test(e)) return sentence(clipCause(`A test assertion failed: ${assertion[1]!.replace(/^\[\w+\]\s*/, '')}`));
  const runtime = /(SyntaxError|TypeError|ReferenceError)[:\s]+(.+)/i.exec(e);
  if (runtime) return sentence(clipCause(`${runtime[1]}: ${runtime[2]}`));
  const mod = /cannot find module ['"]?([^'"\s]+)/i.exec(e);
  if (mod) return `A module could not be found: ${mod[1]}.`;
  return sentence(clipCause(e));
}

// The cause line an investigation run ends its answer with: "OpenPocket-Cause: <plain sentence>".
export function parseCause(answer: string | null | undefined): string | null {
  const lines = [...(answer ?? '').matchAll(/^\s*OpenPocket-Cause:\s*(.+)$/gim)].map((m) => m[1]!.trim()).filter(Boolean);
  return lines.at(-1) ?? null;
}

/** The plain cause when a cancelled duplicate run is all that failed and a run of the same commit passed. */
export const DUPLICATE_CANCELLED = 'A duplicate run was cancelled; the real checks passed';

export interface Explained { reason: string; rerun: boolean }

const minutes = (s: number) => `${Math.max(1, Math.round(s / 60))} minute${Math.round(s / 60) === 1 || s < 90 ? '' : 's'}`;

// A short, plain reason for the failing step, or null when nothing recognisable is in it.
export function explainFailure(i: { step?: string; error?: string; conclusion?: string | null; seconds?: number | null; hasManual?: boolean; conflicts?: boolean; cancelled?: boolean; siblingPassed?: boolean }): Explained | null {
  const step = (i.step ?? '').trim();
  const text = `${step}\n${i.error ?? ''}`;
  const at = step ? ` at '${step}'` : '';
  if (i.conflicts || CONFLICT.test(text)) return { reason: 'Merge conflict with main', rerun: false };
  // A browser (Playwright) check that waited for something on the page: the app's own code, not a hiccup.
  const pw = /waiting for ((?:locator|getBy\w+)\(.*?\)|selector \S+)(?: to be (\w+))?/i.exec(text);
  if (pw) {
    const hidden = /resolved to hidden/i.test(text) ? ', it was on the page but hidden' : '';
    return { reason: `A browser check timed out waiting for ${pw[1]}${pw[2] ? ` to be ${pw[2]}` : ''}${hidden}${at}`, rerun: false };
  }
  if (i.conclusion === 'timed_out' || /exceeded the maximum execution time|timed out after|operation was canceled.*timeout/i.test(text)) {
    return { reason: `Timed out${i.seconds ? ` after ${minutes(i.seconds)}` : ''}${at}, probably temporary, re-run it`, rerun: true };
  }
  if (/\bapt(-get)?\b[^\n]*(exit code|exited with|returned) (?:code )?100|E: Failed to fetch|E: Unable to (?:fetch|locate)|Temporary failure resolving|archive\.ubuntu\.com/i.test(text) || /exit code 100\b/i.test(text)) {
    return { reason: `GitHub runner couldn't download Ubuntu packages (apt exit code 100), probably temporary, re-run it`, rerun: true };
  }
  if (/econnreset|etimedout|socket hang up|rate limit|\b50[234]\b|service unavailable|runner (?:has )?(?:received a shutdown|lost)|lost communication with the server|no space left|could not resolve host|network/i.test(text)) {
    return { reason: `GitHub or the network had a hiccup${at}, probably temporary, re-run it`, rerun: true };
  }
  if (i.cancelled && i.siblingPassed) return { reason: DUPLICATE_CANCELLED, rerun: false };
  if (i.cancelled) return { reason: `The run was cancelled${at}`, rerun: true };
  if (/waiting for (?:a )?database change|database change needs approval/i.test(text)) return { reason: 'Database change needs approval', rerun: false };
  if (/rejected|failed to push|non-fast-forward/i.test(text) && /\bgit\b|push|remote:|\bref\b/i.test(text)) {
    const code = /exit code (\d+)/i.exec(text)?.[1];
    return { reason: `Git push rejected${code ? ` (exit code ${code})` : ''}${at}`, rerun: false };
  }
  const gitExit = /\bgit\b[^\n]*exit(?:ed with)? (?:status |code )?(\d+)|fatal: [^\n]*\n?[^\n]*exit code (\d+)/i.exec(text);
  if (gitExit && !i.hasManual) return { reason: `Git failed (exit code ${gitExit[1] ?? gitExit[2]})${at}`, rerun: false };
  const tool = /\b(?:npm|pnpm|yarn)(?: run)? (test|build|lint|typecheck)\b/i.exec(text)?.[1]
    ?? (/\bnpm err!?.*\b(test|build|lint|typecheck)\b/i.exec(text)?.[1]);
  if (tool && !OWNER.test(text)) return { reason: `${tool === 'typecheck' ? 'Type check' : `npm ${tool.toLowerCase()}`} failed${at}`, rerun: false };
  if (/\b(?:tests? failed|failing tests?|\d+ failing)\b/i.test(text)) return { reason: `Tests failed${at}`, rerun: false };
  const summary = /([\w:.-]+) failed \((\d+)\)/i.exec(text);
  if (summary) return { reason: `${summary[1]} found ${summary[2]} problem${summary[2] === '1' ? '' : 's'}${at}`, rerun: false };
  if (/build failed|failed to compile|docker build/i.test(text)) return { reason: `The build failed${at}`, rerun: false };
  if (i.hasManual || OWNER.test(text)) {
    return /permission[s]? denied|forbidden|\b403\b|iam\b|unauthori[sz]ed|\b401\b/i.test(text)
      ? { reason: `Permission denied for the deploy account${at}`, rerun: false }
      : { reason: `Needs an owner action${at}`, rerun: false };
  }
  const code = /exit code ([1-9]\d*)/i.exec(text)?.[1];
  if (step && code) return { reason: `'${step}' failed (exit code ${code})`, rerun: false };
  return null;
}

export const CATEGORY_LABEL: Record<FailureCategory, string> = {
  code: 'Code bug',
  owner: 'Owner action needed',
  conflict: 'Merge conflict',
  infra: 'Infrastructure or cancelled',
  unknown: 'Unknown',
};

export const CATEGORY_NEXT: Record<FailureCategory, string> = {
  code: 'send it back to fix, the error is in the brief',
  owner: 'fix it on the computer, then tap Done',
  conflict: 'send it back to fix, OpenPocket updates the branch from main',
  infra: 'check the run, then re-run it',
  unknown: 'find out what failed first (read the run), then take the step that fits; do not send it back yet',
};

const OWNER = new RegExp(`permission[s]? denied|\\bdenied\\b|forbidden|\\b403\\b|unauthori[sz]ed|\\b401\\b|iam\\b|storage\\.buckets|\\.get access|lacks? |does not have (?:permission|access)|missing (?:secret|role|permission|resource)|secret .*(?:not set|not found|missing)|(?:bucket|service account|resource|secret) .*(?:not found|does not exist)|billing|quota|requires? (?:owner|admin)|${MANUAL_MARKERS.join('|')}`, 'i');
const CONFLICT = /merge conflict|conflicts? with|CONFLICT \(/i;
// Lines that name a failing test or browser check: the task's code, even when they say "timeout".
const TEST_FAIL = /waiting for (?:locator|selector|getBy)|resolved to hidden|\bfailed \(\d+\)|\bFAILED:|\btests? failed\b|\b\d+ failing\b|assertion/i;
const INFRA = /cancel+ed|timed? ?out|timeout|rate limit|runner|econnreset|etimedout|socket hang up|503|502|service unavailable|internal error|network|no space left|startup_failure/i;
const CODE = /typescript|ts\d{4}|syntaxerror|test(s)? failed|assertion|npm err|compil|lint|build failed|exit code 1\b|error:|failing/i;

export function classify(i: { step?: string; error?: string; hasManual?: boolean; conflicts?: boolean; cancelled?: boolean; conclusion?: string | null }): FailureCategory {
  if (i.hasManual) return 'owner';
  if (i.conflicts) return 'conflict';
  if (i.conclusion === 'timed_out') return 'infra';
  const text = `${i.step ?? ''}\n${i.error ?? ''}`;
  if (i.cancelled) return 'infra';
  if (OWNER.test(text)) return 'owner';
  if (CONFLICT.test(text)) return 'conflict';
  if (TEST_FAIL.test(text) || SPECIFIC_ERROR.test(i.error ?? '')) return 'code';
  if (INFRA.test(text)) return 'infra';
  if (CODE.test(text)) return 'code';
  return 'unknown';
}

export const signature = (step: string, error: string): string =>
  `${step}|${error}`.toLowerCase().replace(/https?:\/\/\S+/g, '').replace(/\b[0-9a-f]{7,40}\b/g, '#').replace(/\d+/g, '#').replace(/\s+/g, ' ').trim().slice(0, 300);

// Colour codes out, and nothing that looks like echoed shell code ever becomes the error text.
const ANSI = /\u001b\[[0-9;?]*[ -\/]*[@-~]|\[\d{1,3}(?:;\d{1,3})*m/g;
const SHELL_LINE = /^(?:elif|if|then|else|fi|for|while|do|done|case|esac)\b|^\S+=\S*\s|\|\||&&|\[ ".*" = |^\s*(?:\$|#!)|;\s*then\b/;
export function plainError(raw: string | undefined): string {
  const text = (raw ?? '').replace(ANSI, '').trim();
  return SHELL_LINE.test(text) ? '' : text;
}

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

export function makeFailure(
  i: { step?: string; error?: string; runUrl?: string; kind: Failure['kind']; hasManual?: boolean; conflicts?: boolean; cancelled?: boolean; conclusion?: string | null; seconds?: number | null },
  prev: Failure | null,
  now = new Date().toISOString(),
): Failure {
  const step = (i.step ?? '').trim();
  const error = clip(plainError((i.error ?? '').replace(/^>>\s*/, '')), 240);
  const sig = signature(step, error);
  const runUrl = i.runUrl ?? '';
  // The same run read again is the same failure, not a repeat.
  if (prev && runUrl && prev.runUrl === runUrl && prev.sig === sig) return { ...prev, category: i.hasManual ? 'owner' : prev.category };
  const same = !!prev && prev.sig === sig && sig !== '|';
  const why = explainFailure({ ...i, step, error });
  const category = classify(i);
  return {
    category: why?.rerun && category !== 'owner' && category !== 'conflict' ? 'infra' : category,
    ...(why ? { reason: why.reason, rerun: why.rerun } : {}),
    step, error, runUrl, kind: i.kind, sig,
    repeat: same && (prev!.noChange || prev!.repeat), noChange: false, at: now,
  };
}

// One or two plain lines: "Failed at 'Evidence storage': permission denied …".
export function failureLine(f: Failure): string {
  if (f.reason) return f.repeat ? `Same failure again, sending it back won't help. ${f.reason}` : `${f.reason}${f.error && !f.rerun ? `: ${f.error}` : ''}`.replace(/(\S)$/, '$1.').replace(/\.\.$/, '.');
  const where = f.step ? `Failed at '${f.step}'` : 'Failed';
  const lead = `${CATEGORY_LABEL[f.category]}. ${where}${f.error ? `: ${f.error}` : ''}`;
  return f.repeat ? `Same failure again, sending it back won't help. ${lead}` : lead;
}

export function failureNext(f: Failure): string {
  if (f.rerun && !f.repeat) return 'use the rerun_failed_checks tool to re-run the failed jobs, it is probably temporary; no need to send it back';
  if (f.repeat) return 'fix it yourself or close the task, sending it back changes nothing';
  if (f.category === 'unknown' && f.diagnosed) return 'the run was read and did not say more; send it back with what you know, or re-run the failed checks';
  return CATEGORY_NEXT[f.category];
}

// For task_status / list_tasks: the line, the next step and the run link.
export function failureSpeech(f: Failure): string {
  return `${failureLine(f)} Next: ${failureNext(f)}.${f.runUrl ? ` Run: ${f.runUrl}` : ''}`;
}

// A section for a follow-up brief, so the coding session starts from the real error.
export function failureBrief(f: Failure | null): string {
  if (!f || f.category === 'owner') return '';
  return [
    '## What failed last time',
    '',
    `${CATEGORY_LABEL[f.category]}. ${f.step ? `Step: ${f.step}.` : ''}`,
    ...(knownCause(f) ? [`Cause: ${knownCause(f)}`] : []),
    ...(f.error ? ['Error:', '```', f.error, '```'] : []),
    ...(f.runUrl ? [`Run: ${f.runUrl}`] : []),
    'Start from this error: reproduce it, fix the cause, and say in the pull request what you changed.',
    '',
  ].join('\n');
}

// A failure read from a check or preview run is obsolete once the checks are green and the
// preview deploy has not failed or started again (a green re-run of the failed job). Deploy
// and coding-run failures have their own reports and are not cleared here.
export function failureResolved(t: {
  failure: Pick<Failure, 'kind'> | null;
  manual?: unknown;
  checks: string | null;
  previewDeploy?: string | null;
}): boolean {
  if (!t.failure || t.manual) return false;
  if (t.failure.kind === 'deploy' || t.failure.kind === 'run') return false;
  if (t.previewDeploy === 'failed' || t.previewDeploy === 'cancelled' || t.previewDeploy === 'running') return false;
  return t.checks === 'passed';
}
