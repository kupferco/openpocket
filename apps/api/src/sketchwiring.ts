// "Mostly wiring" check for sketches (plan: docs/plans/sketch-stage.md). Advice only: the sketch is made either way.
// One small model call, like kindpredict.ts; any error, timeout or odd answer gives no advice.
import { complete, type Complete } from './kindpredict.js';

const TIMEOUT_MS = 4000;
const BRIEF_CHARS = 2000;

const SYSTEM = `You judge whether a requested change can be judged by looking at a quick visual mock (a screen, a 3D part or some text), or is mostly wiring.
Answer "task" when it touches more than about three files, needs a database or pipeline change, or needs real data or behaviour that a mock can't show.
Answer "sketch" otherwise. Answer with only that one word.`;

export const WIRING_ADVICE =
  'This looks like mostly wiring, which a sketch can\'t show. Suggest start_task to the owner instead, and keep this sketch only if they still want it.';

export const parseWiring = (text: string): boolean => /^\W*task\b/i.test(text.trim());

export async function adviseWiring(brief: string, call: Complete = complete, timeoutMs = TIMEOUT_MS): Promise<string | null> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const text = await Promise.race([
      call(SYSTEM, brief.slice(0, BRIEF_CHARS), ctl.signal),
      new Promise<never>((_, rej) => ctl.signal.addEventListener('abort', () => rej(new Error('timeout')))),
    ]);
    return parseWiring(text) ? WIRING_ADVICE : null;
  } catch {
    return null;
  }
}
