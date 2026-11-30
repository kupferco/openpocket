import type { DeploymentState } from './vercelapi.js';

// "Put it on staging" (OP T30, plan 3.1 steps 14a-14b and 5.6). Merges the PR into `main`, applies the
// database plan to the Neon `staging` branch (only that branch, only when the project has a database),
// waits for Vercel's deployment of the merge commit to be READY and reports the stable staging link.
// Everything outside is injected, so this is tested with mocks. It never touches production.

export const STAGING_BRANCH_NAME = 'staging';
export const NO_DB_FEATURE = 'This project has no database set up for staging, so no database change was applied.';

export interface StagingPlan { hash: string; lines: string[]; destructive: string[]; empty: boolean }

export interface StagingDb {
  /** The plan that would bring the Neon `staging` branch to the desired schema. */
  plan(): Promise<StagingPlan>;
  /** Applies the plan to `staging` only. 'changed' = the plan no longer has this hash, nothing applied. */
  apply(hash: string): Promise<'applied' | 'changed'>;
  /** Recreates the `staging` branch from the fake-data seed (T28). */
  reset(): Promise<void>;
}

export interface StagingPorts {
  /** Merges the PR into `main`. */
  merge(): Promise<{ ok: boolean; sha?: string; conflict?: boolean; message?: string }>;
  deployment(sha: string): Promise<{ state: DeploymentState; url: string } | undefined>;
  /** Absent for apps without a database (or while T28/T29 are not set up): the feature check. */
  db?: StagingDb;
  sleep(ms: number): Promise<void>;
  now(): number;
}

export type StagingResult =
  | { kind: 'on_staging'; sha: string; url: string; schema: 'none' | 'noop' | 'applied'; schemaLines: string[]; note: string }
  | { kind: 'needs_approval'; hash: string; lines: string[]; destructive: string[]; note: string }
  | { kind: 'refused'; note: string }
  | { kind: 'failed'; note: string; sha?: string }
  | { kind: 'timeout'; sha: string; note: string };

export interface StagingOpts {
  /** The stable staging link (`https://<app>-staging.vercel.app`). */
  stagingUrl: string;
  /** Plan hash the owner approved after hearing a destructive plan. */
  approvedHash?: string;
  timeoutMs?: number;
  pollMs?: number;
}

const words = (l: string[]) => l.join('; ');

export async function putOnStaging(p: StagingPorts, o: StagingOpts): Promise<StagingResult> {
  // 1. Plan first, before anything moves: a destructive plan needs its approval before the merge.
  let plan: StagingPlan | undefined;
  if (p.db) {
    plan = await p.db.plan();
    if (plan.destructive.length && o.approvedHash !== plan.hash) {
      return {
        kind: 'needs_approval', hash: plan.hash, lines: plan.lines, destructive: plan.destructive,
        note: `The database change loses data on staging: ${words(plan.destructive)}. Nothing was merged. Say yes and approve it to go ahead (plan ${plan.hash.slice(0, 8)}).`,
      };
    }
  }
  // 2. Merge into main.
  const m = await p.merge();
  if (!m.ok || !m.sha) {
    return m.conflict
      ? { kind: 'refused', note: 'It clashes with main, so I did not merge it. Send it back to fix the conflict.' }
      : { kind: 'failed', note: `GitHub refused the merge${m.message ? `: ${m.message}` : ''}.` };
  }
  // 3. Database: apply to the staging branch, the hash re-checked by `apply`.
  let schema: 'none' | 'noop' | 'applied' = 'none';
  let schemaLines: string[] = [];
  if (p.db && plan) {
    if (plan.empty) schema = 'noop';
    else {
      const r = await p.db.apply(plan.hash);
      if (r === 'changed') return { kind: 'failed', sha: m.sha, note: 'Merged into main, but the database plan changed after it was read, so I applied nothing to staging. Ask again to see the new plan.' };
      schema = 'applied';
      schemaLines = plan.lines;
    }
  }
  // 4. Wait for the Vercel deployment of the merge commit.
  const deadline = p.now() + (o.timeoutMs ?? 10 * 60_000);
  for (;;) {
    const d = await p.deployment(m.sha);
    if (d?.state === 'READY') {
      return { kind: 'on_staging', sha: m.sha, url: o.stagingUrl, schema, schemaLines, note: `On staging. ${o.stagingUrl}${schema === 'applied' ? ' The database change is applied.' : ''}` };
    }
    if (d && (d.state === 'ERROR' || d.state === 'CANCELED')) {
      return { kind: 'failed', sha: m.sha, note: `Merged into main, but the staging build ${d.state === 'ERROR' ? 'failed' : 'was cancelled'}.` };
    }
    if (p.now() >= deadline) return { kind: 'timeout', sha: m.sha, note: 'Merged into main; the staging deployment is still building. Check again shortly.' };
    await p.sleep(o.pollMs ?? 5000);
  }
}

/** "Reset staging data on request": request-only, recreates only the `staging` branch from the seed. */
export async function resetStagingData(p: Pick<StagingPorts, 'db'>, o: { requested: boolean; branch?: string }): Promise<{ ok: boolean; note: string }> {
  if (!o.requested) return { ok: false, note: 'Staging data is only reset when you ask for it. Nothing was changed.' };
  if ((o.branch ?? STAGING_BRANCH_NAME) !== STAGING_BRANCH_NAME) return { ok: false, note: 'Only the staging data can be reset; nothing was changed.' };
  if (!p.db) return { ok: false, note: NO_DB_FEATURE };
  await p.db.reset();
  return { ok: true, note: 'Staging data is reset to the fake seed data. Production was not touched.' };
}
