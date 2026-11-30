// In-process fan-out of "something changed" to the open browser pages (SSE).
// Single user, so every connected page is the signed-in user's. With more than
// one Cloud Run instance a page only hears its own instance; the web app's
// 30 s visible-tab polling covers the rest.

export type LiveMessage =
  | { type: 'task'; task: Record<string, unknown> }
  | { type: 'activity'; projectId: number; taskId: number | null };

type Listener = (m: LiveMessage) => void;

const listeners = new Set<Listener>();

export function subscribe(fn: Listener): () => void {
  listeners.add(fn);
  return () => void listeners.delete(fn);
}

export function publish(m: LiveMessage): void {
  for (const fn of [...listeners]) {
    try {
      fn(m);
    } catch (err) {
      console.error('live listener failed', err);
    }
  }
}

export const listenerCount = (): number => listeners.size;

// One SSE frame. JSON.stringify output has no raw newlines, so one data line is enough.
export function frame(m: LiveMessage): string {
  return `event: ${m.type}\ndata: ${JSON.stringify(m)}\n\n`;
}
