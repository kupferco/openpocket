import { idRef } from './taskref.js';
// Diagnosis tasks (plan #510): the session investigates and changes nothing. Pure rules: the brief text, the one folder it may write,
// the path check, and the reader for the findings document. No workflow, no UI here.
//
// Findings document, `docs/diagnoses/<task number>-<slug>/findings.md`:
//
//   ## Summary            two plain sentences
//   ## Timeline
//   ## Root cause         ends with a line `Confidence: confirmed | likely | guess`
//   ## Could not confirm
//   ## Suggested fixes    numbered, each `1. Title (size: small, risk: low, kind: preview): what`
//   ## Ruled out

import { scrubInstanceAddresses } from './docscrub.js';

export type Confidence = 'confirmed' | 'likely' | 'guess';
export const CONFIDENCES: Confidence[] = ['confirmed', 'likely', 'guess'];

export const DIAGNOSIS_ROOT = 'docs/diagnoses';
// The line the workflow reads from the brief to know a run is a diagnosis (a forged line only makes a run stricter).
export const DIAGNOSIS_MARKER = 'OpenPocket-Task-Type: diagnosis';

// One folder per diagnosis, `docs/diagnoses/<task number>-<slug>/`, so logs and images can sit beside the findings.
export const diagnosisFolderFor = (id: number, branch: string): string =>
  `${DIAGNOSIS_ROOT}/${id}-${branch.replace(/^feat\//, '').replace(/[^a-z0-9._-]+/gi, '-').replace(/^-+|-+$/g, '') || 'diagnosis'}`;
export const diagnosisPathFor = (id: number, branch: string): string => `${diagnosisFolderFor(id, branch)}/findings.md`;

