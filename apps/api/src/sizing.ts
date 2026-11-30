// Task sizing (#424): when a plan becomes tasks, weigh small tasks, milestones and one big task. Pure, no model call.
// Effort against the fixed per-task overhead (cold start, CI, waits, approvals) drives it, not task count alone.
// Settings (settings.ts, `sizing_*`, `review_strict`) set the numbers; this file holds the rules.
import { estimateEffort, type EffortEstimate } from './effort.js';

export type Size = 'chain' | 'milestones' | 'one_task';
export interface SizingItem { title: string; brief: string; after?: number | null }
export interface SizingSettings { reviewStrict: boolean; minChain: number; lowEffort: number; minLow: number; maxBigSteps: number; milestoneMin: number; milestoneMax: number }
export const DEFAULT_SIZING: SizingSettings = { reviewStrict: false, minChain: 3, lowEffort: 35, minLow: 3, maxBigSteps: 25, milestoneMin: 4, milestoneMax: 8 };

export function sizingFrom(s: Record<string, number | boolean | string>): SizingSettings {
  return {
    reviewStrict: s.review_strict === true, minChain: Number(s.sizing_min_chain), lowEffort: Number(s.sizing_low_effort), minLow: Number(s.sizing_min_low),
    maxBigSteps: Number(s.sizing_max_big_steps), milestoneMin: Number(s.sizing_milestone_min), milestoneMax: Number(s.sizing_milestone_max),
  };
}

export interface Milestone { title: string; steps: number[] } // 1-based item positions, in build order

export interface Sizing {
  /** Whether the plan gets the offer at all; otherwise it is created as small tasks without asking. */
  offer: boolean;
  recommended: Size;
  reasons: string[];
  longestChain: number;
  lowEffortInChain: number;
  sharedFiles: string[];
  efforts: EffortEstimate[];
  milestones: Milestone[];
}

const DB = /\b(schema\.sql|migration|migrations|atlas|alter table|database change)\b/i;
const WORKFLOW = /(\.github\/|openpocket\.yml|deploy\.ya?ml|dockerfile|workflow file)/i;

// Chains: item i waits for item `after`. Returns the connected components (item indexes, ascending) and the longest path.
export function chains(items: SizingItem[]): { components: number[][]; longest: number } {
  const parent = items.map((_, i) => i);
  const find = (x: number): number => (parent[x] === x ? x : (parent[x] = find(parent[x]!)));
  const depth: number[] = [];
  items.forEach((it, i) => {
    const a = it.after != null && it.after >= 1 && it.after <= i ? it.after - 1 : null;
    depth[i] = a === null ? 1 : depth[a]! + 1;
    if (a !== null) parent[find(i)] = find(a);
  });
  const by = new Map<number, number[]>();
  items.forEach((_, i) => by.set(find(i), [...(by.get(find(i)) ?? []), i]));
  return { components: [...by.values()], longest: Math.max(0, ...depth) };
}

// Files named by two or more items of the chain.
function sharedFiles(efforts: EffortEstimate[], members: number[]): string[] {
  const count = new Map<string, number>();
  for (const i of members) for (const f of efforts[i]!.files) count.set(f, (count.get(f) ?? 0) + 1);
  return [...count].filter(([, n]) => n >= 2).map(([f]) => f);
}

// Split a component into milestones of milestoneMin..milestoneMax steps, cutting where the fewest files are shared across the cut.
export function groupMilestones(members: number[], efforts: EffortEstimate[], min: number, max: number, titles: string[]): Milestone[] {
  const out: Milestone[] = [];
  let rest = members.slice();
  while (rest.length > max) {
    let best = min; let bestCost = Infinity;
    for (let cut = min; cut <= Math.min(max, rest.length - min); cut++) {
      const left = new Set(rest.slice(0, cut).flatMap((i) => efforts[i]!.files));
      const cost = rest.slice(cut).reduce((n, i) => n + efforts[i]!.files.filter((f) => left.has(f)).length, 0);
      if (cost < bestCost) { bestCost = cost; best = cut; }
    }
    out.push({ title: '', steps: rest.slice(0, best).map((i) => i + 1) });
    rest = rest.slice(best);
  }
  if (rest.length) {
    if (out.length && rest.length < min) out[out.length - 1]!.steps.push(...rest.map((i) => i + 1));
    else out.push({ title: '', steps: rest.map((i) => i + 1) });
  }
  return out.map((m, k) => ({ title: `Milestone ${k + 1}: ${titles[m.steps[0]! - 1] ?? ''}${m.steps.length > 1 ? ` to ${titles[m.steps[m.steps.length - 1]! - 1] ?? ''}` : ''}`, steps: m.steps }));
}

