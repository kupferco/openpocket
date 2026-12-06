// The database side of the single -> multi conversion (OP #725). Everything takes a `Db` (one pg Client or pool client, or a
// test fake), so the same code runs at boot, in the dry-run command on a database copy, and in tests.
import { CONVERSION_KEY, COUNT_TABLES, RECOVERY_MINUTES, claimDecision, parseConversion, planConversion, revertProblem, type ConversionRecord, type ConversionReport, type GithubIdentity, type UserRow } from './conversion.js';

export interface Db { query<R = any>(sql: string, params?: unknown[]): Promise<{ rows: R[]; rowCount?: number | null }> }

async function readState(db: Db): Promise<{ recorded: 'single' | 'multi' | null; record: ConversionRecord | null; users: UserRow[] }> {
  const s = await db.query<{ key: string; value: unknown }>(`SELECT key, value FROM instance_settings WHERE key IN ('mode', '${CONVERSION_KEY}') FOR UPDATE`);
  const mode = s.rows.find((r) => r.key === 'mode')?.value;
  const rec = s.rows.find((r) => r.key === CONVERSION_KEY)?.value;
  const u = await db.query<{ id: string; github_id: string | null }>('SELECT id, github_id FROM users');
  return {
    recorded: mode === 'single' || mode === 'multi' ? mode : null,
    record: parseConversion(rec),
    users: u.rows.map((r) => ({ id: Number(r.id), githubId: r.github_id === null ? null : Number(r.github_id) })),
  };
}

async function counts(db: Db): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const t of COUNT_TABLES) {
    const r = await db.query<{ n: string }>(`SELECT count(*) AS n FROM ${t}`);
    out[t] = Number(r.rows[0]?.n ?? 0);
  }
  return out;
}

// Run inside the transaction after the mode is written: any problem rolls the whole conversion back.
export async function conversionProblems(db: Db): Promise<string[]> {
  const out: string[] = [];
  const u = await db.query<{ default_org_id: string | null }>('SELECT default_org_id FROM users WHERE id = 1');
  if (!u.rows[0]) return ['User 1 does not exist.'];
  const org = u.rows[0].default_org_id;
  if (!org) out.push('User 1 has no organisation.');
  else {
    const m = await db.query("SELECT 1 FROM org_members WHERE org_id = $1 AND user_id = 1 AND role = 'owner'", [org]);
    if (!m.rows.length) out.push('User 1 is not the owner of their organisation.');
  }
  for (const t of ['projects', 'tasks', 'task_rounds']) {
    const r = await db.query<{ n: string }>(`SELECT count(*) AS n FROM ${t} WHERE user_id IS DISTINCT FROM 1 OR org_id IS NULL`);
    if (Number(r.rows[0]?.n) > 0) out.push(`${t}: ${r.rows[0]!.n} rows are not owned by user 1 and their organisation.`);
  }
  return out;
}

async function inTx<T>(db: Db, fn: () => Promise<T>, rollback = false): Promise<T> {
  await db.query('BEGIN');
  try {
    const v = await fn();
    await db.query(rollback ? 'ROLLBACK' : 'COMMIT');
    return v;
  } catch (err) {
    await db.query('ROLLBACK').catch(() => null);
    throw err;
  }
}

export interface ConvertOptions { ownerLogin: string | undefined; dryRun?: boolean; now?: Date }

// Converts a single database to multi, once, in one transaction. Returns null when there is nothing to convert (already
// multi, or not a single database); throws the plain reason when it must not be converted. A dry run rolls everything back.
export async function convertToMulti(db: Db, o: ConvertOptions): Promise<ConversionReport | null> {
  const login = (o.ownerLogin ?? '').trim();
  let report: ConversionReport | null = null;
  await inTx(db, async () => {
    const st = await readState(db);
    const plan = planConversion({ mode: 'multi', recorded: st.recorded, record: st.record, users: st.users, ownerLogin: login });
    if (plan.action === 'refuse') throw new Error(plan.reason);
    if (plan.action !== 'convert') return;
    const rec: ConversionRecord = { state: 'converting', startedAt: (o.now ?? new Date()).toISOString(), ownerLogin: login };
    await db.query(`INSERT INTO instance_settings (key, value) VALUES ('mode', '"multi"'::jsonb) ON CONFLICT (key) DO UPDATE SET value = '"multi"'::jsonb, updated_at = now()`);
    await db.query(`INSERT INTO instance_settings (key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`, [CONVERSION_KEY, JSON.stringify(rec)]);
    // The owner is a normal user from here on; their GitHub login is shown until the claim fills in the rest.
    await db.query('UPDATE users SET login = $1 WHERE id = 1 AND github_id IS NULL', [login]);
    const problems = await conversionProblems(db);
    if (problems.length) throw new Error(`The conversion was rolled back, nothing changed:\n- ${problems.join('\n- ')}`);
    report = { mode: 'multi', action: 'converted single to multi', ownerLogin: login, counts: await counts(db), problems: [], rolledBack: Boolean(o.dryRun) };
  }, Boolean(o.dryRun));
  return report;
}

