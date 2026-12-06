// The conflict engine, feature level (OP #757, part 2 of plan #752 / OP-714). Pure rules: no database, no GitHub.
// One input: the files each open feature changes (the union of its tasks' files) and what `main` changed since the
// branches split off. One output: a verdict per feature, with the plain reason the board shows.
//   free        nothing to bring in.
//   merge_first main (or a feature that is already going out) changed files this feature also changes: bring it
//               into the feature branch first, so the conflict shows up on the feature side.
//   conflict    GitHub says the feature branch cannot merge into main as it is.
// Between two features that are both still being built nothing is ordered: the verdict stays free and carries a
// warning ("Shares a.ts with OP-F31"), first come first served (owner's answers Q1 and Q6).
// Per project only (Q7): the caller passes the features of one project; nothing here knows another project.
import { pathsOverlap } from './filetrack.js';

export interface FeatureFiles {
  id: number;
  /** The ref people see: OP-F31. */
  ref: string;
  state: string;            // releases.state: open, going_out, live, ...
  files: string[];
  /** GitHub could not merge the branch into main today. null: unknown. */
  conflictsWithMain?: boolean | null;
}

export interface FeatureWarning { featureId: number; ref: string; files: string[] }
export type FeatureVerdict =
  | { kind: 'free'; warnings: FeatureWarning[]; reason: null }
  | { kind: 'merge_first'; target: 'main' | { featureId: number; ref: string }; files: string[]; warnings: FeatureWarning[]; reason: string }
  | { kind: 'conflict'; files: string[]; warnings: FeatureWarning[]; reason: string };

export const sharedFiles = (a: string[], b: string[]): string[] => [...new Set(a.filter((x) => b.some((y) => pathsOverlap(x, y))))].sort();

export function fileList(files: string[], max = 2): string {
  return files.slice(0, max).join(', ') + (files.length > max ? ` and ${files.length - max} more` : '');
}

const OPEN = new Set(['open', 'going_out']);

/**
 * `mainChanged`: the files `main` changed since each feature's branch split off (by feature id); a missing entry means unknown,
 * which never asks for a merge (unknown never blocks, as for tasks).
 * Only features that are not live are judged. Order of the answer: a conflict first, then main, then a feature going out.
 */
export function featureVerdicts(features: FeatureFiles[], mainChanged: Map<number, string[] | null>): Map<number, FeatureVerdict> {
  const active = features.filter((f) => OPEN.has(f.state));
  const out = new Map<number, FeatureVerdict>();
  for (const f of active) {
    const warnings: FeatureWarning[] = [];
    let ahead: { featureId: number; ref: string; files: string[] } | null = null;
    for (const g of active) {
      if (g.id === f.id) continue;
      const shared = sharedFiles(f.files, g.files);
      if (!shared.length) continue;
      // Only a feature that is already approved and going out is merged in; any other one is a warning.
      if (g.state === 'going_out' && f.state === 'open') { ahead = ahead ?? { featureId: g.id, ref: g.ref, files: shared }; continue; }
      warnings.push({ featureId: g.id, ref: g.ref, files: shared });
    }
    const fromMain = sharedFiles(f.files, mainChanged.get(f.id) ?? []);
    if (f.conflictsWithMain === true) out.set(f.id, { kind: 'conflict', files: fromMain, warnings, reason: `This feature does not merge into main as it is${fromMain.length ? `: both change ${fileList(fromMain)}` : ''}.` });
    else if (f.state === 'open' && fromMain.length) out.set(f.id, { kind: 'merge_first', target: 'main', files: fromMain, warnings, reason: `Main changed ${fileList(fromMain)}, which this feature also changes. Main is brought in before it goes out.` });
    else if (ahead) out.set(f.id, { kind: 'merge_first', target: { featureId: ahead.featureId, ref: ahead.ref }, files: ahead.files, warnings, reason: `${ahead.ref} is going out and also changes ${fileList(ahead.files)}. It is brought in before this one goes out.` });
    else out.set(f.id, { kind: 'free', warnings, reason: null });
  }
  return out;
}

/** The warning line for the feature page: "Shares a.ts, b.ts with OP-F31, which goes out first." (first come first served; nothing waits). */
export function warningLine(w: FeatureWarning[]): string | null {
  if (!w.length) return null;
  return w.map((x) => `Shares ${fileList(x.files)} with ${x.ref}.`).join(' ');
}
