/**
 * OP #806: one pure function maps a feature's Status text to the place where it is really happening, and one picks the
 * checks run of a pull request's head commit. The Features table and the feature page's "Open run" button both read them,
 * so the same click lands on the same GitHub run. No I/O, shared by API and web.
 */

export interface RunLike { name: string; path?: string; status: string; conclusion: string | null; url: string; createdAt: string }

/**
 * The run of the Deploy/checks workflow for one commit: the newest one that is not a cleanup (the run started when a pull request
 * closes, "Cleanup · title") and not skipped. Null when there is none yet; the caller then links the pull request's Checks tab.
 */
export function checksRunOf(runs: RunLike[]): RunLike | null {
  const real = runs.filter((r) => r.conclusion !== 'skipped' && !/cleanup/i.test(r.name) && !/cleanup/i.test(r.path ?? '') && (!r.path || /deploy/i.test(r.path)));
  return [...real].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))[0] ?? null;
}

/** The checks link: the checks run when there is one, else the pull request's Checks tab, else nothing. */
export const checksLinkOf = (runs: RunLike[], prUrl: string | null): string | null =>
  checksRunOf(runs)?.url ?? (prUrl ? `${prUrl.replace(/\/+$/, '')}/checks` : null);

/** What a status is about. `ref` names the task when the status is about one task. */
export type StatusTarget = { kind: 'checks' | 'coding' | 'deploy' | 'task' | 'none'; ref?: string };

export interface StatusTaskLinks { href: string; /** The run the task already links to: the live run log or the GitHub run. */ runUrl: string | null; prUrl: string | null }
export interface StatusLinkContext {
  /** The feature's checks link (`checksLinkOf` of its head commit). */ checksUrl: string | null;
  /** The production run of the feature's merge commit. */ deployUrl: string | null;
  tasks: Record<string, StatusTaskLinks | undefined>;
}

/**
 * Status to URL, for every row. Checks -> the checks run (a task's own run, else its PR's Checks tab; the feature's checks link
 * when the status is about the whole feature). Coding -> the task's live run. Deploying -> the production run. Anything else about a
 * task -> the task window. Null (plain text) when nothing is known.
 */
export function statusLink(target: StatusTarget | undefined, ctx: StatusLinkContext): string | null {
  if (!target || target.kind === 'none') return null;
  const t = target.ref ? ctx.tasks[target.ref] : undefined;
  switch (target.kind) {
    case 'deploy': return ctx.deployUrl;
    case 'checks':
      if (!target.ref) return ctx.checksUrl;
      return t ? t.runUrl || (t.prUrl ? `${t.prUrl.replace(/\/+$/, '')}/checks` : null) || t.href : null;
    case 'coding': return t ? t.runUrl || t.href : null;
    case 'task': return t?.href ?? null;
  }
}
