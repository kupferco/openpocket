// The coding session's final message for a run, kept per round and shown in
// task_details ("Final answer") and, short, in task_status.

export const FINAL_ANSWER_MAX = 8000;
const SHORT = 400;

export function cleanAnswer(s: string | null | undefined): string {
  const t = (s ?? '').trim();
  return t.length > FINAL_ANSWER_MAX ? t.slice(0, FINAL_ANSWER_MAX) + '\n…(cut at 8000 characters)' : t;
}

export function shortAnswer(s: string | null | undefined): string {
  const t = (s ?? '').trim().replace(/\s+/g, ' ');
  return t.length > SHORT ? t.slice(0, SHORT) + '…' : t;
}

const KIND: Record<string, string> = { start: 'first run', followup: 'follow-up', steer: 'steer' };

// "Final answer" blocks, one per work round that has one; empty when none was captured.
export function formatFinalAnswers(rounds: { n: number; kind: string; outcome: string; finalAnswer: string | null }[]): string {
  const withText = rounds.filter((r) => r.finalAnswer);
  if (withText.length === 0) {
    return rounds.length ? 'Final answer: none recorded for any run yet.' : '';
  }
  return withText.map((r) => `Final answer, round ${r.n} (${KIND[r.kind] ?? r.kind}, ${r.outcome}):\n${r.finalAnswer}`).join('\n\n');
}
