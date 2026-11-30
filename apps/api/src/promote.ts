import type { DeploymentState } from './vercelapi.js';
import { applyProdSchema, checkProdSchema, type ProdSchemaPorts } from './prodschema.js';

// "Promote to production" for apps on Vercel (OP T31, plan 3.1 step 14c, 5.6 `promote`, section 9).
// Production is the `production` branch. Promoting fast-forwards it to the commit proven on staging
// (never a force-push), then waits for Vercel's production deployment of that commit to be READY.
// The first call never moves anything: it says what ships and asks for the code. Everything outside
// is injected, so this is tested with mocks. Works with branch protection on or off (Q5): the
// fast-forward is done with OpenPocket's token either way, and the spoken code is what guards it.

export type Confirmed = { ok: true } | { ok: false; ask: true; line: string } | { ok: false; ask: false; message: string };

export interface PromotePorts {
  /** SHA `production` points at now (null: the branch does not exist yet). */
  productionSha(): Promise<string | null>;
  isAncestor(ancestor: string, head: string): Promise<boolean>;
  /** Moves `production` to `sha` with force: false. 'not_ff' = GitHub refused because it is not a fast-forward. */
  fastForward(sha: string): Promise<{ ok: true } | { ok: false; reason: 'not_ff' | 'error'; message?: string }>;
  /** The Vercel deployment of a commit (production target once the branch moved). */
  deployment(sha: string): Promise<{ state: DeploymentState; url: string } | undefined>;
  /** Checks the spoken code (bound to user, task, commit and hour by the caller's key); sends/says a new one without it. */
  confirm(key: string, code: string | undefined): Promise<Confirmed>;
  /** Present for apps with a Neon database (T32): a schema change is approved and applied to `main` before the move. */
  schema?: ProdSchemaPorts;
  sleep(ms: number): Promise<void>;
  now(): number;
}

export interface PromoteInput {
  projectId: number;
  taskId: number;
  userId: number | null;
  /** The commit proven on staging: what ships. */
  sha: string;
  /** Whether that commit was on staging and tested (READY there). */
  testedOnStaging: boolean;
  checks: 'passed' | 'running' | 'failed' | 'none';
  stagingUrl?: string | null;
  code?: string;
  force?: boolean;
  timeoutMs?: number;
  pollMs?: number;
}

export type PromoteResult =
  | { kind: 'ask'; note: string }
  | { kind: 'refused'; note: string }
  | { kind: 'busy'; note: string }
  | { kind: 'schema'; note: string }
  | { kind: 'already_live'; note: string }
  | { kind: 'live'; sha: string; url: string; previous: string | null; note: string }
  | { kind: 'failed'; sha: string; note: string }
  | { kind: 'timeout'; sha: string; note: string };

/** Binds the code to user, task, commit and the hour. */
export const promoteKey = (i: Pick<PromoteInput, 'userId' | 'projectId' | 'taskId' | 'sha'>, now: number) =>
  `promote:${i.userId ?? 0}:${i.projectId}:${i.taskId}:${i.sha}:${Math.floor(now / 3_600_000)}`;

// One promote per project at a time. In memory: a second instance is stopped by the non-fast-forward check.
const held = new Set<number>();
export const promoteInProgress = (projectId: number) => held.has(projectId);

const short = (s: string) => s.slice(0, 8);

