// Pure rules for sketches (see docs/plans/sketch-stage.md): kinds, caps, expiry, ids, links.
import { randomBytes } from 'node:crypto';

export const SKETCH_KINDS = ['cad', 'ui', 'copy'] as const;
export type SketchKind = (typeof SKETCH_KINDS)[number];
export type SketchState = 'open' | 'kept' | 'made_real' | 'discarded';

// Soft cap: the agent asks before going past it, `confirm_over_cap` is the answer "yes".
export const VERSION_SOFT_CAP = 10;
export const UNKEPT_TTL_MS = 3 * 86_400_000; // after last activity
export const KEPT_TTL_MS = 30 * 86_400_000; // after keeping, if never made real
export const KEPT_NOTICE_MS = 3 * 86_400_000; // the owner is told this long before the branch goes
export const MAX_SOURCE_CHARS = 200_000;
export const MAX_ARTIFACT_BYTES = 8 * 1024 * 1024;

export const isKind = (s: string): s is SketchKind => (SKETCH_KINDS as readonly string[]).includes(s);

// Unguessable: the id is the only secret in a viewing link.
export const newSketchId = (): string => randomBytes(9).toString('base64url');

export function overCap(currentVersion: number, confirmed: boolean): boolean {
  return currentVersion >= VERSION_SOFT_CAP && !confirmed;
}

export interface ExpiryInput {
  state: SketchState;
  lastActivityAt: number;
  keptAt: number | null;
  noticeAt: number | null;
}
export type Expiry = 'none' | 'delete' | 'notice' | 'delete_kept';

// What the sweep does with one sketch at `now`.
export function expiryAction(s: ExpiryInput, now: number): Expiry {
  if (s.state === 'open') return now - s.lastActivityAt >= UNKEPT_TTL_MS ? 'delete' : 'none';
  if (s.state === 'kept') {
    const kept = s.keptAt ?? s.lastActivityAt;
    if (now - kept >= KEPT_TTL_MS) return s.noticeAt ? 'delete_kept' : 'notice'; // never delete unannounced
    if (now - kept >= KEPT_TTL_MS - KEPT_NOTICE_MS && !s.noticeAt) return 'notice';
  }
  return 'none';
}

export function sketchLink(base: string, id: string, version: number): string {
  return `${base}/sketch/${id}/${version}`;
}

export const draftBranch = (id: string, title: string): string => {
  const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'sketch';
  return `drafts/${id.toLowerCase().replace(/[^a-z0-9]/g, '')}-${slug}`;
};

export const SOURCE_NAMES: Record<SketchKind, string> = { cad: 'CadQuery script', ui: 'HTML page', copy: 'markdown text' };

export const SOURCE_FILES: Record<SketchKind, string> = { cad: 'sketch.py', ui: 'index.html', copy: 'text.md' };

// The folder a kept draft lives in: same name as its branch, `drafts/<id>-<slug>/`.
export const draftFolder = (branch: string): string => `${branch}/`;

export interface DraftNote { title: string; kind: SketchKind; brief: string; version: number; instruction: string; sourceFile: string; files: string[] }

// SKETCH.md: what the task that makes the draft real starts from.
export function draftNote(n: DraftNote): string {
  return [
    `# Sketch: ${n.title}`,
    '',
    `Kind: ${n.kind} (${SOURCE_NAMES[n.kind]}). Kept version: ${n.version}.`,
    '',
    '## What the owner asked for',
    n.brief.trim() || '(no brief)',
    '',
    ...(n.instruction.trim() && n.instruction.trim() !== n.brief.trim() ? ['## Last change that made this version', n.instruction.trim(), ''] : []),
    '## Files',
    ...n.files.map((f) => `- ${f}${f === n.sourceFile ? ' (source)' : ''}`),
    '',
    '## Notes',
    '- This is a throwaway sketch, made with fake data and no app code. Integrate it into the real code, wire it into shared files and add tests.',
    ...(n.kind === 'cad' ? ['- The CAD script is standalone: any constants copied from the repo are parameters at its top. Wire them to the shared CAD files.'] : []),
    '- Remove this drafts folder in your commits; main never keeps drafts.',
    '',
  ].join('\n');
}

export interface RealSketch { id: string; title: string; kind: SketchKind; version: number; branch: string; note: string }

// The brief of a task made from one or more kept sketches: the owner's intent, the drafts, and the integration rules.
export function realBrief(sketches: RealSketch[], extra: string): string {
  const many = sketches.length > 1;
  const lines: string[] = [];
  if (extra.trim()) lines.push(extra.trim(), '');
  lines.push(
    many ? `Make these ${sketches.length} kept sketches real, together, as one change.` : `Make this kept sketch real.`,
    '',
    `The draft${many ? 's are' : ' is'} already in your tree, under drafts/. Integrate ${many ? 'them' : 'it'} into the real code, wire ${many ? 'them' : 'it'} into shared files, add tests, and remove ${many ? 'the drafts folders' : 'the drafts folder'} in your commits (main never keeps drafts).`,
    ...(many ? ['The sketches belong together: make them fit one another, not just each on its own.'] : []),
    '',
  );
  for (const s of sketches) {
    lines.push(`## Sketch: ${s.title}`, `Kind ${s.kind}, kept version ${s.version}, folder ${draftFolder(s.branch)}`, '', s.note.trim() || '(SKETCH.md could not be read; open the folder.)', '');
  }
  return lines.join('\n').trimEnd();
}

// The title of a task made from sketches.
export const realTitle = (sketches: { title: string }[]): string =>
  sketches.length === 1 ? sketches[0]!.title : `${sketches[0]!.title} and ${sketches.length - 1} more`;
