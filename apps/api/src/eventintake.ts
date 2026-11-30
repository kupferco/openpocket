import type { EventType, TaskEvent } from './events.js';

// THE ONE INTAKE (plan #366 layer 1). Every source (GitHub webhooks, workflow callbacks, the sweep)
// builds a typed `TaskEvent` and calls `recordEvent`. It does exactly three things, in order:
//   1. resolve the task (the event's taskId, else from repo + branch / sha),
//   2. store the event durably (Postgres `task_event_log`, any instance; a repeated GitHub delivery is dropped),
//   3. dispatch it to the handler of its type.
// No other code path writes task state for these events. THE SEAM: replacing `handlers` with the
// rules table / XState machine changes nothing here and nothing in events.ts.

export interface StoredEvent { id: number; dup: boolean }

export interface EventStore {
  /** Inserts the event; `dup` when its dedupe key was already stored AND handled. */
  insert(ev: TaskEvent, taskId: number | null): Promise<StoredEvent>;
  /** `ok` false: the handler threw; keep it unhandled so a redelivery runs it again. */
  markHandled(id: number, result: string, ok?: boolean): Promise<void>;
}

/** What a handler gets: the event, the resolved task id (null when none matches) and OpenPocket's actions. */
export type Handler<E extends TaskEvent, A> = (ev: E, taskId: number | null, actions: A) => Promise<string>;
export type Handlers<A> = { [T in EventType]: Handler<Extract<TaskEvent, { type: T }>, A> };

export interface IntakeDeps<A> {
  store: EventStore;
  resolveTask(ev: TaskEvent): Promise<number | null>;
  handlers: Handlers<A>;
  actions: A;
}

export interface Recorded { id: number; taskId: number | null; result: string }

export async function recordEvent<A>(ev: TaskEvent, deps: IntakeDeps<A>): Promise<Recorded> {
  const taskId = ev.taskId ?? (await deps.resolveTask(ev));
  const stored = await deps.store.insert(ev, taskId);
  if (stored.dup) return { id: stored.id, taskId, result: 'duplicate' };
  const handler = deps.handlers[ev.type] as Handler<TaskEvent, A>;
  try {
    const result = await handler(ev, taskId, deps.actions);
    await deps.store.markHandled(stored.id, result);
    return { id: stored.id, taskId, result };
  } catch (err) {
    // Stored and not marked handled: a redelivery (same key) runs it again; the sweep is the net underneath.
    await deps.store.markHandled(stored.id, `error: ${(err as Error).message}`.slice(0, 500), false).catch(() => undefined);
    throw err;
  }
}