// Before the claim: the written, tested way back to single mode. Only the mode row, the conversion row and user 1's login change.
export async function revertConversion(db: Db): Promise<void> {
  await inTx(db, async () => {
    const st = await readState(db);
    const problem = revertProblem(st.record, st.users);
    if (problem) throw new Error(problem);
    await db.query(`UPDATE instance_settings SET value = '"single"'::jsonb, updated_at = now() WHERE key = 'mode'`);
    await db.query('DELETE FROM instance_settings WHERE key = $1', [CONVERSION_KEY]);
    await db.query(`UPDATE users SET login = 'owner' WHERE id = 1 AND github_id IS NULL`);
  });
}

export async function loadConversion(db: Db): Promise<ConversionRecord | null> {
  const r = await db.query<{ value: unknown }>('SELECT value FROM instance_settings WHERE key = $1', [CONVERSION_KEY]);
  return parseConversion(r.rows[0]?.value);
}

export interface Claimant extends GithubIdentity { name?: string | null; avatarUrl?: string | null; email?: string | null }

// The claim, inside the first sign-in. True when user 1 now belongs to this GitHub account.
export async function claimOwner(db: Db, o: { gh: Claimant; ownerLogin: string; ownerId?: number | null; now?: Date }): Promise<boolean> {
  if (!o.ownerLogin) return false;
  return inTx(db, async () => {
    const st = await readState(db);
    if (!st.record || st.record.state !== 'converting') return false;
    const taken = await db.query<{ id: string }>('SELECT id FROM users WHERE github_id = $1', [o.gh.id]);
    const ok = claimDecision({
      record: st.record, user1GithubId: st.users.find((u) => u.id === 1)?.githubId ?? null, ownerLogin: o.ownerLogin, ownerId: o.ownerId, gh: o.gh,
      githubIdTakenBy: taken.rows[0] ? Number(taken.rows[0].id) : null,
    });
    if (!ok) return false;
    const r = await db.query(
      `UPDATE users SET github_id = $1, login = $2, name = COALESCE($3, name), avatar_url = COALESCE($4, avatar_url), email = COALESCE($5, email), last_seen_at = now()
       WHERE id = 1 AND github_id IS NULL`,
      [o.gh.id, o.gh.login, o.gh.name ?? null, o.gh.avatarUrl ?? null, o.gh.email ?? null],
    );
    if (!r.rowCount) return false;
    const next: ConversionRecord = { ...st.record, state: 'claimed', claimedAt: (o.now ?? new Date()).toISOString(), githubId: o.gh.id };
    await db.query('UPDATE instance_settings SET value = $2::jsonb, updated_at = now() WHERE key = $1', [CONVERSION_KEY, JSON.stringify(next)]);
    return true;
  });
}

// Command-line emergency recovery: the web password login works again for RECOVERY_MINUTES.
export async function openRecovery(db: Db, now = new Date()): Promise<string> {
  const rec = await loadConversion(db);
  if (!rec) throw new Error('This database was not converted, so there is no password recovery to open.');
  const until = new Date(now.getTime() + RECOVERY_MINUTES * 60_000).toISOString();
  await db.query('UPDATE instance_settings SET value = $2::jsonb, updated_at = now() WHERE key = $1', [CONVERSION_KEY, JSON.stringify({ ...rec, recoveryUntil: until })]);
  return until;
}
