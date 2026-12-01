// Planning tasks: the plan document is the single source of truth. Pure helpers
// to read its open questions and to write an answer back into the markdown.
//
// Format a planning session writes (see PLANNING_RULES):
//
//   ## Open questions
//   ### Q1. Which database should it use?
//   Context: optional lines of explanation.
//   Assumed: Postgres on Neon
//   Answer: _open_
//
// A question is answered when its "Answer:" line holds text other than a placeholder.

import { scrubInstanceAddresses } from './docscrub.js';

export type TaskType = 'change' | 'planning' | 'diagnosis';
export const TASK_TYPES: TaskType[] = ['change', 'planning', 'diagnosis'];

export interface PlanQuestion {
  id: string; // "Q1"
  text: string;
  context: string;
  assumed: string | null;
  kind: 'technical' | 'business' | null; // from the `Type:` line; unlabelled counts as business
  answer: string | null; // null = open
}

// Autopilot may only auto-answer questions labelled technical. Business or unlabelled ones always go to the owner, whatever the settings.
export const canAutoAnswer = (q: Pick<PlanQuestion, 'kind'>): boolean => q.kind === 'technical';

export interface PlanProgress { answered: number; total: number; done: boolean }

const OPEN = /^(_?open_?|_?tbd_?|_?unanswered_?|\?|-|n\/a|)$/i;
const SECTION = /^##\s+open questions\s*#*\s*$/i;
const QHEAD = /^###\s+(Q\d+)\s*[.:)\-–]?\s*(.*?)\s*#*\s*$/i;
const FIELD = /^\s*(?:[-*]\s+)?(?:\*\*)?(Assumed(?: default)?|Default|Answer|Context|Type)(?:\*\*)?\s*:\s*(?:\*\*)?\s*(.*?)\s*$/i;

// Where the plan lives by default, from the task's branch name.
// Each plan has its own folder, `docs/plans/<task number>-<slug>/plan.md`, so images can sit beside it.
export const planFolderFor = (id: number, branch: string): string => `docs/plans/${id}-${branch.replace(/^feat\//, '').replace(/[^a-z0-9._-]+/gi, '-').replace(/^-+|-+$/g, '') || 'plan'}`;
export const planPathFor = (id: number, branch: string): string => `${planFolderFor(id, branch)}/plan.md`;

