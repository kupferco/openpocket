// Releasing jobs a machine no longer runs (OP #532). When the owner's Mac or its agent restarts, the jobs it was running
// are gone on the machine, so OpenPocket must not keep showing them as running there. Three ways to notice, all here as
// pure rules (machines.ts and service.ts do the database side):
//   1. Restart: every heartbeat says which jobs the agent runs and how long the agent has been up. A job leased before the
//      agent started cannot be running in it: released at once.
//   2. Missing: a job leased to the machine that is not in 2 heartbeats in a row is released.
//   3. Silent: no heartbeat for SILENT_MS (asleep, off, offline) or a lease that ran out: released by the sweep.
// What happens to a released job is lostPlan: a stop that was waiting completes (Paused), a run that pushed nothing moves
// once to the next machine (or GitHub), otherwise the task is Stuck with "Run again".

// No heartbeat for this long and the machine's jobs are released (the agent beats every 15 s). Same minute as the wake wait.
export const SILENT_MS = 60_000;
// A job missing from this many heartbeats in a row is released.
export const MISSED_BEATS = 2;
// Stopping a task: a machine quiet this long (3 heartbeats) no longer counts as finishing the run.
export const STOP_QUIET_MS = 45_000;
// The agent's start is computed from its uptime; this much slack covers the heartbeat's time on the wire.
export const START_SLACK_MS = 5_000;

export type ReleaseWhy = 'restart' | 'missing' | 'silent' | 'lease';

export interface LeasedRow { id: number; leasedAt: number; missed: number }
export interface BeatJobs {
  // Job ids the agent says it runs; null for an agent too old to say (then nothing is judged).
  reported: number[] | null;
  // When the agent process started, on OpenPocket's clock (now - the uptime it reports); null when unknown.
  agentStartedAt: number | null;
}
export interface BeatVerdict { release: { id: number; why: ReleaseWhy }[]; missed: { id: number; n: number }[]; seen: number[] }

export function judgeBeat(leased: LeasedRow[], beat: BeatJobs): BeatVerdict {
  const out: BeatVerdict = { release: [], missed: [], seen: [] };
  if (!beat.reported) return out;
  const reported = new Set(beat.reported);
  for (const j of leased) {
    if (reported.has(j.id)) { out.seen.push(j.id); continue; }
    if (beat.agentStartedAt !== null && j.leasedAt < beat.agentStartedAt) { out.release.push({ id: j.id, why: 'restart' }); continue; }
    const n = j.missed + 1;
    if (n >= MISSED_BEATS) out.release.push({ id: j.id, why: 'missing' });
    else out.missed.push({ id: j.id, n });
  }
  return out;
}

// Stopping a task: is its leased job still running on the machine, or only in OpenPocket's books?
export interface StopLook { leasedAt: number; missed: number; jobId: number; lastSeenAt: number | null; reported: number[] | null; reportedAt: number | null }
export function orphanedAtStop(j: StopLook, now: number): ReleaseWhy | null {
  if (j.lastSeenAt === null || now - j.lastSeenAt > STOP_QUIET_MS) return 'silent';
  if (j.missed > 0) return 'missing';
  if (j.reported && j.reportedAt !== null && j.reportedAt > j.leasedAt && !j.reported.includes(j.jobId)) return 'missing';
  return null;
}

// "Demo Mac restarted", "... stopped answering": what happened to the machine, in plain words.
export function machineHappened(name: string, why: ReleaseWhy): string {
  if (why === 'restart') return `${name} restarted`;
  if (why === 'missing') return `${name} is no longer running it`;
  return `${name} stopped answering`;
}

export interface LostInput {
  why: ReleaseWhy;
  machineName: string;
  pushed: boolean;
  attempt: number;
  // The owner asked to stop (task Paused, or the job's cancel flag): the release completes the stop.
  stopping: boolean;
  // Where a retry would go ("GitHub" or a machine's name), null when nowhere can take it.
  next: string | null;
}
export type LostPlan =
  | { action: 'pause'; note: string }
  | { action: 'move'; note: string }
  | { action: 'stuck'; what: string; button: 'Run again' };

// OP #693 B: a lost run starts again by itself, up to 3 tries. Work already pushed is no reason to wait for the owner:
// the run is a follow-up on the same branch, which carries those commits.
export const MAX_ATTEMPTS = 3;
export const retryable = (j: { pushed: boolean; attempt: number }): boolean => j.attempt < MAX_ATTEMPTS;

export function lostPlan(i: LostInput): LostPlan {
  const happened = machineHappened(i.machineName, i.why);
  if (i.stopping) return { action: 'pause', note: `${happened}, so the stop is done. Work so far is kept on the branch.` };
  if (retryable(i) && i.next) return { action: 'move', note: `${happened}, run moved to ${i.next}` };
  const during = i.why === 'restart' ? `${i.machineName} restarted during the run` : `${happened} during the run`;
  if (i.attempt >= MAX_ATTEMPTS) return { action: 'stuck', what: `${during}, and it had already started again ${MAX_ATTEMPTS - 1} times`, button: 'Run again' };
  return { action: 'stuck', what: `${during}, and no other machine could take the run`, button: 'Run again' };
}

// The name a placement shows: the built-in machine is "GitHub".
export const placeName = (m: { kind: string; name: string }): string => (m.kind === 'github_actions' ? 'GitHub' : m.name);