export async function promote(p: PromotePorts, i: PromoteInput): Promise<PromoteResult> {
  if (held.has(i.projectId)) return { kind: 'busy', note: 'Another promote to production is already running for this project. Nothing was changed; try again when it is live.' };
  held.add(i.projectId);
  try {
    if (i.checks === 'failed' && !i.force) return { kind: 'refused', note: 'The checks failed, so I did not promote it. Nothing was changed.' };
    if (i.checks === 'running' && !i.force) return { kind: 'refused', note: 'The checks are still running, so I did not promote it. Try again when they have passed.' };

    const current = await p.productionSha();
    if (current === i.sha) return { kind: 'already_live', note: `Production already runs ${short(i.sha)}. Nothing to do.` };

    // Refuse a non-fast-forward before asking for a code, so nobody approves something that cannot go.
    if (current && !(await p.isAncestor(current, i.sha))) {
      return { kind: 'refused', note: `Production has commits that ${short(i.sha)} does not contain, so it cannot be fast-forwarded. I did not force it. Put the latest main on staging again and promote that.` };
    }

    // A schema change holds the promote until it has its own approval (T32). Read only here.
    let schemaHash: string | null = null;
    if (p.schema) {
      const gate = await checkProdSchema(p.schema);
      if (gate.kind === 'needs_approval') return { kind: 'schema', note: gate.note };
      if (gate.kind === 'approved') schemaHash = gate.hash;
    }

    const key = promoteKey(i, p.now());
    const asked = await p.confirm(key, i.code);
    if (!asked.ok) {
      if (!asked.ask) return { kind: 'refused', note: asked.message };
      const tested = i.testedOnStaging ? `It was tested on staging${i.stagingUrl ? ` (${i.stagingUrl})` : ''}.` : 'It has NOT been tested on staging, so you could not have looked at it there.';
      const checks = i.checks === 'passed' ? 'All checks passed.' : i.checks === 'none' ? 'There are no checks.' : 'Checks are not all green, and you asked to go anyway.';
      return {
        kind: 'ask',
        note: `This goes live for real users: commit ${short(i.sha)}. ${tested} ${checks} Have you looked at it on staging and is everything fine? ${asked.line}`,
      };
    }

    // The code was right and is spent. Re-read production: it may have moved while we waited.
    const now = await p.productionSha();
    if (now !== current) return { kind: 'refused', note: 'Production changed while this was being approved, so nothing was promoted. Ask again.' };

    // The approved database change goes first, right before the move; its hash is re-checked inside.
    let schemaNote = '';
    if (p.schema && schemaHash) {
      let applied;
      try { applied = await applyProdSchema(p.schema, schemaHash); } catch { applied = { kind: 'refused' as const, note: 'The database change failed to apply.' }; }
      if (applied.kind === 'refused') return { kind: 'refused', note: `${applied.note} Production was not promoted.` };
      if (applied.kind === 'applied') schemaNote = ' The database change is applied.';
    }

    const ff = await p.fastForward(i.sha);
    if (!ff.ok) {
      return {
        kind: 'refused',
        note: (ff.reason === 'not_ff'
          ? 'GitHub refused because production is not behind this commit (it is not a fast-forward). I never force-push, so the code did not move.'
          : `GitHub refused the move${ff.message ? `: ${ff.message}` : ''}. The code did not move.`) + (schemaNote ? ' The approved database change was already applied.' : ' Nothing changed.'),
      };
    }

    const deadline = p.now() + (i.timeoutMs ?? 10 * 60_000);
    const rollback = current ? ` To roll back, promote the previous commit ${short(current)} again from Vercel (Deployments, Promote to Production).` : '';
    for (;;) {
      const d = await p.deployment(i.sha);
      if (d?.state === 'READY') return { kind: 'live', sha: i.sha, url: d.url, previous: current, note: `Live. Production runs ${short(i.sha)}.${schemaNote}${rollback}` };
      if (d && (d.state === 'ERROR' || d.state === 'CANCELED')) {
        return { kind: 'failed', sha: i.sha, note: `The production branch moved, but the production build ${d.state === 'ERROR' ? 'failed' : 'was cancelled'}, so it is not live.${rollback}` };
      }
      if (p.now() >= deadline) return { kind: 'timeout', sha: i.sha, note: 'Production branch moved; the production deployment is still building. Check again shortly.' };
      await p.sleep(i.pollMs ?? 5000);
    }
  } finally {
    held.delete(i.projectId);
  }
}
