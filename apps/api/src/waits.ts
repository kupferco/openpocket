// What a waiting task still waits for, in one place: the Tasks screen (List and Board), task_status and list_tasks
// all read this, so the wording never differs (OP #566). Pure.
import { isLive, isMerged, type Dep } from './deps.js';
import { idRef, refOf } from './taskref.js';

export interface WaitTarget { id: number; number: number; ref?: string | null; title: string; state: string; prodState?: string | null; stage: string }
export interface WaitItem { id: number; number: number; ref?: string | null; title: string; state: string }
export interface WaitsInfo {
  kind: 'deps' | 'deploy_after' | 'send_after';
  // Not yet live, closest to done first. Never a live task.
  items: WaitItem[];
  // Total not yet live (items may be cut to MAX_SHOWN).
  total: number;
  // The automatic reason (big rename running alone...), only while a task it names is not live.
  reason: string | null;
  // Every task still waited for only has to be merged (not live): "to be merged".
  merged?: boolean;
  // ...and the merge is into the feature's branch, not main (OP #801).
  intoFeature?: boolean;
}
export interface WaitSource {
  state: string;
  dependsOn?: Dep[];
  deployAfter?: number[] | null;
  sendAfter?: number[] | null;
  afterMerged?: boolean;
  afterInFeature?: boolean;
  waitReason?: string | null;
}

export const MAX_SHOWN = 2;
// Closest to done first: going live, then needs you, then running, then waiting.
const RANK: Record<string, number> = { 'Going live': 0, 'Queued to go live': 0, Staging: 1, Preview: 1, Review: 1, 'Needs you': 1, 'In progress': 2, Failed: 3, Paused: 3, Awaiting: 4, Backlog: 5 };
const rank = (s: string): number => RANK[s] ?? 3;

export function waitsOf(t: WaitSource, find: (id: number) => WaitTarget | null | undefined): WaitsInfo | null {
  if (t.state !== 'awaiting') return null;
  const kind: WaitsInfo['kind'] = t.deployAfter?.length ? 'deploy_after' : t.sendAfter?.length ? 'send_after' : 'deps';
  const ids = kind === 'deploy_after' ? t.deployAfter! : kind === 'send_after' ? t.sendAfter! : (t.dependsOn ?? []).map((d) => d.taskId);
  const open = [...new Set(ids)].flatMap((id) => {
    const b = find(id);
    if (b && isLive(b)) return [];
    // A wait for "merged" is over once the pull request is in main, live or not.
    const mergedOnly = kind === 'deps' ? (t.dependsOn ?? []).find((d) => d.taskId === id)?.criterion === 'after_merged' || (t.dependsOn ?? []).find((d) => d.taskId === id)?.criterion === 'after_in_feature' : !!t.afterMerged;
    if (b && mergedOnly && isMerged(b)) return [];
    return [{ id, number: b?.number ?? id, ref: b?.ref ?? null, title: b?.title ?? '', state: b?.stage ?? 'Awaiting', mergedOnly }];
  }).sort((a, b) => rank(a.state) - rank(b.state) || a.id - b.id);
  // The automatic reason names one task; drop it as soon as every task it names is live.
  const named = [...(t.waitReason ?? '').matchAll(/#(\d+)/g)].map((m) => Number(m[1]));
  const reason = t.waitReason && named.some((id) => { const b = find(id); return !b || !isLive(b); }) ? t.waitReason : null;
  const merged = open.length > 0 && open.every((i) => i.mergedOnly);
  const intoFeature = merged && (kind === 'deps' ? (t.dependsOn ?? []).every((d) => d.criterion === 'after_in_feature' || !open.some((i) => i.id === d.taskId)) : !!t.afterInFeature);
  const shownReason = reason ? reason.replace(/#(\d+)/g, (_m, n) => idRef(Number(n))) : null;
  return { kind, items: open.slice(0, MAX_SHOWN).map(({ mergedOnly: _m, ...i }) => i), total: open.length, reason: open.length ? shownReason : null, ...(merged ? { merged } : {}), ...(intoFeature ? { intoFeature } : {}) };
}

const one = (i: WaitItem): string => `${refOf({ id: i.id, ref: i.ref, title: i.title || 'task' })}${i.title ? ` ${i.title}` : ''}, ${i.state.toLowerCase()}`;
const list = (w: WaitsInfo): string => `${w.items.map(one).join('; ')}${w.total > w.items.length ? ` +${w.total - w.items.length} more` : ''}`;

// "Waits for #555 Features engine, going live" / "Approved, deploys after #535 Grok, awaiting"; null when nothing is left to wait for.
export function waitsLine(w: WaitsInfo | null): string | null {
  if (!w || !w.items.length) return null;
  return `${w.kind === 'deploy_after' ? 'Approved, deploys after' : w.kind === 'send_after' ? 'Follow-up waits for' : 'Waits for'} ${list(w)}${w.intoFeature ? ' to be merged into the feature' : w.merged ? ' to be merged' : ''}`;
}

interface WaitTask extends Omit<WaitTarget, "stage"> { dependsOn?: Dep[]; deployAfter?: { ids: number[]; criterion?: string } | null; sendAfter?: { ids: number[]; criterion?: string } | null; waitReason?: string | null; status: { stage: string } }

// The waiting tasks of a list with `waits` (the data) and `waitsLine` (the sentence) filled in; the same call for the screen and the chat tools.
export function attachWaits<T extends WaitTask>(tasks: T[], also: WaitTask[] = []): (T & { waits: WaitsInfo | null; waitsLine: string | null })[] {
  const byId = new Map<number, WaitTarget>();
  for (const t of [...also, ...tasks]) byId.set(t.id, { id: t.id, number: t.number, ref: (t as { ref?: string | null }).ref ?? null, title: t.title, state: t.state, prodState: t.prodState, stage: t.status.stage });
  return tasks.map((t) => {
    const waits = waitsOf({ state: t.state, dependsOn: t.dependsOn, deployAfter: t.deployAfter?.ids, sendAfter: t.sendAfter?.ids, afterMerged: (t.deployAfter ?? t.sendAfter)?.criterion === 'after_merged' || (t.deployAfter ?? t.sendAfter)?.criterion === 'after_in_feature', afterInFeature: (t.deployAfter ?? t.sendAfter)?.criterion === 'after_in_feature', waitReason: t.waitReason }, (id) => byId.get(id));
    return { ...t, waits, waitsLine: waitsLine(waits) };
  });
}