// The header every plan starts with: task number, title, date and the task's link. The link is relative (`/?task=n`): a document never holds an instance address (docscrub.ts).
export function planHeader(task: { id: number; ref?: string | null; title: string }, link: string | null, date: string): string {
  return [`# Plan: ${task.title}`, '', `- Task: ${task.ref || `#${task.id}`}`, `- Title: ${task.title}`, `- Date: ${date}`, ...(link ? [`- Link: ${scrubInstanceAddresses(link)}`] : []), ''].join('\n');
}

interface Located { q: PlanQuestion; start: number; end: number; answerLine: number | null }

function locate(text: string): Located[] {
  const lines = text.split('\n');
  const out: Located[] = [];
  let inSection = false;
  let fence = false;
  let cur: Located | null = null;
  const close = (i: number) => { if (cur) { cur.end = i; out.push(cur); cur = null; } };
  lines.forEach((l, i) => {
    if (/^\s*(```|~~~)/.test(l)) fence = !fence;
    if (fence) return;
    if (/^##\s/.test(l) && !/^###/.test(l)) {
      close(i);
      inSection = SECTION.test(l);
      return;
    }
    if (!inSection) return;
    const h = QHEAD.exec(l);
    if (h) {
      close(i);
      cur = { q: { id: h[1]!.toUpperCase(), text: h[2]!, context: '', assumed: null, kind: null, answer: null }, start: i, end: i + 1, answerLine: null };
      return;
    }
    if (/^#{1,3}\s/.test(l)) return close(i);
    if (!cur) return;
    const f = FIELD.exec(l);
    if (f) {
      const key = f[1]!.toLowerCase();
      const v = f[2]!;
      if (key === 'answer') { cur.answerLine = i; cur.q.answer = OPEN.test(v) ? null : v; }
      else if (key === 'context') cur.q.context = [cur.q.context, v].filter(Boolean).join(' ');
      else if (key === 'type') cur.q.kind = /^technical/i.test(v) ? 'technical' : /^business/i.test(v) ? 'business' : null;
      else cur.q.assumed = OPEN.test(v) ? null : v;
    } else if (l.trim() && cur.answerLine === null) {
      cur.q.context = [cur.q.context, l.trim()].filter(Boolean).join(' ');
    }
  });
  close(lines.length);
  return out;
}

export function parseQuestions(text: string): PlanQuestion[] {
  return locate(text).map((x) => x.q);
}

export function planProgress(qs: PlanQuestion[]): PlanProgress {
  const answered = qs.filter((q) => q.answer !== null).length;
  return { answered, total: qs.length, done: qs.length > 0 && answered === qs.length };
}

// Writes the answer into the question's block. Returns the new document, or null when there is no such question.
export function applyAnswer(text: string, id: string, answer: string): string | null {
  const clean = answer.replace(/\s*\n\s*/g, ' ').trim();
  if (!clean) return null;
  const found = locate(text).find((x) => x.q.id === id.toUpperCase());
  if (!found) return null;
  const lines = text.split('\n');
  if (found.answerLine !== null) {
    lines[found.answerLine] = `Answer: ${clean}`;
  } else {
    // After the last non-blank line of the block.
    let at = found.end;
    while (at > found.start + 1 && !lines[at - 1]!.trim()) at--;
    lines.splice(at, 0, `Answer: ${clean}`);
  }
  return lines.join('\n');
}

// What the planning session is told, added to the brief of a planning task.
export function planningRules(path: string, header = ''): string {
  return [
    '',
    '---',
    'This is a PLANNING task. Do not change app code and do not build the feature.',
    'Before you write, read the other open plans: `docs/plans/*/plan.md` (older ones are `docs/plans/*.md`) on the default branch and on the branches of other open planning tasks',
    '(`git fetch origin`, then `git show origin/<branch>:docs/plans/<folder>/plan.md`). If your plan contradicts or overlaps one of them, do not diverge silently:',
    'raise it as an open question for the owner, naming the other plan.',
    `Write the plan as one markdown document at \`${path}\` and commit it. Its folder is the plan's own: put any images or attachments next to it, in that folder. It has no preview; when merged it is kept on main for history.`,
    ...(header ? ['Start the document with exactly this header (task number, title, date, link), then the plan:', '', header] : []),
    'Never write the address of an OpenPocket instance (a host name or a full link) in the document; refer to tasks as `OP-12` or `/?task=OP-12`.',
    'End the document with a section exactly like this, one block per question that only the owner can decide:',
    '',
    '## Open questions',
    '### Q1. The question, in one plain sentence?',
    'Context: why it matters, one or two lines.',
    'Assumed: the answer you would pick if not told otherwise.',
    'Type: technical (how to build it) or business (money, customers, priorities, wording, anything the owner decides).',
    'Answer: _open_',
    '',
    'Number them Q1, Q2, ... Give every question an Assumed line so it can be accepted in one tap.',
    'Also add a section `## Suggested tasks` listing the change tasks the plan splits into, in build order,',
    'one line each: `1. Title: what it does` (add `(after 1)` when it must wait for an earlier one).',
    'Never put a workflow or pipeline change (`.github/`, Dockerfile, deploy config) and a visual change (UI, pages, styles, 3D models) in one suggested task:',
    'they are asked about differently (Review and approve versus Preview). Split them into two tasks, the visual one `(after n)` the workflow one when it needs it.',
    'Keep OpenPocket-Todo lines to what the owner must do, usually "Answer the open questions".',
  ].join('\n');
}

export interface SuggestedTask { title: string; brief: string; after: number | null }

// The "Suggested tasks" list of a plan, for the split the owner can edit.
export function parseSuggestedTasks(text: string): SuggestedTask[] {
  const lines = text.split('\n');
  const i = lines.findIndex((l) => /^##\s+suggested tasks\s*#*\s*$/i.test(l));
  if (i < 0) return [];
  const out: SuggestedTask[] = [];
  for (const l of lines.slice(i + 1)) {
    if (/^##\s/.test(l) && !/^###/.test(l)) break;
    const m = /^\s*(?:\d+[.)]|[-*])\s+(.*?)\s*$/.exec(l);
    if (!m) continue;
    let body = m[1]!.replace(/\*\*/g, '');
    // "(after 1)", "(after #1, 2)" or "(after 1 and 2)", at the end or before the colon. One dependency is kept: the latest.
    let after: number | null = null;
    const a = /\s*\(\s*after\s+([#\d\s,and&]+?)\s*\)/i.exec(body);
    if (a) {
      const nums = (a[1]!.match(/\d+/g) ?? []).map(Number);
      if (nums.length) after = Math.max(...nums);
      body = (body.slice(0, a.index) + body.slice(a.index + a[0].length)).replace(/\s+:/, ':').trim();
    }
    const [title, ...rest] = body.split(/:\s+/);
    const t = title!.trim();
    if (!t) continue;
    out.push({ title: t.slice(0, 100), brief: rest.join(': ').trim() || t, after });
  }
  return splitMixedTasks(out);
}

// Plan #366 T4: a task never mixes a workflow change (pipeline, deploy config) with a visual one (UI, pages, styles, 3D).
// The two are asked about differently (Review and approve versus Preview), so a suggestion that mixes them becomes two:
// the workflow one first, the visual one after it. Other tasks that waited for the original wait for the last part.
const WORKFLOW_WORDS = /(\.github\/|\bworkflows?\b|\bdockerfile\b|\bci\b|\bpipelines?\b|deploy config|\bgithub actions\b)/i;
const VISUAL_WORDS = /(\bui\b|\bpages?\b|\bstyles?\b|\bcss\b|\bscreens?\b|\bbuttons?\b|\blayout\b|\bcards?\b|\bsite\b|\b3d\b|\bmodels?\b|\bcolou?rs?\b|\bvisual)/i;
export const mixesWorkflowAndVisual = (t: { title: string; brief: string }): boolean => {
  const text = `${t.title} ${t.brief}`;
  return WORKFLOW_WORDS.test(text) && VISUAL_WORDS.test(text);
};

export function splitMixedTasks(list: SuggestedTask[]): SuggestedTask[] {
  const out: SuggestedTask[] = [];
  // Original 1-based number -> number of its last part in the new list.
  const last = new Map<number, number>();
  list.forEach((t, i) => {
    const after = t.after != null ? (last.get(t.after) ?? t.after) : null;
    if (mixesWorkflowAndVisual(t)) {
      out.push({ title: `${t.title} (workflow part)`.slice(0, 100), brief: `${t.brief}\n\nDo only the workflow and pipeline part of this. Leave anything visual to the next task.`, after });
      const wf = out.length;
      out.push({ title: `${t.title} (visual part)`.slice(0, 100), brief: `${t.brief}\n\nDo only the visual part of this (UI, pages, styles, models). The workflow part is a separate task.`, after: wf });
    } else out.push({ ...t, after });
    last.set(i + 1, out.length);
  });
  return out;
}

const STOP = new Set('the a an and or of to in on for with is are be it this that as at by from not use uses using should will can into than then'.split(' '));
const words = (s: string): Set<string> => new Set((s.toLowerCase().match(/[a-z0-9]{3,}/g) ?? []).filter((w) => !STOP.has(w)));

// The answers a task depends on: every answer that differs from what the plan assumed (the split was written
// assuming the default, so these are exactly where it may be wrong) plus any answer sharing words with the task.
export function relevantAnswers(item: { title: string; brief: string }, questions: PlanQuestion[]): PlanQuestion[] {
  const own = words(`${item.title} ${item.brief}`);
  return questions.filter((q) => {
    if (q.answer === null) return false;
    if (q.assumed === null || q.answer.trim().toLowerCase() !== q.assumed.trim().toLowerCase()) return true;
    const qw = words(`${q.text} ${q.answer}`);
    return [...qw].some((w) => own.has(w));
  });
}

// The brief of a change task made from a plan: the owner's answers come first, quoted, and win over the
// suggested task text, which was written before they were given.
export function briefWithAnswers(brief: string, item: { title: string; brief: string }, questions: PlanQuestion[]): string {
  const rel = relevantAnswers(item, questions);
  if (!rel.length) return brief.trim();
  return [
    "The owner's answers to the plan's open questions. They were given AFTER the task description below was suggested.",
    'Where an answer contradicts the description, follow the answer, not the description.',
    '',
    ...rel.flatMap((q) => [`- ${q.id}. ${q.text}`, `  Answer: ${q.answer}${q.assumed && q.assumed.trim().toLowerCase() !== q.answer!.trim().toLowerCase() ? ` (not the assumed "${q.assumed}")` : ''}`]),
    '',
    'Task description (suggested before the answers):',
    brief.trim(),
  ].join('\n');
}

// A task made from a plan that waits for an earlier one does not repeat "(after N)" in its title.
export const spawnTitle = (title: string, after: number | null | undefined): string =>
  after ? title.replace(/\s*\(\s*after\s+[#\d\s,and&]+\)/gi, '').trim() : title.trim();

// What a task made from item `i` waits for: the earlier task it names, until live. Nothing means it starts at once.
export const spawnDeps = (after: number | null | undefined, ids: number[]): { task_id: number; criterion: 'after_live' }[] =>
  after && ids[after - 1] !== undefined ? [{ task_id: ids[after - 1]!, criterion: 'after_live' }] : [];
