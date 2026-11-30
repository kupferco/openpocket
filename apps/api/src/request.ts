import { NAME } from './legacy.js';
// Pure helpers for "what was asked for": the short description and splitting
// a stored plan back into the brief and its dated follow-ups.

const SUMMARY_MAX = 160;
const DESCRIPTION_MAX = 700;
// A follow-up this long is taken to change the scope of the task.
export const SCOPE_CHANGE_MIN = 120;

function plainSentences(text: string): string[] {
  const plain = text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/^#{1,6}\s.*$/gm, ' ')
    .replace(new RegExp(`^(?:${NAME}-Task|Project|Branch):.*$`, 'gm'), ' ')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[`*_>#]/g, '')
    .replace(/^\s*(?:[-+]|\d+[.)])\s+/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!plain) return [];
  return (plain.match(/[^.!?]+(?:[.!?]+(?=\s|$)|$)/g) ?? [plain]).map((x) => x.trim()).filter(Boolean);
}

function clip(text: string, max: number): string {
  return text.length > max ? text.slice(0, max - 1).replace(/\s+\S*$/, '') + '…' : text;
}

// One plain sentence from the brief: no markdown, no headings, no links.
// There is no API key to call a model with (coding runs on the subscription),
// so the summary and description are taken from the brief's own words.
export function summarizeBrief(brief: string): string {
  const first = plainSentences(brief).map((s) => s.replace(/^(?:Goal|Task)\s*:\s*/i, ''))[0];
  return first ? clip(first, SUMMARY_MAX) : '';
}

// A short paragraph (up to `limit` sentences, 3-5 wanted): what it is for,
// then what "done" means when the brief says so ("Done means ...").
export function describeBrief(brief: string, limit = 5): string {
  const all = plainSentences(brief).map((s) => s.replace(/^(?:Goal|Task)\s*:\s*/i, ''));
  if (all.length === 0) return '';
  const doneAt = all.findIndex((s) => /^done( means|:)/i.test(s));
  const done = doneAt > 0 ? all[doneAt]! : null;
  const room = limit - (done ? 1 : 0);
  const body = all.filter((_, i) => i !== doneAt).slice(0, room);
  return clip([...body, ...(done ? [done] : [])].join(' '), DESCRIPTION_MAX);
}

// The description after follow-ups: the brief's, plus the latest follow-up
// that reads as a change of scope (one sentence, labelled).
export function describeTask(brief: string, followups: string[]): string {
  const big = [...followups].reverse().find((t) => t.trim().length >= SCOPE_CHANGE_MIN);
  const change = big ? plainSentences(big)[0] : undefined;
  if (!change) return describeBrief(brief);
  return clip(`${describeBrief(brief, 4)} Later changed: ${change}`, DESCRIPTION_MAX);
}

const FOLLOW = /\n\n## Follow-up (\d{4}-\d\d-\d\d \d\d:\d\d)\n\n/;

// The stored plan is the brief followed by "## Follow-up <time>" sections.
export function splitPlan(plan: string): { brief: string; followups: { at: Date; text: string }[] } {
  const parts = plan.split(FOLLOW);
  const followups: { at: Date; text: string }[] = [];
  for (let i = 1; i < parts.length; i += 2) {
    followups.push({ at: new Date(parts[i]!.replace(' ', 'T') + ':00Z'), text: (parts[i + 1] ?? '').trim() });
  }
  return { brief: parts[0]!.trim(), followups };
}

export interface RequestView {
  summary: string | null;
  description?: string | null;
  brief: string | null;
  followups: { kind: string; text: string; status: string; createdAt: string; runUrl?: string | null }[];
}

const KIND: Record<string, string> = { followup: 'Follow-up', steer: 'Steer' };

// The brief and follow-ups as text for task_details (a voice assistant reads
// it and explains; it is not read out verbatim). Shows the same text the
// coding session received.
export function formatRequests(r: RequestView): string {
  const lines = [`What was asked for: ${r.summary ?? 'Brief not recorded.'}`, ...(r.description ? ['', `Description: ${r.description}`] : []), '', `Original brief:\n${r.brief?.trim() || 'Brief not recorded.'}`];
  if (r.followups.length) {
    lines.push('', 'Follow-ups, oldest first:');
    r.followups.forEach((f, i) =>
      lines.push(`${i + 1}. ${KIND[f.kind] ?? f.kind}, ${f.createdAt} (${f.status})${f.runUrl ? ` ${f.runUrl}` : ''}:\n${f.text}`),
    );
  }
  return lines.join('\n');
}
