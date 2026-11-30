// OP #637: the nightly (or per-deploy) full test run on main reports here when it fails. Pure text rules; the
// hook (`routes/hooks.ts` /nightly) turns the result into one `announce`, so the notification settings apply.
import { z } from 'zod';

export const nightlyBody = z.object({
  repo: z.string().regex(/^[\w.-]+\/[\w.-]+$/),
  outcome: z.enum(['passed', 'failed']),
  sha: z.string().max(60).default(''),
  runUrl: z.string().max(500).default(''),
  // Names of the failing tests, as the reporter printed them ("file > test name").
  failing: z.array(z.string().max(300)).max(200).default([]),
});
export type NightlyReport = z.infer<typeof nightlyBody>;

const SHOWN = 5;

/** One plain sentence for the push: what failed and how many tests. */
export function nightlySummary(r: Pick<NightlyReport, 'failing'>): string {
  const n = r.failing.length;
  if (n === 0) return 'The full test run on main failed.';
  return n === 1 ? 'The full test run on main failed: 1 test.' : `The full test run on main failed: ${n} tests.`;
}

/** The failing test names, the first few in full and a count for the rest. */
export function nightlyBodyText(r: Pick<NightlyReport, 'failing' | 'sha'>): string {
  const names = r.failing.slice(0, SHOWN).map((f) => `- ${f}`);
  const more = r.failing.length > SHOWN ? [`and ${r.failing.length - SHOWN} more`] : [];
  const lines = names.length ? [...names, ...more] : ['The log has no test names (the run may have failed before the tests).'];
  return `${nightlySummary(r)} It may be a change the selected tests did not cover.\n${lines.join('\n')}`;
}