const normalise = (p: string): string => p.trim().replace(/^\.\//, '').replace(/\\/g, '/');

/** True when a repo path is inside this task's findings folder (`docs/diagnoses/<id>-<slug>/`). No `..`, no absolute paths. */
export function diagnosisPathAllowed(id: number, path: string): boolean {
  const p = normalise(path);
  if (!p || p.startsWith('/') || p.split('/').some((s) => s === '..' || s === '.' || s === '')) return false;
  const m = /^docs\/diagnoses\/([^/]+)\/.+$/.exec(p);
  if (!m) return false;
  return new RegExp(`^${id}-[^/]+$`).test(m[1]!);
}

/** The files a diagnosis changed that it may not have: everything outside its own findings folder. Empty = fine. */
export function diagnosisPaths(id: number, changed: string[]): string[] {
  return changed.map(normalise).filter((p) => p && !diagnosisPathAllowed(id, p));
}

/** The one sentence the failed check says. */
export function diagnosisViolation(id: number, changed: string[]): string | null {
  const bad = diagnosisPaths(id, changed);
  if (!bad.length) return null;
  const shown = bad.slice(0, 10).join(', ') + (bad.length > 10 ? `, and ${bad.length - 10} more` : '');
  return `Diagnosis changed app files: ${shown}. A diagnosis may only write docs/diagnoses/${id}-<slug>/, so nothing was pushed.`;
}

// What the diagnosis session is told, added to the brief.
export function diagnosisRules(folder: string, header = ''): string {
  return [
    '',
    '---',
    DIAGNOSIS_MARKER,
    'This is a DIAGNOSIS task. Find out what is wrong and report it. Change nothing.',
    '- Read only. Never edit app code, config, workflows or data. Never deploy, merge, close or re-run anything. Do not fix the problem: list fixes as suggestions only.',
    '- Never write the address of an OpenPocket instance (a host name or a full link) in the findings; refer to tasks as `OP-12` or `/?task=OP-12`.',
    `- The only files you may write are in \`${folder}/\` (the findings, plus log excerpts or images beside them). Anything else fails the run and nothing is pushed.`,
    '- Read code, `git log`, GitHub runs (`gh run list`, `gh run view --log`) and logs. For logs use `scripts/diag-logs.sh` (GitHub runs, Google Cloud / Cloud Run, Vercel); it is read-only and needs no key file. Do not read live data; there is no database access.',
    '- If a log source is not set up, say so under "Could not confirm" instead of guessing. Say what you could not confirm and the one check that would settle it.',
    '- Redact secrets, tokens and personal data in everything you write.',
    `Write the findings as one markdown document at \`${folder}/findings.md\` and commit it. It has no preview; when merged it is kept on main for history.`,
    ...(header ? ['Start the document with exactly this header (task number, title, date, link), then the sections:', '', header] : []),
    'Use exactly these sections, in this order:',
    '',
    '## Summary',
    'Two plain sentences: what is wrong and how sure you are.',
    '## Timeline',
    'Dated events, each with its source (run link, log line, commit).',
    '## Root cause',
    'The cause and the evidence (file and line, log lines). End the section with a line: `Confidence: confirmed`, `Confidence: likely` or `Confidence: guess`.',
    '## Could not confirm',
    'What was missing and the one check that would settle it.',
    '## Suggested fixes',
    'A numbered list, one line each: `1. Title (size: small|medium|large, risk: low|medium|high, kind: preview|review|database|workflow): what to do`. Listed only, never implemented.',
    '## Ruled out',
    'What you checked and is fine, so nobody repeats it.',
    'Keep OpenPocket-Todo lines to what the owner must do, usually "Read the findings, then turn them into a fix task or close it".',
  ].join('\n');
}

// The header every findings document starts with: task number, title, date and the task's link (same shape as a plan's).
export function diagnosisHeader(task: { id: number; ref?: string | null; title: string }, link: string | null, date: string): string {
  return [`# Diagnosis: ${task.title}`, '', `- Task: ${task.ref || `#${task.id}`}`, `- Title: ${task.title}`, `- Date: ${date}`, ...(link ? [`- Link: ${scrubInstanceAddresses(link)}`] : []), ''].join('\n');
}

export interface SuggestedFix { n: number; title: string; size: string | null; risk: string | null; kind: string | null; text: string }
export interface Findings {
  summary: string;
  confidence: Confidence | null;
  fixes: SuggestedFix[];
  /** Sections the document should have and does not, in their fixed names. */
  missing: string[];
}

const SECTIONS = ['Summary', 'Timeline', 'Root cause', 'Could not confirm', 'Suggested fixes', 'Ruled out'];

function sections(text: string): Map<string, string> {
  const out = new Map<string, string>();
  let name: string | null = null;
  let buf: string[] = [];
  let fence = false;
  const flush = () => { if (name && !out.has(name)) out.set(name, buf.join('\n').trim()); };
  for (const l of text.split('\n')) {
    if (/^\s*(```|~~~)/.test(l)) fence = !fence;
    const h = !fence && /^##\s+(.*?)\s*#*\s*$/.exec(l);
    if (h && !/^###/.test(l)) {
      flush();
      const found = SECTIONS.find((s) => s.toLowerCase() === h[1]!.trim().toLowerCase());
      name = found ?? null;
      buf = [];
    } else if (name) buf.push(l);
  }
  flush();
  return out;
}

const CONF = /^\s*(?:[-*]\s+)?(?:\*\*)?Confidence(?:\*\*)?\s*:\s*(?:\*\*)?\s*(confirmed|likely|guess)\b/im;
const FIX = /^\s*(\d+)[.)]\s+(.*\S)\s*$/;
const ATTR = /\((?:[^()]*\b(?:size|risk|kind)\s*:[^()]*)\)/i;

// Reads the summary, the confidence and the suggested fixes. Never throws; a document that does not follow the format gives what it can.
export function parseFindings(text: string): Findings {
  const s = sections(text);
  const missing = SECTIONS.filter((n) => !s.has(n) || !s.get(n));
  const summary = (s.get('Summary') ?? '').replace(/\s*\n\s*/g, ' ').trim();
  const cm = CONF.exec(s.get('Root cause') ?? '');
  const confidence = cm ? (cm[1]!.toLowerCase() as Confidence) : null;
  const fixes: SuggestedFix[] = [];
  let cur: SuggestedFix | null = null;
  for (const l of (s.get('Suggested fixes') ?? '').split('\n')) {
    const m = FIX.exec(l);
    if (m) {
      const body = m[2]!;
      const attrs = ATTR.exec(body)?.[0] ?? '';
      const get = (k: string) => new RegExp(`\\b${k}\\s*:\\s*([A-Za-z-]+)`, 'i').exec(attrs)?.[1]?.toLowerCase() ?? null;
      const rest = body.replace(ATTR, '').replace(/\s{2,}/g, ' ');
      const [title, ...more] = rest.split(/\s*[:–—]\s+/);
      cur = { n: Number(m[1]), title: (title ?? rest).replace(/[\s*]+$/g, '').replace(/^\*+/, '').trim(), size: get('size'), risk: get('risk'), kind: get('kind'), text: more.join(': ').trim() };
      fixes.push(cur);
    } else if (cur && l.trim()) {
      cur.text = [cur.text, l.trim()].filter(Boolean).join(' ');
    }
  }
  return { summary, confidence, fixes, missing };
}

// Status text for a finished diagnosis (status key `diagnosis`, label "Findings ready").
export function diagnosisNext(confidence: Confidence | null, fixes: number): string {
  const sure = confidence === 'confirmed' ? 'sure' : confidence === 'likely' ? 'fairly sure' : confidence === 'guess' ? 'not sure' : null;
  const f = fixes ? `${fixes} suggested fix${fixes === 1 ? '' : 'es'}` : 'no suggested fixes';
  return `read the findings${sure ? ` (${sure}, ${f})` : ` (${f})`}, then turn them into a fix task, ask more, merge them or close`;
}

// The brief of a diagnosis: what the owner saw and since when go first, then the question itself.
export function diagnosisBrief(question: string, symptom?: string | null, since?: string | null): string {
  const s = symptom?.trim();
  const w = since?.trim();
  const head = [s ? `Symptom (what the owner saw): ${s}` : '', w ? `Since: ${w}` : ''].filter(Boolean);
  return head.length ? `${head.join('\n')}\n\n${question.trim()}` : question.trim();
}

export interface FixBriefInput { taskId: number; title: string; path: string | null; summary: string; confidence: Confidence | null; fixes: SuggestedFix[]; text: string }

// The brief of the change task made from a diagnosis: names the findings file, carries the root cause and the picked fixes.
export function fixTaskBrief(i: FixBriefInput): string {
  const rootCause = sections(i.text).get('Root cause') ?? '';
  return [
    `Fix what diagnosis ${idRef(i.taskId)} ("${i.title}") found.`,
    i.path ? `The findings are in \`${i.path}\` (on main once the diagnosis is merged, else on its branch).` : '',
    '',
    `Summary: ${i.summary || 'see the findings'}`,
    ...(rootCause ? ['', 'Root cause, from the findings:', rootCause.slice(0, 4000)] : []),
    '',
    i.fixes.length ? 'Do these suggested fixes:' : 'The findings list no fixes: read them and make the smallest change that removes the root cause.',
    ...i.fixes.map((f) => `${f.n}. ${f.title}${f.text ? `: ${f.text}` : ''}${[f.size && `size ${f.size}`, f.risk && `risk ${f.risk}`, f.kind && `kind ${f.kind}`].filter(Boolean).length ? ` (${[f.size && `size ${f.size}`, f.risk && `risk ${f.risk}`, f.kind && `kind ${f.kind}`].filter(Boolean).join(', ')})` : ''}`),
    '',
    'Do not fix anything the findings did not ask for. Add a test that fails without the fix where one is possible.',
  ].filter((l, n, a) => l !== '' || a[n - 1] !== '').join('\n');
}

// What is said aloud when a diagnosis starts and when its findings are ready.
export const DIAGNOSIS_STARTED = "I'm looking into it. It will read and report, it won't change anything.";
export function diagnosisSpoken(number: number, i: { summary: string; confidence: Confidence | null; fixes: number }): string {
  const sure = i.confidence === 'confirmed' ? "I'm sure" : i.confidence === 'likely' ? "I'm fairly sure" : i.confidence === 'guess' ? "I'm not sure" : "I'm not sure how sure it is";
  const sum = i.summary.replace(/\s+/g, ' ').trim();
  const first = sum.split(/(?<=[.!?])\s+/)[0] ?? sum;
  return `Diagnosis ready for ${idRef(number)}: ${first ? `${first} ` : ''}${sure}. ${i.fixes ? "Say 'fix it' to turn it into a task." : 'It lists no fixes; ask for more or close it.'}`;
}
