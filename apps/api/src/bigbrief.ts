import { idRef } from './taskref.js';
// The brief for a big task or a milestone (#424): the plan's steps in build order, plus the protocol that makes each step a
// fresh feature session with one commit and a line in progress.md. Pure, same builder for every size.
import type { SizingItem } from './sizing.js';

export interface BigBriefInput {
  taskId: number; // the planning task
  planTitle: string;
  planPath: string | null;
  planText: string;
  title: string; // the big task's title
  steps: { n: number; item: SizingItem; brief: string }[]; // n is the 1-based position in the whole plan
  total: number; // steps in the whole plan
  maxMinutes: number;
}

export function bigBrief(b: BigBriefInput): string {
  const list = b.steps.map((s) => [`### Step ${s.n}: ${s.item.title}`, s.brief].join('\n')).join('\n\n');
  return [
    `# ${b.title}`,
    ``,
    `This is one task made of ${b.steps.length} step${b.steps.length === 1 ? '' : 's'} from the plan of OpenPocket task ${idRef(b.taskId)} (${b.planTitle}). Work through them in order, on this one branch.`,
    ``,
    `## How to work`,
    `- Do each step as its own feature, as if you opened a fresh conversation for it: finish it, run the checks (typecheck, tests, build), then commit with "OpenPocket #<this task>: step <n>: <title>".`,
    `- After each step append one line to \`${b.planPath ? b.planPath.replace(/[^/]*$/, '') : 'docs/plans/'}progress.md\` (step done, commit, what is next) and print \`OpenPocket-Step-Done: <n>/${b.total}\`.`,
    `- Never skip ahead. If a step cannot pass its checks, stop there and say which step and why.`,
    `- If your context is getting full, stop cleanly after a finished step; a fresh session will continue from progress.md and git log.`,
    `- Stop cleanly after a finished step when about ${Math.round(b.maxMinutes * 0.8)} minutes have passed.`,
    `- In the pull request description, give one short summary per step.`,
    ``,
    `## Steps`,
    list,
    ``,
    `## Plan`,
    `<plan path="${b.planPath ?? ''}">`,
    b.planText.slice(0, 30000),
    `</plan>`,
  ].join('\n');
}
