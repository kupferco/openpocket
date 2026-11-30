import { idRef } from './taskref.js';
// After a prod deploy: every task marked Live must be in the commit that is now live.
// Pure: the caller supplies the ancestry check (GitHub compare).

export interface LiveCandidate { id: number; prodMergeSha: string | null }

// Ids of Live tasks whose merge commit is NOT contained in the deployed sha.
// A failed lookup counts as "can't tell", never as missing.
export async function missingFromLive(
  deployedSha: string,
  live: LiveCandidate[],
  contains: (ancestor: string, head: string) => Promise<boolean>,
): Promise<number[]> {
  const out: number[] = [];
  for (const t of live) {
    if (!t.prodMergeSha) continue;
    let ok = true;
    try { ok = await contains(t.prodMergeSha, deployedSha); } catch { ok = true; }
    if (!ok) out.push(t.id);
  }
  return out;
}

export function missingNote(ids: number[]): string {
  return `The live commit is missing ${ids.map((i) => `${idRef(i)}`).join(', ')}, which ${ids.length === 1 ? 'is' : 'are'} marked Live. An older deploy may have finished last: run the production deploy again.`;
}
