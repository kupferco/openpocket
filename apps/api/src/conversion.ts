// One instance, converted in place from single to multi mode (OP #725, part 1 of plan #690). Pure rules only; the
// database work is in conversionstore.ts and the boot call in db.ts.
//
// The owner's data already hangs on user 1 and their org, so nothing is copied. The conversion writes the mode row and a
// `conversion` row in instance_settings, in one transaction. Until the owner signs in with GitHub (the claim) the
// conversion can be reverted; after it, the web password login is off for good and only the command line can reopen it.

export type ConversionState = 'converting' | 'claimed';

export interface ConversionRecord {
  state: ConversionState;
  startedAt: string;
  ownerLogin: string;
  // Set by the claim.
  claimedAt?: string;
  githubId?: number;
  // The command-line recovery (`convert-cli recover`): the web password login works until this time.
  recoveryUntil?: string;
}

export const CONVERSION_KEY = 'conversion';
export const RECOVERY_MINUTES = 30;

export function parseConversion(raw: unknown): ConversionRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  if (o.state !== 'converting' && o.state !== 'claimed') return null;
  return {
    state: o.state,
    startedAt: typeof o.startedAt === 'string' ? o.startedAt : '',
    ownerLogin: typeof o.ownerLogin === 'string' ? o.ownerLogin : '',
    ...(typeof o.claimedAt === 'string' ? { claimedAt: o.claimedAt } : {}),
    ...(typeof o.githubId === 'number' ? { githubId: o.githubId } : {}),
    ...(typeof o.recoveryUntil === 'string' ? { recoveryUntil: o.recoveryUntil } : {}),
  };
}

export interface UserRow { id: number; githubId: number | null }

export type ConversionPlan =
  | { action: 'none' }                       // not a conversion case: the normal mode check decides
  | { action: 'already'; record: ConversionRecord }
  | { action: 'convert' }
  | { action: 'refuse'; reason: string };

// What to do at boot. `recorded` is the mode row, `record` the conversion row.
export function planConversion(o: { mode: 'single' | 'multi'; recorded: 'single' | 'multi' | null; record: ConversionRecord | null; users: UserRow[]; ownerLogin: string | undefined }): ConversionPlan {
  if (o.mode !== 'multi' || o.recorded !== 'single') {
    if (o.mode === 'multi' && o.recorded === 'multi' && o.record) return { action: 'already', record: o.record };
    return { action: 'none' };
  }
  const login = (o.ownerLogin ?? '').trim();
  if (!login) return { action: 'refuse', reason: 'This database is a single instance. To convert it to multi mode set OWNER_GITHUB_LOGIN to your GitHub login: your first GitHub sign-in then takes over your account and all its data.' };
  if (!/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(login)) return { action: 'refuse', reason: `OWNER_GITHUB_LOGIN "${login}" is not a GitHub login.` };
  const others = o.users.filter((u) => u.id !== 1);
  if (others.length) return { action: 'refuse', reason: 'This single instance has more than one user, so it cannot be converted. Restore the backup or use a separate database.' };
  const one = o.users.find((u) => u.id === 1);
  if (!one) return { action: 'refuse', reason: 'This single instance has no owner row (user 1), so it cannot be converted.' };
  if (one.githubId !== null) return { action: 'refuse', reason: 'User 1 already has a GitHub account attached, which is not a plain single instance. Nothing was converted.' };
  return { action: 'convert' };
}

export interface GithubIdentity { id: number; login: string }

// The claim: the first sign-in that is the configured owner takes user 1. Anyone else gets a normal new user, never user 1.
// The numeric id is what is stored and compared afterwards; the login is only how the owner is first recognised, and
// `ownerId` (OWNER_GITHUB_ID, optional) pins it so a renamed or re-registered login cannot take over.
export function claimDecision(o: { record: ConversionRecord | null; user1GithubId: number | null; ownerLogin: string; ownerId?: number | null; gh: GithubIdentity; githubIdTakenBy: number | null }): boolean {
  if (!o.record || o.record.state !== 'converting') return false;
  if (o.user1GithubId !== null) return false;
  if (o.githubIdTakenBy !== null) return false; // that GitHub account is already somebody's user
  if (o.gh.login.trim().toLowerCase() !== o.ownerLogin.trim().toLowerCase()) return false;
  if (o.ownerId != null && o.ownerId !== o.gh.id) return false;
  return true;
}

// Web password login. Single mode: always. Converted instance: only before the claim, or during the command-line recovery
// window. After the claim everyone signs in with GitHub every time.
export function passwordLoginAllowed(mode: 'single' | 'multi', record: ConversionRecord | null, now = Date.now()): boolean {
  if (mode === 'single') return true;
  if (!record) return false; // multi from the start: never a shared password
  if (record.state === 'converting') return true;
  return Boolean(record.recoveryUntil && Date.parse(record.recoveryUntil) > now);
}

// Revert is possible only before the claim and while nobody else exists.
export function revertProblem(record: ConversionRecord | null, users: UserRow[]): string | null {
  if (!record) return 'This database has not been converted, so there is nothing to revert.';
  if (record.state === 'claimed') return 'The owner has already claimed the account with GitHub. After the claim the way back is the backup (restore it and lose what happened since).';
  if (users.some((u) => u.id !== 1)) return 'Other users exist, so this can no longer be reverted. Restore the backup.';
  return null;
}

export interface ConversionReport {
  mode: 'single' | 'multi';
  action: string;
  ownerLogin: string;
  counts: Record<string, number>;
  problems: string[];
  rolledBack: boolean;
}

export const COUNT_TABLES = ['users', 'orgs', 'workspaces', 'projects', 'tasks', 'task_rounds', 'runners', 'releases'] as const;

export function formatReport(r: ConversionReport): string {
  const lines = [`${r.rolledBack ? 'Dry run (rolled back, nothing changed)' : 'Done'}: ${r.action}`, `Owner GitHub login: ${r.ownerLogin || '(not set)'}`];
  for (const [k, v] of Object.entries(r.counts)) lines.push(`  ${k}: ${v}`);
  if (r.problems.length) lines.push('Problems:', ...r.problems.map((p) => `  - ${p}`));
  else lines.push('No problems found.');
  return lines.join('\n');
}