export function sizePlan(items: SizingItem[], s: SizingSettings = DEFAULT_SIZING): Sizing {
  const efforts = items.map((it) => estimateEffort(it));
  const { components, longest } = chains(items);
  const main = components.slice().sort((a, b) => b.length - a.length)[0] ?? [];
  const low = main.filter((i) => efforts[i]!.score <= s.lowEffort).length;
  const shared = sharedFiles(efforts, main);
  const titles = items.map((i) => i.title);
  const reasons: string[] = [];
  const base: Sizing = { offer: false, recommended: 'chain', reasons, longestChain: longest, lowEffortInChain: low, sharedFiles: shared, efforts, milestones: [] };
  // Several small tasks that must run one after another each pay the fixed overhead again: that is the trigger. Shared files only strengthen it.
  if (longest < s.minChain || low < s.minLow) return base;
  base.offer = true;
  reasons.push(`${main.length} tasks run one after another and ${low} of them are small`);
  if (shared.length) reasons.push(`${shared.length} file${shared.length === 1 ? ' is' : 's are'} named by more than one step (${shared.slice(0, 3).map((f) => `\`${f}\``).join(', ')})`);
  const dbItem = items.some((i) => DB.test(`${i.title}\n${i.brief}`));
  const wfItem = items.some((i) => WORKFLOW.test(`${i.title}\n${i.brief}`));
  const clusters = components.filter((c) => c.length >= s.minLow).length;
  const longPlan = main.length >= s.milestoneMax * 1.5 || clusters > 1;
  base.milestones = components.flatMap((c) => (c.length >= 2 ? groupMilestones(c, efforts, s.milestoneMin, s.milestoneMax, titles) : [{ title: titles[c[0]!]!, steps: [c[0]! + 1] }]));
  let rec: Size = s.reviewStrict ? (main.length >= s.milestoneMax && shared.length ? 'milestones' : 'chain') : longPlan ? 'milestones' : 'one_task';
  if (s.reviewStrict) reasons.push('your review style is strict');
  else reasons.push('your review style is convenient');
  if (dbItem && wfItem) { reasons.push('it has a database change and a workflow change, which must run and be approved alone'); if (rec === 'one_task') rec = 'milestones'; if (base.milestones.length < 2) rec = 'chain'; }
  if (items.length > s.maxBigSteps && rec === 'one_task') { reasons.push(`it has more than ${s.maxBigSteps} steps`); rec = 'milestones'; }
  base.recommended = rec;
  return base;
}

const SIZE_NAME: Record<Size, string> = { one_task: 'one big task', milestones: 'milestones', chain: 'small tasks, step by step' };
export const sizeName = (s: Size): string => SIZE_NAME[s];

// What a voice assistant can ask. First sentence reads well aloud; both ways are described, neither is wrong.
export function offerText(z: Sizing, n: number): string {
  const ms = z.milestones.length;
  return [
    `This plan has ${n} steps, many of them small and one after another. I recommend ${SIZE_NAME[z.recommended]}: ${z.reasons.join('; ')}.`,
    `One big task (mode one_task) is faster and cheaper: one agent works feature by feature, one pull request, but you review it at the end.`,
    `Milestones (mode milestones${ms ? `, ${ms} groups` : ''}) split it into a few big tasks that each go live on their own.`,
    `Small tasks (mode chain) are slower, but you see and approve every step before the next one, so you keep more control and stay closer to the code.`,
    `Or do it on your computer (mode computer): you get a ready Claude Code prompt, push the branch, and OpenPocket opens the pull request and tracks it. It uses no OpenPocket run minutes.`,
    `Which do you want? Answering "yes" means ${SIZE_NAME[z.recommended]}.`,
  ].join(' ');
}
