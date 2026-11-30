// The design kind: clickable mocks and UI designs reviewed in rounds. It is a change task (not a plan): the run
// returns a preview like any preview task. The task's working brief is ONE consolidated document, rewritten each
// round, so the next run reads one coherent brief and not a stack of comments. Older comments stay as history.
export const DESIGN_BRIEF_PATH = 'design-brief.md';

const RULES = [
  'This is a DESIGN task: build clickable mocks of the design on this branch so the owner can open the preview.',
  'It is not a plan: do not write a plan document and do not ask open questions. Make a decision, state it in the brief, and build it.',
  `Keep the current design brief in \`${DESIGN_BRIEF_PATH}\` at the repo root, as the single source of truth for this design:`,
  '"## Goal", "## Decisions" (one line each, what is decided now) and "## Not decided" (only if truly open).',
  'Never keep two decisions that contradict each other. Mocks use fake data only and are not meant for production.',
  'Commit the brief together with the mocks. Finish with the route of the mock as OpenPocket-Preview-Path.',
];

// Added to the first run's brief.
export function designRules(): string {
  return ['', '---', ...RULES].join('\n');
}

// The round after the first: one consolidated brief plus the new notes. The session merges the notes into the
// decisions, removes what they replace, rewrites the brief file and then updates the mocks.
export function designFollowUp(title: string, notes: string): string {
  return [
    `# Design review round: ${title}`,
    '',
    `Read \`${DESIGN_BRIEF_PATH}\` on this branch: it is the current design brief and the only brief for this task.`,
    '',
    '## New notes from the owner',
    '',
    notes,
    '',
    '## What to do',
    '',
    `1. Rewrite \`${DESIGN_BRIEF_PATH}\`: merge the new notes into the decisions, delete every decision they supersede, keep it short and free of contradictions.`,
    '2. Change the mocks to match the rewritten brief, nothing else.',
    '3. Commit both. In your final answer list, in one line each, what changed and which earlier decisions were replaced.',
    ...RULES.slice(2).map((r) => `- ${r}`),
  ].join('\n');
}

// The brief of a task that turns the design into real work: the consolidated brief is the input.
export function buildFromDesign(designTitle: string, briefText: string): string {
  return `Build this design for real. It comes from the design task "${designTitle}"; the mocks are on its branch for reference, the brief below is the decision record.\n\n${briefText.trim()}`;
}
