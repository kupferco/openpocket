// One customer-facing id per kind of thing in every address (OP #686). The rules are in taskrules.ts (shared with the API);
// this file only reads the address bar. An address that carries an internal id (`?task=682`, `?feature=56`) is resolved
// once and rewritten to the ref (`?task=OP-644`, `?feature=OP-F31`) with history.replaceState, so old links keep working.
import { canonicalSearch, needsRedirect, parseFeatureRef } from '../../api/src/taskrules';
import { parseTaskRef } from '../../api/src/taskref';
import { api } from './api';

export interface Resolved { id: number; ref: string | null }

/** The task a `task` parameter names: a ref (OP-12) or an old internal id. Null when it names nothing. */
export async function resolveTaskParam(param: string | null): Promise<Resolved | null> {
  if (!param || !parseTaskRef(param)) return null;
  try { const r = await api.resolveRef(param); return { id: r.taskId, ref: r.ref ?? null }; } catch { return null; }
}

/** The feature a `feature` parameter names: OP-F31 or an old internal id. */
export async function resolveFeatureParam(param: string | null): Promise<Resolved | null> {
  if (!param || !parseFeatureRef(param)) return null;
  try { const r = await api.resolveFeatureRef(param); return { id: r.featureId, ref: r.ref ?? null }; } catch { return null; }
}

/** Rewrite the address bar to the customer-facing form when it carried an internal id. Returns the new query or null. */
export function redirectToRefs(known: { task?: { ref: string } | null; feature?: { ref: string } | null }): string | null {
  const next = canonicalSearch(location.search, known);
  if (next) history.replaceState(null, '', `${location.pathname}${next}${location.hash}`);
  return next;
}

/** Resolve whatever the address carries and rewrite it. Returns the ids so the page can open them. */
export async function openFromAddress(): Promise<{ task: Resolved | null; feature: Resolved | null }> {
  const q = new URLSearchParams(location.search);
  const [task, feature] = await Promise.all([resolveTaskParam(q.get('task')), resolveFeatureParam(q.get('feature'))]);
  if (needsRedirect(location.search)) redirectToRefs({ task: task?.ref ? { ref: task.ref } : null, feature: feature?.ref ? { ref: feature.ref } : null });
  return { task, feature };
}
