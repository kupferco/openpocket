// Predicts a task's kind from its brief with one small, cheap model call (no keyword heuristic).
// Never blocks or fails task creation: any error, timeout or odd answer gives "review".
// The diff detection (kind.ts, applyDetected) still checks and corrects the result later.
import { config } from './config.js';
import { isKind, KINDS, type Kind, type KindState } from './kind.js';

export const PREDICT_MODEL = 'claude-haiku-5-5';
const TIMEOUT_MS = 5000;
const BRIEF_CHARS = 2000;

const SYSTEM = `You label a software task with the kinds of change it will make. Kinds:
- planning: only writes a plan or document of questions, no code
- design: clickable mocks or UI designs reviewed in rounds, only when the brief says design/mock
- preview: changes the running app (UI, API, behaviour) so it can be tried in a preview
- review: only docs, notes, licence or files that run nowhere
- database: changes a database schema, migration or data
- workflow: changes CI (.github/workflows), deploy pipelines/infra scripts or Dockerfile. Hosting route/config files (vercel.json, netlify.toml, firebase.json) and build scripts that come with a visual result are preview, not workflow
Answer with only a JSON array of kinds, the main one first, e.g. ["preview","database"]. Planning is never mixed with others.`;

export type Complete = (system: string, user: string, signal: AbortSignal) => Promise<string>;

// The real call: Messages API, a few output tokens. Uses ANTHROPIC_API_KEY when set, else the instance's Claude token.
export const complete: Complete = async (system, user, signal) => {
  const headers: Record<string, string> = { 'content-type': 'application/json', 'anthropic-version': '2023-06-01' };
  if (process.env.ANTHROPIC_API_KEY) headers['x-api-key'] = process.env.ANTHROPIC_API_KEY;
  else { headers.authorization = `Bearer ${config.claudeOauthToken}`; headers['anthropic-beta'] = 'oauth-2025-04-20'; }
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST', headers, signal,
    body: JSON.stringify({ model: PREDICT_MODEL, max_tokens: 40, system, messages: [{ role: 'user', content: user }] }),
  });
  if (!res.ok) throw new Error(`model call ${res.status}`);
  const j = (await res.json()) as { content?: { type: string; text?: string }[] };
  return j.content?.find((c) => c.type === 'text')?.text ?? '';
};

// Reads the model's answer into a kind and the lesser ones. Null when it is not usable.
export function parseKinds(text: string): { kind: Kind; also: Kind[] } | null {
  const m = text.match(/\[[^\]]*\]/);
  if (!m) return null;
  let arr: unknown;
  try { arr = JSON.parse(m[0]); } catch { return null; }
  if (!Array.isArray(arr)) return null;
  const kinds = [...new Set(arr.filter(isKind))];
  if (!kinds.length) return null;
  if (kinds[0] === 'planning') return { kind: 'planning', also: [] };
  const rest = kinds.slice(1).filter((k) => k !== 'planning');
  return { kind: kinds[0]!, also: rest };
}

const FALLBACK: KindState = { kind: 'review', source: 'predicted', also: [] };

export async function predictKind(brief: string, call: Complete = complete, timeoutMs = TIMEOUT_MS): Promise<KindState> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const text = await Promise.race([
      call(SYSTEM, brief.slice(0, BRIEF_CHARS), ctl.signal),
      new Promise<never>((_, rej) => ctl.signal.addEventListener('abort', () => rej(new Error('timeout')))),
    ]);
    const k = parseKinds(text);
    return k ? { kind: k.kind, source: 'predicted', also: k.also } : FALLBACK;
  } catch (err) {
    console.warn('kind prediction failed, using review:', err instanceof Error ? err.message : err);
    return FALLBACK;
  } finally {
    clearTimeout(timer);
  }
}
