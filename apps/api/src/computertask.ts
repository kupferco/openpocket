import { idRef } from './taskref.js';
// "Do it on your computer" (#446, plan #418 section 4). The task sits in `awaiting_push` (Needs action, Do it) with a ready Claude Code
// prompt until the owner pushes the branch. Never reminded, never auto-cancelled. When the branch appears OpenPocket opens the PR itself
// and tracks it like any task. Pure helpers here; service.ts does the GitHub and database work.
import type { Dep } from './deps.js';
import { sizePlan, type SizingItem } from './sizing.js';

export interface ComputerPromptInput { taskId: number; title: string; branch: string; defaultBranch: string; planPath: string | null; steps: { n: number; title: string; brief: string }[] }

export function computerPrompt(p: ComputerPromptInput): string {
  const list = p.steps.map((s) => `${s.n}. ${s.title}\n${s.brief.split('\n').map((l) => `   ${l}`).join('\n')}`).join('\n\n');
  return [
    `Build these ${p.steps.length} steps of the plan${p.planPath ? ` \`${p.planPath}\`` : ''}, in order, on a new branch \`${p.branch}\` made from \`${p.defaultBranch}\`.`,
    `Work like this: finish one step at a time, run the checks (typecheck, tests, build), commit it with the subject "OpenPocket #${p.taskId}: step <n>: <title>", then start the next.`,
    `When all steps are done, push the branch with \`git push -u origin ${p.branch}\`. Do not open a pull request: OpenPocket does that when it sees the branch.`,
    ``,
    list,
  ].join('\n');
}

// The PR text: one short summary per step, taken from the commit subjects that name a step.
export function stepSummaries(subjects: string[], steps: { n: number; title: string }[]): string[] {
  return steps.map((s) => {
    const hit = subjects.find((x) => new RegExp(`step\\s*${s.n}\\b`, 'i').test(x));
    return `- Step ${s.n}: ${s.title}${hit ? ` (${hit.replace(/^OpenPocket #\d+:\s*/i, '').replace(/^step\s*\d+\s*:?\s*/i, '')})` : ''}`;
  });
}

export function computerPrBody(taskId: number, planTaskId: number | null, summaries: string[]): string {
  return [`Built on your computer and pushed. OpenPocket opened this pull request (task ${idRef(taskId)}${planTaskId ? `, from plan ${idRef(planTaskId)}` : ''}).`, ``, `## Steps`, ...summaries].join('\n');
}

// Tasks that waited for a replaced task "after ready" switch to "after live": the computer task has no run that makes it Ready first.
export function switchReplacedDeps(deps: Dep[], replacedIds: number[], computerId: number): { deps: Dep[]; changed: boolean } {
  let changed = false;
  const out = deps.map((d) => {
    if (!replacedIds.includes(d.taskId)) return d;
    changed = true;
    return { ...d, taskId: computerId, criterion: 'after_live' as const };
  });
  return { deps: out, changed };
}

// Whether the pushed branch is worth a PR: it has commits beyond the default branch.
export const hasPushedWork = (aheadBy: number | null | undefined): boolean => (aheadBy ?? 0) > 0;

export { sizePlan, type SizingItem };
