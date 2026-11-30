// Webhook health (#616, fix 6 of diagnosis #615). A project with merged tasks that are not live yet but no GitHub
// delivery recorded for a while has a dead or misconfigured webhook; say so before a task sticks. Pure rules.

export const SILENT_AFTER_MS = 10 * 60_000;

export interface HealthRow {
  projectId: number;
  project: string;
  repo: string;
  /** Merged tasks still waiting to be Live. */
  openMerged: number;
  /** The oldest of their merge stamps (ISO), or null. */
  oldestMergedAt: string | null;
  /** Newest event recorded for the repo (any type, any source), or null if none. */
  lastEventAt: string | null;
}

export interface HealthNote { projectId: number; project: string; text: string; silentMinutes: number | null }

const minutes = (ms: number) => Math.max(1, Math.round(ms / 60_000));

export function webhookNotes(rows: HealthRow[], now: number): HealthNote[] {
  const out: HealthNote[] = [];
  for (const r of rows) {
    if (r.openMerged <= 0 || !r.oldestMergedAt) continue;
    const mergedFor = now - Date.parse(r.oldestMergedAt);
    if (!(mergedFor >= SILENT_AFTER_MS)) continue;
    const last = r.lastEventAt ? Date.parse(r.lastEventAt) : null;
    if (last !== null && now - last < SILENT_AFTER_MS) continue;
    const what = `${r.openMerged} merged task${r.openMerged === 1 ? ' is' : 's are'} not live yet`;
    out.push({
      projectId: r.projectId, project: r.project, silentMinutes: last === null ? null : minutes(now - last),
      text: last === null
        ? `${r.project}: ${what} and no GitHub delivery has ever been recorded for ${r.repo}. Check the webhook of the GitHub App.`
        : `${r.project}: ${what} and no GitHub delivery was recorded for ${r.repo} in the last ${minutes(now - last)} minutes. Check the webhook of the GitHub App.`,
    });
  }
  return out;
}
