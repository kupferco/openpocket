import { config } from './config.js';
import type { Project } from './repos/projects.js';
import type { Task } from './repos/tasks.js';

// A coding engine does the work of a task: it starts a session, takes follow-ups on the same work, stops it,
// says whether it is still running and finds the pull request it made. Today's flow (a workflow in the app's
// repo running Claude) is `claude_actions`; later engines (Copilot) plug in here. `tasks.engine` is copied from
// `projects.engine` when the task is created, and `engineFor` reads it, so selection never looks at anything else.

export const CLAUDE_ACTIONS = 'claude_actions';

export interface EngineSession {
  // What was sent (start or follow-up): the brief text, and the history rows it answers.
  text: string;
  requestIds?: number[];
}

export interface EngineRunInfo {
  // The session is still going.
  active: boolean;
  url: string | null;
  // 'success', 'failure', 'cancelled' ... when it has ended; null while it has not or is unknown.
  conclusion: string | null;
}

export interface EnginePull {
  number: number;
  url: string;
}

// stopped: the session was asked to end (ended: it was already over on the machine, OP #532; the text says why). no_session: nothing visible to stop yet. finished: it had already ended
// (`run` is the engine's own record, handed back to reconcile the task).
export type EngineStopOutcome = { outcome: 'stopped'; ended?: string } | { outcome: 'no_session' } | { outcome: 'finished'; run: unknown };

export interface Engine {
  readonly name: string;
  // First run on a new task. Throws when it cannot be started (usage limit, GitHub refusing).
  start(project: Project, task: Task, session: EngineSession): Promise<void>;
  // Another round on the same work (same branch and pull request).
  continue(project: Project, task: Task, session: EngineSession): Promise<void>;
  stop(project: Project, task: Task): Promise<EngineStopOutcome>;
  status(project: Project, task: Task): Promise<EngineRunInfo | null>;
  // The pull request this task's work went into, if it exists yet.
  linkPr(project: Project, task: Task): Promise<EnginePull | null>;
  // Brings the task's branch up to date with the default branch, when the engine has its own way (Copilot: the update-branch API).
  syncBranch?(project: Project, task: Task): Promise<'updated' | 'current' | 'conflict' | 'error'>;
}

const registry = new Map<string, Engine>();

export function registerEngine(e: Engine): void {
  registry.set(e.name, e);
}

export function unregisterEngine(name: string): void {
  registry.delete(name);
}

export function defaultEngine(): string {
  return config.defaultEngine;
}

// The engine name a task runs on: its own copy first, then (for tasks made before the column) the project's, then the default.
export function engineName(task: Pick<Task, 'engine'>, project: Pick<Project, 'engine'>): string {
  return task.engine || project.engine || defaultEngine();
}

export function engineFor(task: Pick<Task, 'engine'>, project: Pick<Project, 'engine'>): Engine {
  const name = engineName(task, project);
  const e = registry.get(name);
  if (!e) throw new Error(`This task uses the "${name}" engine, which isn't available on this instance.`);
  return e;
}

// A Claude subscription token (from `claude setup-token`) is only for a single-user instance that allows it.
export const isSubscriptionToken = (token: string): boolean => token.startsWith('sk-ant-oat');

export function assertSubscriptionAllowed(token: string = config.claudeOauthToken, allowed: boolean = config.allowSubscriptionToken): void {
  if (isSubscriptionToken(token) && !allowed) {
    throw new Error('A Claude subscription token can only drive coding runs when ALLOW_SUBSCRIPTION_TOKEN=true on a single-user instance. Use a Claude API key instead.');
  }
}

// A scripted engine for tests: records every call and answers from what the test sets.
export function fakeEngine(name = 'fake'): Engine & { calls: { op: string; taskId: number; text?: string }[]; stopOutcome: EngineStopOutcome; info: EngineRunInfo | null; pull: EnginePull | null; failStart?: Error } {
  const calls: { op: string; taskId: number; text?: string }[] = [];
  const self = {
    name,
    calls,
    stopOutcome: { outcome: 'stopped' } as EngineStopOutcome,
    info: { active: true, url: null, conclusion: null } as EngineRunInfo | null,
    pull: null as EnginePull | null,
    failStart: undefined as Error | undefined,
    async start(_p: Project, t: Task, s: EngineSession) {
      calls.push({ op: 'start', taskId: t.id, text: s.text });
      if (self.failStart) throw self.failStart;
    },
    async continue(_p: Project, t: Task, s: EngineSession) {
      calls.push({ op: 'continue', taskId: t.id, text: s.text });
    },
    async stop(_p: Project, t: Task) {
      calls.push({ op: 'stop', taskId: t.id });
      return self.stopOutcome;
    },
    async status(_p: Project, t: Task) {
      calls.push({ op: 'status', taskId: t.id });
      return self.info;
    },
    async linkPr(_p: Project, t: Task) {
      calls.push({ op: 'linkPr', taskId: t.id });
      return self.pull;
    },
  };
  return self;
}
